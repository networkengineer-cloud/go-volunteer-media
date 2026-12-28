import React, { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { groupAdminApi, groupsApi, usersApi } from '../../../../api/client';
import { useAuth } from '../../../../hooks/useAuth';
import { useToast } from '../../../../hooks/useToast';
import { getPasswordStrength } from '../../../../utils/passwordStrength';
import SkeletonLoader from '../../../SkeletonLoader';
import Field from '../../Field';
import { CheckIcon } from '../../icons';
import { logFailure } from '../../logFailure';
import Notice from '../../Notice';
import PasswordInput from '../../PasswordInput';
import { whyNot } from '../../photos/uploads';
import Switch from '../../Switch';
import { useGoBack } from '../../useGoBack';
import { useIsOpen } from '../../useIsOpen';
import { useLoad } from '../../useLoad';
import { emailProblem, passwordProblem, usernameProblem } from '../../accountFields';
import { GroupTicks } from './PersonSheets';
import '../../controls.css';
import '../Admin.css';
import './People.css';

const EMPTY = { username: '', first_name: '', last_name: '', email: '', password: '' };
type FieldName = keyof typeof EMPTY;
type Problems = Partial<Record<'username' | 'email' | 'password' | 'groups', string>>;

// The groups the viewer may put someone in.
async function loadGroups(isSiteAdmin: boolean) {
  const { data } = await groupsApi.getAll();
  const groups = [...(data ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  if (isSiteAdmin) return groups;
  const memberships = await Promise.all(groups.map(({ id }) => groupsApi.getMembership(id)));
  return groups.filter((_, i) => memberships[i].data.is_group_admin);
}

const AddUserPage: React.FC = () => {
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const goBack = useGoBack();
  const toast = useToast();
  const isOpen = useIsOpen();
  const formRef = useRef<HTMLFormElement>(null);

  const [version, setVersion] = useState(0);
  const { data: groups, failed } = useLoad(useCallback(() => loadGroups(isAdmin), [isAdmin]), version);

  const [draft, setDraft] = useState(EMPTY);
  const [chosen, setChosen] = useState<number[]>([]);
  const [byEmail, setByEmail] = useState(true);
  const [asAdmin, setAsAdmin] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [failure, setFailure] = useState<{ title: string; reason: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const change = (field: FieldName, value: string) => {
    setDraft({ ...draft, [field]: value });
    setProblems({ ...problems, [field]: undefined });
    setFailure(null);
  };
  const text = (field: FieldName) => ({
    value: draft[field],
    readOnly: saving,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => change(field, e.target.value),
  });

  const save = async () => {
    if (saving) return;
    setFailure(null);
    const found: Problems = {
      username: usernameProblem(draft.username),
      email: emailProblem(draft.email),
      password: byEmail ? undefined : passwordProblem(draft.password),
      groups: isAdmin || chosen.length > 0 ? undefined : 'Choose at least one group.',
    };
    setProblems(found);
    const first = (['username', 'email', 'password', 'groups'] as const).find((field) => found[field]);
    if (first) {
      formRef.current?.querySelector<HTMLElement>(first === 'groups' ? '#new-groups input' : `#new-${first}`)?.focus();
      return;
    }
    setSaving(true);
    const account = {
      username: draft.username.trim(),
      first_name: draft.first_name.trim() || undefined,
      last_name: draft.last_name.trim() || undefined,
      email: draft.email.trim(),
      password: byEmail ? undefined : draft.password,
      send_setup_email: byEmail,
      group_ids: chosen,
    };
    try {
      const { data } = await (isAdmin ? usersApi.create({ ...account, is_admin: asAdmin }) : groupAdminApi.createUser(account));
      const added = 'user' in data ? data.user : data;
      const name = added.first_name?.trim() || added.username;
      if ('user' in data && data.warning) {
        toast.showWarning(`${name} is added, but the email couldn't be sent. Use Resend invitation on their page.`, 10000);
      } else {
        toast.showSuccess(byEmail ? `${name} is added, and the link is on its way` : `${name} is added`);
      }
      if (isOpen.current) navigate(`/users?person=${added.id}`, { replace: true });
    } catch (error) {
      logFailure('Failed to add someone:', error);
      const isUnknown = axios.isAxiosError(error) && !error.response;
      const title = isUnknown ? 'They may not be added.' : "They weren't added.";
      const reason = isUnknown
        ? 'The connection dropped before we heard back. Look for them in the list before you try again.'
        : whyNot(error);
      if (!isOpen.current) {
        toast.showError(`${title} ${reason}`);
        return;
      }
      setSaving(false);
      setFailure({ title, reason });
    }
  };

  const strength = draft.password && getPasswordStrength(draft.password).label.toLowerCase();

  if (failed) {
    return (
      <div className="nl-page nl-admin-form">
        <div className="nl-card nl-admin-form__message" role="alert">
          <p>Couldn't load the groups. Check your connection.</p>
          <button type="button" className="nl-button" onClick={() => setVersion(version + 1)}>Try again</button>
        </div>
      </div>
    );
  }
  if (!groups) {
    return <div className="nl-page nl-admin-form" aria-busy="true"><SkeletonLoader variant="comment" count={4} /></div>;
  }
  return (
    <div className="nl-page nl-admin-form">
      <h1 className="nl-admin-form__heading">Add user</h1>
      <form
        ref={formRef}
        className="nl-admin-form__form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <section className="nl-card nl-admin-form__section">
          <h2 className="nl-admin-form__title">Who</h2>
          <Field
            id="new-username"
            label="Username"
            required
            hint="Letters, numbers, dots, hyphens and _ only. They log in with it."
            problem={problems.username}
          >
            {(control) => <input {...control} {...text('username')} type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={50} />}
          </Field>
          <div className="nl-fields__row">
            <Field id="new-first-name" label="First name">
              {(control) => <input {...control} {...text('first_name')} type="text" autoComplete="off" maxLength={100} />}
            </Field>
            <Field id="new-last-name" label="Last name">
              {(control) => <input {...control} {...text('last_name')} type="text" autoComplete="off" maxLength={100} />}
            </Field>
          </div>
          <Field id="new-email" label="Email" required problem={problems.email}>
            {(control) => <input {...control} {...text('email')} type="email" autoComplete="off" />}
          </Field>
        </section>

        <section className="nl-card nl-admin-form__section">
          <h2 className="nl-admin-form__title">Password</h2>
          <Switch
            label="Email a link to set a password"
            hint="The link works for 7 days. Turn this off to type a password for them instead."
            checked={byEmail}
            disabled={saving}
            onChange={(on) => {
              setByEmail(on);
              setProblems({ ...problems, password: undefined });
              setFailure(null);
            }}
          />
          {!byEmail && (
            <PasswordInput
              id="new-password"
              label="Password"
              required
              autoComplete="new-password"
              hint={`At least 8 characters.${strength ? ` Strength: ${strength}.` : ''} The app doesn't send it, so tell them yourself.`}
              problem={problems.password}
              value={draft.password}
              readOnly={saving}
              onChange={(value) => change('password', value)}
            />
          )}
        </section>

        <section className="nl-card nl-admin-form__section">
          <h2 className="nl-admin-form__title">
            Groups{!isAdmin && <span className="nl-field__quiet"> (at least one)</span>}
          </h2>
          <div id="new-groups" role="group" aria-label="Groups">
            {groups.length > 0 ? (
              <GroupTicks
                groups={groups}
                chosen={chosen}
                onChange={(next) => {
                  if (saving) return;
                  setChosen(next);
                  setProblems({ ...problems, groups: undefined });
                  setFailure(null);
                }}
              />
            ) : <p className="nl-field__hint">There are no groups yet.</p>}
          </div>
          {problems.groups && <span className="nl-field__problem" role="alert">{problems.groups}</span>}
        </section>

        {isAdmin && (
          <section className="nl-card nl-admin-form__section">
            <h2 className="nl-admin-form__title">Access</h2>
            <label className="nl-tick">
              <input type="checkbox" checked={asAdmin} disabled={saving} onChange={(e) => setAsAdmin(e.target.checked)} />
              <span className="nl-tick-box" aria-hidden="true"><CheckIcon /></span>
              <span>
                Admin
                <span className="nl-field__hint">Admins can open every admin page and every group.</span>
              </span>
            </label>
          </section>
        )}

        {failure && <Notice tone="danger" title={failure.title} role="alert"><p>{failure.reason}</p></Notice>}
        <div className="nl-admin-form__buttons">
          <button type="submit" className="nl-button nl-button--main" aria-disabled={saving || undefined}>
            {saving ? 'Adding…' : 'Add user'}
          </button>
          <button type="button" className="nl-button" disabled={saving} onClick={() => goBack('/users')}>Cancel</button>
        </div>
      </form>
    </div>
  );
};

export default AddUserPage;
