import type { GroupMember } from '../../../api/client';
import { formatDisplayName } from '../../../utils/formatName';

// Which members the list shows, as it stands in the address, next to ?view=members.
export interface MemberFilters {
  search: string;
  admins: boolean;
  tags: number[]; // a member with any of these
}

export const isAdminHere = (member: GroupMember) => member.is_group_admin || member.is_site_admin;

export const rolesOf = (member: GroupMember) => [
  ...(member.is_site_admin ? ['Site admin'] : []),
  ...(member.is_group_admin ? ['Group admin'] : []),
];

// "Alex R.", or "Alex R. (@alexr2)" when the group has another.
export const nameAmong = (member: GroupMember, members: GroupMember[]) => {
  const name = formatDisplayName(member);
  const isShared = members.some((other) => other.user_id !== member.user_id && formatDisplayName(other) === name);
  return isShared ? `${name} (@${member.username})` : name;
};

// Finds people by whatever the list shows of them, and their whole name.
export function matchesMember(member: GroupMember, { search, admins, tags }: MemberFilters): boolean {
  const text = [
    formatDisplayName(member), `${member.first_name ?? ''} ${member.last_name ?? ''}`, member.username, member.email, member.phone_number, ...rolesOf(member),
    ...member.skill_tags.map(({ name }) => name),
  ].join('\n').toLowerCase();
  return (
    text.includes(search.trim().toLowerCase()) &&
    (!admins || isAdminHere(member)) &&
    (tags.length === 0 || member.skill_tags.some(({ id }) => tags.includes(id)))
  );
}

// Someone may have typed or shortened the address, so whatever isn't a filter is left out.
export function parseMemberFilters(params: URLSearchParams): MemberFilters {
  const tags = (params.get('tags') ?? '').split(',').filter((id) => /^[1-9]\d{0,8}$/.test(id)).map(Number);
  return { search: params.get('search') ?? '', admins: params.get('role') === 'admin', tags: [...new Set(tags)] };
}

// The other way round.
export function memberFilterParams({ search, admins, tags }: MemberFilters): Record<string, string> {
  return {
    ...(search.trim() && { search: search.trim() }),
    ...(admins && { role: 'admin' }),
    ...(tags.length > 0 && { tags: tags.join(',') }),
  };
}
