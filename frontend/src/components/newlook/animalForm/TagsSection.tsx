import React from 'react';
import type { AnimalTag } from '../../../api/client';
import { CheckIcon } from '../icons';
import Section from './Section';

interface TagsSectionProps {
  // Null while they load.
  tags: AnimalTag[] | null;
  failed: boolean;
  chosen: number[];
  onRetry: () => void;
  onChange: (tagIds: number[]) => void;
}

const TagsSection: React.FC<TagsSectionProps> = ({ tags, failed, chosen, onRetry, onChange }) => {
  const group = (title: string, items: AnimalTag[]) => items.length > 0 && (
    <fieldset className="nl-field">
      <legend className="nl-card__label nl-animal-form__legend">{title}</legend>
      <div className="nl-animal-form__chips">
        {items.map(({ id, name }) => {
          const isChosen = chosen.includes(id);
          return (
            <label key={id} className="nl-animal-form__chip">
              <input
                type="checkbox"
                checked={isChosen}
                onChange={() => onChange(isChosen ? chosen.filter((c) => c !== id) : [...chosen, id])}
              />
              {isChosen && <CheckIcon />}
              {name}
            </label>
          );
        })}
      </div>
    </fieldset>
  );

  return (
    <Section title="Tags">
      {failed ? (
        <div className="nl-animal-form__failed">
          <span>Couldn't load the tags.</span>
          <button type="button" className="nl-text-button" onClick={onRetry}>Try again</button>
        </div>
      ) : !tags ? (
        <span className="nl-field__hint" role="status">Loading…</span>
      ) : tags.length === 0 ? (
        <span className="nl-field__hint">This group has no tags yet.</span>
      ) : (
        <>
          {group('Behavior', tags.filter(({ category }) => category !== 'walker_status'))}
          {group('Walker level', tags.filter(({ category }) => category === 'walker_status'))}
        </>
      )}
      {/* In a tab of its own, or what was typed here would be lost. */}
      <a href="/admin/animal-tags" target="_blank" rel="noopener" className="nl-text-button nl-animal-form__link">
        Manage tags<span className="nl-visually-hidden"> (opens in a new tab)</span>
      </a>
    </Section>
  );
};

export default TagsSection;
