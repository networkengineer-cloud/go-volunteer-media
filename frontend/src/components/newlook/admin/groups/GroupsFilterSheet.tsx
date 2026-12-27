import React, { useState } from 'react';
import BottomSheet from '../../BottomSheet';
import Chip from '../../Chip';
import { ACTIVITY, NO_FILTERS, showGroups, SORTS } from './filters';
import type { Activity, GroupFilters, Sort } from './filters';
import type { GroupRow } from './groups';

interface GroupsFilterSheetProps {
  filters: GroupFilters;
  groups: GroupRow[];
  onApply: (filters: GroupFilters) => void;
  onClose: () => void;
}

const GroupsFilterSheet: React.FC<GroupsFilterSheetProps> = ({ filters, groups, onApply, onClose }) => {
  const [draft, setDraft] = useState(filters);
  const count = showGroups(groups, draft).length;
  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="Filter groups"
      action={
        <button
          type="button"
          className="nl-text-button"
          disabled={draft.activity === 'all' && draft.sort === 'name' && !draft.reversed}
          onClick={() => setDraft({ ...NO_FILTERS, search: draft.search })}
        >
          Clear all
        </button>
      }
      footer={
        <button type="button" className="nl-button nl-button--main" onClick={() => onApply(draft)}>
          Show {count} {count === 1 ? 'group' : 'groups'}
        </button>
      }
    >
      <div className="nl-fields">
        <fieldset className="nl-field">
          <legend className="nl-field__label">Activity</legend>
          <div className="nl-chips">
            {(Object.keys(ACTIVITY) as Activity[]).map((activity) => (
              <Chip key={activity} type="radio" name="activity" checked={draft.activity === activity} onChange={() => setDraft({ ...draft, activity })}>
                {ACTIVITY[activity]}
              </Chip>
            ))}
          </div>
        </fieldset>
        <fieldset className="nl-field">
          <legend className="nl-field__label">Sort by</legend>
          <div className="nl-chips">
            {(Object.keys(SORTS) as Sort[]).map((sort) => (
              <Chip key={sort} type="radio" name="sort" checked={draft.sort === sort} onChange={() => setDraft({ ...draft, sort })}>{SORTS[sort]}</Chip>
            ))}
            <Chip type="checkbox" name="reversed" checked={draft.reversed} onChange={() => setDraft({ ...draft, reversed: !draft.reversed })}>
              Reversed
            </Chip>
          </div>
        </fieldset>
      </div>
    </BottomSheet>
  );
};

export default GroupsFilterSheet;
