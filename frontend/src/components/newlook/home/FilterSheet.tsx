import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { groupsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import {
  canFilterByNote, canFilterByRating, countFeedFilters, feedCount, feedQuery, FEED_SHOWS, FEED_TAGS,
  NO_FILTERS, withShow,
} from '../../../utils/feedFilters';
import type { FeedFilters, FeedShow, FeedTag } from '../../../utils/feedFilters';
import BottomSheet from '../BottomSheet';
import { RATINGS } from '../ratings';
import AnimalPicker from '../AnimalPicker';

const SHOW_LABELS: Record<FeedShow, string> = {
  everything: 'Everything',
  sessions: 'Sessions',
  quick_notes: 'Quick notes',
  announcements: 'Announcements',
  coverage_requests: 'Cover requests',
};
const TAG_LABELS: Record<FeedTag, string> = { behavior: 'Behavior', medical: 'Medical' };
const COUNT_DELAY_MS = 250;

interface ChipProps {
  type: 'radio' | 'checkbox';
  name: string;
  checked: boolean;
  onChange: () => void;
  children: string;
}

const Chip: React.FC<ChipProps> = ({ type, name, checked, onChange, children }) => (
  <label className="nl-chip">
    <input type={type} name={name} checked={checked} onChange={onChange} />
    {children}
  </label>
);

interface FilterSheetProps {
  groupId: number;
  filters: FeedFilters;
  animals: Animal[] | null;
  // Cover requests are only in the feed where the server is set to put them there.
  offerCoverRequests: boolean;
  onApply: (filters: FeedFilters) => void;
  onClose: () => void;
}

const FilterSheet: React.FC<FilterSheetProps> = ({ groupId, filters, animals, offerCoverRequests, onApply, onClose }) => {
  const [draft, setDraft] = useState(filters);
  const [count, setCount] = useState<{ of: FeedFilters; total: number } | null>(null);
  const isFiltered = countFeedFilters(draft) > 0;

  // How many there are, for the button. It works without, so an error only
  // leaves the number out.
  useEffect(() => {
    if (countFeedFilters(draft) === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      groupsApi
        .getActivityFeed(groupId, { ...feedQuery(draft), limit: 1, signal: controller.signal })
        .then(({ data }) => setCount({ of: draft, total: data.total }))
        .catch((error) => {
          if (!axios.isCancel(error)) console.error('Failed to count the matches:', error);
        });
    }, COUNT_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [groupId, draft]);

  const shows = FEED_SHOWS.filter((show) => show !== 'coverage_requests' || offerCoverRequests || draft.show === show);
  const toggleTag = (tag: FeedTag) =>
    setDraft({ ...draft, tags: draft.tags.includes(tag) ? draft.tags.filter((t) => t !== tag) : [...draft.tags, tag] });

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="Filter the feed"
      action={
        <button type="button" className="nl-text-button" disabled={!isFiltered} onClick={() => setDraft(NO_FILTERS)}>
          Clear all
        </button>
      }
      footer={
        <button type="button" className="nl-button nl-button--main" onClick={() => onApply(draft)}>
          {!isFiltered ? 'Show everything' : count?.of === draft ? `Show ${feedCount(count.total, draft)}` : 'Show'}
        </button>
      }
    >
      <div className="nl-fields">
        <fieldset className="nl-field">
          <legend className="nl-field__label">Show</legend>
          <div className="nl-chips">
            {shows.map((show) => (
              <Chip key={show} type="radio" name="show" checked={draft.show === show} onChange={() => setDraft(withShow(draft, show))}>
                {SHOW_LABELS[show]}
              </Chip>
            ))}
          </div>
        </fieldset>

        {canFilterByRating(draft.show) && (
          <fieldset className="nl-field">
            <legend className="nl-field__label">Session rating</legend>
            <div className="nl-chips">
              <Chip type="radio" name="rating" checked={!draft.rating} onChange={() => setDraft({ ...draft, rating: undefined })}>
                Any
              </Chip>
              {[5, 4, 3, 2, 1].map((rating) => (
                <Chip key={rating} type="radio" name="rating" checked={draft.rating === rating} onChange={() => setDraft({ ...draft, rating })}>
                  {RATINGS[rating].label}
                </Chip>
              ))}
            </div>
          </fieldset>
        )}

        {canFilterByNote(draft.show) && (
          <>
            <fieldset className="nl-field">
              <legend className="nl-field__label">Tags</legend>
              <div className="nl-chips">
                {FEED_TAGS.map((tag) => (
                  <Chip key={tag} type="checkbox" name="tags" checked={draft.tags.includes(tag)} onChange={() => toggleTag(tag)}>
                    {TAG_LABELS[tag]}
                  </Chip>
                ))}
              </div>
            </fieldset>
            <AnimalPicker
              label="Animal"
              placeholder="Any animal"
              animals={animals}
              value={draft.animal}
              onChange={(animal) => setDraft({ ...draft, animal })}
            />
          </>
        )}

        <div className="nl-fields__row">
          <label className="nl-field">
            <span className="nl-field__label">From</span>
            <input
              type="date"
              className="nl-field__input"
              value={draft.from ?? ''}
              max={draft.to}
              onChange={(e) => setDraft({ ...draft, from: e.target.value || undefined })}
            />
          </label>
          <label className="nl-field">
            <span className="nl-field__label">To</span>
            <input
              type="date"
              className="nl-field__input"
              value={draft.to ?? ''}
              min={draft.from}
              onChange={(e) => setDraft({ ...draft, to: e.target.value || undefined })}
            />
          </label>
        </div>
      </div>
    </BottomSheet>
  );
};

export default FilterSheet;
