import React, { useCallback, useState } from 'react';
import axios from 'axios';
import { groupsApi, scheduleApi } from '../../../api/client';
import type { GroupMember } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { hoursTime } from '../../../pages/group/shiftBlocks';
import BottomSheet from '../BottomSheet';
import { dayLabel } from './shifts';
import type { PersonShift } from './shifts';
import { useLoad } from '../useLoad';

interface ReassignSheetProps {
  groupId: number;
  // One person's hours on one day.
  hours: PersonShift[];
  onClose: () => void;
  onDone: () => void;
}

const fullName = (member: GroupMember) =>
  [member.first_name, member.last_name].filter(Boolean).join(' ') || member.username;

// For group admins: gives someone's hours to another member, for changes that
// are already agreed on.
const ReassignSheet: React.FC<ReassignSheetProps> = ({ groupId, hours, onClose, onDone }) => {
  const toast = useToast();
  const { date, person } = hours[0];
  const fetchMembers = useCallback(() => groupsApi.getMembers(groupId).then(({ data }) => data), [groupId]);
  const { data: members, failed } = useLoad(fetchMembers, 0);
  const [to, setTo] = useState('');
  const [ticked, setTicked] = useState(() => new Set(hours.map(({ hour }) => hour)));
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const chosen = hours.filter(({ hour }) => ticked.has(hour));

  const save = async () => {
    setBusy(true);
    try {
      const { data } = await scheduleApi.reassignShiftsBatch(groupId, {
        fromUserId: person.id, toUserId: Number(to), date, hours: chosen.map(({ hour }) => hour), notify,
      });
      const name = members?.find((member) => String(member.user_id) === to);
      const saved = `${name ? fullName(name) : 'They'} now ${name ? 'has' : 'have'} ${dayLabel(date)}, ${hoursTime(data.created)}`;
      const problem =
        data.skipped.length > 0 &&
        `${hoursTime(data.skipped.map(({ hour }) => ({ date, hour })))} wasn't saved: ${data.skipped[0].reason}`;
      if (!problem) toast.showSuccess(saved);
      else if (data.created.length > 0) toast.showWarning(`${saved}. ${problem}`);
      else toast.showError(problem);
    } catch (error) {
      console.error('Failed to reassign the shift:', error);
      toast.showError((axios.isAxiosError(error) && error.response?.data?.error) || "Couldn't save this. Please try again.");
    }
    onDone();
  };

  return (
    <BottomSheet
      isOpen
      onClose={() => !busy && onClose()}
      title="Give this shift to someone else"
      subtitle={`${person.name} · ${dayLabel(date)}, ${hoursTime(hours)}`}
      footer={
        <div className="nl-confirm__stack">
          <button
            type="button"
            className="nl-button nl-button--main"
            disabled={busy || !to || chosen.length === 0}
            onClick={save}
          >
            Reassign {chosen.length > 0 && hoursTime(chosen)}
          </button>
          <button type="button" className="nl-button nl-button--plain" disabled={busy} onClick={onClose}>Not now</button>
        </div>
      }
    >
      <div className="nl-fields">
        <label className="nl-field">
          <span className="nl-field__label">Who takes it</span>
          <select className="nl-field__input" value={to} disabled={busy} onChange={(e) => setTo(e.target.value)}>
            <option value="">{members || failed ? 'Choose a person' : 'Loading…'}</option>
            {members
              ?.filter((member) => member.user_id !== person.id)
              .map((member) => <option key={member.user_id} value={member.user_id}>{fullName(member)}</option>)}
          </select>
          {failed && <span className="nl-field__hint" role="alert">The members couldn't be loaded. Please try again later.</span>}
        </label>
        {hours.length > 1 && (
          <fieldset className="nl-field" disabled={busy}>
            <legend className="nl-field__label">Hours</legend>
            <div className="nl-chips">
              {hours.map((hour) => (
                <label key={hour.hour} className="nl-chip">
                  <input
                    type="checkbox"
                    checked={ticked.has(hour.hour)}
                    onChange={() =>
                      setTicked((shown) => {
                        const next = new Set(shown);
                        if (!next.delete(hour.hour)) next.add(hour.hour);
                        return next;
                      })
                    }
                  />
                  {hoursTime([hour])}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset className="nl-field" disabled={busy}>
          <legend className="nl-field__label">Tell both of them</legend>
          <div className="nl-chips">
            <label className="nl-chip">
              <input type="radio" name="reassign-notify" checked={notify} onChange={() => setNotify(true)} />
              Send a message
            </label>
            <label className="nl-chip">
              <input type="radio" name="reassign-notify" checked={!notify} onChange={() => setNotify(false)} />
              Don't send one
            </label>
          </div>
        </fieldset>
      </div>
    </BottomSheet>
  );
};

export default ReassignSheet;
