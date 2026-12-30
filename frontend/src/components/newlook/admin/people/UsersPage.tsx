import React, { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../../../hooks/useAuth';
import { useShellTitle } from '../../../../hooks/useShellTitle';
import { formatDisplayName } from '../../../../utils/formatName';
import SkeletonLoader from '../../../SkeletonLoader';
import HeaderAction from '../../HeaderAction';
import { FilterIcon, PlusIcon } from '../../icons';
import ListTop from '../../ListTop';
import Notice from '../../Notice';
import { useGoBack } from '../../useGoBack';
import { useIsDesktop } from '../../useIsDesktop';
import { useLoad } from '../../useLoad';
import { countFilters, groupNames, NO_FILTERS, parsePeopleFilters, peopleFilterParams, showPeople, SORTS } from './filters';
import type { PeopleFilters } from './filters';
import { loadPeople } from './people';
import PeopleFilterSheet from './PeopleFilterSheet';
import PeopleList from './PeopleList';
import PersonView from './PersonView';
import '../../controls.css';
import '../../ListPage.css';
import '../Admin.css';
import './People.css';

// Everyone's accounts for site admins, and for group admins who is in their
// groups. The person that is open is in the address: a page on phones, and
// beside the list on desktop.
const UsersPage: React.FC = () => {
  const { user, isAdmin } = useAuth();
  const isDesktop = useIsDesktop();
  const goBack = useGoBack();
  const viewerId = user?.id ?? 0;
  const viewer = { id: viewerId, isSiteAdmin: isAdmin };
  const title = isAdmin ? 'Users' : 'Manage members';

  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const { data, failed, missed } = useLoad(
    useCallback((signal) => loadPeople({ id: viewerId, isSiteAdmin: isAdmin }, signal), [viewerId, isAdmin]),
    version,
  );

  const [searchParams, setSearchParams] = useSearchParams();
  const address = parsePeopleFilters(searchParams);
  const openId = Number(searchParams.get('person')) || null;
  const [filtering, setFiltering] = useState(false);

  // Typed here, and in the address once the field loses the focus.
  const [search, setSearch] = useState(address.search);
  const [addressSearch, setAddressSearch] = useState(address.search);
  if (addressSearch !== address.search) {
    setAddressSearch(address.search);
    setSearch(address.search);
  }
  const filters: PeopleFilters = { ...address, search };
  const params = (changes: Partial<PeopleFilters>, person: number | null): Record<string, string> => ({
    ...peopleFilterParams({ ...filters, ...changes }),
    ...(person !== null && { person: String(person) }),
  });
  // Replaces the address, so that Back leaves the page.
  const change = (changes: Partial<PeopleFilters>) => setSearchParams(params(changes, openId), { replace: true });

  const people = data?.people ?? [];
  const open = people.find(({ id }) => id === openId);
  const onList = isDesktop || openId === null;
  useShellTitle(onList ? title : open && formatDisplayName(open));

  const shown = showPeople(people, filters);
  const all = people.filter(({ isDeleted }) => filters.deleted || !isDeleted).length;
  const filterCount = countFilters(filters);
  const isFiltered = filterCount > 0 || search.trim() !== '';
  const total = `${all} ${all === 1 ? 'person' : 'people'}`;
  const inGroups = data && groupNames(filters.groups, data.groups);

  const missing = (
    <div className="nl-card nl-list__message">
      <p>This person isn't here. {isAdmin ? 'The link may be wrong.' : 'They may have left your groups.'}</p>
      <Link to="/users" replace className="nl-text-button">See everyone</Link>
    </div>
  );
  const person = open && data ? (
    <PersonView
      key={open.id}
      person={open}
      viewer={viewer}
      managed={data.managed}
      isDesktop={isDesktop}
      onChanged={reload}
      onGone={() => {
        if (isDesktop) setSearchParams(params({}, null), { replace: true });
        else goBack('/users');
      }}
    />
  ) : missing;

  const top = (
    <ListTop
      title={title}
      count={data ? (shown.length < all ? `Showing ${shown.length} of ${total}` : total) + (inGroups ? ` · ${inGroups}` : '') : undefined}
      about={isFiltered ? undefined : `${isAdmin ? '' : ' in your groups'}. Click someone to see what you can do.`}
      action={isAdmin || (data && data.managed.length > 0) ? (
        <HeaderAction label="Add user" shortLabel="Add" icon={<PlusIcon />} to="/users/new" />
      ) : undefined}
      filter={
        <>
          <button
            type="button"
            className={`nl-button ${filterCount > 0 ? 'nl-admin-list__filter--on' : ''}`}
            aria-haspopup="dialog"
            onClick={() => setFiltering(true)}
          >
            <FilterIcon />
            {filterCount > 0 ? `Filter · ${filterCount}` : 'Filter'}
          </button>
          {isDesktop && <span className="nl-card__meta nl-admin-list__sorted">Sorted by {SORTS[filters.sort].toLowerCase()}</span>}
        </>
      }
      search={{
        label: isDesktop ? 'Name, username or email' : 'Search people',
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
      <p>{isFiltered ? 'Nobody matches.' : 'Nobody is in your groups yet.'}</p>
      {isFiltered && (
        <button type="button" className="nl-button" onClick={() => change({ ...NO_FILTERS, sort: filters.sort })}>Show everyone</button>
      )}
    </div>
  ) : (
    <PeopleList
      people={shown}
      viewerId={viewerId}
      isDesktop={isDesktop}
      chosenId={openId}
      pathTo={({ id }) => `/users?${new URLSearchParams(params({}, id))}`}
    />
  );

  return (
    <div className="nl-page nl-list nl-admin-list nl-accounts">
      {missed && (
        <Notice tone="okay">
          <p>Couldn't refresh this page, so it may be out of date.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {failed ? (
        <div className="nl-card nl-list__message" role="alert">
          <p>Couldn't load the people. Check your connection.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !data ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={6} /></div>
      ) : (
        // One structure for both sizes, so that turning a tablet keeps what is open.
        <>
          {onList && top}
          <div className="nl-admin-list__columns">
            {onList && list}
            {(isDesktop || openId !== null) && (
              <div className="nl-admin-list__beside">
                {openId === null
                  ? <div className="nl-card nl-list__message"><p>Choose someone in the list to see their account.</p></div>
                  : person}
              </div>
            )}
          </div>
        </>
      )}

      {filtering && data && (
        <PeopleFilterSheet
          filters={filters}
          people={people}
          groups={data.groups}
          isSiteAdmin={isAdmin}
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

export default UsersPage;
