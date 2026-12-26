import type { groupsApi } from '../api/client';

// The home feed's filter as it stands in the address, next to ?view=activity.

export const FEED_SHOWS = ['everything', 'sessions', 'quick_notes', 'announcements', 'coverage_requests'] as const;
export type FeedShow = (typeof FEED_SHOWS)[number];

// The tags every group has; the names are also what the API filters by.
export const FEED_TAGS = ['behavior', 'medical'] as const;
export type FeedTag = (typeof FEED_TAGS)[number];

export interface FeedFilters {
  show: FeedShow;
  rating?: number; // 1 (Poor) to 5 (Great)
  tags: FeedTag[];
  animal?: number;
  from?: string; // YYYY-MM-DD, the shelter's day
  to?: string;
}

export const NO_FILTERS: FeedFilters = { show: 'everything', tags: [] };

// Ratings, tags and animals are things a note has. Announcements and cover
// requests don't, and a quick note has no rating.
export const canFilterByRating = (show: FeedShow) => show === 'everything' || show === 'sessions';
export const canFilterByNote = (show: FeedShow) => canFilterByRating(show) || show === 'quick_notes';

// The same filters without those that would leave `show` with nothing.
export function withShow(filters: FeedFilters, show: FeedShow): FeedFilters {
  return {
    ...filters,
    show,
    rating: canFilterByRating(show) ? filters.rating : undefined,
    tags: canFilterByNote(show) ? filters.tags : [],
    animal: canFilterByNote(show) ? filters.animal : undefined,
  };
}

const day = (value: string | null) =>
  value && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) ? value : undefined;

// Reads the address. Someone may have typed or shortened it, so whatever isn't
// a filter is left out.
export function parseFeedFilters(params: URLSearchParams): FeedFilters {
  const rating = params.get('rating') ?? '';
  const animal = params.get('animal') ?? '';
  const tags = params.get('tags')?.split(',') ?? [];
  const filters: FeedFilters = {
    show: 'everything',
    rating: /^[1-5]$/.test(rating) ? Number(rating) : undefined,
    tags: FEED_TAGS.filter((tag) => tags.includes(tag)),
    animal: /^[1-9]\d{0,8}$/.test(animal) ? Number(animal) : undefined,
    from: day(params.get('from')),
    to: day(params.get('to')),
  };
  return withShow(filters, FEED_SHOWS.find((show) => show === params.get('show')) ?? 'everything');
}

// The other way round. The same filters always give the same text.
export function feedFilterParams(filters: FeedFilters): Record<string, string> {
  const params: Record<string, string> = {};
  if (filters.show !== 'everything') params.show = filters.show;
  if (filters.rating) params.rating = String(filters.rating);
  if (filters.tags.length > 0) params.tags = FEED_TAGS.filter((tag) => filters.tags.includes(tag)).join(',');
  if (filters.animal) params.animal = String(filters.animal);
  if (filters.from) params.from = filters.from;
  if (filters.to) params.to = filters.to;
  return params;
}

export const countFeedFilters = (filters: FeedFilters) =>
  Object.keys(feedFilterParams({ ...filters, tags: [] })).length + filters.tags.length;

type FeedQuery = NonNullable<Parameters<typeof groupsApi.getActivityFeed>[1]>;

export function feedQuery({ show, rating, tags, animal, from, to }: FeedFilters): FeedQuery {
  return {
    type: show === 'everything' ? 'all' : show,
    rating: rating ? String(rating) : undefined,
    tags: tags.join(',') || undefined,
    animal,
    from,
    to,
  };
}

// "4 sessions", "1 quick note". With everything shown, what is left after a
// rating is sessions, and after a tag or an animal notes of both kinds.
export function feedCount(count: number, { show, rating, tags, animal }: FeedFilters): string {
  const noun =
    show === 'sessions' || rating ? 'session'
    : show === 'quick_notes' ? 'quick note'
    : show === 'announcements' ? 'announcement'
    : show === 'coverage_requests' ? 'cover request'
    : tags.length > 0 || animal ? 'note'
    : 'post';
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
