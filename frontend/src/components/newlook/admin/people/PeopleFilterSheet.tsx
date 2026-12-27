import React, { useState } from 'react';
import type { Group } from '../../../../api/client';
import BottomSheet from '../../BottomSheet';
import Chip from '../../Chip';
import { countFilters, NO_FILTERS, showPeople, SORTS } from './filters';
import type { PeopleFilters, Role, Sort } from './filters';
import type { Person } from './people';

interface PeopleFilterSheetProps {
  filters: PeopleFilters;
  people: Person[];
  groups: Group[];
  // Only they are told who is locked or deleted, and how many notes someone wrote.
  isSiteAdmin: boolean;
  onApply: (filters: PeopleFilters) => void;
  onClose: () => void;
}

const ROLES: Record<Role, string> = { all: 'Everyone', admin: 'Admins', other: 'Not admins' };

const PeopleFilterSheet: React.FC<PeopleFilterSheetProps> = ({ filters, people, groups, isSiteAdmin, onApply, onClose }) => {
  const [draft, setDraft] = useState(filters);
  const count = showPeople(people, draft).length;
  const toggle = (id: number) =>
    setDraft({ ...draft, groups: draft.groups.includes(id) ? draft.groups.filter((other) => other !== id) : [...draft.groups, id] });
  const sorts = (Object.keys(SORTS) as Sort[]).filter((sort) => isSiteAdmin || sort !== 'active');

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="Filter people"
      action={
        <button
          type="button"
          className="nl-text-button"
          disabled={countFilters(draft) === 0 && draft.sort === 'name'}
          onClick={() => setDraft({ ...NO_FILTERS, search: draft.search })}
        >
          Clear all
        </button>
      }
      footer={
        <button type="button" className="nl-button nl-button--main" onClick={() => onApply(draft)}>
          Show {count} {count === 1 ? 'person' : 'people'}
        </button>
      }
    >
      <div className="nl-fields">
        {groups.length > 0 && (
          <fieldset className="nl-field">
            <legend className="nl-field__label">Group</legend>
            <div className="nl-chips">
              <Chip type="checkbox" name="groups" checked={draft.groups.length === 0} onChange={() => setDraft({ ...draft, groups: [] })}>All groups</Chip>
              {groups.map(({ id, name }) => (
                <Chip key={id} type="checkbox" name="groups" checked={draft.groups.includes(id)} onChange={() => toggle(id)}>{name}</Chip>
              ))}
            </div>
          </fieldset>
        )}
        <fieldset className="nl-field">
          <legend className="nl-field__label">Role</legend>
          <div className="nl-chips">
            {(Object.keys(ROLES) as Role[]).map((role) => (
              <Chip key={role} type="radio" name="role" checked={draft.role === role} onChange={() => setDraft({ ...draft, role })}>{ROLES[role]}</Chip>
            ))}
          </div>
        </fieldset>
        {isSiteAdmin && (
          <fieldset className="nl-field">
            <legend className="nl-field__label">Show</legend>
            <div className="nl-chips">
              <Chip type="checkbox" name="locked" checked={draft.locked} onChange={() => setDraft({ ...draft, locked: !draft.locked })}>Locked only</Chip>
              <Chip type="checkbox" name="deleted" checked={draft.deleted} onChange={() => setDraft({ ...draft, deleted: !draft.deleted })}>Deleted too</Chip>
            </div>
          </fieldset>
        )}
        <fieldset className="nl-field">
          <legend className="nl-field__label">Sort by</legend>
          <div className="nl-chips">
            {sorts.map((sort) => (
              <Chip key={sort} type="radio" name="sort" checked={draft.sort === sort} onChange={() => setDraft({ ...draft, sort })}>{SORTS[sort]}</Chip>
            ))}
          </div>
        </fieldset>
      </div>
    </BottomSheet>
  );
};

export default PeopleFilterSheet;
