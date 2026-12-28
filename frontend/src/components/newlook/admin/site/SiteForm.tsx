import React, { useEffect, useMemo, useRef, useState } from 'react';
import { settingsApi } from '../../../../api/client';
import type { SiteSettings } from '../../../../contexts/SiteSettingsContext';
import { useToast } from '../../../../hooks/useToast';
import { DEFAULT_SHELTER_TIMEZONE, todayInZone } from '../../../../utils/shelterTime';
import Field from '../../Field';
import Notice from '../../Notice';
import { shortDate } from '../../noteTime';
import { whyNot } from '../../photos/uploads';
import { PICTURE_TYPES, usePictureUpload } from '../../photos/usePictureUpload';
import { useIsOpen } from '../../useIsOpen';
import { timeZoneChoices } from './timeZones';

type Key = keyof SiteSettings;
type Texts = 'site_name' | 'site_short_name' | 'site_description';

// The API's limits.
const MAX: Record<Texts, number> = { site_name: 100, site_short_name: 50, site_description: 500 };
const REQUIRED: [Texts, string][] = [
  ['site_name', 'Give the site a name.'],
  ['site_short_name', 'Give the site a short name.'],
  ['site_description', 'Describe the site in a sentence.'],
];
const CALLED: Record<Key, string> = {
  site_name: 'site name', site_short_name: 'short name', site_description: 'description',
  shelter_timezone: 'time zone', hero_image_url: 'home page picture',
};

interface SiteFormProps {
  // As the server has them.
  settings: Record<string, string>;
  // The rest of the app shows them too.
  onSaved: () => Promise<void>;
}

const SiteForm: React.FC<SiteFormProps> = ({ settings, onSaved }) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const send = usePictureUpload(settingsApi.uploadHeroImage);
  const formRef = useRef<HTMLFormElement>(null);
  const pictureRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState<SiteSettings>(() => ({
    site_name: settings.site_name ?? '',
    site_short_name: settings.site_short_name ?? '',
    site_description: settings.site_description ?? '',
    shelter_timezone: settings.shelter_timezone || DEFAULT_SHELTER_TIMEZONE,
    hero_image_url: settings.hero_image_url ?? '',
  }));
  const [draft, setDraft] = useState(saved);
  const [problems, setProblems] = useState<Partial<Record<Texts, string>>>({});
  const [failure, setFailure] = useState<{ title: string; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const zones = useMemo(() => timeZoneChoices(saved.shelter_timezone), [saved.shelter_timezone]);
  const today = todayInZone(draft.shelter_timezone);

  const changed = (Object.keys(draft) as Key[]).filter((key) => draft[key].trim() !== saved[key].trim());

  // The notice is beside the Save button, which can be off the screen.
  const saveRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure) saveRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [failure]);

  const change = (key: Key, value: string) => {
    // Not by disabling the fields, which would lose the place on the page.
    if (saving) return;
    setDraft((before) => ({ ...before, [key]: value }));
    setProblems((before) => ({ ...before, [key]: undefined }));
    setFailure(null);
  };
  const text = (key: Texts) => ({
    name: key,
    value: draft[key],
    maxLength: MAX[key],
    readOnly: saving,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(key, e.target.value),
  });

  const addPicture = async (file: File) => {
    setUploading(true);
    const url = await send(file);
    if (url) change('hero_image_url', url);
    setUploading(false);
  };

  const save = async () => {
    if (saving || uploading) return;
    setFailure(null);
    const found = REQUIRED.filter(([key]) => !draft[key].trim());
    setProblems(Object.fromEntries(found));
    if (found.length > 0) {
      formRef.current?.querySelector<HTMLElement>(`[name="${found[0][0]}"]`)?.focus();
      return;
    }
    if (changed.length === 0) {
      toast.showSuccess('The settings are saved');
      return;
    }
    setSaving(true);
    // The API has them one by one, so some can fail and others not.
    const done: Partial<SiteSettings> = {};
    const failed: Key[] = [];
    let reason = '';
    await Promise.all(changed.map(async (key) => {
      const value = draft[key].trim();
      try {
        await settingsApi.update(key, value);
        done[key] = value;
      } catch (error) {
        console.error('Failed to save a site setting:', error);
        failed.push(key);
        reason = whyNot(error);
      }
    }));
    await onSaved();
    const title = `The ${changed.filter((key) => failed.includes(key)).map((key) => CALLED[key]).join(', ')} ${failed.length === 1 ? "isn't" : "aren't"} saved.`;
    if (failed.length === 0) toast.showSuccess('The settings are saved');
    else if (!isOpen.current) toast.showError(`${title} ${reason}`);
    if (!isOpen.current) return;
    setSaved((before) => ({ ...before, ...done }));
    setDraft((before) => ({ ...before, ...done }));
    if (failed.length > 0) setFailure({ title, reason: `${reason} Please try again.` });
    setSaving(false);
  };

  return (
    <form
      ref={formRef}
      className="nl-admin-form__form"
      aria-label="Site settings"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <section className="nl-card nl-admin-form__section">
        <h2 className="nl-admin-form__title">Name</h2>
        <Field id="site-name" label="Site name" hint="Shows on the log in page and in emails." problem={problems.site_name}>
          {(control) => <input {...control} {...text('site_name')} type="text" autoComplete="off" />}
        </Field>
        <Field id="site-short-name" label="Short name" hint="Used where space is tight." problem={problems.site_short_name}>
          {(control) => <input {...control} {...text('site_short_name')} type="text" autoComplete="off" />}
        </Field>
        <Field
          id="site-description"
          label="Description"
          hint="For search engines and link previews."
          count={draft.site_description.length > MAX.site_description - 100 ? { now: draft.site_description.length, max: MAX.site_description } : undefined}
          problem={problems.site_description}
        >
          {(control) => <textarea {...control} {...text('site_description')} rows={3} />}
        </Field>
      </section>

      <section className="nl-card nl-admin-form__section">
        <h2 className="nl-admin-form__title">Time zone</h2>
        <Field
          id="site-zone"
          label="Shelter time zone"
          hint={`Shifts, dates and "today" follow this time zone. There it is ${shortDate(today, today.slice(0, 4))} now.`}
        >
          {(control) => (
            <select {...control} value={draft.shelter_timezone} onChange={(e) => change('shelter_timezone', e.target.value)}>
              {zones.map(({ title, zones: choices }) => (
                <optgroup key={title} label={title}>
                  {choices.map(([zone, label]) => <option key={zone} value={zone}>{label}</option>)}
                </optgroup>
              ))}
            </select>
          )}
        </Field>
      </section>

      <section className="nl-card nl-admin-form__section">
        <h2 className="nl-admin-form__title">Home page picture</h2>
        {draft.hero_image_url
          ? <img className="nl-site__picture" src={draft.hero_image_url} alt="The home page picture" />
          : <span className="nl-site__picture">No picture</span>}
        <input
          ref={pictureRef}
          type="file"
          hidden
          accept={PICTURE_TYPES.join(',')}
          aria-label="Home page picture"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = ''; // so the same one can be picked again
            if (file) addPicture(file);
          }}
        />
        <button type="button" className="nl-button" disabled={saving || uploading} onClick={() => pictureRef.current?.click()}>
          {uploading ? 'Adding…' : draft.hero_image_url ? 'Change picture' : 'Add a picture'}
        </button>
        <span className="nl-field__hint">Behind the title of the page people see before they log in. A wide one looks best.</span>
      </section>

      <div ref={saveRef} className="nl-admin-form__save">
        {failure && <Notice tone="danger" title={failure.title} role="alert"><p>{failure.reason}</p></Notice>}
        <div className="nl-admin-form__buttons">
          <button type="submit" className="nl-button nl-button--main" aria-disabled={saving || uploading || undefined}>
            {saving ? 'Saving…' : 'Save settings'}
          </button>
        </div>
        <span role="status" className="nl-field__hint nl-site__state">{!saving && changed.length > 0 && 'Not saved yet'}</span>
      </div>
    </form>
  );
};

export default SiteForm;
