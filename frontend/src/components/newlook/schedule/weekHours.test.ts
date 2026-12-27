import { describe, expect, it } from 'vitest';
import type { PendingScheduleChange, ScheduleCadence, ScheduleSlot } from '../../../api/client';
import {
  NO_CHANGE, REPEATS, addRange, applyChange, changeLines, chooseRepeats, clearDay, daySummary, isSameDay, rangeTime,
  repeatsOf, slotsOf, spokenTime, takeOff, weekOf,
} from './weekHours';
import type { DayChange, DayHours } from './weekHours';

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

const list = ({ hours }: { hours: ReadonlyMap<number, ScheduleCadence> }) =>
  [...hours].sort(([a], [b]) => a - b).map(([hour, cadence]) => `${hour} ${REPEATS[cadence]}`);

type Step = (saved: DayHours, change: DayChange) => DayChange;
const add = (from: number, to = from): Step => (saved, change) => addRange(saved, change, from, to);
const off = (hour: number): Step => (saved, change) => takeOff(saved, change, hour);
const way = (cadence: ScheduleCadence): Step => (saved, change) => chooseRepeats(saved, change, cadence);
const steps = (saved: DayHours, ...all: Step[]) => all.reduce((change, step) => step(saved, change), NO_CHANGE);
const after = (saved: DayHours, ...all: Step[]) => applyChange(saved, steps(saved, ...all));

describe('changing a day', () => {
  it('fills the hours between two, in either direction', () => {
    for (const range of [add(10, 12), add(12, 10)]) {
      expect(list(after(empty, range))).toEqual(['10 Every week', '11 Every week', '12 Every week']);
    }
    expect(list(after(empty, add(10)))).toEqual(['10 Every week']);
  });

  it('gives new hours the way the day repeats', () => {
    expect(repeatsOf(after(day(...slots(1, 'biweekly_b', 9)), add(12, 13)))).toBe('biweekly_b');
    expect(repeatsOf(after(empty, way('biweekly_a'), add(12, 13), add(9)))).toBe('biweekly_a');
    expect(repeatsOf(after(empty, add(12), way('biweekly_a'), add(13)))).toBe('biweekly_a');
  });

  it('leaves the hours of a mixed day as they are, until one way is chosen', () => {
    const mixed = day(...slots(1, 'biweekly_a', 9), ...slots(1, 'biweekly_b', 11));
    expect(repeatsOf(mixed)).toBeNull();
    expect(list(after(mixed, add(9, 11)))).toEqual(['9 Week A', '10 Every week', '11 Week B']);
    // What was added stays as it was when others go.
    expect(list(after(mixed, add(10), off(9)))).toEqual(['10 Every week', '11 Week B']);
    expect(list(after(mixed, add(10), way('biweekly_b')))).toEqual(['9 Week B', '10 Week B', '11 Week B']);
    // Without 9, the day is every other week, on week B.
    expect(list(after(mixed, off(9), add(9)))).toEqual(['9 Week B', '11 Week B']);
  });

  it('remembers how a day repeats when its hours are gone', () => {
    const saved = day(...slots(1, 'biweekly_a', 9, 10));
    for (const gone of [[clearDay], [off(9), off(10)]]) {
      expect(after(saved, ...gone).hours.size).toBe(0);
      expect(repeatsOf(after(saved, ...gone))).toBe('biweekly_a');
      expect(list(after(saved, ...gone, add(14)))).toEqual(['14 Week A']);
      expect(list(after(saved, ...gone, add(9)))).toEqual(['9 Week A']);
    }
  });

  it('has no change when a day is back to what it was', () => {
    const saved = day(...slots(1, 'biweekly_a', 9, 10));
    expect(steps(saved, off(9), add(9))).toEqual(NO_CHANGE);
    expect(steps(saved, add(14), off(14))).toEqual(NO_CHANGE);
    expect(steps(saved, way('weekly'), way('biweekly_a'))).toEqual(NO_CHANGE);
    expect(steps(empty, add(9), clearDay)).toEqual(NO_CHANGE);
    // The choice of an empty day isn't saved anywhere.
    expect(isSameDay(after(empty, way('biweekly_a')), empty)).toBe(true);
    expect(isSameDay(after(saved, way('weekly')), saved)).toBe(false);
  });
});

describe('a change on top of other hours', () => {
  const ten = day(...slots(1, 'weekly', 10));
  const afternoon = day(...slots(1, 'weekly', 13, 14));

  it('adds and takes off, and keeps the rest', () => {
    expect(list(applyChange(afternoon, steps(ten, add(9))))).toEqual(['9 Every week', '13 Every week', '14 Every week']);
    const more = day(...slots(1, 'weekly', 13, 14, 15));
    expect(list(applyChange(more, steps(afternoon, off(14))))).toEqual(['13 Every week', '15 Every week']);
    // The only hour, which isn't the same as clearing the day.
    expect(list(applyChange(day(...slots(1, 'weekly', 10, 13)), steps(ten, off(10))))).toEqual(['13 Every week']);
  });

  it('leaves out what was undone', () => {
    const morning = day(...slots(1, 'weekly', 8, 9));
    expect(list(applyChange(morning, steps(ten, add(8), add(14), off(8))))).toEqual(['8 Every week', '9 Every week', '14 Every week']);
    expect(list(applyChange(morning, steps(ten, off(10), add(14), add(10))))).toEqual(['8 Every week', '9 Every week', '14 Every week']);
    expect(list(applyChange(afternoon, steps(empty, way('biweekly_a'))))).toEqual(list(afternoon));
  });

  it('is about the whole day when it was cleared, or given one way to repeat', () => {
    expect(list(applyChange(afternoon, steps(ten, clearDay)))).toEqual([]);
    expect(list(applyChange(afternoon, steps(ten, clearDay, add(9))))).toEqual(['9 Every week']);
    expect(list(applyChange(afternoon, steps(ten, way('biweekly_b'), add(9))))).toEqual(['9 Week B', '13 Week B', '14 Week B']);
  });

  it('gives hours of an empty day the way of the other, unless one was chosen', () => {
    const planned = day(...slots(1, 'biweekly_a', 9));
    expect(list(applyChange(planned, steps(empty, add(8))))).toEqual(['8 Week A', '9 Week A']);
    expect(list(applyChange(planned, steps(empty, way('biweekly_b'), add(8))))).toEqual(['8 Week B', '9 Week A']);
  });

  it('goes on with it after changes on both', () => {
    const now = day(...slots(1, 'weekly', 10, 11));
    const change = add(15)(afternoon, steps(now, off(10)));
    expect(list(applyChange(now, change))).toEqual(['11 Every week', '15 Every week']);
    expect(list(applyChange(afternoon, change))).toEqual(['13 Every week', '14 Every week', '15 Every week']);
    // Undoing the second doesn't undo the first.
    expect(list(applyChange(now, off(15)(afternoon, change)))).toEqual(['11 Every week']);
    const added = off(9)(afternoon, add(9)(afternoon, steps(ten, add(13))));
    expect(list(applyChange(ten, added))).toEqual(['10 Every week', '13 Every week']);
  });

  it('gives a new hour the way of the others that were added', () => {
    const change = steps(day(...slots(1, 'biweekly_a', 9)), add(14));
    expect(list(applyChange(empty, add(16)(empty, change)))).toEqual(['14 Week A', '16 Week A']);
  });

  it('leaves out a way to repeat that was changed back', () => {
    const planned = day(...slots(1, 'weekly', 10), ...slots(1, 'biweekly_a', 13));
    for (const all of [[add(9), way('biweekly_a')], [way('biweekly_a'), add(9)]]) {
      expect(list(applyChange(planned, steps(ten, ...all, way('weekly'))))).toEqual(['9 Every week', '10 Every week', '13 Week A']);
    }
  });

  it('keeps the last way that was chosen for the whole day', () => {
    const planned = day(...slots(1, 'weekly', 9));
    const change = steps(empty, add(8), way('biweekly_a'), way('biweekly_b'));
    expect(list(applyChange(planned, change))).toEqual(['8 Week B', '9 Week B']);
  });

  it('has nothing left of a day that was cleared and filled in again', () => {
    const saved = day(...slots(1, 'weekly', 10, 11));
    expect(steps(saved, clearDay, add(10, 11))).toEqual(NO_CHANGE);
    expect(list(applyChange(empty, steps(saved, clearDay, add(10, 11))))).toEqual([]);
  });

  it('keeps a way that was chosen after the hours were taken off to new hours', () => {
    expect(list(applyChange(afternoon, steps(ten, off(10), way('biweekly_a'), add(9))))).toEqual([
      '9 Week A', '13 Every week', '14 Every week',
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
