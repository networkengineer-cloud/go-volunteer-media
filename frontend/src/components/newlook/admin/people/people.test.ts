import { beforeEach, describe, expect, it, vi } from 'vitest';
import { groupsApi, statisticsApi, usersApi } from '../../../../api/client';
import type { Group, GroupMember, User, UserStatistics } from '../../../../api/client';
import { NO_FILTERS, parsePeopleFilters, peopleFilterParams, showPeople } from './filters';
import { isLocked, loadPeople, permissions, toggleGroup, withTicks } from './people';
import type { Person } from './people';

vi.mock('../../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/client')>();
  return {
    ...actual,
    usersApi: { ...actual.usersApi, getPage: vi.fn(), getDeleted: vi.fn() },
    statisticsApi: { ...actual.statisticsApi, getUserStatisticsPage: vi.fn() },
    groupsApi: { ...actual.groupsApi, getAll: vi.fn(), getMembers: vi.fn() },
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const [dogs, modSquad, cats] = ['Dogs', 'ModSquad', 'Cats'].map((name, i) => ({ id: i + 1, name }) as Group);
const groups = [dogs, modSquad, cats];
const person = (id: number, more: Partial<Person> = {}): Person =>
  ({ id, username: `user${id}`, email: `user${id}@example.org`, is_admin: false, groups: [], adminOf: [], isDeleted: false, loginIsKnown: true, ...more }) as Person;
const member = (user_id: number, more: Partial<GroupMember> = {}) =>
  ({ user_id, username: `user${user_id}`, is_group_admin: false, is_site_admin: false, ...more }) as GroupMember;
const signal = new AbortController().signal;

beforeEach(() => {
  vi.mocked(groupsApi.getAll).mockReset().mockImplementation(() => answer(groups));
  vi.mocked(groupsApi.getMembers).mockReset().mockImplementation(() => answer([]));
});

describe('loadPeople', () => {
  it('gets everyone for a site admin, also past the first page', async () => {
    const users = Array.from({ length: 230 }, (_, i) => ({ id: i + 1, username: `user${i + 1}`, groups: [modSquad, dogs] }) as User);
    vi.mocked(usersApi.getPage).mockImplementation(({ limit, offset }) =>
      answer({ data: users.slice(offset, offset + limit), total: users.length }));
    vi.mocked(usersApi.getDeleted).mockImplementation(() => answer([{ id: 900, username: 'gone' }]));
    vi.mocked(statisticsApi.getUserStatisticsPage).mockImplementation(({ offset }) =>
      answer({ data: offset === 100 ? [{ user_id: 150, comment_count: 4 }] : [], total: 230 }));
    vi.mocked(groupsApi.getMembers).mockImplementation((id) =>
      answer(id === modSquad.id ? [member(2, { is_group_admin: true }), member(3)] : []));

    const { people, managed } = await loadPeople({ id: 1, isSiteAdmin: true }, signal);
    expect(people).toHaveLength(231);
    const find = (id: number) => people.find((one) => one.id === id)!;
    expect(find(2)).toMatchObject({ adminOf: [modSquad.id], groups: [dogs, modSquad], isDeleted: false });
    expect(find(3).adminOf).toEqual([]);
    expect(find(150).statistics?.comment_count).toBe(4);
    expect(find(900)).toMatchObject({ isDeleted: true, groups: [] });
    expect(managed.map(({ name }) => name)).toEqual(['Cats', 'Dogs', 'ModSquad']);
  });

  it('puts the members of all their groups together for a group admin', async () => {
    vi.mocked(groupsApi.getAll).mockImplementation(() => answer([dogs, cats]));
    vi.mocked(groupsApi.getMembers).mockImplementation((id) => answer(id === dogs.id
      ? [member(1, { is_group_admin: true }), member(2, { last_login: '2026-01-02T00:00:00Z', email: 'two@example.org' }), member(3), member(8, { username: '' })]
      : [member(1), member(2, { is_group_admin: true }), member(4)]));

    const { people, managed } = await loadPeople({ id: 1, isSiteAdmin: false }, signal);
    expect(managed).toEqual([dogs]);
    expect(people.map(({ id }) => id).sort()).toEqual([1, 2, 3, 4]);
    // What one group tells isn't lost to the other.
    expect(people.find(({ id }) => id === 2)).toMatchObject({
      groups: [cats, dogs], adminOf: [cats.id], email: 'two@example.org', last_login: '2026-01-02T00:00:00Z', loginIsKnown: true,
    });
    expect(people.find(({ id }) => id === 4)!.loginIsKnown).toBe(false);
  });
});

describe('permissions', () => {
  const siteAdmin = { id: 1, isSiteAdmin: true };
  const groupAdmin = { id: 1, isSiteAdmin: false };

  it('lets a site admin do everything to others, and not lock themselves out', () => {
    expect(permissions(person(2, { groups: [dogs] }), siteAdmin, groups)).toMatchObject({
      edit: true, signIn: true, remove: true, siteRole: true, groups: true, restore: false,
    });
    expect(permissions(person(1, { is_admin: true }), siteAdmin, groups)).toMatchObject({
      edit: false, signIn: false, remove: false, siteRole: false, groups: true,
    });
    expect(permissions(person(2, { is_admin: true }), siteAdmin, groups).groupRole(dogs.id)).toBe(false);
  });

  it('only lets a site admin restore someone who is deleted', () => {
    const deleted = person(2, { isDeleted: true });
    expect(permissions(deleted, siteAdmin, groups)).toMatchObject({
      edit: false, signIn: false, remove: false, siteRole: false, groups: false, restore: true,
    });
  });

  it.each([
    ['only in their group', { groups: [dogs] }, true, true],
    ['also in another group', { groups: [dogs, cats] }, true, false],
    ['an admin of another group', { groups: [dogs, cats], adminOf: [cats.id] }, false, false],
    ['a site admin', { groups: [dogs], is_admin: true }, false, false],
    ['in none of the groups they manage', { groups: [cats] }, false, false],
  ])('for a group admin, someone %s', (_, more, edit, control) => {
    const may = permissions(person(2, more), groupAdmin, [dogs]);
    expect(may).toMatchObject({ edit, signIn: control, remove: control, siteRole: false, restore: false });
    expect(may.groupRole(cats.id)).toBe(false);
  });
});

it('keeps the Mod Squad and Dogs together', () => {
  expect(toggleGroup([], modSquad.id, groups)).toEqual([modSquad.id, dogs.id]);
  expect(toggleGroup([dogs.id, modSquad.id, cats.id], dogs.id, groups)).toEqual([cats.id]);
  expect(toggleGroup([dogs.id, modSquad.id], modSquad.id, groups)).toEqual([dogs.id]);
  expect(toggleGroup([], dogs.id, groups)).toEqual([dogs.id]);
});

it('puts ticks on top of groups that changed meanwhile, and still keeps those two together', () => {
  // Dogs was unticked before the list knew about the Mod Squad.
  expect(withTicks([dogs.id, modSquad.id], { [dogs.id]: false }, groups)).toEqual([]);
  expect(withTicks([], { [dogs.id]: true, [modSquad.id]: true }, groups)).toEqual([dogs.id, modSquad.id]);
  expect(withTicks([cats.id], {}, groups)).toEqual([cats.id]);
  expect(withTicks([dogs.id], { [cats.id]: true, [dogs.id]: false }, groups)).toEqual([cats.id]);
  // Some accounts have the Mod Squad without Dogs, which nobody asked to change.
  expect(withTicks([modSquad.id], { [cats.id]: true }, groups)).toEqual([modSquad.id, cats.id]);
});

it('knows a lock that has run out', () => {
  const now = Date.parse('2026-01-02T12:00:00Z');
  expect(isLocked(person(1, { locked_until: '2026-01-02T12:20:00Z' }), now)).toBe(true);
  expect(isLocked(person(1, { locked_until: '2026-01-02T11:59:00Z' }), now)).toBe(false);
  expect(isLocked(person(1), now)).toBe(false);
});

describe('the filters', () => {
  const people = [
    person(1, { first_name: 'Lee', last_name: 'West', groups: [dogs], last_login: '2026-01-05T00:00:00Z' }),
    person(2, { first_name: 'Casey', last_name: 'Moss', groups: [cats], is_admin: true, phone_number: '555-0100', email: 'a@example.org', statistics: { comment_count: 9 } as UserStatistics }),
    person(3, { first_name: 'Alex', last_name: 'Reed', groups: [dogs, cats], locked_until: '2999-01-01T00:00:00Z', last_login: '2026-01-09T00:00:00Z' }),
    person(4, { first_name: 'Gone', isDeleted: true }),
  ];
  const ids = (filters: object) => showPeople(people, { ...NO_FILTERS, ...filters }).map(({ id }) => id);

  it.each([
    ['nothing, by name', {}, [3, 2, 1]],
    ['a last name', { search: ' moss ' }, [2]],
    ['a username', { search: '@user3' }, [3]],
    ['a phone number', { search: '0100' }, [2]],
    ['either group', { groups: [1, 3] }, [3, 2, 1]],
    ['one group', { groups: [1] }, [3, 1]],
    ['admins', { role: 'admin' }, [2]],
    ['not admins', { role: 'other' }, [3, 1]],
    ['locked', { locked: true }, [3]],
    ['deleted too', { deleted: true }, [3, 2, 4, 1]],
    ['email', { sort: 'email' }, [2, 1, 3]],
    ['last login', { sort: 'login' }, [3, 1, 2]],
    ['most active', { sort: 'active' }, [2, 3, 1]],
  ])('%s', (_, filters, expected) => expect(ids(filters)).toEqual(expected));

  it('stand in the address, without what makes no sense there', () => {
    const filters = { search: 'lee', groups: [1, 3], role: 'admin', locked: true, deleted: true, sort: 'login' } as const;
    expect(parsePeopleFilters(new URLSearchParams(peopleFilterParams({ ...filters, groups: [1, 3] })))).toEqual(filters);
    expect(peopleFilterParams(NO_FILTERS)).toEqual({});
    expect(parsePeopleFilters(new URLSearchParams('groups=1,x,-2,1&role=boss&locked=1&sort=age'))).toEqual({ ...NO_FILTERS, groups: [1] });
  });
});
