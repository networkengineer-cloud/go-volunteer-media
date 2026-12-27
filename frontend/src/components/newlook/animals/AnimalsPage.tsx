import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { animalsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import {
  animalFilterParams, CURRENT_STATUSES, hasStatus, matchesFilters, needsArchived, parseAnimalFilters,
} from '../../../utils/animalFilters';
import type { AnimalFilters, AnimalShow } from '../../../utils/animalFilters';
import { todayInZone } from '../../../utils/shelterTime';
import SkeletonLoader from '../../SkeletonLoader';
import HeaderAction from '../HeaderAction';
import { FilterIcon, PlusIcon, SearchIcon } from '../icons';
import { usePagedList } from '../usePagedList';
import AnimalFilterSheet from './AnimalFilterSheet';
import AnimalRow from './AnimalRow';
import '../controls.css';
import './Animals.css';

// The other choices are in the filter.
const CHIPS: [AnimalShow, string][] = [['active', 'Active'], ['available', 'Available'], ['bite_quarantine', 'Quarantine']];

interface AnimalsPageProps {
  groupId: number;
  canManage: boolean;
  // The site admin's "Viewing as" control.
  viewingAs?: React.ReactNode;
}

// A group's animals in the new look. It needs a key by group.
const AnimalsPage: React.FC<AnimalsPageProps> = ({ groupId, canManage, viewingAs }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const today = todayInZone(useShelterTimeZone());
  const showDays = useAuth().user?.show_length_of_stay ?? false;
  const address = parseAnimalFilters(searchParams);
  const [filtering, setFiltering] = useState(false);

  // Typed here, and in the address once the field loses the focus, so that Back
  // from an animal still has it. A changed address, like after a tap on the
  // Animals tab, changes the field.
  const [name, setName] = useState(address.name);
  const [addressName, setAddressName] = useState(address.name);
  if (addressName !== address.name) {
    setAddressName(address.name);
    setName(address.name);
  }
  const filters: AnimalFilters = { ...address, name };
  // Replaces the address, so that Back leaves the page.
  const change = (changes: Partial<AnimalFilters>) =>
    setSearchParams({ view: 'animals', ...animalFilterParams({ ...filters, ...changes }) }, { replace: true });

  const includesArchived = needsArchived(filters.show);
  // Everything at once, as the API has no pages for this. It remembers the place on the page.
  const { page, error, reload } = usePagedList({
    source: `${groupId} ${includesArchived}`,
    fetchPage: async ({ signal }) => {
      const { data } = await animalsApi.getAll(groupId, includesArchived ? 'all' : CURRENT_STATUSES.join(','), '', { signal });
      const items = [...data].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id);
      return { items, total: items.length, hasMore: false };
    },
    keyOf: (animal: Animal) => animal.id,
  });
  const animals = page?.items ?? null;
  const shown = animals?.filter((animal) => matchesFilters(animal, filters)) ?? [];

  const namesake = ({ id, name }: Animal) => {
    const same = animals?.filter((other) => other.name.toLowerCase() === name.toLowerCase()).map((other) => other.id).sort((a, b) => a - b) ?? [];
    return same.length > 1 ? `${same.indexOf(id) + 1} of ${same.length}` : undefined;
  };

  const filterCount = filters.tags.length + (CHIPS.some(([show]) => show === filters.show) ? 0 : 1);
  const isFiltered = filters.show !== 'active' || filters.tags.length > 0 || name.trim() !== '';

  return (
    <div className="nl-page nl-animals">
      {viewingAs}
      <h1 className="nl-visually-hidden">Animals</h1>

      <div className="nl-animals__top">
        <label className="nl-animals__search">
          <SearchIcon />
          <input
            type="search"
            className="nl-field__input"
            placeholder="Search by name"
            aria-label="Search by name"
            autoComplete="off"
            enterKeyHint="search"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name.trim() !== address.name && change({})}
            // Closes a phone's keyboard, which covers the list.
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        </label>
        <button type="button" className="nl-button" aria-haspopup="dialog" onClick={() => setFiltering(true)}>
          <FilterIcon />
          {filterCount > 0 ? `Filter · ${filterCount}` : 'Filter'}
        </button>
        {canManage && <HeaderAction label="Add animal" icon={<PlusIcon />} to={`/groups/${groupId}/animals/new`} />}
      </div>

      <div className="nl-animals__chips" role="group" aria-label="Status">
        {CHIPS.map(([show, label]) => (
          <button
            key={show}
            type="button"
            className="nl-filter-chip"
            aria-pressed={filters.show === show}
            onClick={() => change({ show })}
          >
            {label}{animals && ` ${animals.filter((animal) => hasStatus(animal, show)).length}`}
          </button>
        ))}
      </div>
      <span role="status" className="nl-visually-hidden">
        {animals && `${shown.length} ${shown.length === 1 ? 'animal' : 'animals'}`}
      </span>

      {error ? (
        <div className="nl-card nl-animals__message">
          <p>Couldn't load the animals. {error}</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !animals ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={5} /></div>
      ) : shown.length > 0 ? (
        <ul className="nl-animals__list">
          {shown.map((animal) => (
            <AnimalRow
              key={animal.id}
              groupId={groupId}
              animal={animal}
              namesake={namesake(animal)}
              today={today}
              showDays={showDays}
            />
          ))}
        </ul>
      ) : (
        <div className="nl-card nl-animals__message">
          <p>{isFiltered ? 'No animals match.' : 'No active animals in this group.'}</p>
          {name.trim() && filters.show !== 'all' ? (
            <button type="button" className="nl-button" onClick={() => change({ show: 'all', tags: [] })}>
              Search all animals, also archived
            </button>
          ) : isFiltered && (
            <button type="button" className="nl-button" onClick={() => change({ show: 'active', tags: [], name: '' })}>
              Show the active animals
            </button>
          )}
        </div>
      )}

      {filtering && (
        <AnimalFilterSheet
          filters={filters}
          animals={animals}
          includesArchived={includesArchived}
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

export default AnimalsPage;
