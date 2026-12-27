import React from 'react';
import { HOURS, isWeekendDay, maxHourFor } from '../../../pages/group/scheduleGrid';
import { CheckIcon } from '../icons';
import Choices from './Choices';
import PickMessage from './PickMessage';
import type { Pick } from './PickMessage';
import { DAY_NAMES } from './shifts';
import { CADENCES, REPEATS, daySummary, rangeTime, repeatsOf, spokenTime, stretches } from './weekHours';
import type { DayHours } from './weekHours';
import type { ScheduleCadence } from '../../../api/client';

interface DayCardProps {
  day: number;
  hours: DayHours;
  // "Your" or "Lee's"
  whose: string;
  // Says that the hours repeat in different ways.
  note?: React.ReactNode;
  pick: Pick | null;
  onTap: (day: number, hour: number) => void;
  onCancelPick: () => void;
  onRepeats: (day: number, repeats: ScheduleCadence) => void;
  onClear: (day: number) => void;
  onDone: () => void;
}

// The day that is open on a phone.
const DayCard: React.FC<DayCardProps> = ({ day, hours, whose, note, pick, onTap, onCancelPick, onRepeats, onClear, onDone }) => {
  const name = DAY_NAMES[day];
  const repeats = repeatsOf(hours);
  const all = stretches(day, hours);

  return (
    <section className="nl-card nl-regular__day" aria-labelledby="nl-regular-day">
      <div className="nl-regular__head">
        <h2 id="nl-regular-day" className="nl-regular__title" tabIndex={-1}>{name}</h2>
        <span className="nl-regular__summary">
          {all.length === 0 ? 'No hours yet' : all.length === 1 ? daySummary(day, hours) : `${all.length} stretches`}
        </span>
        <button type="button" className="nl-text-button" aria-label={`Done with ${name}`} onClick={onDone}>Done</button>
      </div>
      {note}
      <Choices
        legend="Repeats"
        options={CADENCES.map((cadence) => [cadence, REPEATS[cadence]])}
        value={repeats}
        onChange={(cadence) => onRepeats(day, cadence)}
      />
      <div>
        <div className="nl-regular__label-row">
          <h3 className="nl-card__label">{whose} {name} hours</h3>
          {all.length > 0 && (
            <button type="button" className="nl-text-button nl-text-button--danger" onClick={() => onClear(day)}>Clear {name}</button>
          )}
        </div>
        {all.length > 0 ? (
          <ul className="nl-regular__stretches">
            {all.map((stretch) => (
              <li key={stretch.time}>{stretch.time}{!repeats && ` · ${stretch.repeats}`}</li>
            ))}
          </ul>
        ) : (
          <p className="nl-regular__none">None yet</p>
        )}
      </div>
      <div className="nl-regular__pickable">
        <h3 className="nl-card__label">Hours</h3>
        <PickMessage pick={pick} onCancel={onCancelPick}>
          <p className="nl-regular__hint">
            Tap the first hour you work, then the last. The hours between fill in. Tap an hour you have to take it off.
          </p>
        </PickMessage>
        <div className="nl-regular__list">
          {HOURS.filter((hour) => hour <= maxHourFor(day)).map((hour) => {
            const cadence = hours.hours.get(hour);
            const isStart = pick?.hour === hour;
            const letter = !repeats && cadence !== 'weekly' && cadence;
            return (
              <button
                key={hour}
                type="button"
                className={`nl-regular__hour ${isStart ? 'nl-regular__hour--start' : ''}`}
                data-hour={`${day}-${hour}`}
                aria-pressed={cadence !== undefined}
                aria-label={`${spokenTime(day, hour)}${isStart ? ', start' : ''}${cadence && !repeats ? `, ${REPEATS[cadence].toLowerCase()}` : ''}`}
                onClick={() => onTap(day, hour)}
              >
                {isStart && <span className="nl-regular__start">Start</span>}
                {letter ? (
                  <span className="nl-regular__letter">{letter === 'biweekly_a' ? 'A' : 'B'}</span>
                ) : (
                  cadence && <CheckIcon />
                )}
                <span>{rangeTime(day, hour)}</span>
              </button>
            );
          })}
        </div>
        <p className="nl-regular__hint">
          {isWeekendDay(day) ? 'Weekends end at 4:30 PM' : 'Weekdays end at 6:30 PM'}, so the last hour runs 90 minutes.
        </p>
      </div>
    </section>
  );
};

export default DayCard;
