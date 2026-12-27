import React from 'react';
import { DAYS, HOURS, dayOfWeekFromIso, maxHourFor } from '../../../pages/group/scheduleGrid';
import { blockTime } from '../../../pages/group/shiftBlocks';
import { addDays } from '../../../utils/shelterTime';
import { dayLabel, isOn } from './shifts';
import type { PersonShift } from './shifts';

interface WeekViewProps {
  weekStart: string;
  today: string;
  shifts: PersonShift[];
  userId: number;
  onOpen: (date: string, hour: number) => void;
}

const MAX_LINES = 4;

interface Line {
  key: string;
  text: string;
  tone: 'you' | 'cover' | 'plain';
}

// You and open shifts first, so that "+2 more" never hides them. Someone who
// needs cover isn't named: what matters is that the hour is open.
function linesOf(shifts: PersonShift[], userId: number): Line[] {
  const rank = ({ person, status }: PersonShift) => (person.id === userId ? 0 : status === 'needsCover' ? 1 : 2);
  return shifts
    .filter(({ status }) => status !== 'away')
    .sort((a, b) => rank(a) - rank(b))
    .map((shift) => {
      const isMine = shift.person.id === userId;
      const key = String(shift.person.id);
      if (shift.status === 'needsCover') {
        const text = shift.optional ? 'Optional cover' : 'Needs cover';
        return { key, text: isMine ? `${text} (you)` : text, tone: 'cover' as const };
      }
      return isMine ? { key, text: 'You', tone: 'you' as const } : { key, text: shift.person.name, tone: 'plain' as const };
    });
}

// The whole week on desktop, an hour in a cell.
const WeekView: React.FC<WeekViewProps> = ({ weekStart, today, shifts, userId, onOpen }) => {
  const dates = DAYS.map((_, day) => addDays(weekStart, day));
  const at = new Map<string, PersonShift[]>();
  for (const shift of shifts) {
    const key = `${shift.date} ${shift.hour}`;
    at.set(key, [...(at.get(key) ?? []), shift]);
  }

  return (
    <div className="nl-week">
      <p className="nl-legend">
        <span className="nl-legend__swatch nl-week__cell--none" /> No one on
        <span className="nl-legend__swatch nl-week__cell--one" /> One person
        <span className="nl-legend__text">Click an hour to cover it or see who's on.</span>
      </p>
      <div className="nl-week__grid" role="table" aria-label="Who's on this week">
        <div className="nl-week__row" role="row">
          <span role="columnheader"><span className="nl-visually-hidden">Hour</span></span>
          {dates.map((date) => {
            const [weekday, day] = dayLabel(date).split(', ');
            return (
              <span
                key={date}
                role="columnheader"
                className={`nl-week__day ${date === today ? 'nl-week__day--today' : ''}`}
                aria-current={date === today ? 'date' : undefined}
              >
                {weekday} <strong>{day}</strong>
              </span>
            );
          })}
        </div>
        {HOURS.map((hour) => (
          <div key={hour} className="nl-week__row" role="row">
            <span role="rowheader" className="nl-week__hour">{hour % 12 || 12} {hour < 12 ? 'AM' : 'PM'}</span>
            {dates.map((date) => {
              if (hour > maxHourFor(dayOfWeekFromIso(date))) return <span key={date} role="cell" className="nl-week__closed" />;
              const here = at.get(`${date} ${hour}`) ?? [];
              const count = here.filter(isOn).length;
              const tone = count === 0 ? 'nl-week__cell--none' : count === 1 ? 'nl-week__cell--one' : '';
              const lines = linesOf(here, userId);
              const when = `${dayLabel(date)}, ${blockTime([{ date, hour }])}`;
              const content = (
                <>
                  {lines.slice(0, MAX_LINES).map(({ key, text, tone }) => (
                    <span key={key} className={`nl-week__line nl-week__line--${tone}`}>{text}</span>
                  ))}
                  {lines.length > MAX_LINES && <span className="nl-week__line">+{lines.length - MAX_LINES} more</span>}
                </>
              );
              return (
                <span key={date} role="cell" className="nl-week__slot">
                  {here.length > 0 ? (
                    <button
                      type="button"
                      className={`nl-week__cell ${tone}`}
                      aria-label={`${when}: ${lines.map(({ text }) => text).join(', ')}`}
                      onClick={() => onOpen(date, hour)}
                    >
                      {content}
                    </button>
                  ) : (
                    <span className={`nl-week__cell ${tone}`}><span className="nl-visually-hidden">No one on</span></span>
                  )}
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};

export default WeekView;
