import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigationType } from 'react-router-dom';
import type { Group } from '../../../../api/client';
import { useToast } from '../../../../hooks/useToast';
import Field from '../../Field';
import Notice from '../../Notice';
import Switch from '../../Switch';
import { useIsDesktop } from '../../useIsDesktop';
import { useIsOpen } from '../../useIsOpen';
import DeleteGroupSheet from './DeleteGroupSheet';
import { changedIn, draftOf, formOf, maskedBotId, problemsOf, rebase, wantedIn } from './draft';
import type { GroupDraft, Problems } from './draft';
import type { GroupRow } from './groups';
import PictureField from './PictureField';
import { addGroup, saveGroup } from './saveGroup';
import type { Failure } from './saveGroup';

const DESCRIPTION_MAX = 500;

interface GroupFormProps {
  // Undefined for a new one.
  group?: GroupRow;
  // The names that are taken.
  others: Group[];
  // Whether something would be lost by leaving.
  onUnsaved?: (isUnsaved: boolean) => void;
  // How often they tried to open another group without saving.
  refusals?: number;
  // Something may be different on the server.
  onChanged: () => void;
  onSaved: (id: number) => void;
  onDeleted?: () => void;
  onCancel: () => void;
}

const GroupForm: React.FC<GroupFormProps> = ({
  group, others, onUnsaved, refusals = 0, onChanged, onSaved, onDeleted, onCancel,
}) => {
  const toast = useToast();
  const isOpen = useIsOpen();
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const saveRef = useRef<HTMLDivElement>(null);
  const isSaving = useRef(false);

  const [form, setForm] = useState(() => formOf(group));
  const { draft, latest } = form;
  const [problems, setProblems] = useState<Problems>({});
  const [failures, setFailures] = useState<Failure[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showsBotId, setShowsBotId] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // The list was loaded again, so this can be newer.
  const [seen, setSeen] = useState(group);
  if (group && group !== seen) {
    setSeen(group);
    setForm(rebase(form, draftOf(group)));
  }

  const isDesktop = useIsDesktop();
  const navigationType = useNavigationType();
  // Not on loading the page or going back to it.
  useLayoutEffect(() => {
    if (!group || navigationType === 'POP') return;
    // On phones it takes the place of the list, which may be scrolled down.
    if (!isDesktop) window.scrollTo(0, 0);
    // On desktop this scrolls the panel up, which may still be down from another group.
    headingRef.current?.focus({ preventScroll: !isDesktop });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only on opening

  const isUnsaved = changedIn(wantedIn(form)).length > 0 || uploading || saving;
  useEffect(() => {
    onUnsaved?.(isUnsaved);
    return () => onUnsaved?.(false);
  }, [isUnsaved, onUnsaved]);

  // The notices are beside the Save button, which can be off the screen.
  const isRefused = refusals > 0 && isUnsaved;
  useEffect(() => {
    if (isRefused || failures.length > 0) saveRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [isRefused, refusals, failures]);

  const change = (changes: Partial<GroupDraft>) => {
    // Not by disabling the fields, which would lose the place on the page.
    if (isSaving.current) return;
    setForm((before) => ({ ...before, draft: { ...before.draft, ...changes } }));
    setProblems((before) => Object.fromEntries(Object.entries(before).filter(([field]) => !(field in changes))));
    setFailures([]);
  };
  const text = (field: 'name' | 'description' | 'groupme_bot_id') => ({
    name: field,
    value: draft[field],
    readOnly: saving,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change({ [field]: e.target.value }),
  });
  const choice = (field: 'has_protocols' | 'scheduling_enabled' | 'weekly_coverage_reminder_enabled' | 'groupme_enabled') => ({
    checked: draft[field],
    onChange: (checked: boolean) => change({ [field]: checked }),
  });

  const save = async () => {
    if (isSaving.current || uploading) return;
    setFailures([]);
    const found = problemsOf(form, others);
    setProblems(found);
    const first = (['name', 'groupme_bot_id'] as const).find((field) => found[field]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    const wanted = wantedIn(form);
    const { name } = wanted.draft;
    isSaving.current = true;
    setSaving(true);
    const told = (failed: Failure[]) => failed.map(({ title, reason }) => `${title} ${reason}`).join(' ');

    if (!group) {
      const { id, failures: failed } = await addGroup(wanted.draft);
      onChanged();
      if (id !== undefined) {
        // The rest can be done on its page, which opens now.
        if (failed.length > 0) toast.showWarning(`${name} is added, but not everything is. ${told(failed)}`, 10000);
        else toast.showSuccess(`${name} is added`);
        if (isOpen.current) onSaved(id);
        return;
      }
      if (!isOpen.current) toast.showError(told(failed));
      else setFailures(failed);
    } else {
      const { form: next, failures: failed } = await saveGroup(group.id, wanted);
      onChanged();
      if (failed.length === 0) toast.showSuccess(`${name} is saved`);
      else if (!isOpen.current) toast.showError(told(failed));
      if (!isOpen.current) return;
      setForm(next);
      setFailures(failed);
      if (failed.length === 0) onSaved(group.id);
    }
    isSaving.current = false;
    if (isOpen.current) setSaving(false);
  };

  const showsWholeBotId = showsBotId || draft.groupme_bot_id !== latest.groupme_bot_id || !latest.groupme_bot_id;

  return (
    <>
      <form
        ref={formRef}
        className="nl-admin-form__form nl-group-form"
        aria-label={group?.name ?? 'Add group'}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {group && <h2 ref={headingRef} className="nl-group-form__name" tabIndex={-1}>{latest.name}</h2>}
        <section className="nl-card nl-admin-form__section">
          <h2 className="nl-admin-form__title">About</h2>
          <Field id="group-name" label="Name" required problem={problems.name}>
            {(control) => <input {...control} {...text('name')} type="text" autoComplete="off" maxLength={100} />}
          </Field>
          <Field
            id="group-description"
            label="Description"
            count={draft.description.length > DESCRIPTION_MAX - 100 ? { now: draft.description.length, max: DESCRIPTION_MAX } : undefined}
          >
            {(control) => <textarea {...control} {...text('description')} rows={2} maxLength={DESCRIPTION_MAX} />}
          </Field>
        </section>

        <section className="nl-card nl-admin-form__section nl-group-form__switches">
          <h2 className="nl-admin-form__title">What the group uses</h2>
          <Switch label="Scripts" hint="A Scripts page for handouts and steps." {...choice('has_protocols')} />
          <Switch label="Scheduling" hint="Shifts, Who's on and Needs cover." {...choice('scheduling_enabled')} />
          {draft.scheduling_enabled && (
            <Switch
              label="Weekly cover email"
              hint="Each Sunday, members who get emails see the hours that still need cover."
              {...choice('weekly_coverage_reminder_enabled')}
            />
          )}
        </section>

        <section className="nl-card nl-admin-form__section">
          <h2 className="nl-admin-form__title">GroupMe</h2>
          <Switch
            label="Post announcements to GroupMe"
            hint={draft.scheduling_enabled ? 'Shifts that need cover are posted too.' : undefined}
            {...choice('groupme_enabled')}
          />
          {draft.groupme_enabled && (
            <Field
              id="group-bot"
              label="GroupMe bot ID"
              required
              hint={
                <>
                  From <a href="https://dev.groupme.com/bots" target="_blank" rel="noopener noreferrer">GroupMe's bot settings</a>. Keep it private.
                </>
              }
              problem={problems.groupme_bot_id}
            >
              {(control) => (
                <input
                  {...control}
                  {...text('groupme_bot_id')}
                  {...(!showsWholeBotId && { value: maskedBotId(draft.groupme_bot_id) })}
                  type="text"
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onFocus={() => setShowsBotId(true)}
                  onBlur={() => setShowsBotId(false)}
                />
              )}
            </Field>
          )}
        </section>

        <section className="nl-card nl-admin-form__section">
          <h2 className="nl-admin-form__title">Pictures</h2>
          <PictureField
            title="Card picture"
            hint="Shows on the group list."
            shape="card"
            url={draft.image_url}
            busy={uploading || saving}
            onUploading={setUploading}
            onChange={(image_url) => change({ image_url })}
          />
          <PictureField
            title="Banner"
            hint="Across the top of the group's page in the old look."
            shape="banner"
            url={draft.hero_image_url}
            animalsOf={group?.id}
            busy={uploading || saving}
            onUploading={setUploading}
            onChange={(hero_image_url) => change({ hero_image_url })}
          />
        </section>

        <div ref={saveRef} className="nl-admin-form__save">
          {isRefused && (
            <Notice tone="okay" role="alert"><p>Save your changes first, or cancel. Opening another group would lose them.</p></Notice>
          )}
          {failures.length > 0 && (
            <div role="alert" className="nl-admin-form__save">
              {failures.map(({ title, reason }) => <Notice key={title} tone="danger" title={title}><p>{reason}</p></Notice>)}
            </div>
          )}
          <div className="nl-admin-form__buttons">
            <button type="submit" className="nl-button nl-button--main" aria-disabled={saving || uploading || undefined}>
              {saving ? (group ? 'Saving…' : 'Adding…') : group ? 'Save group' : 'Add group'}
            </button>
            <button type="button" className="nl-button" disabled={saving} onClick={onCancel}>Cancel</button>
          </div>
        </div>

        {group && (
          <>
            <div className="nl-group-form__delete">
              <button type="button" className="nl-button nl-button--danger" aria-haspopup="dialog" disabled={saving} onClick={() => setDeleting(true)}>
                Delete {latest.name}
              </button>
              <span className="nl-field__hint">Its animals, notes and shifts go with it. You can't undo it.</span>
            </div>
            <Link to={`/groups/${group.id}`} className="nl-text-button nl-group-form__open">Open the group's page</Link>
          </>
        )}
      </form>
      {group && deleting && (
        <DeleteGroupSheet
          group={group}
          onChanged={onChanged}
          onDeleted={() => onDeleted?.()}
          onClose={() => setDeleting(false)}
        />
      )}
    </>
  );
};

export default GroupForm;
