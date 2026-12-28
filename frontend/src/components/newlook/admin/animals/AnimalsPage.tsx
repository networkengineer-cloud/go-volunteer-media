import React, { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { animalsApi } from '../../../../api/client';
import type { Animal } from '../../../../api/client';
import { useAuth } from '../../../../hooks/useAuth';
import { useShelterTimeZone } from '../../../../hooks/useShelterTimeZone';
import { todayInZone } from '../../../../utils/shelterTime';
import SkeletonLoader from '../../../SkeletonLoader';
import BottomSheet from '../../BottomSheet';
import { download } from '../../download';
import HeaderAction from '../../HeaderAction';
import { FilterIcon, MoreIcon } from '../../icons';
import Notice from '../../Notice';
import SearchField from '../../SearchField';
import { useIsDesktop } from '../../useIsDesktop';
import { useLoad } from '../../useLoad';
import { loadManagedGroups } from '../managedGroups';
import { useChange } from '../useChange';
import { useKeptFocus } from '../useKeptFocus';
import { count, countAnimals, filterParams, inDays, isShown, parseFilters, showLabel } from './adminAnimals';
import type { AdminAnimalFilters } from './adminAnimals';
import { AdminFilterSheet, BulkSheet, ImportSheet } from './AnimalSheets';
import type { BulkChange } from './AnimalSheets';
import AnimalsList from './AnimalsList';
import '../../controls.css';
import '../../ListPage.css';
import '../Admin.css';
import './Animals.css';

const Tile: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="nl-card nl-admin__tile"><dt>{label}</dt><dd>{value}</dd></div>
);

// The animals of every group that the viewer is an admin of, to change many at once.
const AnimalsPage: React.FC = () => {
  const { isAdmin } = useAuth();
  const isDesktop = useIsDesktop();
  const today = todayInZone(useShelterTimeZone());

  const [version, setVersion] = useState(0);
  const reload = () => setVersion((v) => v + 1);
  const load = useCallback(async () => {
    const [{ data }, groups] = await Promise.all([animalsApi.getAllForAdmin(), loadManagedGroups(isAdmin)]);
    const animals = [...(data ?? [])].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id - b.id);
    return { animals, groups };
  }, [isAdmin]);
  const { data, failed, missed } = useLoad(load, version);

  const countRef = useKeptFocus<HTMLSpanElement>(data);

  const [searchParams, setSearchParams] = useSearchParams();
  const address = parseFilters(searchParams);
  // Typed here, and in the address once the field loses the focus.
  const [name, setName] = useState(address.name);
  const [addressName, setAddressName] = useState(address.name);
  if (addressName !== address.name) {
    setAddressName(address.name);
    setName(address.name);
  }
  const filters: AdminAnimalFilters = { ...address, name };
  // Replaces the address, so that Back leaves the page.
  const change = (changes: Partial<AdminAnimalFilters>) => setSearchParams(filterParams({ ...filters, ...changes }), { replace: true });

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<BulkChange | 'filter' | 'more' | 'import' | null>(null);
  const close = () => setOpen(null);
  const exporting = useChange(() => {});

  const animals = data?.animals ?? [];
  const groups = data?.groups ?? [];
  const chosenGroup = groups.find(({ id }) => id === filters.group);
  const inGroup = animals.filter(({ group_id }) => filters.group === null || group_id === filters.group);
  const shown = animals.filter((animal) => isShown(animal, filters));
  // Someone else may have deleted one.
  const selected = animals.filter(({ id }) => selectedIds.has(id));
  const hidden = selected.filter((animal) => !shown.includes(animal)).length;
  const numbers = countAnimals(inGroup, today);

  const select = ({ id }: Animal) => setSelectedIds((before) => {
    const next = new Set(before);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const allSelected = shown.length > 0 && shown.every(({ id }) => selectedIds.has(id));
  const selectAll = () => setSelectedIds((before) => {
    const next = new Set(before);
    shown.forEach(({ id }) => (allSelected ? next.delete(id) : next.add(id)));
    return next;
  });

  const exportAs = (file: 'animals' | 'notes') => {
    close();
    exporting.run(
      async () => {
        const { data: csv } = await (file === 'animals' ? animalsApi.exportCSV : animalsApi.exportCommentsCSV)(chosenGroup?.id);
        download(csv, `${[chosenGroup?.name, file].filter(Boolean).join('-')}.csv`);
      },
      { done: `The ${file} are in your downloads`, failed: `The ${file} weren't exported.` },
    );
  };
  const exported = `Exports have every animal${chosenGroup ? ` in ${chosenGroup.name}` : ''}, also archived ones.`;
  const files = (
    <>
      <button type="button" className="nl-button" disabled={exporting.busy} onClick={() => exportAs('notes')}>Export notes</button>
      <button type="button" className="nl-button" disabled={exporting.busy} onClick={() => exportAs('animals')}>Export animals</button>
      <button type="button" className={`nl-button ${isDesktop ? 'nl-button--main' : ''}`} onClick={() => setOpen('import')}>Import CSV</button>
    </>
  );

  const bar = selected.length > 0 && (
    <section className="nl-admin-animals__bar" aria-label="Selected animals">
      <strong role="status">
        {selected.length} selected{hidden > 0 && <span className="nl-admin-animals__hidden"> · {hidden} not in this list</span>}
      </strong>
      <button type="button" className="nl-text-button" onClick={() => setSelectedIds(new Set())}>Clear</button>
      <div className="nl-admin-animals__changes">
        <button type="button" className={`nl-button ${isDesktop ? '' : 'nl-button--main'}`} onClick={() => setOpen('status')}>Change status</button>
        {groups.length > 1 && (
          <button type="button" className="nl-button" onClick={() => setOpen('move')}>{isDesktop ? 'Move to group' : 'Move'}</button>
        )}
        <button type="button" className="nl-button nl-admin-animals__archive" onClick={() => setOpen('archive')}>Archive</button>
      </div>
    </section>
  );

  return (
    <div className={`nl-page nl-list nl-admin-list nl-admin-animals ${bar ? 'nl-admin-animals--selecting' : ''}`}>
      {isDesktop ? (
        <div className="nl-list__heading">
          <div>
            <h1 className="nl-list__title">Animals</h1>
            <span className="nl-card__meta">Update many animals at once. Only admins see this page.{isAdmin && ` ${exported}`}</span>
          </div>
          {isAdmin && <div className="nl-admin-animals__files">{files}</div>}
        </div>
      ) : (
        <>
          <h1 className="nl-visually-hidden">Animals</h1>
          {isAdmin && <HeaderAction label="Export or import" icon={<MoreIcon />} phoneOnly onClick={() => setOpen('more')} />}
        </>
      )}

      {missed && (
        <Notice tone="okay">
          <p>Couldn't refresh this page, so it may be out of date.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </Notice>
      )}
      {exporting.failure && (
        <Notice tone="danger" title={exporting.failure.title} role="alert"><p>{exporting.failure.reason}</p></Notice>
      )}
      {failed ? (
        <div className="nl-card nl-list__message" role="alert">
          <p>Couldn't load the animals. Check your connection.</p>
          <button type="button" className="nl-button" onClick={reload}>Try again</button>
        </div>
      ) : !data ? (
        <div aria-busy="true"><SkeletonLoader variant="comment" count={5} /></div>
      ) : (
        <>
          <dl className="nl-admin-animals__tiles">
            <Tile label="Total" value={numbers.total} />
            <Tile label="Available" value={numbers.available} />
            <Tile label="In foster" value={numbers.foster} />
            <Tile label="Quarantine" value={numbers.quarantine} />
            <Tile label="Archived" value={numbers.archived} />
            <Tile label="Avg. stay" value={numbers.averageStay === undefined ? '–' : inDays(numbers.averageStay)} />
          </dl>
          <div className="nl-list__search">
            <SearchField label="Search by name" value={name} onChange={setName} onBlur={() => name.trim() !== address.name && change({})} />
            <button
              type="button"
              className={`nl-button ${filters.show !== 'active' || chosenGroup ? 'nl-admin-list__filter--on' : ''}`}
              aria-haspopup="dialog"
              onClick={() => setOpen('filter')}
            >
              <FilterIcon />
              Filter · {chosenGroup ? 2 : filters.show === 'all' ? 'All' : showLabel(filters.show)}
            </button>
            {isDesktop && (
              <div className="nl-admin-animals__look" role="group" aria-label="Show as">
                {(['cards', 'table'] as const).map((look) => (
                  <button key={look} type="button" aria-pressed={filters.look === look} onClick={() => change({ look })}>
                    {look === 'cards' ? 'Cards' : 'Table'}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="nl-list__count">
            <span ref={countRef} tabIndex={-1} role="status" className="nl-card__meta">
              {count(shown.length)}{chosenGroup && ` in ${chosenGroup.name}`}
            </span>
            {shown.length > 0 && !(isDesktop && filters.look === 'table') && (
              <button type="button" className="nl-text-button" onClick={selectAll}>{allSelected ? 'Select none' : 'Select all'}</button>
            )}
          </div>
          {bar}
          {shown.length > 0 ? (
            <AnimalsList
              animals={shown}
              look={isDesktop ? filters.look : 'rows'}
              groupName={(id) => groups.find((group) => group.id === id)?.name ?? ''}
              selected={selectedIds}
              onSelect={select}
              onSelectAll={selectAll}
            />
          ) : (
            <div className="nl-card nl-list__message">
              <p>{animals.length === 0 ? 'There are no animals yet.' : 'No animal matches.'}</p>
              {animals.length > 0 && (
                <button type="button" className="nl-button" onClick={() => change({ show: 'all', group: null, name: '' })}>Show all animals</button>
              )}
            </div>
          )}
        </>
      )}

      {open === 'filter' && (
        <AdminFilterSheet
          filters={filters}
          animals={animals}
          groups={groups}
          onApply={(next) => {
            close();
            change(next);
          }}
          onClose={close}
        />
      )}
      {open === 'more' && (
        <BottomSheet isOpen onClose={close} title="Export or import" subtitle={exported}>
          <div className="nl-fields">{files}</div>
        </BottomSheet>
      )}
      {open === 'import' && <ImportSheet groups={groups} onChanged={reload} onClose={close} />}
      {(open === 'status' || open === 'move' || open === 'archive') && (
        <BulkSheet
          what={open}
          animals={selected}
          groups={groups}
          onChanged={reload}
          onDone={() => {
            close();
            setSelectedIds(new Set());
          }}
          onClose={close}
        />
      )}
    </div>
  );
};

export default AnimalsPage;
