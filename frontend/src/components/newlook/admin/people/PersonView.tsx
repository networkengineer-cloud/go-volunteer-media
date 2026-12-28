import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useNavigationType } from 'react-router-dom';
import { usersApi } from '../../../../api/client';
import type { Group } from '../../../../api/client';
import { useShelterTimeZone } from '../../../../hooks/useShelterTimeZone';
import { formatDisplayName } from '../../../../utils/formatName';
import { todayInZone } from '../../../../utils/shelterTime';
import Avatar from '../../Avatar';
import { ForwardIcon } from '../../icons';
import Notice from '../../Notice';
import { dayWritten } from '../../noteTime';
import { isLocked, permissions } from './people';
import type { Person, Viewer } from './people';
import PersonPills from './PersonPills';
import { DeleteSheet, EditSheet, GroupRoleSheet, GroupsSheet, InviteSheet, ResetPasswordSheet, SiteRoleSheet } from './PersonSheets';
import { useChange } from '../useChange';

interface PersonViewProps {
  person: Person;
  viewer: Viewer;
  managed: Group[];
  isDesktop: boolean;
  onChanged: () => void;
  // The viewer can't see them anymore.
  onGone: () => void;
}

type Sheet = 'edit' | 'password' | 'groups' | 'role' | 'invite' | 'delete' | { group: Group };

const Fact: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="nl-one-account__fact">
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
);

// One person's account and what an admin can do with it: a page on phones, and
// beside the list on desktop.
const PersonView: React.FC<PersonViewProps> = ({ person, viewer, managed, isDesktop, onChanged, onGone }) => {
  const timeZone = useShelterTimeZone();
  const navigationType = useNavigationType();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const change = useChange(onChanged);
  const name = formatDisplayName(person);
  const shortName = person.first_name?.trim() || name;

  const hasOpened = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Not on loading the page or going back to it.
  useLayoutEffect(() => {
    if (navigationType === 'POP') return;
    // On phones it takes the place of the list, which may be scrolled down.
    if (!isDesktop) window.scrollTo(0, 0);
    // On desktop this scrolls the panel up, which may still be down from someone else.
    headingRef.current?.focus({ preventScroll: !isDesktop });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- only on opening

  // Deleting, restoring and unlocking take away the button that had the focus.
  const locked = isLocked(person);
  useEffect(() => {
    if (document.activeElement === document.body && hasOpened.current) headingRef.current?.focus();
    hasOpened.current = true;
  }, [person.isDeleted, locked]);

  const may = permissions(person, viewer, managed);
  const isMe = person.id === viewer.id;
  const { statistics } = person;
  const count = (n: number) => n.toLocaleString('en-US');

  const clock = (time: string) => new Date(time).toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  const moment = (time: string) => `${dayWritten(time, timeZone)}, ${clock(time)}`;
  const unlocks = (time: string) =>
    todayInZone(timeZone, new Date(time)) === todayInZone(timeZone) ? `at ${clock(time)}` : `on ${moment(time)}`;

  const unlock = () =>
    change.run(() => usersApi.unlock(person.id), { done: `${name} can log in again`, failed: 'The account is still locked.' });
  const restore = () =>
    change.run(() => usersApi.restore(person.id), { done: `${name} is back`, failed: "The account wasn't restored." });

  const actions: { label: string; about: string; sheet: Sheet }[] = [
    ...(may.edit ? [{ label: 'Edit details', about: 'Name, username, email and phone', sheet: 'edit' as const }] : []),
    // An account without a password yet has nothing to reset.
    ...(may.edit && person.requires_password_setup
      ? [{ label: 'Resend invitation', about: 'Emails a new link to set a password', sheet: 'invite' as const }]
      : may.signIn
        ? [{ label: 'Reset password', about: `Sets a new password for ${shortName}`, sheet: 'password' as const }]
        : []),
    ...(may.siteRole
      ? [person.is_admin
          ? { label: 'Remove as admin', about: 'They keep their groups', sheet: 'role' as const }
          : { label: 'Make admin', about: 'Admins can open every page here', sheet: 'role' as const }]
      : []),
  ];

  const since = person.created_at &&
    new Date(person.created_at).toLocaleDateString('en-US', { timeZone, month: 'short', year: 'numeric' });

  const Heading = isDesktop ? 'h2' : 'h1';
  const who = (
    <div className="nl-one-account__who">
      <Avatar person={person} className="nl-accounts__avatar nl-one-account__avatar" />
      <div className="nl-one-account__names">
        <Heading ref={headingRef} tabIndex={-1} className="nl-one-account__name">{name}{isMe && ' (you)'}</Heading>
        <span className="nl-card__meta">@{person.username}{since && ` · member since ${since}`}</span>
        <span className="nl-accounts__pills"><PersonPills person={person} /></span>
      </div>
    </div>
  );
  const facts = (
    <dl className="nl-one-account__facts">
      <Fact label="Email">{person.email ? <a href={`mailto:${person.email}`}>{person.email}</a> : 'Not shared'}</Fact>
      <Fact label="Phone">
        {person.phone_number ? <a href={`tel:${person.phone_number}`}>{person.phone_number}</a> : person.loginIsKnown ? 'None' : 'Not shared'}
      </Fact>
      {person.loginIsKnown && <Fact label="Last logged in">{person.last_login ? moment(person.last_login) : 'Never'}</Fact>}
      {!locked && (person.failed_login_attempts ?? 0) > 0 && (
        <Fact label="Wrong passwords just now">{count(person.failed_login_attempts!)}</Fact>
      )}
      {statistics && (
        <Fact label="Notes">
          {count(statistics.comment_count)}
          {statistics.comment_count > 0 &&
            ` on ${count(statistics.animals_interacted_with)} ${statistics.animals_interacted_with === 1 ? 'animal' : 'animals'}`}
        </Fact>
      )}
      {statistics?.last_active && <Fact label="Last note">{dayWritten(statistics.last_active, timeZone)}</Fact>}
    </dl>
  );

  const failed = change.failure && (
    <Notice tone="danger" title={change.failure.title} role="alert"><p>{change.failure.reason}</p></Notice>
  );
  const urgent = may.restore ? (
    <>
      <Notice tone="info"><p>This account is deleted, so {shortName} can't log in.</p></Notice>
      {failed}
      <button type="button" className="nl-button nl-button--main" aria-disabled={change.busy || undefined} onClick={restore}>
        {change.busy ? 'Restoring…' : 'Restore account'}
      </button>
    </>
  ) : locked && may.edit && (
    <>
      <Notice tone="danger">
        <p>Locked after too many wrong passwords. It unlocks by itself {unlocks(person.locked_until!)}, or you can unlock it now.</p>
      </Notice>
      {failed}
      <button type="button" className="nl-button nl-button--main" aria-disabled={change.busy || undefined} onClick={unlock}>
        {change.busy ? 'Unlocking…' : 'Unlock account'}
      </button>
    </>
  );

  const groupRows = (
    <section className="nl-one-account__section">
      <h2 className="nl-card__label">Groups</h2>
      {person.groups.length > 0 ? (
        <ul className="nl-admin__rows">
          {person.groups.map((group) => {
            const content = (
              <>
                <span className="nl-admin__what">
                  <strong>{group.name}</strong>
                  <span className="nl-card__meta">{person.adminOf.includes(group.id) ? 'Group admin' : 'Member'}</span>
                </span>
                <ForwardIcon />
              </>
            );
            return (
              <li key={group.id}>
                {may.groupRole(group.id) ? (
                  <button type="button" className="nl-admin__row" aria-haspopup="dialog" onClick={() => setSheet({ group })}>{content}</button>
                ) : <Link to={`/groups/${group.id}`} className="nl-admin__row">{content}</Link>}
              </li>
            );
          })}
        </ul>
      ) : <p className="nl-one-account__none">{shortName} is in no groups.</p>}
      {may.groups && !isDesktop && (
        <button type="button" className="nl-text-button" aria-haspopup="dialog" onClick={() => setSheet('groups')}>Change groups</button>
      )}
    </section>
  );

  const mySettings = isMe && (
    <ul className="nl-admin__rows">
      <li>
        <Link to="/settings" className="nl-admin__row">
          <span className="nl-admin__what">
            <strong>My settings</strong>
            <span className="nl-card__meta">Your name, contact info and password</span>
          </span>
          <ForwardIcon />
        </Link>
      </li>
    </ul>
  );

  const remove = may.remove && (
    <button type="button" className="nl-button nl-button--danger" aria-haspopup="dialog" onClick={() => setSheet('delete')}>
      Delete {name}
    </button>
  );
  const profile = !person.isDeleted && (
    <Link to={`/users/${person.id}/profile`} className="nl-text-button nl-one-account__profile">View public profile</Link>
  );

  const sheetProps = {
    person, name, shortName, isSiteAdmin: viewer.isSiteAdmin, onChanged, onClose: () => setSheet(null),
  };
  const sheets = sheet && (
    <>
      {sheet === 'edit' && <EditSheet {...sheetProps} maySignIn={may.signIn} />}
      {sheet === 'password' && <ResetPasswordSheet {...sheetProps} />}
      {sheet === 'groups' && <GroupsSheet {...sheetProps} managed={managed} onGone={onGone} />}
      {sheet === 'role' && <SiteRoleSheet {...sheetProps} />}
      {sheet === 'invite' && <InviteSheet {...sheetProps} />}
      {sheet === 'delete' && <DeleteSheet {...sheetProps} onGone={viewer.isSiteAdmin ? () => {} : onGone} />}
      {typeof sheet === 'object' && <GroupRoleSheet {...sheetProps} group={sheet.group} />}
    </>
  );

  // The sheet comes after either layout, so that turning a tablet keeps it open.
  const layout = isDesktop ? (
    <section className="nl-card nl-one-account nl-one-account--beside" aria-label={name}>
      {who}
      {urgent}
      {facts}
      {(actions.length > 0 || may.groups) && (
        <div className="nl-one-account__buttons">
          {actions.slice(0, 1).map(({ label, sheet: opens }) => (
            <button key={String(opens)} type="button" className="nl-button" aria-haspopup="dialog" onClick={() => setSheet(opens)}>{label}</button>
          ))}
          {may.groups && <button type="button" className="nl-button" aria-haspopup="dialog" onClick={() => setSheet('groups')}>Change groups</button>}
          {actions.slice(1).map(({ label, sheet: opens }) => (
            <button key={String(opens)} type="button" className="nl-button" aria-haspopup="dialog" onClick={() => setSheet(opens)}>{label}</button>
          ))}
        </div>
      )}
      {mySettings}
      {groupRows}
      {profile}
      {remove && <div className="nl-one-account__remove">{remove}</div>}
    </section>
  ) : (
    <div className="nl-one-account">
      <section className="nl-card nl-one-account__card">{who}{facts}</section>
      {urgent}
      {groupRows}
      {mySettings}
      {actions.length > 0 && (
        <section className="nl-one-account__section">
          <h2 className="nl-card__label">Actions</h2>
          <ul className="nl-admin__rows">
            {actions.map(({ label, about: detail, sheet: opens }) => (
              <li key={String(opens)}>
                <button type="button" className="nl-admin__row" aria-haspopup="dialog" onClick={() => setSheet(opens)}>
                  <span className="nl-admin__what">
                    <strong>{label}</strong>
                    <span className="nl-card__meta">{detail}</span>
                  </span>
                  <ForwardIcon />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {remove && (
        <section className="nl-one-account__section">
          {remove}
          <span className="nl-card__meta">
            {shortName} can't log in after this. {viewer.isSiteAdmin ? 'An admin' : 'A site admin'} can restore the account later.
          </span>
        </section>
      )}
      {profile}
    </div>
  );
  return <>{layout}{sheets}</>;
};

export default PersonView;
