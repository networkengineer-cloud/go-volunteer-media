import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { searchApi } from '../api/client';
import type { SearchAnimalResult, SearchCommentResult, SearchUpdateResult } from '../api/client';
import { useDebounce } from '../hooks/useDebounce';
import EmptyState from './EmptyState';
import ErrorState from './ErrorState';
import SkeletonLoader from './SkeletonLoader';
import './GroupSearch.css';

const PAGE_SIZE = 10;
const DEBOUNCE_MS = 400;
const SNIPPET_LENGTH = 160;

type SearchType = 'all' | 'animals' | 'comments' | 'updates';

interface GroupSearchProps {
  groupId: number;
  placeholder?: string;
  // Where an update leads. Without it, to the group's feed.
  updateHref?: (updateId: number) => string;
}

function snippet(text: string, length = SNIPPET_LENGTH): string {
  const trimmed = text.trim();
  if (trimmed.length <= length) return trimmed;
  // Array.from splits on Unicode code points rather than UTF-16 code units,
  // so a truncation boundary can't land in the middle of a surrogate pair
  // (e.g. an emoji) the way String.slice's code-unit indexing can.
  const codePoints = Array.from(trimmed);
  if (codePoints.length <= length) return trimmed;
  return codePoints.slice(0, length).join('').trimEnd() + '…';
}

const searchIcon = (
  <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="11" cy="11" r="7" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
  </svg>
);

// Animals/comments/updates results are kept in one state object (rather than
// six separate useState calls) so resetting them — on an empty query or a
// group switch — is always a single setResults(emptyResults) instead of
// several setX(...) calls that could drift out of sync with each other if a
// future resource type were added.
interface SearchResults {
  animals: SearchAnimalResult[];
  comments: SearchCommentResult[];
  updates: SearchUpdateResult[];
  totalAnimals: number;
  totalComments: number;
  totalUpdates: number;
}

const emptyResults: SearchResults = {
  animals: [],
  comments: [],
  updates: [],
  totalAnimals: 0,
  totalComments: 0,
  totalUpdates: 0,
};

const GroupSearch: React.FC<GroupSearchProps> = ({
  groupId,
  placeholder = 'Search animals, comments, and updates (e.g. "resource guarding", "playgroup")...',
  updateHref = () => `/groups/${groupId}?view=activity`,
}) => {
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebounce(query.trim(), DEBOUNCE_MS);
  const [type, setType] = useState<SearchType>('all');

  const [results, setResults] = useState<SearchResults>(emptyResults);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Tracks the in-flight request so a newer call can cancel an older one —
  // without this, a slower earlier response could resolve after a faster
  // later one and overwrite fresher results with stale data.
  const abortControllerRef = useRef<AbortController | null>(null);

  const runSearch = useCallback(
    async (q: string, searchType: SearchType, requestOffset: number, append: boolean) => {
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      if (!q) {
        setResults(emptyResults);
        setError(null);
        // Also clear both loading flags: this call just replaced
        // abortControllerRef.current, so if a previous request (e.g. a
        // "load more") was still in flight, its own `finally` block will no
        // longer match the current controller and won't clear loadingMore
        // itself — leaving the "Load more" button stuck disabled.
        setLoading(false);
        setLoadingMore(false);
        return;
      }

      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      try {
        const response = await searchApi.search(
          groupId,
          { q, type: searchType, limit: PAGE_SIZE, offset: requestOffset },
          { signal: controller.signal }
        );
        const data = response.data;
        setResults((prev) => ({
          animals: append ? [...prev.animals, ...(data.animals ?? [])] : data.animals ?? [],
          comments: append ? [...prev.comments, ...(data.comments ?? [])] : data.comments ?? [],
          updates: append ? [...prev.updates, ...(data.updates ?? [])] : data.updates ?? [],
          totalAnimals: data.total_animals ?? 0,
          totalComments: data.total_comments ?? 0,
          totalUpdates: data.total_updates ?? 0,
        }));
      } catch (err) {
        // A superseded/cancelled request rejects here too — ignore it
        // silently rather than surfacing an error for a search the user
        // has already moved on from.
        if (axios.isCancel(err)) return;
        console.error('Failed to search:', err);
        const message =
          (axios.isAxiosError(err) && err.response?.data?.error) || 'Failed to search. Please try again.';
        setError(message);
      } finally {
        // Only the request that's still current should clear the loading
        // flags — an aborted, superseded request's `finally` must not flip
        // them back off after a newer request has already set them.
        if (abortControllerRef.current === controller) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [groupId]
  );

  // Group switch: clear results immediately, before the new search below
  // even resolves. Without this, for the brief window until the new
  // request completes, the previous group's animal/comment data would
  // still render — but under Links built from the *new* groupId, pointing
  // at the *old* group's animal IDs.
  useEffect(() => {
    setResults(emptyResults);
    setError(null);
  }, [groupId]);

  // New query, type, or group: reset pagination and (re)search from the
  // first page.
  useEffect(() => {
    setOffset(0);
    runSearch(debouncedQuery, type, 0, false);
  }, [debouncedQuery, type, groupId, runSearch]);

  // Cancel any in-flight request on unmount so it can't set state on an
  // unmounted component.
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  const handleLoadMore = () => {
    const nextOffset = offset + PAGE_SIZE;
    setOffset(nextOffset);
    runSearch(debouncedQuery, type, nextOffset, true);
  };

  const { animals, comments, updates, totalAnimals, totalComments, totalUpdates } = results;

  const showAnimals = type === 'all' || type === 'animals';
  const showComments = type === 'all' || type === 'comments';
  const showUpdates = type === 'all' || type === 'updates';
  const hasResults = animals.length > 0 || comments.length > 0 || updates.length > 0;
  const canLoadMore =
    (showAnimals && animals.length < totalAnimals) ||
    (showComments && comments.length < totalComments) ||
    (showUpdates && updates.length < totalUpdates);

  return (
    <div className="group-search">
      <div className="group-search__controls">
        <div className="group-search__input-wrap">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={placeholder}
            aria-label="Search animals, comments, and updates"
            className="group-search__input"
          />
        </div>
        <select
          value={type}
          onChange={(e) => setType(e.target.value as SearchType)}
          aria-label="Limit search to"
          className="group-search__type"
        >
          <option value="all">All</option>
          <option value="animals">Animals Only</option>
          <option value="comments">Comments Only</option>
          <option value="updates">Updates Only</option>
        </select>
      </div>

      {!debouncedQuery ? null : loading ? (
        <div className="group-search__results">
          <SkeletonLoader variant="card" count={2} />
        </div>
      ) : error ? (
        <div className="group-search__results">
          <ErrorState message={error} onRetry={() => runSearch(debouncedQuery, type, 0, false)} />
        </div>
      ) : !hasResults ? (
        <div className="group-search__results">
          <EmptyState
            icon={searchIcon}
            title="No matches found"
            description={`Nothing matched "${debouncedQuery}". Try a different word or phrase.`}
          />
        </div>
      ) : (
        <div className="group-search__results" role="status" aria-live="polite">
          {showAnimals && animals.length > 0 && (
            <div className="group-search__section">
              <h3 className="group-search__section-title">
                Animals <span className="group-search__count">({totalAnimals})</span>
              </h3>
              <ul className="group-search__animal-list">
                {animals.map((animal) => (
                  <li key={animal.id}>
                    <Link
                      to={`/groups/${groupId}/animals/${animal.id}/view`}
                      className="group-search__animal-result"
                    >
                      <span className="group-search__animal-name">{animal.name}</span>
                      <span className="group-search__animal-meta">
                        {[animal.species, animal.breed].filter(Boolean).join(' · ')}
                      </span>
                      {animal.description && (
                        <span className="group-search__snippet">{snippet(animal.description)}</span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {showComments && comments.length > 0 && (
            <div className="group-search__section">
              <h3 className="group-search__section-title">
                Comments <span className="group-search__count">({totalComments})</span>
              </h3>
              <ul className="group-search__comment-list">
                {comments.map((comment) => (
                  <li key={comment.id}>
                    <Link
                      to={`/groups/${groupId}/animals/${comment.animal_id}/view?comment=${comment.id}`}
                      className="group-search__comment-result"
                    >
                      <span className="group-search__comment-animal">on {comment.animal_name}</span>
                      <span className="group-search__snippet">{snippet(comment.content)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {showUpdates && updates.length > 0 && (
            <div className="group-search__section">
              <h3 className="group-search__section-title">
                Updates <span className="group-search__count">({totalUpdates})</span>
              </h3>
              <ul className="group-search__comment-list">
                {updates.map((update) => (
                  <li key={update.id}>
                    <Link
                      to={updateHref(update.id)}
                      className="group-search__comment-result"
                    >
                      <span className="group-search__comment-animal">{update.title}</span>
                      <span className="group-search__snippet">{snippet(update.content)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {canLoadMore && (
            <button
              type="button"
              className="btn-secondary group-search__load-more"
              onClick={handleLoadMore}
              disabled={loadingMore}
            >
              {loadingMore ? 'Loading…' : 'Load more results'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default GroupSearch;
