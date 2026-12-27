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

// What someone did to a day. It is kept apart from the saved hours, so that it
// can go on top of others: those of another start date, or those someone else
// just saved. That way it doesn't undo what it isn't about.
export interface DayChange {
  // All hours were taken off at once, also those that are planned.
  cleared: boolean;
  off: ReadonlySet<number>;
  // With how they repeat. 'as the day' are those of a day that had no hours and no choice.
  on: ReadonlyMap<number, ScheduleCadence | 'as the day'>;
  // The way that was chosen: for all hours, or while there were none for new ones.
  repeats?: { way: ScheduleCadence; all: boolean };
}

export const NO_CHANGE: DayChange = { cleared: false, off: new Set(), on: new Map() };

const usualWay = (day: DayHours) => repeatsOf(day) ?? 'weekly';

const savedLeft = (saved: DayHours, { cleared, off }: DayChange) =>
  new Map(cleared ? [] : [...saved.hours].filter(([hour]) => !off.has(hour)));

export function applyChange(saved: DayHours, change: DayChange): DayHours {
  const hours = savedLeft(saved, change);
  const way = usualWay(hours.size > 0 ? { hours, repeats: 'weekly' } : saved);
  for (const [hour, repeats] of change.on) {
    if (!hours.has(hour)) hours.set(hour, repeats === 'as the day' ? way : repeats);
  }
  if (change.repeats?.all) for (const hour of hours.keys()) hours.set(hour, change.repeats.way);
  return { hours, repeats: change.repeats?.way ?? usualWay(saved) };
}

// A day that is back to what is saved has no change, but for what shows only on
// another start date. An empty one keeps the way chosen for its new hours.
const settled = (saved: DayHours, change: DayChange): DayChange => {
  if (!isSameDay(applyChange(saved, change), saved)) return change;
  return {
    cleared: false,
    off: new Set([...change.off].filter((hour) => !saved.hours.has(hour))),
    // Not those that were put back.
    on: new Map([...change.on].filter(([hour]) => saved.hours.has(hour) && !change.cleared && !change.off.has(hour))),
    repeats: change.repeats && saved.hours.size === 0 ? { way: change.repeats.way, all: false } : undefined,
  };
};

// Adds every hour from one to the other, in either direction. Those the day has stay as they are.
export function addRange(saved: DayHours, change: DayChange, from: number, to: number): DayChange {
  const day = applyChange(saved, change);
  const hasWay = savedLeft(saved, change).size > 0 || [...change.on.values()].some((repeats) => repeats !== 'as the day');
  const repeats = change.repeats?.way ?? (hasWay ? usualWay(day) : 'as the day');
  const off = new Set(change.off);
  const on = new Map(change.on);
  for (let hour = Math.min(from, to); hour <= Math.max(from, to); hour++) {
    if (day.hours.has(hour)) continue;
    // One that was taken off comes back as it was, if it would repeat the same.
    const isBack = !change.cleared && saved.hours.get(hour) === (repeats === 'as the day' ? usualWay(saved) : repeats);
    if (isBack) off.delete(hour);
    else on.set(hour, repeats);
  }
  return settled(saved, { ...change, off, on });
}

export function takeOff(saved: DayHours, change: DayChange, hour: number): DayChange {
  const on = new Map(change.on);
  on.delete(hour);
  const off = new Set(change.off);
  if (!change.cleared && saved.hours.has(hour)) off.add(hour);
  return settled(saved, { ...change, off, on });
}

export const clearDay = (saved: DayHours, { repeats }: DayChange) => settled(saved, { ...NO_CHANGE, cleared: true, repeats });

export function chooseRepeats(saved: DayHours, change: DayChange, way: ScheduleCadence): DayChange {
  const all = applyChange(saved, change).hours.size > 0;
  // Hours that were added after an earlier choice have its way.
  const on: DayChange['on'] =
    all && change.repeats
      ? new Map([...change.on].map(([hour, repeats]) => [hour, repeats === 'as the day' ? repeats : way]))
      : change.on;
  const chosen = { ...change, on, repeats: { way, all } };
  // Back to how the hours repeat without a choice.
  const without = { ...change, on, repeats: undefined };
  const isBack = all && way === usualWay(saved) && isSameDay(applyChange(saved, chosen), applyChange(saved, without));
  return settled(saved, isBack ? without : chosen);
}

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
