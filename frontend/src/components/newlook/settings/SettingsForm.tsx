import React, { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { authApi } from '../../../api/client';
import type { User } from '../../../api/client';
import { ShellHeaderContext } from '../../../contexts/ShellHeaderContext';
import { useAuth } from '../../../hooks/useAuth';
import { useNewLook } from '../../../hooks/useNewLook';
import { useToast } from '../../../hooks/useToast';
import { saveNewLookChoice } from '../../../utils/newLook';
import { isSamePerson } from '../../../utils/sessionToken';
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
  onSwitch?: () => void;
}

const SettingsForm: React.FC<SettingsFormProps> = ({ user, justSwitched, onSwitch }) => {
  const { updateUser } = useAuth();
  const { actionSlot } = useContext(ShellHeaderContext);
  // Off when it was turned off in another tab, which leaves this page as it is.
  const newLook = useNewLook();
  const toast = useToast();
  const isOpen = useIsOpen();
  const formRef = useRef<HTMLFormElement>(null);
  const saveRef = useRef<HTMLDivElement>(null);

  // What the server has, to compare with.
  const [saved, setSaved] = useState(() => draftOf(user));
  const [draft, setDraft] = useState(saved);
  const [problems, setProblems] = useState<Problems>({});
  const [failures, setFailures] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  // How often they tried to switch looks with unsaved changes.
  const [refusals, setRefusals] = useState(0);
  const [changingPassword, setChangingPassword] = useState(false);

  const profileChanged = hasChanged(draft, saved, PROFILE);
  const preferencesChanged = hasChanged(draft, saved, PREFERENCES);
  const isChanged = profileChanged || preferencesChanged;
  const state = saving ? '' : isChanged ? 'Not saved yet' : justSaved ? 'Saved' : '';

  // The notices are beside the Save button, which can be off the screen.
  const hasNotice = failures.length > 0 || refusals > 0;
  useEffect(() => {
    if (hasNotice) saveRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [hasNotice, refusals]);

  const change = (changes: Partial<SettingsDraft>) => {
    // Not by disabling the fields, which would lose the place on the page.
    if (saving) return;
    setDraft({ ...draft, ...changes });
    setProblems(Object.fromEntries(Object.entries(problems).filter(([field]) => !(field in changes))));
    setJustSaved(false);
    // They cover part of the page on phones.
    setFailures([]);
    setRefusals(0);
  };

  const showProblems = (found: Problems) => {
    setProblems(found);
    const first = (['username', 'email', 'phone_number'] as const).find((field) => found[field]);
    formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
  };

  const isStored = (now: Partial<SettingsDraft>) => {
    setSaved((before) => ({ ...before, ...now }));
    setDraft((before) => ({ ...before, ...now }));
    updateUser(user.public_id, now);
  };

  // A request holds all of its part, so what they didn't change here goes as the
  // server has it now. Another tab or device can have changed that.
  const withLatest = async (): Promise<SettingsDraft> => {
    // What is sent next goes to whoever is logged in by then.
    const token = localStorage.getItem('token');
    const { data } = await authApi.getCurrentUser();
    if (data.public_id !== user.public_id || !isSamePerson(token, localStorage.getItem('token'))) {
      throw new Error('Someone else is signed in now');
    }
    const changed = Object.entries(draft).filter(([field, value]) => value !== saved[field as keyof SettingsDraft]);
    return { ...draftOf(data), ...Object.fromEntries(changed) };
  };

  const saveProfile = async ({ username: typed, first_name, last_name, email, phone_number, hide_email, hide_phone_number }: SettingsDraft) => {
    // The server keeps the one there is when it gets none.
    const username = draft.username !== saved.username ? typed.trim().toLowerCase() : undefined;
    const { data } = await authApi.updateCurrentUserProfile({
      ...(username !== undefined && { username }),
      first_name: first_name.trim(),
      last_name: last_name.trim(),
      email: email.trim(),
      phone_number: phone_number.trim(),
      hide_email,
      hide_phone_number,
    });
    isStored({
      username: username ?? typed,
      first_name: data.first_name ?? '',
      last_name: data.last_name ?? '',
      email: data.email,
      phone_number: data.phone_number ?? '',
      hide_email,
      hide_phone_number,
    });
  };

  const savePreferences = async ({ email_notifications_enabled, show_length_of_stay }: SettingsDraft) => {
    await authApi.updateEmailPreferences(email_notifications_enabled, show_length_of_stay);
    isStored({ email_notifications_enabled, show_length_of_stay });
  };

  const save = async () => {
    if (saving) return;
    setFailures([]);
    setRefusals(0);
    const found = problemsOf(draft, saved);
    if (Object.keys(found).length > 0) {
      showProblems(found);
      return;
    }
    setProblems({});
    setSaving(true);
    // The API has them apart, so one can fail and the other not.
    const parts: [boolean, (now: SettingsDraft) => Promise<void>, string][] = [
      [profileChanged, saveProfile, "Your profile and who sees it weren't saved."],
      [preferencesChanged, savePreferences, "Your choices for emails and days at the shelter weren't saved."],
    ];
    const failed: { message: string; reason: string }[] = [];
    const latest = isChanged ? withLatest() : null;
    await Promise.all(parts.map(async ([isNeeded, savePart, message]) => {
      if (!isNeeded || !latest) return;
      try {
        await savePart(await latest);
      } catch (error) {
        console.error('Failed to save settings:', error);
        failed.push({ message, reason: whyNot(error) });
      }
    }));
    if (!isOpen.current) {
      if (failed.length > 0) toast.showError(failed.map(({ message, reason }) => `${message} ${reason}`).join(' '));
      return;
    }
    const taken = failed.find(({ reason }) => /(username|email address) is already in use/i.test(reason));
    setSaving(false);
    setRefusals(0);
    setFailures(failed.filter((failure) => failure !== taken).map(({ message, reason }) => `${message} ${reason}`));
    setJustSaved(failed.length === 0);
    if (taken) showProblems({ [/^username/i.test(taken.reason) ? 'username' : 'email']: taken.reason });
  };

  const switchLook = (on: boolean) => {
    if (!on && (isChanged || saving)) {
      // Today's page would open without them.
      setRefusals(refusals + 1);
      return;
    }
    if (saveNewLookChoice(user.public_id, on)) onSwitch?.();
    else toast.showError("Your browser didn't let us save this choice on this device");
  };

  const text = (field: 'username' | 'first_name' | 'last_name' | 'email' | 'phone_number') => ({
    name: field,
    value: draft[field],
    readOnly: saving,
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
        className={`nl-settings__form ${saving ? 'nl-settings__form--saving' : ''} ${hasNotice ? 'nl-settings__form--notice' : ''}`}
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
          <Field
            id="username"
            label="Username"
            hint={user.is_admin ? 'You log in with it.' : 'You log in with it. An admin can change it.'}
            problem={problems.username}
          >
            {(control) => (
              <input
                {...control}
                {...text('username')}
                {...(!user.is_admin && { readOnly: true, className: `${control.className} nl-settings__fixed` })}
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={50}
              />
            )}
          </Field>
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
          <Switch label="Show days at the shelter" hint="On animal cards and in Numbers" {...choice('show_length_of_stay')} />
        </div>
        <p className="nl-field__hint">
          Admins can always see your email and phone number. Emails about your password always come.
        </p>

        {user.new_look_available && (
          <div className="nl-card nl-settings__switches nl-settings__new-look">
            <Switch
              label={<>Try the new look <span className="nl-badge nl-badge--good">Beta</span></>}
              hint="On this device only. Switch back anytime."
              checked={newLook}
              autoFocus={justSwitched}
              onChange={switchLook}
            />
          </div>
        )}

        <div className="nl-rows">
          <ThemeRow />
          <button type="button" className="nl-row" aria-haspopup="dialog" onClick={() => setChangingPassword(true)}>
            Change password
            <span className="nl-row__chevron" aria-hidden="true">›</span>
          </button>
        </div>

        <div ref={saveRef} className="nl-settings__save">
          {refusals > 0 && (
            <Notice tone="okay" role="alert"><p>Save your changes first. Switching back would lose them.</p></Notice>
          )}
          {failures.length > 0 && (
            <Notice tone="danger" role="alert">{failures.map((failure) => <p key={failure}>{failure}</p>)}</Notice>
          )}
          <span role="status" className={`nl-settings__state ${actionSlot ? 'nl-settings__state--above' : ''}`}>{state}</span>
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
      {changingPassword && <PasswordSheet user={{ ...user, username: saved.username }} onClose={() => setChangingPassword(false)} />}
    </>
  );
};

export default SettingsForm;
