import type { PendingScheduleChange, ScheduleCadence, ScheduleSlot } from '../../../api/client';
import { maxHourFor } from '../../../pages/group/scheduleGrid';
import { blockTime, toBlocks } from '../../../pages/group/shiftBlocks';
import { DAY_NAMES, dateOn, regularHours } from './shifts';

// Someone's regular hours on one weekday, while they are being changed.
export interface DayHours {
  hours: ReadonlyMap<number, ScheduleCadence>;
  // How new hours repeat while the day has none.
  repeats: ScheduleCadence;
}

export const REPEATS: Record<ScheduleCadence, string> = { weekly: 'Every week', biweekly_a: 'Week A', biweekly_b: 'Week B' };
export const CADENCES = Object.keys(REPEATS) as ScheduleCadence[];

// Seven days, from Sunday. Weekend hours saved before weekends got shorter are
// left out: the API refuses them.
export const weekOf = (slots: ScheduleSlot[]): DayHours[] =>
  DAY_NAMES.map((_, day) => ({
    hours: new Map(
      slots
        .filter((slot) => slot.day_of_week === day && slot.hour <= maxHourFor(day))
        .map(({ hour, cadence }) => [hour, cadence || 'weekly']),
    ),
    repeats: 'weekly',
  }));

export const slotsOf = (week: DayHours[]): ScheduleSlot[] =>
  week.flatMap(({ hours }, day) => [...hours].map(([hour, cadence]) => ({ day_of_week: day, hour, cadence })));

// How the day's hours repeat. Null if in different ways, which today's look can save.
export function repeatsOf({ hours, repeats }: DayHours): ScheduleCadence | null {
  const ways = new Set(hours.values());
  if (ways.size === 0) return repeats;
  return ways.size === 1 ? [...ways][0] : null;
}

export const isSameDay = (a: DayHours, b: DayHours) =>
  a.hours.size === b.hours.size && [...a.hours].every(([hour, cadence]) => b.hours.get(hour) === cadence);

const withHours = (day: DayHours, hours: DayHours['hours']): DayHours => ({ hours, repeats: repeatsOf(day) ?? 'weekly' });

// Adds every hour from one to the other, in either direction. Those the day has stay as they are.
export function addRange(day: DayHours, from: number, to: number): DayHours {
  const hours = new Map(day.hours);
  for (let hour = Math.min(from, to); hour <= Math.max(from, to); hour++) {
    if (!hours.has(hour)) hours.set(hour, repeatsOf(day) ?? 'weekly');
  }
  return withHours(day, hours);
}

export const takeOff = (day: DayHours, hour: number) =>
  withHours(day, new Map([...day.hours].filter(([other]) => other !== hour)));

export const clearDay = (day: DayHours) => withHours(day, new Map());

export const setRepeats = (day: DayHours, repeats: ScheduleCadence): DayHours => ({
  hours: new Map([...day.hours.keys()].map((hour) => [hour, repeats])),
  repeats,
});

// "1 – 4 PM", from the first hour to the last.
export const rangeTime = (day: number, from: number, to = from) =>
  blockTime([Math.min(from, to), Math.max(from, to)].map((hour) => ({ date: dateOn(day), hour })));

// "1 to 4 PM", as a screen reader should say it.
export const spokenTime = (day: number, from: number, to = from) => rangeTime(day, from, to).replace(' – ', ' to ');

// "4 PM"
export const startTime = (hour: number) => `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;

// Back-to-back hours that repeat in the same way.
export const stretches = (day: number, { hours }: DayHours) =>
  toBlocks([...hours].map(([hour, cadence]) => ({ date: dateOn(day), hour, cadence })), ({ cadence }) => cadence)
    .map((block) => ({ time: blockTime(block), repeats: REPEATS[block[0].cadence] }));

// "9 – 11 AM, 1 – 4 PM · Week A"
export function daySummary(day: number, hours: DayHours): string {
  const all = stretches(day, hours);
  if (all.length === 0) return 'No hours';
  const repeats = repeatsOf(hours);
  if (!repeats) return all.map((stretch) => `${stretch.time} · ${stretch.repeats}`).join(', ');
  return `${all.map(({ time }) => time).join(', ')} · ${REPEATS[repeats]}`;
}

// The days that a planned change touches, as they are from then on.
export const changeLines = ({ added, removed, slots }: PendingScheduleChange): string[] =>
  [...new Set([...added, ...removed].map(({ day_of_week }) => day_of_week))].sort().flatMap((day) => {
    const lines = regularHours(slots.filter(({ day_of_week }) => day_of_week === day));
    if (lines.length === 0) return [`No ${DAY_NAMES[day]} hours`];
    return lines.map((line) => `${line.day} ${line.time}, ${line.weeks}`);
  });

// A change of a day: from what was saved, to what someone made of it.
export interface DayChange {
  from: DayHours;
  to: DayHours;
}

// The same change on top of other saved hours, as those of another start date or
// those someone else just saved. Only what was added and taken off moves along,
// so it doesn't undo the rest. Clearing the day or choosing how it repeats is
// about the whole day.
export function changeOnTopOf(saved: DayHours, { from, to }: DayChange): DayHours {
  if (isSameDay(from, to)) return { hours: saved.hours, repeats: to.repeats };
  if (to.hours.size === 0) return to;
  const hours = new Map(saved.hours);
  for (const hour of from.hours.keys()) if (!to.hours.has(hour)) hours.delete(hour);
  for (const [hour, cadence] of to.hours) if (!from.hours.has(hour) && !hours.has(hour)) hours.set(hour, cadence);
  const day = withHours(to, hours);
  const repeats = repeatsOf(to);
  const choseRepeats = [...to.hours].some(([hour, cadence]) => from.hours.has(hour) && from.hours.get(hour) !== cadence);
  return repeats && choseRepeats ? setRepeats(day, repeats) : day;
}
