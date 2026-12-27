import React, { useState } from 'react';
import type { Animal, AnimalTag } from '../../../api/client';
import { ANIMAL_SHOWS, matchesFilters, needsArchived } from '../../../utils/animalFilters';
import type { AnimalFilters, AnimalShow } from '../../../utils/animalFilters';
import { statusLabel } from '../animal/facts';
import BottomSheet from '../BottomSheet';
import Chip from '../Chip';

const showLabel = (show: AnimalShow) => (show === 'all' ? 'All, also archived' : statusLabel(show));

interface AnimalFilterSheetProps {
  filters: AnimalFilters;
  // Those that are loaded, to count. Null while they load.
  animals: Animal[] | null;
  includesArchived: boolean;
  onApply: (filters: AnimalFilters) => void;
  onClose: () => void;
}

const AnimalFilterSheet: React.FC<AnimalFilterSheetProps> = ({ filters, animals, includesArchived, onApply, onClose }) => {
  const [draft, setDraft] = useState(filters);
  const tags = [...new Map((animals ?? []).flatMap((a) => a.tags ?? []).map((tag): [number, AnimalTag] => [tag.id, tag])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  const count = animals && (includesArchived || !needsArchived(draft.show))
    ? animals.filter((animal) => matchesFilters(animal, draft)).length
    : undefined;

  const toggleTag = (id: number) =>
    setDraft({ ...draft, tags: draft.tags.includes(id) ? draft.tags.filter((other) => other !== id) : [...draft.tags, id] });

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="Filter the animals"
      action={
        <button
          type="button"
          className="nl-text-button"
          disabled={draft.show === 'active' && draft.tags.length === 0}
          onClick={() => setDraft({ ...draft, show: 'active', tags: [] })}
        >
          Clear all
        </button>
      }
      footer={
        <button type="button" className="nl-button nl-button--main" onClick={() => onApply(draft)}>
          {count === undefined ? 'Show' : `Show ${count} ${count === 1 ? 'animal' : 'animals'}`}
        </button>
      }
    >
      <div className="nl-fields">
        <fieldset className="nl-field">
          <legend className="nl-field__label">Status</legend>
          <div className="nl-chips">
            {ANIMAL_SHOWS.map((show) => (
              <Chip key={show} type="radio" name="status" checked={draft.show === show} onChange={() => setDraft({ ...draft, show })}>
                {showLabel(show)}
              </Chip>
            ))}
          </div>
        </fieldset>
        {tags.length > 0 && (
          <fieldset className="nl-field">
            <legend className="nl-field__label">Tags</legend>
            <div className="nl-chips">
              {tags.map(({ id, name }) => (
                <Chip key={id} type="checkbox" name="tags" checked={draft.tags.includes(id)} onChange={() => toggleTag(id)}>
                  {name}
                </Chip>
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </BottomSheet>
  );
};

export default AnimalFilterSheet;
