import { describe, expect, it } from 'vitest';
import { blockTime, hoursTime, toBlocks } from './shiftBlocks';

const WED = '2026-12-30';
const SAT = '2027-01-02';
const hours = (date: string, ...list: number[]) => list.map((hour) => ({ date, hour }));

describe('toBlocks', () => {
  it('joins back-to-back hours of a date, soonest first', () => {
    const blocks = toBlocks([...hours(SAT, 9), ...hours(WED, 15, 9, 14, 10)]);
    expect(blocks).toEqual([hours(WED, 9, 10), hours(WED, 14, 15), hours(SAT, 9)]);
  });

  it('keeps people apart, also when their hours interleave', () => {
    const of = (person: string, ...list: number[]) => hours(WED, ...list).map((h) => ({ ...h, person }));
    const blocks = toBlocks([...of('Sam', 9, 10, 11), ...of('Priya', 10, 11)], (h) => h.person);
    expect(blocks).toEqual([of('Sam', 9, 10, 11), of('Priya', 10, 11)]);
  });

  it('does not join across midnight', () => {
    expect(toBlocks([...hours(WED, 17), ...hours('2026-12-31', 8)])).toHaveLength(2);
  });
});

describe('blockTime', () => {
  it.each([
    [hours(WED, 13, 14, 15), '1 – 4 PM'],
    [hours(WED, 11, 12), '11 AM – 1 PM'],
    [hours(WED, 11), '11 AM – 12 PM'],
    [hours(WED, 15, 16, 17), '3 – 6:30 PM'], // the last hour of a weekday is 90 minutes
    [hours(SAT, 14, 15), '2 – 4:30 PM'], // and so is a weekend's, which is earlier
  ])('%o is %s', (block, text) => {
    expect(blockTime(block)).toBe(text);
  });
});

it('hoursTime lists hours with gaps', () => {
  expect(hoursTime(hours(WED, 13, 9, 10, 14))).toBe('9 – 11 AM, 1 – 3 PM');
});
