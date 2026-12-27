import type { Group } from '../../../../api/client';
import { formatDisplayName } from '../../../../utils/formatName';
import { isLocked } from './people';
import type { Person } from './people';

export type Role = 'all' | 'admin' | 'other';
export type Sort = 'name' | 'email' | 'login' | 'active';

// Which people the list shows, as it stands in the address.
export interface PeopleFilters {
  search: string;
  groups: number[]; // someone in any of these
  role: Role;
  locked: boolean;
  deleted: boolean; // the deleted ones too
  sort: Sort;
}

export const NO_FILTERS: PeopleFilters = { search: '', groups: [], role: 'all', locked: false, deleted: false, sort: 'name' };

export const SORTS: Record<Sort, string> = { name: 'Name', email: 'Email', login: 'Last login', active: 'Most active' };

const ROLES: Role[] = ['all', 'admin', 'other'];

// The first one stands for anything else.
const pick = <T extends string>(value: string | null, choices: T[]) => choices.find((choice) => choice === value) ?? choices[0];

// Someone may have typed or shortened the address, so whatever isn't a filter is left out.
export function parsePeopleFilters(params: URLSearchParams): PeopleFilters {
  const groups = (params.get('groups') ?? '').split(',').filter((id) => /^[1-9]\d{0,8}$/.test(id)).map(Number);
  return {
    search: params.get('search') ?? '',
    groups: [...new Set(groups)],
    role: pick(params.get('role'), ROLES),
    locked: params.get('locked') === 'yes',
    deleted: params.get('deleted') === 'yes',
    sort: pick(params.get('sort'), Object.keys(SORTS) as Sort[]),
  };
}

// The other way round.
export function peopleFilterParams({ search, groups, role, locked, deleted, sort }: PeopleFilters): Record<string, string> {
  return {
    ...(search.trim() && { search: search.trim() }),
    ...(groups.length > 0 && { groups: groups.join(',') }),
    ...(role !== 'all' && { role }),
    ...(locked && { locked: 'yes' }),
    ...(deleted && { deleted: 'yes' }),
    ...(sort !== 'name' && { sort }),
  };
}

export const countFilters = ({ groups, role, locked, deleted }: PeopleFilters) =>
  [groups.length > 0, role !== 'all', locked, deleted].filter(Boolean).length;

const wholeName = ({ first_name, last_name }: Person) => `${first_name ?? ''} ${last_name ?? ''}`.trim();

function matches(person: Person, { search, groups, role, locked, deleted }: PeopleFilters): boolean {
  const text = [formatDisplayName(person), wholeName(person), person.username, `@${person.username}`, person.email, person.phone_number].join('\n').toLowerCase();
  return (
    text.includes(search.trim().toLowerCase()) &&
    (groups.length === 0 || person.groups.some(({ id }) => groups.includes(id))) &&
    (role === 'all' || person.is_admin === (role === 'admin')) &&
    (!locked || isLocked(person)) &&
    (deleted || !person.isDeleted)
  );
}

const compareNames = (a: Person, b: Person) =>
  formatDisplayName(a).localeCompare(formatDisplayName(b), undefined, { sensitivity: 'base' }) || a.username.localeCompare(b.username);

const ORDER: Record<Sort, (a: Person, b: Person) => number> = {
  name: () => 0,
  email: (a, b) => Number(!a.email) - Number(!b.email) || a.email.localeCompare(b.email),
  // The latest first, and at the end who never did.
  login: (a, b) => new Date(b.last_login ?? 0).getTime() - new Date(a.last_login ?? 0).getTime(),
  active: (a, b) => (b.statistics?.comment_count ?? 0) - (a.statistics?.comment_count ?? 0),
};

export const showPeople = (people: Person[], filters: PeopleFilters) =>
  people.filter((person) => matches(person, filters)).sort((a, b) => ORDER[filters.sort](a, b) || compareNames(a, b));

// "Dog Mod Squad and Cat Crew"
export const groupNames = (ids: number[], groups: Group[]) =>
  new Intl.ListFormat('en-US').format(groups.filter(({ id }) => ids.includes(id)).map(({ name }) => name));
