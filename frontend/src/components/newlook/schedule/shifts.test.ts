import { describe, expect, it } from 'vitest';
import type { ScheduleOverviewSlot, ScheduleSlot } from '../../../api/client';
import { hoursLong, isIsoDate, isOn, regularHours, shiftBlocks, shiftNote, weekLabel, weekRange, weekShifts } from './shifts';

const sam = { id: 2, username: 'sam', first_name: 'Sam', last_name: 'Reed' };
const slot = (hour: number, ...members: object[]) =>
  ({ date: '2026-12-30', day_of_week: 3, hour, members }) as ScheduleOverviewSlot;
const member = (user_id: number, status = 'normal', more: object = {}) => ({ user_id, username: `u${user_id}`, status, ...more });

describe('weekShifts', () => {
  it('shows who is away beside whoever covers', () => {
    const shifts = weekShifts([slot(9, member(3, 'covering', { covering_for: sam, coverage_request_id: 8 }))]);
    expect(shifts.map(({ person, other, status }) => [person.id, other?.id, status])).toEqual([
      [3, 2, 'covering'],
      [2, 3, 'away'],
    ]);
    expect(shifts.filter(isOn)).toHaveLength(1);
  });

  it('leaves out hours that no longer exist, and deleted accounts', () => {
    const saturday = { ...slot(16, member(3)), date: '2027-01-02' };
    const deleted = slot(9, { ...member(4), username: '' }, member(3));
    expect(weekShifts([saturday, deleted]).map(({ person, hour }) => [person.id, hour])).toEqual([[3, 9]]);
  });

  it('does not count someone who asked for cover', () => {
    expect(weekShifts([slot(9, member(2, 'needs_coverage'), member(3))]).filter(isOn).map(({ person }) => person.id)).toEqual([3]);
  });
});

describe('shiftBlocks', () => {
  it('joins hours of the same kind, and keeps a covered one apart', () => {
    const blocks = shiftBlocks(
      weekShifts([slot(9, member(3)), slot(10, member(3), member(2)), slot(11, member(3, 'covering', { covering_for: sam }))]),
    );
    expect(blocks.map((block) => `${block[0].person.id} ${block[0].status} ${block.map(({ hour }) => hour)}`)).toEqual([
      '3 regular 9,10', '2 regular 10', '3 covering 11', '2 away 11',
    ]);
  });
});

it('says when cover is optional for only some hours', () => {
  const asked = (...priorities: string[]) =>
    weekShifts(priorities.map((priority, i) => slot(9 + i, member(3, 'needs_coverage', { priority }))));
  expect(shiftNote(asked('optional', 'optional'), false)).toBe('Needs cover (optional)');
  expect(shiftNote(asked('optional', 'normal'), false)).toBe('Needs cover (partly optional)');
  expect(shiftNote(asked('normal', 'normal'), true)).toBe('You asked for cover');
});

it('counts the longer last hour of a day', () => {
  expect(hoursLong([{ date: '2026-12-30', hour: 16 }, { date: '2026-12-30', hour: 17 }])).toBe('2.5 hours');
  expect(hoursLong([{ date: '2026-12-30', hour: 9 }])).toBe('1 hour');
});

it('names the week only of someone who always comes in that one', () => {
  const shifts = (...cadences: string[]) => weekShifts(cadences.map((cadence, i) => slot(9 + i, member(3, 'normal', { cadence }))));
  expect(weekLabel(shifts('biweekly_b', 'biweekly_b'))).toBe('Week B');
  expect(weekLabel(shifts('biweekly_a', 'weekly'))).toBeUndefined();
  expect(weekLabel(shifts('weekly'))).toBeUndefined();
});

it('writes regular hours by weekday and week', () => {
  const slots: ScheduleSlot[] = [
    { day_of_week: 2, hour: 17, cadence: 'biweekly_b' }, { day_of_week: 2, hour: 16, cadence: 'biweekly_b' },
    { day_of_week: 0, hour: 13 }, { day_of_week: 0, hour: 14, cadence: 'weekly' }, { day_of_week: 0, hour: 15, cadence: 'biweekly_a' },
    { day_of_week: 6, hour: 17 }, // no longer exists on a weekend
  ];
  expect(regularHours(slots)).toEqual([
    { day: 'Sundays', time: '1 – 3 PM', weeks: 'every week' },
    { day: 'Sundays', time: '3 – 4:30 PM', weeks: 'week A only' },
    { day: 'Tuesdays', time: '4 – 6:30 PM', weeks: 'week B only' },
  ]);
});

it('takes only real dates from the address', () => {
  expect(['2026-12-30', '2026-02-30', '2026-1-1', 'x', '', null].map(isIsoDate)).toEqual([true, false, false, false, false, false]);
  expect(weekRange('2026-12-27')).toBe('Dec 27 – Jan 2');
});
