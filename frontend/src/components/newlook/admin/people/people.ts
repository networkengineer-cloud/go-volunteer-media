import { groupsApi, statisticsApi, userProfileApi, usersApi } from '../../../../api/client';
import type { Group, GroupMember, PaginatedResponse, User, UserStatistics } from '../../../../api/client';

export interface Person extends User {
  // Those that whoever is looking can know of.
  groups: Group[];
  // The groups they are an admin of.
  adminOf: number[];
  isDeleted: boolean;
  // Group admins aren't told when someone in another group last logged in.
  loginIsKnown: boolean;
  // For site admins only.
  statistics?: UserStatistics;
}

export interface Viewer {
  id: number;
  isSiteAdmin: boolean;
}

export interface People {
  people: Person[];
  // Every group for a site admin, for others their own.
  groups: Group[];
  // Those of them where the viewer decides who is in it, and as what.
  managed: Group[];
}

const PAGE = 100; // the most the API gives at once

async function allPages<T>(fetchPage: (page: { limit: number; offset: number }) => Promise<{ data: PaginatedResponse<T> }>): Promise<T[]> {
  const { data: first } = await fetchPage({ limit: PAGE, offset: 0 });
  const offsets = Array.from({ length: Math.ceil(first.total / PAGE) }, (_, page) => page * PAGE).slice(1);
  const rest = await Promise.all(offsets.map((offset) => fetchPage({ limit: PAGE, offset })));
  return [first, ...rest.map(({ data }) => data)].flatMap(({ data }) => data ?? []);
}

const byName = (a: Group, b: Group) => a.name.localeCompare(b.name);

const membersOf = async (group: Group) => {
  const { data } = await groupsApi.getMembers(group.id);
  // A deleted account is still in the list, without a name.
  return { group, members: (data ?? []).filter(({ username }) => username) };
};

const adminGroups = (memberships: { group: Group; members: GroupMember[] }[], userId: number) =>
  memberships
    .filter(({ members }) => members.some((member) => member.user_id === userId && member.is_group_admin))
    .map(({ group }) => group.id);

async function loadEveryone(signal: AbortSignal): Promise<People> {
  const [active, { data: deleted }, statistics, { data: groups }] = await Promise.all([
    allPages((page) => usersApi.getPage(page, signal)),
    usersApi.getDeleted(),
    allPages((page) => statisticsApi.getUserStatisticsPage(page, signal)),
    groupsApi.getAll(),
  ]);
  const memberships = await Promise.all((groups ?? []).map(membersOf));
  const statisticsOf = new Map(statistics.map((entry) => [entry.user_id, entry]));
  const person = (user: User, isDeleted: boolean): Person => ({
    ...user,
    groups: [...(user.groups ?? [])].sort(byName),
    adminOf: adminGroups(memberships, user.id),
    isDeleted,
    loginIsKnown: true,
    statistics: statisticsOf.get(user.id),
  });
  // Someone added meanwhile moves the rest to the next page, so it can have someone twice.
  const people = new Map([
    ...(deleted ?? []).map((user) => [user.id, person(user, true)] as const),
    ...active.map((user) => [user.id, person(user, false)] as const),
  ]);
  const all = [...(groups ?? [])].sort(byName);
  return { people: [...people.values()], groups: all, managed: all };
}

// A group admin sees who is in their own groups.
async function loadTeam(viewerId: number): Promise<People> {
  const { data } = await groupsApi.getAll();
  const groups = [...(data ?? [])].sort(byName);
  const memberships = await Promise.all(groups.map(membersOf));
  const managedIds = adminGroups(memberships, viewerId);

  const people = new Map<number, Person>();
  memberships.forEach(({ group, members }) => {
    const isManaged = managedIds.includes(group.id);
    members.forEach((member) => {
      const known = people.get(member.user_id);
      people.set(member.user_id, {
        id: member.user_id,
        public_id: member.public_id ?? '',
        username: member.username,
        first_name: member.first_name,
        last_name: member.last_name,
        is_admin: member.is_site_admin,
        // Each group tells as much as the viewer may know there.
        email: member.email || known?.email || '',
        phone_number: member.phone_number || known?.phone_number,
        last_login: member.last_login ?? known?.last_login,
        requires_password_setup: member.requires_password_setup ?? known?.requires_password_setup,
        loginIsKnown: isManaged || (known?.loginIsKnown ?? false),
        groups: [...(known?.groups ?? []), group],
        adminOf: adminGroups(memberships, member.user_id),
        isDeleted: false,
      });
    });
  });
  return { people: [...people.values()], groups, managed: groups.filter(({ id }) => managedIds.includes(id)) };
}

export const loadPeople = (viewer: Viewer, signal: AbortSignal) =>
  viewer.isSiteAdmin ? loadEveryone(signal) : loadTeam(viewer.id);

// Someone's details as they are now, which they can have changed themselves
// since the list loaded. To a group admin a profile doesn't show what the person
// hides, but the members of a group they manage do.
export async function currentDetails(person: Person, isSiteAdmin: boolean, managed: Group[]) {
  if (isSiteAdmin) return (await userProfileApi.getProfile(person.id)).data;
  const shared = person.groups.find(({ id }) => managed.some((group) => group.id === id));
  const { data } = await groupsApi.getMembers(shared!.id);
  const member = data.find(({ user_id }) => user_id === person.id);
  if (!member) throw new Error(`Not in group ${shared!.id} anymore`);
  return member;
}

export const isLocked = (person: User, now = Date.now()) =>
  Boolean(person.locked_until) && new Date(person.locked_until!).getTime() > now;

export const neverLoggedIn = (person: Person) => person.loginIsKnown && !person.last_login;

// What the viewer may do to someone's account, as far as the page can tell.
// The server decides, with groups the viewer may not know of (internal/authz).
export function permissions(person: Person, viewer: Viewer, managed: Group[]) {
  const isMe = person.id === viewer.id;
  const manages = (groupId: number) => managed.some(({ id }) => id === groupId);
  const mayManage = viewer.isSiteAdmin || (
    !person.is_admin && person.groups.some(({ id }) => manages(id)) && person.adminOf.every(manages)
  );
  // Setting a password or deleting someone reaches all their groups.
  const mayControl = mayManage && (viewer.isSiteAdmin || person.groups.every(({ id }) => manages(id)));
  const isActive = !person.isDeleted;
  return {
    // Their own details and password are in My settings.
    edit: isActive && !isMe && mayManage,
    signIn: isActive && !isMe && mayControl,
    remove: isActive && !isMe && mayControl,
    // Taking the admin role from yourself can't be undone by yourself.
    siteRole: isActive && !isMe && viewer.isSiteAdmin,
    groups: isActive && (viewer.isSiteAdmin || (!isMe && person.groups.some(({ id }) => manages(id)))),
    // A site admin is one in every group anyway.
    groupRole: (groupId: number) => isActive && !isMe && !person.is_admin && manages(groupId),
    restore: person.isDeleted && viewer.isSiteAdmin,
  };
}

// The Mod Squad is part of Dogs, so one brings the other, or takes it along,
// as on today's page.
export function toggleGroup(chosen: number[], groupId: number, groups: Group[]): number[] {
  const named = (name: string) => groups.find((group) => group.name.toLowerCase() === name)?.id;
  const dogs = named('dogs');
  const modSquad = named('modsquad');
  if (chosen.includes(groupId)) {
    const goes = groupId === dogs ? [groupId, modSquad] : [groupId];
    return chosen.filter((id) => !goes.includes(id));
  }
  const comes = groupId === modSquad && dogs !== undefined ? [groupId, dogs] : [groupId];
  return [...new Set([...chosen, ...comes])];
}
