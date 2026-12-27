import React, { useRef, useState } from 'react';
import type { ScheduleCadence } from '../../../api/client';
import { DAYS, HOURS, maxHourFor } from '../../../pages/group/scheduleGrid';
import { CheckIcon, ForwardIcon } from '../icons';
import type { Pick } from './PickMessage';
import { DAY_NAMES } from './shifts';
import { CADENCES, REPEATS, repeatsOf, spokenTime, startTime } from './weekHours';
import type { DayHours } from './weekHours';

interface HoursGridProps {
  week: DayHours[];
  // "Your" or "Lee's"
  whose: string;
  pick: Pick | null;
  onTap: (day: number, hour: number) => void;
  onRepeats: (day: number, repeats: ScheduleCadence) => void;
}

const MOVES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
};

const isOpen = (day: number, hour: number) =>
  day >= 0 && day < DAYS.length && hour >= HOURS[0] && hour <= maxHourFor(day);

// The whole week, on desktop. Tab goes to one hour, and arrow keys to the others.
const HoursGrid: React.FC<HoursGridProps> = ({ week, whose, pick, onTap, onRepeats }) => {
  const grid = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState<Pick>({ day: 0, hour: HOURS[0] });

  const move = (event: React.KeyboardEvent, day: number, hour: number) => {
    const by = MOVES[event.key];
    if (!by || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    const [toDay, toHour] = [day + by[0], hour + by[1]];
    if (isOpen(toDay, toHour)) grid.current?.querySelector<HTMLElement>(`[data-hour="${toDay}-${toHour}"]`)?.focus();
  };

  return (
    <div ref={grid} className="nl-regular__grid" role="grid" aria-label={`${whose} regular hours`}>
      <div className="nl-regular__grid-row" role="row">
        <span role="columnheader"><span className="nl-visually-hidden">Hour</span></span>
        {DAYS.map((name, day) => {
          const repeats = repeatsOf(week[day]);
          return (
            <div key={name} className="nl-regular__grid-day" role="columnheader">
              <strong>{name}</strong>
              {week[day].hours.size > 0 ? (
                <span className="nl-regular__select">
                  <select
                    className="nl-field__input"
                    aria-label={`${DAY_NAMES[day]} repeats`}
                    value={repeats ?? ''}
                    onChange={(event) => onRepeats(day, event.target.value as ScheduleCadence)}
                  >
                    {!repeats && <option value="" disabled>Mixed</option>}
                    {CADENCES.map((cadence) => <option key={cadence} value={cadence}>{REPEATS[cadence]}</option>)}
                  </select>
                  <ForwardIcon />
                </span>
              ) : (
                <span className="nl-card__meta">No hours</span>
              )}
            </div>
          );
        })}
      </div>
      {HOURS.map((hour) => (
        <div key={hour} className="nl-regular__grid-row" role="row">
          <span className="nl-regular__grid-hour" role="rowheader">
            {startTime(hour)}
            {hour === maxHourFor(1) && <small> (to 6:30)</small>}
          </span>
          {DAYS.map((name, day) => {
            if (!isOpen(day, hour)) return <span key={name} className="nl-regular__closed" role="gridcell" aria-label="Closed" />;
            const cadence = week[day].hours.get(hour);
            const isStart = pick?.day === day && pick.hour === hour;
            return (
              <span key={name} role="gridcell">
                <button
                  type="button"
                  className={`nl-regular__hour ${isStart ? 'nl-regular__hour--start' : ''}`}
                  data-hour={`${day}-${hour}`}
                  tabIndex={current.day === day && current.hour === hour ? 0 : -1}
                  aria-pressed={cadence !== undefined}
                  aria-label={`${DAY_NAMES[day]} ${spokenTime(day, hour)}${isStart ? ', start' : ''}${cadence ? `, ${REPEATS[cadence].toLowerCase()}` : ''}`}
                  onClick={() => onTap(day, hour)}
                  onFocus={() => setCurrent({ day, hour })}
                  onKeyDown={(event) => move(event, day, hour)}
                >
                  {isStart ? (
                    <span className="nl-regular__start">Start</span>
                  ) : cadence === 'weekly' ? (
                    <CheckIcon />
                  ) : (
                    cadence && (cadence === 'biweekly_a' ? 'A' : 'B')
                  )}
                </button>
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
};

export default HoursGrid;
