import { describe, expect, it } from 'vitest';
import {
  countFeedFilters, feedCount, feedFilterParams, feedQuery, NO_FILTERS, parseFeedFilters, withShow,
} from './feedFilters';
import type { FeedFilters } from './feedFilters';

const parse = (address: string) => parseFeedFilters(new URLSearchParams(address));

describe('feed filters in the address', () => {
  it('survive the round trip', () => {
    const filters: FeedFilters = {
      show: 'sessions', rating: 1, tags: ['behavior', 'medical'], animal: 12, from: '2026-12-01', to: '2026-12-27',
    };
    const params = feedFilterParams(filters);
    expect(params).toEqual({
      show: 'sessions', rating: '1', tags: 'behavior,medical', animal: '12', from: '2026-12-01', to: '2026-12-27',
    });
    expect(parseFeedFilters(new URLSearchParams(params))).toEqual(filters);
  });

  it('are absent when nothing is filtered', () => {
    expect(feedFilterParams(NO_FILTERS)).toEqual({});
    expect(parse('view=activity')).toEqual(NO_FILTERS);
  });

  it('ignore what is not a filter', () => {
    expect(parse('show=secrets&rating=9&tags=behavior,foo&animal=1%20OR%201=1&from=yesterday&to=2026-13-01')).toEqual({
      ...NO_FILTERS, tags: ['behavior'],
    });
    expect(parse('animal=-1')).toEqual(NO_FILTERS);
  });

  it('drop what the chosen kind cannot have', () => {
    expect(parse('show=announcements&rating=1&tags=medical&animal=3&from=2026-12-01')).toEqual({
      show: 'announcements', tags: [], from: '2026-12-01',
    });
    expect(withShow({ show: 'sessions', rating: 1, tags: ['medical'], animal: 3 }, 'quick_notes')).toEqual({
      show: 'quick_notes', tags: ['medical'], animal: 3,
    });
  });
});

describe('countFeedFilters', () => {
  it('counts each choice', () => {
    expect(countFeedFilters(NO_FILTERS)).toBe(0);
    expect(countFeedFilters({ show: 'sessions', rating: 1, tags: [], from: '2026-12-01' })).toBe(3);
    expect(countFeedFilters({ show: 'everything', tags: ['behavior', 'medical'] })).toBe(2);
  });
});

describe('feedQuery', () => {
  it('asks the API for the same', () => {
    expect(feedQuery(NO_FILTERS)).toEqual({ type: 'all' });
    expect(feedQuery({ show: 'quick_notes', tags: ['behavior', 'medical'], animal: 4 })).toEqual({
      type: 'quick_notes', tags: 'behavior,medical', animal: 4,
    });
  });
});

describe('feedCount', () => {
  it.each<[number, Partial<FeedFilters>, string]>([
    [4, { show: 'sessions' }, '4 sessions'],
    [1, { show: 'quick_notes' }, '1 quick note'],
    [0, { show: 'announcements' }, '0 announcements'],
    [2, { show: 'coverage_requests' }, '2 cover requests'],
    [3, { rating: 1 }, '3 sessions'],
    [3, { tags: ['medical'] }, '3 notes'],
    [3, { from: '2026-12-01' }, '3 posts'],
  ])('%i with %o is "%s"', (count, filters, text) => {
    expect(feedCount(count, { ...NO_FILTERS, ...filters })).toBe(text);
  });
});
