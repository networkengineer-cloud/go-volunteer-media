import React from 'react';
import { HOURS, dayOfWeekFromIso, maxHourFor, slotDurationMinutes } from '../../../pages/group/scheduleGrid';
import { blockTime, hoursTime } from '../../../pages/group/shiftBlocks';
import { isOn, minutesOf, shiftBlocks, shiftNote, weekLabel } from './shifts';
import type { PersonShift } from './shifts';

interface DayViewProps {
  date: string;
  // Everyone's hours that day.
  shifts: PersonShift[];
  userId: number;
  onOpen: (shifts: PersonShift[]) => void;
}

const BAR = { regular: '', covering: '', needsCover: 'nl-day__bar--cover', away: 'nl-day__bar--away' };

// About how wide a bar's text and its hours are on a phone, in pixels.
const textWidth = (text: string) => text.length * 6 + 12;
const DAY_WIDTH = 250;

const clockHour = (hour: number) => hour % 12 || 12;

// A day on a phone: how many people are on each hour, and a bar for each person.
const DayView: React.FC<DayViewProps> = ({ date, shifts, userId, onOpen }) => {
  const weekday = dayOfWeekFromIso(date);
  const hours = HOURS.filter((hour) => hour <= maxHourFor(weekday));
  const start = hours[0];
  const minutes = hours.reduce((sum, hour) => sum + slotDurationMinutes(weekday, hour), 0);
  const percent = (part: number) => `${(part / minutes) * 100}%`;
  const left = (hour: number) => percent((hour - start) * 60);

  const byPerson = [...new Set(shifts.map(({ person }) => person.id))].map((id) =>
    shifts.filter(({ person }) => person.id === id),
  );
  // You, then by when they start, and those who aren't coming last.
  const rank = (own: PersonShift[]) => (own[0].person.id === userId ? 0 : own.every(({ status }) => status === 'away') ? 2 : 1);
  const people = byPerson.sort((a, b) => rank(a) - rank(b) || a[0].hour - b[0].hour);

  return (
    <div className="nl-day">
      <div className="nl-day__row nl-day__row--count">
        <span className="nl-card__label">People on</span>
        <ol className="nl-day__track nl-day__counts">
          {hours.map((hour) => {
            const count = shifts.filter((shift) => shift.hour === hour && isOn(shift)).length;
            const tone = count === 0 ? 'none' : count === 1 ? 'one' : 'more';
            return (
              <li
                key={hour}
                className={`nl-day__count nl-day__count--${tone}`}
                style={{ left: left(hour), width: percent(slotDurationMinutes(weekday, hour)) }}
              >
                <span className="nl-visually-hidden">{blockTime([{ date, hour }])}: </span>
                <span>{count}</span>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="nl-day__row nl-day__row--axis" aria-hidden="true">
        <span />
        <span className="nl-day__track">
          {hours.filter((hour) => (hour - start) % 2 === 0).map((hour) => (
            <span key={hour} className="nl-day__tick" style={{ left: left(hour) }}>{clockHour(hour)}</span>
          ))}
        </span>
      </div>

      <ul className="nl-day__people">
        {people.map((own) => {
          const isMine = own[0].person.id === userId;
          const name = isMine ? 'You' : own[0].person.name;
          const blocks = shiftBlocks(own);
          const notes = [...new Set([...blocks.map(([first]) => shiftNote(first, isMine)), weekLabel(own)])].filter(Boolean);
          // A short bar has no room for its time, which then stands under the name.
          const fits = blocks.every((block) => textWidth(blockTime(block)) <= (minutesOf(block) / minutes) * DAY_WIDTH);
          return (
            <li key={own[0].person.id}>
              <button
                type="button"
                className="nl-day__row nl-day__person"
                aria-label={[name, hoursTime(own), ...notes].join(', ')}
                onClick={() => onOpen(own)}
              >
                <span className="nl-day__who">
                  <strong className={isMine ? 'nl-day__name nl-day__name--you' : 'nl-day__name'}>{name}</strong>
                  {!fits && blocks.map((block) => <span key={block[0].hour} className="nl-card__meta nl-day__time">{blockTime(block)}</span>)}
                  {notes.map((note) => <span key={note} className="nl-card__meta">{note}</span>)}
                </span>
                <span className="nl-day__track nl-day__bars" style={{ '--nl-hour': percent(60) } as React.CSSProperties}>
                  {blocks.map((block) => (
                    <span
                      key={block[0].hour}
                      className={`nl-day__bar ${BAR[block[0].status]} ${isMine && isOn(block[0]) ? 'nl-day__bar--you' : ''}`}
                      style={{ left: left(block[0].hour), width: percent(minutesOf(block)) }}
                    >
                      {fits && blockTime(block)}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {people.length === 0 ? (
        <p className="nl-schedule__empty">No one is on this day.</p>
      ) : (
        <p className="nl-legend" aria-hidden="true">
          <span className="nl-legend__swatch nl-day__bar--you" /> You
          <span className="nl-legend__swatch nl-day__bar--cover" /> Needs cover
          <span className="nl-legend__swatch nl-day__bar--away" /> Away
        </p>
      )}
    </div>
  );
};

export default DayView;
