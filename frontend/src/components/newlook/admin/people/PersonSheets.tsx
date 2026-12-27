import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { groupAdminApi, userProfileApi, usersApi } from '../../../../api/client';
import type { Group } from '../../../../api/client';
import { getPasswordStrength } from '../../../../utils/passwordStrength';
import Field from '../../Field';
import { CheckIcon } from '../../icons';
import Notice from '../../Notice';
import PasswordInput from '../../PasswordInput';
import AccountSheet from './AccountSheet';
import { emailProblem, passwordProblem, usernameProblem } from '../../accountFields';
import { groupNames } from './filters';
import { toggleGroup, withTicks } from './people';
import type { Person } from './people';
import { useChange } from './useChange';

export interface PersonSheetProps {
  person: Person;
  // "Lee W.", and "Lee" for in a sentence.
  name: string;
  shortName: string;
  isSiteAdmin: boolean;
  onChanged: () => void;
  onClose: () => void;
}

const DETAILS = ['username', 'first_name', 'last_name', 'email', 'phone_number'] as const;
type Details = Record<(typeof DETAILS)[number], string>;

const detailsOf = (from: Partial<Details>): Details =>
  Object.fromEntries(DETAILS.map((field) => [field, from[field] ?? ''])) as Details;

export const EditSheet: React.FC<PersonSheetProps & { maySignIn: boolean }> = ({
  person, name, shortName, isSiteAdmin, maySignIn, onChanged, onClose,
}) => {
  const change = useChange(onChanged);
  const [before] = useState(() => detailsOf(person));
  const [draft, setDraft] = useState(before);
  const [problems, setProblems] = useState<Partial<Details>>({});
  const fieldsRef = useRef<HTMLDivElement>(null);

  const isFixed = (field: keyof Details) => !maySignIn && (field === 'username' || field === 'email');
  const text = (field: keyof Details) => ({
    value: draft[field],
    readOnly: change.busy || isFixed(field),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setDraft({ ...draft, [field]: e.target.value });
      setProblems({ ...problems, [field]: undefined });
      change.clear();
    },
  });

  const save = async () => {
    const changed = DETAILS.filter((field) => draft[field].trim() !== before[field]);
    if (changed.length === 0) return onClose();
    // One that an older account has doesn't keep you from changing the rest.
    const found = {
      username: changed.includes('username') ? usernameProblem(draft.username) : undefined,
      email: changed.includes('email') ? emailProblem(draft.email) : undefined,
    };
    setProblems(found);
    const first = found.username ? 'username' : found.email ? 'email' : null;
    if (first) return fieldsRef.current?.querySelector<HTMLElement>(`#person-${first}`)?.focus();

    const saved = await change.run(async () => {
      // The server replaces them all, so what wasn't changed here goes as it is
      // there now: the person can have changed that themselves.
      const { data: now } = await userProfileApi.getProfile(person.id);
      const { username, ...details } = detailsOf({ ...now, ...Object.fromEntries(changed.map((field) => [field, draft[field].trim()])) });
      await (isSiteAdmin ? usersApi.update : groupAdminApi.updateUser)(person.id, {
        ...details,
        // The server keeps the one there is, but would refuse an old one that breaks today's rules.
        ...(changed.includes('username') && { username }),
      });
    }, { done: `${name}'s details are saved`, failed: "The details weren't saved." });
    if (saved) onClose();
  };

  return (
    <AccountSheet title="Edit details" subtitle={name} save={['Save', 'Saving…']} change={change} onSave={save} onClose={onClose}>
      <div ref={fieldsRef} className="nl-fields nl-accounts__edit">
        {!maySignIn && (
          <Notice tone="info">
            <p>{shortName} is also in a group you don't manage, so only a site admin can change the username and email.</p>
          </Notice>
        )}
        <div className="nl-fields__row">
          <Field id="person-first_name" label="First name">
            {(control) => <input {...control} {...text('first_name')} type="text" autoComplete="off" maxLength={100} />}
          </Field>
          <Field id="person-last_name" label="Last name">
            {(control) => <input {...control} {...text('last_name')} type="text" autoComplete="off" maxLength={100} />}
          </Field>
        </div>
        <Field id="person-username" label="Username" required hint="They log in with it." problem={problems.username}>
          {(control) => <input {...control} {...text('username')} type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={50} />}
        </Field>
        <Field id="person-email" label="Email" required problem={problems.email}>
          {(control) => <input {...control} {...text('email')} type="email" autoComplete="off" />}
        </Field>
        <Field id="person-phone_number" label="Phone">
          {(control) => <input {...control} {...text('phone_number')} type="tel" autoComplete="off" maxLength={20} />}
        </Field>
      </div>
    </AccountSheet>
  );
};

export const ResetPasswordSheet: React.FC<PersonSheetProps> = ({ person, name, shortName, onChanged, onClose }) => {
  const change = useChange(onChanged);
  const [password, setPassword] = useState('');
  const [problem, setProblem] = useState<string>();
  const fieldRef = useRef<HTMLDivElement>(null);

  const save = async () => {
    const found = passwordProblem(password);
    setProblem(found);
    if (found) return fieldRef.current?.querySelector('input')?.focus();
    const saved = await change.run(
      () => usersApi.resetPassword(person.id, password),
      { done: `${name} has a new password`, failed: "The password wasn't changed." },
    );
    if (saved) onClose();
  };

  const strength = password && getPasswordStrength(password).label.toLowerCase();
  return (
    <AccountSheet title="Reset password" subtitle={name} save={['Set password', 'Saving…']} change={change} onSave={save} onClose={onClose}>
      <p className="nl-field__hint">
        {shortName} is logged out everywhere and needs this password from then on. The app doesn't send it, so tell them yourself.
      </p>
      <div ref={fieldRef}>
        <PasswordInput
          id="person-password"
          label="New password"
          autoComplete="new-password"
          hint={`At least 8 characters.${strength ? ` Strength: ${strength}.` : ''}`}
          problem={problem}
          value={password}
          readOnly={change.busy}
          onChange={(value) => {
            setPassword(value);
            setProblem(undefined);
            change.clear();
          }}
        />
      </div>
    </AccountSheet>
  );
};

interface GroupTicksProps {
  groups: Group[];
  chosen: number[];
  onChange: (chosen: number[]) => void;
}

export const GroupTicks: React.FC<GroupTicksProps> = ({ groups, chosen, onChange }) => (
  <div>
    {groups.map((group) => (
      <label key={group.id} className="nl-tick">
        <input type="checkbox" checked={chosen.includes(group.id)} onChange={() => onChange(toggleGroup(chosen, group.id, groups))} />
        <span className="nl-tick-box" aria-hidden="true"><CheckIcon /></span>
        {group.name}
      </label>
    ))}
  </div>
);

// Which groups someone is in. A group admin only sees the ones they manage.
export const GroupsSheet: React.FC<PersonSheetProps & { managed: Group[]; onGone: () => void }> = ({
  person, name, shortName, isSiteAdmin, managed, onChanged, onGone, onClose,
}) => {
  const change = useChange(onChanged);
  // The list can load again while this is open, so what was ticked or unticked
  // here is kept apart and put on top of the groups they are in now.
  const [ticks, setTicks] = useState<Record<number, boolean>>({});
  // What is already done of a save that failed halfway.
  const [done, setDone] = useState<Record<number, boolean>>({});
  const ids = managed.map(({ id }) => id);
  const now = ids.filter((id) => done[id] ?? person.groups.some((group) => group.id === id));
  const chosen = withTicks(now, ticks, managed);
  const added = chosen.filter((id) => !now.includes(id));
  const removed = now.filter((id) => !chosen.includes(id));

  const save = async () => {
    if (added.length + removed.length === 0) return onClose();
    // Kept as they were on saving: done halfway, the Mod Squad could come back without Dogs.
    setTicks({ ...ticks, ...Object.fromEntries([...added, ...removed].map((id) => [id, added.includes(id)])) });
    const add = (id: number) => (isSiteAdmin ? usersApi.assignGroup(person.id, id) : groupAdminApi.addMemberToGroup(id, person.id));
    const remove = (id: number) => (isSiteAdmin ? usersApi.removeGroup(person.id, id) : groupAdminApi.removeMemberFromGroup(id, person.id));
    const saved = await change.run(async () => {
      // First the new ones: a group admin may only add who is already in a group of theirs.
      for (const id of added) {
        await add(id);
        setDone((before) => ({ ...before, [id]: true }));
      }
      for (const id of removed) {
        await remove(id);
        setDone((before) => ({ ...before, [id]: false }));
      }
    }, { done: `${name}'s groups are saved`, failed: 'Not all of this was saved.' });
    if (!saved) return;
    onClose();
    // A group admin doesn't see someone who is in none of their groups.
    if (!isSiteAdmin && chosen.length === 0 && person.groups.every(({ id }) => ids.includes(id))) onGone();
  };

  return (
    <AccountSheet title="Change groups" subtitle={name} save={['Save groups', 'Saving…']} change={change} onSave={save} onClose={onClose}>
      <GroupTicks
        groups={managed}
        chosen={chosen}
        onChange={(next) => {
          if (change.busy) return;
          const changed = ids.filter((id) => chosen.includes(id) !== next.includes(id));
          setTicks({ ...ticks, ...Object.fromEntries(changed.map((id) => [id, next.includes(id)])) });
          change.clear();
        }}
      />
      {removed.length > 0 && (
        <Notice tone="okay">
          <p>
            {shortName} leaves {groupNames(removed, managed)}. Any hours on the schedule there are deleted, and so are requests for cover.
          </p>
        </Notice>
      )}
      {!isSiteAdmin && <p className="nl-field__hint">These are the groups you are an admin of.</p>}
    </AccountSheet>
  );
};

export const GroupRoleSheet: React.FC<PersonSheetProps & { group: Group }> = ({ person, name, shortName, group, onChanged, onClose }) => {
  const change = useChange(onChanged);
  // As it was on opening, so that a second try doesn't do the opposite.
  const [isAdmin] = useState(() => person.adminOf.includes(group.id));

  const save = async () => {
    const saved = await change.run(
      () => (isAdmin ? groupAdminApi.demoteFromGroupAdmin : groupAdminApi.promoteToGroupAdmin)(group.id, person.id),
      isAdmin
        ? { done: `${name} is no longer an admin of ${group.name}`, failed: `${name} is still an admin there.` }
        : { done: `${name} is now an admin of ${group.name}`, failed: `${name} isn't an admin there yet.` },
    );
    if (saved) onClose();
  };

  return (
    <AccountSheet
      title={group.name}
      subtitle={`${name} · ${isAdmin ? 'Group admin' : 'Member'}`}
      save={[isAdmin ? 'Remove as group admin' : 'Make group admin', 'Saving…']}
      change={change}
      onSave={save}
      onClose={onClose}
    >
      <p className="nl-sheet-text">
        {isAdmin
          ? `${shortName} stays in the group, but can't manage it anymore.`
          : `Group admins can change this group's animals, scripts, schedule and members.`}
      </p>
      <Link to={`/groups/${group.id}`} className="nl-text-button">Open {group.name}</Link>
    </AccountSheet>
  );
};

export const SiteRoleSheet: React.FC<PersonSheetProps> = ({ person, name, shortName, onChanged, onClose }) => {
  const change = useChange(onChanged);
  const [isAdmin] = useState(person.is_admin);

  const save = async () => {
    const saved = await change.run(
      () => (isAdmin ? usersApi.demote : usersApi.promote)(person.id),
      isAdmin
        ? { done: `${name} is no longer an admin`, failed: `${name} is still an admin.` }
        : { done: `${name} is now an admin`, failed: `${name} isn't an admin yet.` },
    );
    if (saved) onClose();
  };

  return (
    <AccountSheet
      title={isAdmin ? `Remove ${name} as admin?` : `Make ${name} an admin?`}
      save={[isAdmin ? 'Remove as admin' : 'Make admin', 'Saving…']}
      danger={isAdmin}
      change={change}
      onSave={save}
      onClose={onClose}
    >
      <p className="nl-sheet-text">
        {isAdmin
          ? `${shortName} keeps their groups, but can't open the admin pages anymore.`
          : `${shortName} can then open every admin page and every group, and change anyone's account.`}
      </p>
    </AccountSheet>
  );
};

export const InviteSheet: React.FC<PersonSheetProps> = ({ person, name, shortName, onChanged, onClose }) => {
  const change = useChange(onChanged);
  const save = async () => {
    const sent = await change.run(
      () => usersApi.resendInvitation(person.id),
      { done: `${name} has a new invitation`, failed: "The invitation wasn't sent." },
    );
    if (sent) onClose();
  };
  return (
    <AccountSheet title="Resend invitation" subtitle={name} save={['Send invitation', 'Sending…']} change={change} onSave={save} onClose={onClose}>
      <p className="nl-sheet-text">
        We email {person.email || shortName} a new link to set a password. It works for 7 days, and the old link stops working.
      </p>
    </AccountSheet>
  );
};

export const DeleteSheet: React.FC<PersonSheetProps & { onGone: () => void }> = ({
  person, name, shortName, isSiteAdmin, onChanged, onGone, onClose,
}) => {
  const change = useChange(onChanged);
  const save = async () => {
    const deleted = await change.run(
      () => (isSiteAdmin ? usersApi.delete : groupAdminApi.deleteUser)(person.id),
      { done: `${name} is deleted`, failed: `${name} wasn't deleted.` },
    );
    if (!deleted) return;
    onClose();
    onGone();
  };
  return (
    <AccountSheet title={`Delete ${name}?`} save={['Delete', 'Deleting…']} danger change={change} onSave={save} onClose={onClose}>
      <p className="nl-sheet-text">
        {shortName} can't log in after this. Their notes stay. {isSiteAdmin ? 'You' : 'A site admin'} can restore the account later.
      </p>
    </AccountSheet>
  );
};
