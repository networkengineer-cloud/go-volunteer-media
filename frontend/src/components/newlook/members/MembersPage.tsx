import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { groupsApi } from '../../../api/client';
import type { Group, GroupMember } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { formatDisplayName } from '../../../utils/formatName';
import { memberTagsPath } from '../../../utils/groupView';
import SkeletonLoader from '../../SkeletonLoader';
import HeaderAction from '../HeaderAction';
import { FilterIcon, PlusIcon } from '../icons';
import ListTop from '../ListTop';
import Notice from '../Notice';
import { useIsDesktop } from '../useIsDesktop';
import { usePagedList } from '../usePagedList';
import { isAdminHere, matchesMember, nameAmong, memberFilterParams, parseMemberFilters } from './filters';
import type { MemberFilters } from './filters';
import MemberFilterSheet from './MemberFilterSheet';
import MemberRow from './MemberRow';
import MemberTagsSheet from './MemberTagsSheet';
import '../controls.css';
import '../ListPage.css';
import './Members.css';

interface MembersPageProps {
  group: Group;
  userId: number;
  canManage: boolean;
  // The site admin's "Viewing as" control.
  viewingAs?: React.ReactNode;
}

// A group's members in the new look. It needs a key by group.
const MembersPage: React.FC<MembersPageProps> = ({ group, userId, canManage, viewingAs }) => {
  const { isAdmin } = useAuth();
  const isDesktop = useIsDesktop();
  const [searchParams, setSearchParams] = useSearchParams();
  const address = parseMemberFilters(searchParams);
  const [filtering, setFiltering] = useState(false);
  const [tagging, setTagging] = useState<GroupMember | null>(null);

  // Typed here, and in the address once the field loses the focus, so that Back
  // from a profile still has it.
  const [search, setSearch] = useState(address.search);
  const [addressSearch, setAddressSearch] = useState(address.search);
  if (addressSearch !== address.search) {
    setAddressSearch(address.search);
    setSearch(address.search);
  }
  const filters: MemberFilters = { ...address, search };
  // Replaces the address, so that Back leaves the page.
  const change = (changes: Partial<MemberFilters>) =>
    setSearchParams({ view: 'members', ...memberFilterParams({ ...filters, ...changes }) }, { replace: true });

  // Everyone at once, as the API has no pages for this. It remembers the place on the page.
  const { page, error, reload } = usePagedList({
    source: String(group.id),
    fetchPage: async () => {
      const [{ data: members }, { data: tags }] = await Promise.all([
        groupsApi.getMembers(group.id),
        groupsApi.getUserSkillTags(group.id),
      ]);
      // The admins first, as they are who people look for.
      // A deleted account is still in the list, without a name.
      const items = (members ?? []).filter(({ username }) => username).sort(
        (a, b) =>
          Number(isAdminHere(b)) - Number(isAdminHere(a)) ||
          formatDisplayName(a).localeCompare(formatDisplayName(b), undefined, { sensitivity: 'base' }) ||
          a.username.localeCompare(b.username),
      );
      return { items, total: items.length, hasMore: false, tags };
    },
    keyOf: (member: GroupMember) => member.user_id,
  });
  const members = page?.items;
  const shown = members?.filter((member) => matchesMember(member, filters)) ?? [];
  const filterCount = filters.tags.length + Number(filters.admins);
  const isFiltered = filterCount > 0 || search.trim() !== '';

  const [one, many] = isDesktop ? ['person', 'people'] : ['member', 'members'];
  const total = members && `${members.length} ${members.length === 1 ? one : many}`;

  const rows = shown.map((member) => (
    <MemberRow
      key={member.user_id}
      member={member}
      name={nameAmong(member, members ?? [])}
      isMe={member.user_id === userId}
      isDesktop={isDesktop}
      onTags={canManage ? () => setTagging(member) : undefined}
      // Your own account is in My settings, and only site admins manage each other.
      canManage={canManage && member.user_id !== userId && (isAdmin || !member.is_site_admin)}
    />
  ));

  return (
    <div className="nl-page nl-list nl-members">
      {viewingAs}
      <ListTop
        title="Members"
        count={isFiltered && members ? `${shown.length} of ${total}` : total}
        about={` in ${group.name}. ${
          canManage ? "You see everyone's email and phone, as an admin." : 'Email and phone show only when someone shares them.'
        }`}
        action={canManage && (
          <div className="nl-members__tools">
            <Link to={memberTagsPath(group.id)} className={isDesktop ? 'nl-button' : 'nl-text-button'}>Manage member tags</Link>
            <HeaderAction label="Add user" shortLabel="Add" icon={<PlusIcon />} to="/users/new" />
          </div>
        )}
        // On phones the search does, as it finds tags too, unless the address has a filter.
        filter={(isDesktop || filterCount > 0) && (
          <button type="button" className="nl-button" aria-haspopup="dialog" disabled={!members} onClick={() => setFiltering(true)}>
            <FilterIcon />
            {filterCount > 0 ? `Filter · ${filterCount}` : 'Filter'}
          </button>
        )}
        search={{
          label: 'Search members',
          value: search,
          onChange: setSearch,
          onBlur: () => {
            if (search.trim() !== address.search) change({});
          },
        }}
      />

      {members && error && (
        <Notice tone="okay">
          <p>Couldn't refresh this page, so it may be out of date.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {!members && error ? (
        <div className="nl-card nl-list__message" role="alert">
          <p>Couldn't load the members. {error}</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !members ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={5} /></div>
      ) : shown.length === 0 ? (
        <div className="nl-card nl-list__message">
          <p>{isFiltered ? 'No members match.' : 'This group has no members yet.'}</p>
          {isFiltered && (
            <button type="button" className="nl-button" onClick={() => change({ search: '', admins: false, tags: [] })}>Show everyone</button>
          )}
        </div>
      ) : isDesktop ? (
        <div className="nl-list__rows nl-members__scroller">
          <table className="nl-members__table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Tags</th>
                <th scope="col">Contact</th>
                <th scope="col"><span className="nl-visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>{rows}</tbody>
          </table>
        </div>
      ) : (
        <ul className="nl-list__rows">{rows}</ul>
      )}

      {filtering && members && page && (
        <MemberFilterSheet
          filters={filters}
          members={members}
          tags={page.tags}
          onApply={(next) => {
            setFiltering(false);
            change(next);
          }}
          onClose={() => setFiltering(false)}
        />
      )}
      {tagging && page && (
        <MemberTagsSheet groupId={group.id} member={tagging} name={nameAmong(tagging, page.items)} tags={page.tags} onSaved={reload} onClose={() => setTagging(null)} />
      )}
    </div>
  );
};

export default MembersPage;
