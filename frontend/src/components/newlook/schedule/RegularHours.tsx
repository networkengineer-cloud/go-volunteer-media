import React, { useCallback, useState } from 'react';
import { groupsApi } from '../../../api/client';
import type { GroupMember } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { formatDisplayName } from '../../../utils/formatName';
import ConfirmFooter from '../ConfirmFooter';
import { ForwardIcon } from '../icons';
import { useLoad } from '../useLoad';
import PersonHours from './PersonHours';
import type { EditState } from './PersonHours';
import './RegularHours.css';

interface RegularHoursProps {
  groupId: number;
  userId: number;
  canManage: boolean;
  today: string;
  version: number;
  onChanged: () => void;
}

const shortName = (member: GroupMember) => formatDisplayName({ first_name: '', last_name: '', ...member });

// Regular hours: your own, and for group admins also those of anyone in the group.
const RegularHours: React.FC<RegularHoursProps> = ({ groupId, userId, canManage, today, version, onChanged }) => {
  const { user } = useAuth();
  // Whose hours. Null is your own.
  const [chosen, setChosen] = useState<GroupMember | null>(null);
  const person = canManage ? chosen : null;
  // Who to change to, once someone agrees to drop what isn't saved.
  const [askingFor, setAskingFor] = useState<GroupMember | null | undefined>();
  const [editState, setEditState] = useState<EditState>('none');
  const onEditState = useCallback((state: EditState) => {
    setEditState(state);
    if (state === 'none') setAskingFor(undefined);
  }, []);

  const fetchMembers = useCallback(
    () => (canManage ? groupsApi.getMembers(groupId).then(({ data }) => data) : Promise.resolve([])),
    [groupId, canManage],
  );
  const { data: members, failed: membersFailed } = useLoad(fetchMembers, 0);
  const others = members?.filter(({ user_id }) => user_id !== userId) ?? [];
  // Two people can share a first name and an initial.
  const optionName = (member: GroupMember) =>
    others.some((other) => other !== member && shortName(other) === shortName(member))
      ? `${[member.first_name, member.last_name].filter(Boolean).join(' ')} (${member.username})`
      : shortName(member);
  const myName = user ? formatDisplayName(user) : 'You';
  const whose = person ? `${person.first_name?.trim() || person.username}'s` : 'Your';

  const answer = (to?: GroupMember | null) => {
    if (to !== undefined) setChosen(to);
    setAskingFor(undefined);
    document.querySelector<HTMLElement>('.nl-regular__whose select')?.focus();
  };

  return (
    <div className={`nl-regular ${canManage ? 'nl-regular--admin' : ''}`}>
      {canManage && (
        <section className="nl-card nl-regular__card nl-regular__whose">
          <label className="nl-field">
            <span className="nl-field__label">Whose hours</span>
            <span className="nl-regular__select">
              <select
                className="nl-field__input"
                value={(askingFor === undefined ? person : askingFor)?.user_id ?? ''}
                disabled={editState === 'saving'}
                onChange={(event) => {
                  const to = others.find(({ user_id }) => String(user_id) === event.target.value) ?? null;
                  if (to?.user_id === person?.user_id) setAskingFor(undefined);
                  else if (editState === 'none') setChosen(to);
                  else setAskingFor(to);
                }}
              >
                <option value="">{myName} (you)</option>
                {others.map((member) => <option key={member.user_id} value={member.user_id}>{optionName(member)}</option>)}
              </select>
              <ForwardIcon />
            </span>
          </label>
          {askingFor !== undefined && (
            <ConfirmFooter
              question={`${whose} changes aren't saved yet.`}
              confirmLabel="Drop them"
              cancelLabel="Keep changing"
              busy={editState === 'saving'}
              onConfirm={() => answer(askingFor)}
              onCancel={() => answer()}
            />
          )}
          {membersFailed ? (
            <span className="nl-field__hint" role="alert">The members couldn't be loaded. Please try again later.</span>
          ) : (
            <span className="nl-field__hint">Group admins can change anyone in the group.</span>
          )}
        </section>
      )}
      {/* Starts over for another person, so nothing of one gets into the other's hours. */}
      <PersonHours
        key={person?.user_id ?? 'me'}
        groupId={groupId}
        memberId={person?.user_id}
        name={person ? shortName(person) : myName}
        whose={whose}
        today={today}
        version={version}
        onChanged={onChanged}
        onEditState={onEditState}
      />
    </div>
  );
};

export default RegularHours;
