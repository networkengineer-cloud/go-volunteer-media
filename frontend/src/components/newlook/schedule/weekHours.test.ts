import { describe, expect, it } from 'vitest';
import type { PendingScheduleChange, ScheduleCadence, ScheduleSlot } from '../../../api/client';
import {
  addRange, changeLines, changeOnTopOf, clearDay, daySummary, isSameDay, rangeTime, repeatsOf, setRepeats, slotsOf, spokenTime, takeOff, weekOf,
} from './weekHours';

const slots = (day_of_week: number, cadence: ScheduleCadence, ...hours: number[]): ScheduleSlot[] =>
  hours.map((hour) => ({ day_of_week, hour, cadence }));
const day = (...list: ScheduleSlot[]) => weekOf(list)[list[0]?.day_of_week ?? 1];
const empty = weekOf([])[1];

describe('weekOf', () => {
  it('comes back the same from slotsOf', () => {
    const list = [...slots(0, 'biweekly_a', 9, 15), ...slots(3, 'weekly', 17)];
    expect(slotsOf(weekOf(list))).toEqual(list);
  });

  it('leaves out weekend hours that the API refuses, and takes no cadence for every week', () => {
    expect(slotsOf(weekOf([{ day_of_week: 6, hour: 16 }, { day_of_week: 6, hour: 15 }, { day_of_week: 5, hour: 17 }]))).toEqual([
      ...slots(5, 'weekly', 17), ...slots(6, 'weekly', 15),
    ]);
  });
});

describe('changing a day', () => {
  it('fills the hours between two, in either direction', () => {
    expect([...addRange(empty, 10, 12).hours.keys()]).toEqual([10, 11, 12]);
    expect([...addRange(empty, 12, 10).hours.keys()]).toEqual([10, 11, 12]);
    expect([...addRange(empty, 10, 10).hours.keys()]).toEqual([10]);
  });

  it('gives new hours the way the day repeats', () => {
    expect(repeatsOf(addRange(day(...slots(1, 'biweekly_b', 9)), 12, 13))).toBe('biweekly_b');
    expect(repeatsOf(addRange(setRepeats(empty, 'biweekly_a'), 12, 13))).toBe('biweekly_a');
    expect(repeatsOf(addRange(empty, 12, 13))).toBe('weekly');
  });

  it('leaves the hours of a mixed day as they are, until one way is chosen', () => {
    const mixed = day(...slots(1, 'biweekly_a', 9), ...slots(1, 'biweekly_b', 11));
    expect(repeatsOf(mixed)).toBeNull();
    const more = addRange(mixed, 9, 11);
    expect([...more.hours]).toEqual([[9, 'biweekly_a'], [11, 'biweekly_b'], [10, 'weekly']]);
    expect([...setRepeats(more, 'biweekly_b').hours.values()]).toEqual(['biweekly_b', 'biweekly_b', 'biweekly_b']);
  });

  it('remembers how a day repeats when its hours are gone', () => {
    const cleared = clearDay(day(...slots(1, 'biweekly_a', 9, 10)));
    expect(cleared.hours.size).toBe(0);
    expect(repeatsOf(cleared)).toBe('biweekly_a');
    expect(repeatsOf(takeOff(day(...slots(1, 'biweekly_b', 9)), 9))).toBe('biweekly_b');
  });

  it('knows when a day is as it was', () => {
    const saved = day(...slots(1, 'weekly', 9, 10));
    expect(isSameDay(addRange(takeOff(saved, 9), 9, 9), saved)).toBe(true);
    expect(isSameDay(setRepeats(saved, 'biweekly_a'), saved)).toBe(false);
    expect(isSameDay(takeOff(saved, 9), saved)).toBe(false);
    // The choice of an empty day isn't saved anywhere.
    expect(isSameDay(setRepeats(empty, 'biweekly_a'), empty)).toBe(true);
  });
});

describe('a change on top of other hours', () => {
  const list = ({ hours }: { hours: ReadonlyMap<number, string> }) => [...hours].sort(([a], [b]) => a - b).map(([hour, cadence]) => `${hour} ${cadence}`);
  const ten = day(...slots(1, 'weekly', 10));
  const afternoon = day(...slots(1, 'weekly', 13, 14));

  it('moves what was added and taken off, and keeps the rest', () => {
    expect(list(changeOnTopOf(afternoon, { from: ten, to: addRange(ten, 9, 9) }))).toEqual(['9 weekly', '13 weekly', '14 weekly']);
    const both = day(...slots(1, 'weekly', 13, 14));
    expect(list(changeOnTopOf(day(...slots(1, 'weekly', 13, 14, 15)), { from: both, to: takeOff(both, 14) }))).toEqual(['13 weekly', '15 weekly']);
  });

  it('is none for a day that is back to what it was', () => {
    const back = takeOff(addRange(empty, 8, 8), 8);
    expect(changeOnTopOf(afternoon, { from: empty, to: back }).hours).toBe(afternoon.hours);
    const chose = changeOnTopOf(empty, { from: empty, to: setRepeats(empty, 'biweekly_a') });
    expect(repeatsOf(chose)).toBe('biweekly_a');
    expect(repeatsOf(changeOnTopOf(afternoon, { from: empty, to: setRepeats(empty, 'biweekly_a') }))).toBe('weekly');
  });

  it('is about the whole day when it was cleared, or given one way to repeat', () => {
    expect(list(changeOnTopOf(afternoon, { from: ten, to: clearDay(ten) }))).toEqual([]);
    expect(list(changeOnTopOf(afternoon, { from: ten, to: addRange(setRepeats(ten, 'biweekly_b'), 9, 9) }))).toEqual([
      '9 biweekly_b', '13 biweekly_b', '14 biweekly_b',
    ]);
  });
});

it('writes times, with a longer last hour', () => {
  expect(rangeTime(1, 10)).toBe('10 – 11 AM');
  expect(rangeTime(1, 17, 16)).toBe('4 – 6:30 PM');
  expect(rangeTime(0, 13, 15)).toBe('1 – 4:30 PM');
  expect(spokenTime(1, 11)).toBe('11 AM to 12 PM');
});

it('sums up a day', () => {
  expect(daySummary(1, empty)).toBe('No hours');
  expect(daySummary(0, day(...slots(0, 'biweekly_a', 13, 14, 15)))).toBe('1 – 4:30 PM · Week A');
  expect(daySummary(1, day(...slots(1, 'weekly', 9, 10, 13)))).toBe('9 – 11 AM, 1 – 2 PM · Every week');
  expect(daySummary(1, day(...slots(1, 'biweekly_a', 9), ...slots(1, 'biweekly_b', 10)))).toBe('9 – 10 AM · Week A, 10 – 11 AM · Week B');
});

it('shows a planned change as the days it touches will be', () => {
  const change = {
    slots: [...slots(1, 'weekly', 9), ...slots(3, 'weekly', 15, 16)],
    added: slots(3, 'weekly', 16),
    removed: slots(5, 'weekly', 10),
  } as PendingScheduleChange;
  expect(changeLines(change)).toEqual(['Wednesdays 3 – 5 PM, every week', 'No Friday hours']);
  expect(changeLines({ ...change, added: [], removed: [] })).toEqual([]);
});
