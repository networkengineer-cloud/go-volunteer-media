import React, { useCallback, useContext, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ShellHeaderContext } from '../../../../contexts/ShellHeaderContext';
import { useShellTitle } from '../../../../hooks/useShellTitle';
import SkeletonLoader from '../../../SkeletonLoader';
import HeaderAction from '../../HeaderAction';
import { FilterIcon, PlusIcon } from '../../icons';
import ListTop from '../../ListTop';
import Notice from '../../Notice';
import { useGoBack } from '../../useGoBack';
import { useIsDesktop } from '../../useIsDesktop';
import { useLoad } from '../../useLoad';
import { groupFilterParams, parseGroupFilters, showGroups, SORTS } from './filters';
import type { GroupFilters } from './filters';
import GroupForm from './GroupForm';
import { loadGroups } from './groups';
import GroupsFilterSheet from './GroupsFilterSheet';
import GroupsList from './GroupsList';
import '../../controls.css';
import '../../ListPage.css';
import '../Admin.css';
import './Groups.css';

// Every group, for site admins. The one that is open is in the address: a page
// on phones, and beside the list on desktop.
const GroupsPage: React.FC = () => {
  const isDesktop = useIsDesktop();
  const goBack = useGoBack();
  const { refreshGroups } = useContext(ShellHeaderContext);

  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const { data, failed, missed } = useLoad(loadGroups, version);

  const [searchParams, setSearchParams] = useSearchParams();
  const address = parseGroupFilters(searchParams);
  const openId = Number(searchParams.get('group')) || null;
  const [filtering, setFiltering] = useState(false);

  // Typed here, and in the address once the field loses the focus.
  const [search, setSearch] = useState(address.search);
  const [addressSearch, setAddressSearch] = useState(address.search);
  if (addressSearch !== address.search) {
    setAddressSearch(address.search);
    setSearch(address.search);
  }
  const filters: GroupFilters = { ...address, search };
  const params = (changes: Partial<GroupFilters>, group: number | null): Record<string, string> => ({
    ...groupFilterParams({ ...filters, ...changes }),
    ...(group !== null && { group: String(group) }),
  });
  // Replaces the address, so that Back leaves the page.
  const change = (changes: Partial<GroupFilters>) => setSearchParams(params(changes, openId), { replace: true });

  // On desktop one click opens another group, and would lose what was typed.
  const isUnsaved = useRef(false);
  const [refused, setRefused] = useState(0);
  const onUnsaved = useCallback((unsaved: boolean) => {
    isUnsaved.current = unsaved;
    if (!unsaved) setRefused(0);
  }, []);
  const mayOpen = ({ id }: { id: number }) => {
    if (id === openId || !isUnsaved.current) return true;
    setRefused((times) => times + 1);
    return false;
  };

  const groups = data ?? [];
  const open = groups.find(({ id }) => id === openId);
  const onList = isDesktop || openId === null;
  useShellTitle(onList ? 'Groups' : open?.name);

  const shown = showGroups(groups, filters);
  const isFiltered = filters.activity !== 'all' || search.trim() !== '';
  const total = `${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`;
  const count = shown.length < groups.length ? `Showing ${shown.length} of ${total}` : total;
  const sorted = `sorted by ${SORTS[filters.sort].toLowerCase()}${filters.reversed ? ', reversed' : ''}`;

  const close = () => {
    if (isDesktop) setSearchParams(params({}, null), { replace: true });
    else goBack('/admin/groups');
  };

  const top = (
    <ListTop
      title="Groups"
      count={data ? (isDesktop ? count : `${count}, ${sorted}`) : undefined}
      about={isFiltered ? undefined : '. Click one to change it.'}
      action={<HeaderAction label="Add group" shortLabel="Add" icon={<PlusIcon />} to="/admin/groups/new" />}
      filter={
        <>
          <button
            type="button"
            className={`nl-button ${filters.activity !== 'all' ? 'nl-admin-list__filter--on' : ''}`}
            aria-haspopup="dialog"
            onClick={() => setFiltering(true)}
          >
            <FilterIcon />
            {filters.activity !== 'all' ? 'Filter · 1' : 'Filter'}
          </button>
          {isDesktop && <span className="nl-card__meta nl-admin-list__sorted">S{sorted.slice(1)}</span>}
        </>
      }
      search={{
        label: 'Search groups',
        value: search,
        onChange: setSearch,
        onBlur: () => {
          if (search.trim() !== address.search) change({});
        },
      }}
    />
  );
  const list = shown.length === 0 ? (
    <div className="nl-card nl-list__message">
      <p>{isFiltered ? 'No group matches.' : 'There are no groups yet.'}</p>
      {isFiltered && (
        <button type="button" className="nl-button" onClick={() => change({ search: '', activity: 'all' })}>Show all groups</button>
      )}
    </div>
  ) : (
    <GroupsList
      groups={shown}
      isDesktop={isDesktop}
      chosenId={openId}
      pathTo={({ id }) => `/admin/groups?${new URLSearchParams(params({}, id))}`}
      mayOpen={mayOpen}
    />
  );
  const beside = openId === null ? (
    <div className="nl-card nl-list__message"><p>Choose a group in the list to change it.</p></div>
  ) : open ? (
    <GroupForm
      key={open.id}
      group={open}
      others={groups.filter(({ id }) => id !== open.id)}
      onUnsaved={onUnsaved}
      refusals={refused}
      onChanged={() => {
        reload();
        refreshGroups();
      }}
      onSaved={() => {
        if (!isDesktop) close();
      }}
      onDeleted={close}
      onCancel={close}
    />
  ) : (
    <div className="nl-card nl-list__message">
      <p>This group isn't here. It may have been deleted.</p>
      <Link to="/admin/groups" replace className="nl-text-button">See all groups</Link>
    </div>
  );

  return (
    <div className="nl-page nl-list nl-admin-list nl-groups">
      {missed && (
        <Notice tone="okay">
          <p>Couldn't refresh this page, so it may be out of date.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {onList && !missed && groups.some(({ stats }) => !stats) && (
        <Notice tone="okay">
          <p>Couldn't load how many members, animals and notes there are, so filtering and sorting by them doesn't work.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {failed ? (
        <div className="nl-card nl-list__message" role="alert">
          <p>Couldn't load the groups. Check your connection.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !data ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={4} /></div>
      ) : (
        // One structure for both sizes, so that turning a tablet keeps what is typed.
        <>
          {onList && top}
          <div className="nl-admin-list__columns">
            {onList && list}
            {(isDesktop || openId !== null) && <div className="nl-admin-list__beside">{beside}</div>}
          </div>
        </>
      )}

      {filtering && data && (
        <GroupsFilterSheet
          filters={filters}
          groups={groups}
          onApply={(next) => {
            setFiltering(false);
            change(next);
          }}
          onClose={() => setFiltering(false)}
        />
      )}
    </div>
  );
};

export default GroupsPage;
