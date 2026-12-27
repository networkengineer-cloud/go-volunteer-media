import React from 'react';
import { useIsDesktop } from '../useIsDesktop';
import { DAY_NAMES } from './shifts';
import { rangeTime, startTime } from './weekHours';

// The first hour of a range, until the last one is tapped too.
export interface Pick {
  day: number;
  hour: number;
}

interface PickMessageProps {
  pick: Pick | null;
  onCancel: () => void;
  // Shown while there is no pick.
  children?: React.ReactNode;
}

const LONGEST: Pick = { day: 3, hour: 11 };

// What to do after the first tap. It keeps its room when there is nothing to say:
// the hours below must not move between two taps on the same one. Screen readers
// get the message from the live region in PersonHours.
const PickMessage: React.FC<PickMessageProps> = ({ pick, onCancel, children }) => {
  const isDesktop = useIsDesktop();
  const text = ({ day, hour }: Pick) =>
    isDesktop
      ? `${DAY_NAMES[day]} from ${startTime(hour)}. Now click the last hour, or click ${startTime(hour)} again for just that hour. Esc cancels.`
      : `From ${startTime(hour)}. Now tap the last hour, or tap ${rangeTime(day, hour)} again for just that hour.`;
  return (
    <div className="nl-regular__pick">
      <div className="nl-regular__message nl-regular__message--room" aria-hidden="true">
        <span>{text(LONGEST)}</span>
        <span className="nl-regular__message-cancel">Cancel</span>
      </div>
      {/* Keeps its room too. */}
      <div className={pick ? 'nl-regular__message--room' : ''}>{children}</div>
      {pick && (
        <div className="nl-regular__message">
          <span aria-hidden="true">{text(pick)}</span>
          <button type="button" className="nl-text-button nl-regular__message-cancel" onClick={onCancel}>Cancel</button>
        </div>
      )}
    </div>
  );
};

export default PickMessage;
