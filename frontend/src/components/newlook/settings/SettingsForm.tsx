import React, { useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { authApi } from '../../../api/client';
import type { User } from '../../../api/client';
import { ShellHeaderContext } from '../../../contexts/ShellHeaderContext';
import { useAuth } from '../../../hooks/useAuth';
import { useToast } from '../../../hooks/useToast';
import { saveNewLookChoice } from '../../../utils/newLook';
import Field from '../Field';
import { CheckIcon } from '../icons';
import { ThemeRow } from '../MenuRows';
import Notice from '../Notice';
import { whyNot } from '../photos/uploads';
import Switch from '../Switch';
import { useIsOpen } from '../useIsOpen';
import { draftOf, hasChanged, PREFERENCES, PROFILE, problemsOf } from './draft';
import type { Problems, SettingsDraft } from './draft';
import PasswordSheet from './PasswordSheet';

interface SettingsFormProps {
  user: User;
  justSwitched?: boolean;
}

const SettingsForm: React.FC<SettingsFormProps> = ({ user, justSwitched }) => {
  const { updateUser } = useAuth();
  const { actionSlot } = useContext(ShellHeaderContext);
  const toast = useToast();
  const isOpen = useIsOpen();
  const formRef = useRef<HTMLFormElement>(null);

  // What the server has, to compare with.
  const [saved, setSaved] = useState(() => draftOf(user));
  const [draft, setDraft] = useState(saved);
  const [problems, setProblems] = useState<Problems>({});
  const [failures, setFailures] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [mustSaveFirst, setMustSaveFirst] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);

  const profileChanged = hasChanged(draft, saved, PROFILE);
  const preferencesChanged = hasChanged(draft, saved, PREFERENCES);
  const isChanged = profileChanged || preferencesChanged;
  const state = saving ? '' : isChanged ? 'Not saved yet' : justSaved ? 'Saved' : '';

  const change = (changes: Partial<SettingsDraft>) => {
    // Not by disabling the fields, which would lose the place on the page.
    if (saving) return;
    setDraft({ ...draft, ...changes });
    setProblems(Object.fromEntries(Object.entries(problems).filter(([field]) => !(field in changes))));
    setJustSaved(false);
    setMustSaveFirst(false);
  };

  const showProblems = (found: Problems) => {
    setProblems(found);
    const first = found.email ? 'email' : 'phone_number';
    formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
  };

  const isStored = (now: Partial<SettingsDraft>) => {
    setSaved((before) => ({ ...before, ...now }));
    setDraft((before) => ({ ...before, ...now }));
    updateUser(user.public_id, now);
  };

  const saveProfile = async () => {
    const { data } = await authApi.updateCurrentUserProfile({
      first_name: draft.first_name.trim(),
      last_name: draft.last_name.trim(),
      email: draft.email.trim(),
      phone_number: draft.phone_number.trim(),
      hide_email: draft.hide_email,
      hide_phone_number: draft.hide_phone_number,
    });
    isStored({
      first_name: data.first_name ?? '',
      last_name: data.last_name ?? '',
      email: data.email,
      phone_number: data.phone_number ?? '',
      hide_email: draft.hide_email,
      hide_phone_number: draft.hide_phone_number,
    });
  };

  const savePreferences = async () => {
    const { email_notifications_enabled, show_length_of_stay } = draft;
    await authApi.updateEmailPreferences(email_notifications_enabled, show_length_of_stay);
    isStored({ email_notifications_enabled, show_length_of_stay });
  };

  const save = async () => {
    if (saving) return;
    setFailures([]);
    setMustSaveFirst(false);
    const found = problemsOf(draft, saved);
    if (Object.keys(found).length > 0) {
      showProblems(found);
      return;
    }
    setProblems({});
    setSaving(true);
    // The API has them apart, so one can fail and the other not.
    const parts: [boolean, () => Promise<void>, string][] = [
      [profileChanged, saveProfile, "Your profile and who sees it weren't saved."],
      [preferencesChanged, savePreferences, "Your choices for emails and days at shelter weren't saved."],
    ];
    const failed: string[] = [];
    let emailProblem = '';
    await Promise.all(parts.map(async ([isNeeded, savePart, message]) => {
      if (!isNeeded) return;
      try {
        await savePart();
      } catch (error) {
        console.error('Failed to save settings:', error);
        const reason = whyNot(error);
        failed.push(`${message} ${reason}`);
        if (/email address is already in use/i.test(reason)) emailProblem = reason;
      }
    }));
    if (!isOpen.current) {
      if (failed.length > 0) toast.showError(failed.join(' '));
      return;
    }
    setSaving(false);
    setFailures(failed);
    setJustSaved(failed.length === 0);
    if (emailProblem) showProblems({ email: emailProblem });
  };

  const leaveNewLook = () => {
    // Today's page would open without them.
    if (isChanged || saving) setMustSaveFirst(true);
    else if (!saveNewLookChoice(user.public_id, false)) toast.showError("Your browser didn't let us save this choice on this device");
  };

  const text = (field: 'first_name' | 'last_name' | 'email' | 'phone_number') => ({
    name: field,
    value: draft[field],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => change({ [field]: e.target.value }),
  });
  const choice = (field: 'hide_email' | 'hide_phone_number' | (typeof PREFERENCES)[number]) => ({
    checked: draft[field],
    onChange: (checked: boolean) => change({ [field]: checked }),
  });

  return (
    <>
      <form
        ref={formRef}
        className="nl-settings__form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <h2 className="nl-card__label">Profile</h2>
        <div className="nl-card nl-settings__profile">
          <div className="nl-fields__row">
            <Field id="first-name" label="First name">
              {(control) => <input {...control} {...text('first_name')} type="text" autoComplete="given-name" maxLength={100} />}
            </Field>
            <Field id="last-name" label="Last name">
              {(control) => <input {...control} {...text('last_name')} type="text" autoComplete="family-name" maxLength={100} />}
            </Field>
          </div>
          <Field id="email" label="Email" problem={problems.email}>
            {(control) => <input {...control} {...text('email')} type="email" autoComplete="email" />}
          </Field>
          <Field id="phone" label="Phone" problem={problems.phone_number}>
            {(control) => <input {...control} {...text('phone_number')} type="tel" autoComplete="tel" />}
          </Field>
        </div>

        <h2 className="nl-card__label">Privacy and notices</h2>
        <div className="nl-card nl-settings__switches">
          <Switch label="Hide my email from other volunteers" {...choice('hide_email')} />
          <Switch label="Hide my phone number" {...choice('hide_phone_number')} />
          <Switch label="Email me group notifications" {...choice('email_notifications_enabled')} />
          <Switch label="Show days at shelter on cards" {...choice('show_length_of_stay')} />
        </div>
        <p className="nl-field__hint">
          Admins can always see your email and phone number. Emails about your password always come.
        </p>

        {user.new_look_available && (
          <div className="nl-card nl-settings__switches nl-settings__new-look">
            <Switch
              label={<>Try the new look <span className="nl-badge nl-badge--good">Beta</span></>}
              hint="On this device only. Switch back anytime."
              checked
              autoFocus={justSwitched}
              onChange={leaveNewLook}
            />
          </div>
        )}
        {mustSaveFirst && (
          <Notice tone="okay" role="alert"><p>Save your changes first. Switching back would lose them.</p></Notice>
        )}

        <div className="nl-rows">
          <ThemeRow />
          <button type="button" className="nl-row" aria-haspopup="dialog" onClick={() => setChangingPassword(true)}>
            Change password
            <span className="nl-row__chevron" aria-hidden="true">›</span>
          </button>
        </div>

        {failures.length > 0 && (
          <Notice tone="danger" role="alert">{failures.map((failure) => <p key={failure}>{failure}</p>)}</Notice>
        )}
        <div className="nl-settings__save">
          <span role="status" className="nl-settings__state">{state}</span>
          <button type="submit" className="nl-button nl-button--main" aria-disabled={saving || undefined}>
            {saving ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </form>

      {/* The same as the status above, which only screen readers get on phones. */}
      {actionSlot && state && createPortal(
        <span className="nl-settings__header-state" aria-hidden="true">{state === 'Saved' && <CheckIcon />}{state}</span>,
        actionSlot,
      )}
      {changingPassword && <PasswordSheet user={user} onClose={() => setChangingPassword(false)} />}
    </>
  );
};

export default SettingsForm;
