import React from 'react';
import { hoursTime } from '../../../pages/group/shiftBlocks';
import BottomSheet from '../BottomSheet';
import type { HourAction } from './HourSheet';
import { hoursLong, shiftNote, weekLabel } from './shifts';
import type { PersonShift } from './shifts';

export type ShiftAction = HourAction | 'reassign';

interface PeopleSheetProps {
  title: string;
  subtitle?: string;
  // Blocks of back-to-back hours.
  shifts: PersonShift[][];
  userId: number;
  canManage: boolean;
  // Nothing can change on a day that is over.
  isPast: boolean;
  onAction: (action: ShiftAction, hours: PersonShift[]) => void;
  onClose: () => void;
}

function actionFor(block: PersonShift[], isMine: boolean, canManage: boolean): [ShiftAction, string] | undefined {
  switch (block[0].status) {
    case 'regular':
      if (isMine) return ['ask', 'Ask for cover'];
      return canManage ? ['reassign', 'Reassign'] : undefined;
    case 'needsCover': {
      if (isMine) return ['cancelAsk', 'Cancel ask'];
      const free = block.filter((hour) => !hour.viewerIsBusy).length;
      return free > 0 ? ['cover', free < block.length ? `Cover ${free}` : 'Cover'] : undefined;
    }
    case 'covering':
      return isMine || canManage ? ['giveBack', 'Give back'] : undefined;
    default:
      return undefined;
  }
}

// Who is on at an hour, or what one person does that day, with what the viewer
// can do about it.
const PeopleSheet: React.FC<PeopleSheetProps> = ({ title, subtitle, shifts, userId, canManage, isPast, onAction, onClose }) => (
  <BottomSheet isOpen onClose={onClose} title={title} subtitle={subtitle}>
    <ul className="nl-people">
      {shifts.map((block) => {
        const [first] = block;
        const isMine = first.person.id === userId;
        const name = isMine ? 'You' : first.person.name;
        const action = isPast ? undefined : actionFor(block, isMine, canManage);
        const time = hoursTime(block);
        const busyHours = isMine || first.status !== 'needsCover' ? [] : block.filter((hour) => hour.viewerIsBusy);
        const note = [shiftNote(first, isMine), hoursLong(block), weekLabel(block)].filter(Boolean).join(' · ');
        return (
          <li key={`${first.person.id} ${first.hour}`} className="nl-people__shift">
            <div className="nl-people__what">
              <strong className={`nl-people__name ${isMine ? 'nl-people__name--you' : ''}`}>{name}</strong>
              <span>{time}</span>
              <span className="nl-card__meta">{note}</span>
              {!isPast && busyHours.length > 0 && (
                <span className="nl-card__meta">You're already on {hoursTime(busyHours)}</span>
              )}
            </div>
            {action && (
              <button
                type="button"
                className={`nl-button ${action[0] === 'cover' ? 'nl-button--main' : ''}`}
                aria-label={`${action[1]}: ${name}, ${time}`}
                onClick={() => onAction(action[0], block)}
              >
                {action[1]}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  </BottomSheet>
);

export default PeopleSheet;
