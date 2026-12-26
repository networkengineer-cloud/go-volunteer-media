import React from 'react';
import { hoursTime } from '../../../pages/group/shiftBlocks';
import BottomSheet from '../BottomSheet';
import type { HourAction } from './HourSheet';
import { hoursLong, shiftNote, weekLabel } from './shifts';
import type { PersonShift } from './shifts';
import { useIsOver } from './useIsOver';

export type ShiftAction = HourAction | 'reassign';

interface PeopleSheetProps {
  title: string;
  subtitle?: string;
  // Blocks of back-to-back hours.
  shifts: PersonShift[][];
  userId: number;
  canManage: boolean;
  onAction: (action: ShiftAction, hours: PersonShift[]) => void;
  onClose: () => void;
}

// What the viewer can do with the hours of a block that aren't over.
function actionsFor(hours: PersonShift[], isMine: boolean, canManage: boolean): [ShiftAction, string][] {
  switch (hours[0]?.status) {
    case 'regular':
      return [
        ...(isMine ? [['ask', 'Ask for cover'] as [ShiftAction, string]] : []),
        ...(canManage ? [['reassign', 'Reassign'] as [ShiftAction, string]] : []),
      ];
    case 'needsCover': {
      if (isMine) return [['cancelAsk', 'Cancel ask']];
      const free = hours.filter((hour) => !hour.viewerIsBusy).length;
      return free > 0 ? [['cover', free < hours.length ? `Cover ${free}` : 'Cover']] : [];
    }
    case 'covering':
      return isMine || canManage ? [['giveBack', 'Give back']] : [];
    default:
      return [];
  }
}

// Who is on at an hour, or what one person does that day, with what the viewer
// can do about it.
const PeopleSheet: React.FC<PeopleSheetProps> = ({ title, subtitle, shifts, userId, canManage, onAction, onClose }) => {
  const isOver = useIsOver();
  return (
    <BottomSheet isOpen onClose={onClose} title={title} subtitle={subtitle}>
      <ul className="nl-people">
        {shifts.map((block) => {
          const [first] = block;
          const isMine = first.person.id === userId;
          const name = isMine ? 'You' : first.person.name;
          const left = block.filter((hour) => !isOver(hour));
          const actions = actionsFor(left, isMine, canManage);
          const time = hoursTime(block);
          const busyHours = isMine || first.status !== 'needsCover' ? [] : left.filter((hour) => hour.viewerIsBusy);
          const note = [shiftNote(block, isMine), hoursLong(block), weekLabel(block)].filter(Boolean).join(' · ');
          return (
            <li key={`${first.person.id} ${first.hour}`} className="nl-people__shift">
              <div className="nl-people__what">
                <strong className={`nl-people__name ${isMine ? 'nl-people__name--you' : ''}`}>{name}</strong>
                <span>{time}</span>
                <span className="nl-card__meta">{note}</span>
                {busyHours.length > 0 && (
                  <span className="nl-card__meta">You're already on {hoursTime(busyHours)}</span>
                )}
              </div>
              {actions.length > 0 && (
                <div className="nl-people__actions">
                  {actions.map(([action, label]) => (
                    <button
                      key={action}
                      type="button"
                      className={`nl-button ${action === 'cover' ? 'nl-button--main' : ''}`}
                      aria-label={`${label}: ${name}, ${time}`}
                      onClick={() => onAction(action, left)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </BottomSheet>
  );
};

export default PeopleSheet;
