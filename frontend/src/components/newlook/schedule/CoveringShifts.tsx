import React, { useCallback } from 'react';
import { Link } from 'react-router-dom';
import { scheduleApi } from '../../../api/client';
import { hoursTime } from '../../../pages/group/shiftBlocks';
import { scheduleTabPath } from '../../../utils/groupView';
import { ForwardIcon } from '../icons';
import { dayLabel, hoursLong, myShifts, shiftNote } from './shifts';
import type { PersonShift } from './shifts';
import { useIsOver } from './useIsOver';
import { useLoad } from '../useLoad';

const MIN_WEEKS = 4;
const MAX_WEEKS = 53; // the API's
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// A day's hours for one person are one shift here, also with a gap in them.
function byDay(hours: PersonShift[]): PersonShift[][] {
  const days = new Map<string, PersonShift[]>();
  for (const hour of hours) {
    const key = `${hour.date} ${hour.other?.id}`;
    days.set(key, [...(days.get(key) ?? []), hour]);
  }
  return [...days.values()];
}

interface CoveringShiftsProps {
  groupId: number;
  userId: number;
  today: string;
  // The list goes at least this far.
  through: string;
  version: number;
}

// The shifts the viewer covers for others, each a link to all their shifts.
const CoveringShifts: React.FC<CoveringShiftsProps> = ({ groupId, userId, today, through, version }) => {
  const isOver = useIsOver();
  const weeks = Math.min(MAX_WEEKS, Math.max(MIN_WEEKS, Math.floor((Date.parse(through) - Date.parse(today)) / WEEK_MS) + 1));
  const fetchShifts = useCallback(
    (signal: AbortSignal) =>
      scheduleApi.getMyUpcoming(groupId, { weeks, signal }).then(({ data }) => myShifts(data.shifts, { id: userId, name: 'You' })),
    [groupId, userId, weeks],
  );
  const { data } = useLoad(fetchShifts, version);
  const shifts = byDay((data ?? []).filter((hour) => hour.status === 'covering' && !isOver(hour)));
  if (shifts.length === 0) return null;

  return (
    <section className="nl-open__section">
      <h2 className="nl-card__label">Shifts you're covering</h2>
      <ul className="nl-shifts">
        {shifts.map((hours) => (
          <li key={`${hours[0].date} ${hours[0].hour}`}>
            <Link to={scheduleTabPath(groupId, 'mine')} className="nl-shift nl-shift--link">
              <span className="nl-shift__what">
                <strong className="nl-shift__when">{dayLabel(hours[0].date)} · {hoursTime(hours)}</strong>
                <span className="nl-card__meta">{shiftNote(hours, true)} · {hoursLong(hours)}</span>
              </span>
              <ForwardIcon />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default CoveringShifts;
