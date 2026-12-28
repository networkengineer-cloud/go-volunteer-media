import type { GroupRow } from './groups';

export type Activity = 'all' | 'active' | 'quiet';
export type Sort = 'name' | 'members' | 'animals' | 'activity';

// Which groups the list shows, as it stands in the address.
export interface GroupFilters {
  search: string;
  activity: Activity;
  sort: Sort;
  reversed: boolean;
}

export const NO_FILTERS: GroupFilters = { search: '', activity: 'all', sort: 'name', reversed: false };

export const ACTIVITY: Record<Activity, string> = { all: 'All groups', active: 'Notes in the last 24 hours', quiet: 'None in 24 hours' };
export const SORTS: Record<Sort, string> = { name: 'Name', members: 'Most members', animals: 'Most animals', activity: 'Latest note' };

// Someone may have typed or shortened the address, so whatever isn't a filter is left out.
const pick = <T extends string>(value: string | null, choices: Record<T, string>, otherwise: T): T =>
  value !== null && Object.hasOwn(choices, value) ? (value as T) : otherwise;

export const parseGroupFilters = (params: URLSearchParams): GroupFilters => ({
  search: params.get('search') ?? '',
  activity: pick(params.get('activity'), ACTIVITY, 'all'),
  sort: pick(params.get('sort'), SORTS, 'name'),
  reversed: params.get('reversed') === 'yes',
});

// The other way round.
export const groupFilterParams = ({ search, activity, sort, reversed }: GroupFilters): Record<string, string> => ({
  ...(search.trim() && { search: search.trim() }),
  ...(activity !== 'all' && { activity }),
  ...(sort !== 'name' && { sort }),
  ...(reversed && { reversed: 'yes' }),
});

const DAY_MS = 24 * 60 * 60 * 1000;
const lastNote = ({ stats }: GroupRow) => (stats?.last_activity ? new Date(stats.last_activity).getTime() : 0);

function matches(group: GroupRow, { search, activity }: GroupFilters): boolean {
  if (!`${group.name}\n${group.description}`.toLowerCase().includes(search.trim().toLowerCase())) return false;
  // Without the numbers nobody knows, and the page says so.
  if (activity === 'all' || !group.stats) return true;
  return (lastNote(group) > Date.now() - DAY_MS) === (activity === 'active');
}

const ORDER: Record<Sort, (a: GroupRow, b: GroupRow) => number> = {
  name: () => 0, // they come that way, and it settles the others
  members: (a, b) => (b.stats?.user_count ?? 0) - (a.stats?.user_count ?? 0),
  animals: (a, b) => (b.stats?.animal_count ?? 0) - (a.stats?.animal_count ?? 0),
  activity: (a, b) => lastNote(b) - lastNote(a),
};

export function showGroups(groups: GroupRow[], filters: GroupFilters): GroupRow[] {
  const shown = groups.filter((group) => matches(group, filters)).sort(ORDER[filters.sort]);
  return filters.reversed ? shown.reverse() : shown;
}
