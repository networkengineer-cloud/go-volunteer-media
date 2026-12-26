import React, { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { animalsApi, updatesApi } from '../../../api/client';
import type { ActivityItem, Animal, AnimalComment, Group } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import type { FormMode } from '../../../hooks/useSessionForm';
import { useToast } from '../../../hooks/useToast';
import { countFeedFilters, feedCount, feedFilterParams, NO_FILTERS, parseFeedFilters } from '../../../utils/feedFilters';
import type { FeedFilters } from '../../../utils/feedFilters';
import AnnouncementForm from '../../AnnouncementForm';
import GroupSearch from '../../GroupSearch';
import Modal from '../../Modal';
import SkeletonLoader from '../../SkeletonLoader';
import HeaderAction from '../HeaderAction';
import { AnnouncementIcon, FilterIcon, PlusIcon, SearchIcon } from '../icons';
import NoteCard from '../NoteCard';
import { AnnouncementCard, AnnouncementSheet, CoverRequestCard } from './FeedCards';
import FilterSheet from './FilterSheet';
import NoteSheet from '../notes/NoteSheet';
import type { NoteTask } from '../notes/NoteSheet';
import TodayPanel from './TodayPanel';
import { useGroupFeed } from './useGroupFeed';
import { useToday } from './useToday';
import '../controls.css';
import './Home.css';

interface HomePageProps {
  group: Group;
  // As "Viewing as" has it.
  canManage: boolean;
  isMember: boolean;
  // The site admin's "Viewing as" control, for those who have it.
  viewingAs?: React.ReactNode;
}

// The new look's Home: a group's feed, with today's shifts beside it.
const HomePage: React.FC<HomePageProps> = ({ group, canManage, isMember, viewingAs }) => {
  const groupId = group.id;
  const { user } = useAuth();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = parseFeedFilters(searchParams);
  const filterCount = countFeedFilters(filters);
  const hasSchedule = Boolean(group.scheduling_enabled && isMember);

  const { feed, error, loadingMore, loadMore, reload, replace, remove, includesCoverRequests } = useGroupFeed(groupId, filters);
  const { today, refresh: refreshToday } = useToday(groupId, user?.id, hasSchedule);

  const [filtering, setFiltering] = useState(false);
  const [noteTask, setNoteTask] = useState<NoteTask | null>(null);
  const [reading, setReading] = useState<ActivityItem | null>(null);
  const [announcing, setAnnouncing] = useState(false);
  const [searching, setSearching] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);

  // For the pickers, so only once one is open.
  const [animals, setAnimals] = useState<{ groupId: number; list: Animal[] } | null>(null);
  const needsAnimals = filtering || noteTask !== null;
  useEffect(() => {
    if (!needsAnimals) return;
    const controller = new AbortController();
    animalsApi
      .getAll(groupId, 'all', '', { signal: controller.signal })
      .then(({ data }) => setAnimals({ groupId, list: data }))
      .catch((err) => {
        if (controller.signal.aborted) return;
        console.error('Failed to load animals:', err);
        toast.showError("Couldn't load the animals. Please try again.");
      });
    return () => controller.abort();
  }, [needsAnimals, groupId, toast]);
  const animalList = animals?.groupId === groupId ? animals.list : null;

  const applyFilters = (next: FeedFilters) => {
    setFiltering(false);
    const params = feedFilterParams(next);
    if (JSON.stringify(params) !== JSON.stringify(feedFilterParams(filters))) {
      setSearchParams({ view: 'activity', ...params });
    }
  };

  const toggleSearch = () => {
    // iOS only opens the keyboard for a focus that happens during the tap.
    flushSync(() => setSearching(!searching));
    if (!searching) {
      window.scrollTo(0, 0);
      searchRef.current?.querySelector('input')?.focus();
    }
  };

  const showFromTop = useCallback(() => {
    window.scrollTo(0, 0);
    reload();
  }, [reload]);

  const findNote = (id: number) => feed?.items.find((item) => item.type === 'comment' && item.id === id);

  const noteSaved = (saved: AnimalComment, mode: FormMode) => {
    setNoteTask(null);
    const edited = noteTask?.kind === 'edit' && findNote(saved.id);
    if (edited) {
      const { content, image_url, metadata, tags } = saved;
      replace({ ...edited, content, image_url, metadata, tags });
      toast.showSuccess('Changes saved');
    } else {
      toast.showSuccess(mode === 'quick' ? 'Note saved' : 'Session saved');
      showFromTop();
    }
  };

  const noteDeleted = (id: number) => {
    const deleted = findNote(id);
    if (deleted) remove(deleted);
    setNoteTask(null);
    toast.showSuccess('Note deleted');
  };

  const deleteAnnouncement = async (item: ActivityItem) => {
    try {
      await updatesApi.delete(groupId, item.id);
      remove(item);
      refreshToday();
      setReading(null);
      toast.showSuccess('Announcement deleted');
    } catch (err) {
      console.error('Failed to delete the announcement:', err);
      toast.showError("Couldn't delete the announcement. Please try again.");
    }
  };

  const card = (item: ActivityItem) => {
    switch (item.type) {
      case 'announcement':
        return <AnnouncementCard item={item} onRead={() => setReading(item)} />;
      case 'coverage_request':
        return <CoverRequestCard item={item} groupId={groupId} />;
      default:
        return (
          <NoteCard
            note={item}
            animal={item.animal && { ...item.animal, href: `/groups/${groupId}/animals/${item.animal.id}/view` }}
            isOwn={item.user_id === user?.id}
            onEdit={() => setNoteTask({ kind: 'edit', note: item })}
          />
        );
    }
  };

  const summary = filterCount === 0
    ? 'Showing everything, newest first'
    : feed && `${feedCount(feed.total, filters)}, newest first`;

  return (
    <div className="nl-page nl-home">
      {/* The header shows it; this one is for screen readers. */}
      <h1 className="nl-home__title">{group.name}</h1>

      <aside className="nl-home__side" aria-label="Today">
        <TodayPanel
          groupId={groupId}
          userId={user?.id}
          hasSchedule={hasSchedule}
          today={today}
          onCovered={() => {
            refreshToday();
            if (includesCoverRequests) reload();
          }}
          onReadNews={setReading}
        />
        {viewingAs}
      </aside>

      <div className="nl-home__main">
        <HeaderAction phoneOnly label="Search" icon={<SearchIcon />} onClick={toggleSearch} />
        <div ref={searchRef} className={`nl-home__search ${searching ? 'nl-home__search--open' : ''}`}>
          <GroupSearch groupId={groupId} placeholder="Search notes and animals" />
        </div>

        <div className="nl-home__actions">
          <button type="button" className="nl-button nl-button--main" onClick={() => setNoteTask({ kind: 'session' })}>
            <PlusIcon />
            Log a session
          </button>
          <button type="button" className="nl-button" onClick={() => setNoteTask({ kind: 'quick' })}>
            Quick note
          </button>
          {canManage && (
            <HeaderAction label="Announcement" icon={<AnnouncementIcon />} onClick={() => setAnnouncing(true)} />
          )}
        </div>

        <button type="button" className="nl-button nl-home__filter" aria-haspopup="dialog" onClick={() => setFiltering(true)}>
          <FilterIcon />
          {filterCount > 0 ? `Filter · ${filterCount}` : 'Filter'}
        </button>
        <span className="nl-home__summary" role="status">{summary}</span>

        <section className="nl-home__feed" aria-label="Feed" aria-busy={!feed && !error}>
          {error ? (
            <div className="nl-card nl-home__message">
              <p>Couldn't load the feed. {error}</p>
              <button type="button" className="nl-button" onClick={reload}>Try again</button>
            </div>
          ) : !feed ? (
            <SkeletonLoader variant="comment" count={4} />
          ) : feed.items.length === 0 ? (
            <div className="nl-card nl-home__message">
              <p>{filterCount > 0 ? 'Nothing matches your filter.' : 'Nothing here yet. Log the first session.'}</p>
              {filterCount > 0 && (
                <button type="button" className="nl-button" onClick={() => applyFilters(NO_FILTERS)}>Show everything</button>
              )}
            </div>
          ) : (
            <>
              {feed.items.map((item) => (
                <React.Fragment key={`${item.type}-${item.id}`}>{card(item)}</React.Fragment>
              ))}
              {feed.hasMore && (
                <button
                  type="button"
                  className="nl-button"
                  disabled={loadingMore}
                  onClick={() => loadMore().catch(() => toast.showError("Couldn't load more. Please try again."))}
                >
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              )}
            </>
          )}
        </section>
      </div>

      {filtering && (
        <FilterSheet
          groupId={groupId}
          filters={filters}
          animals={animalList}
          offerCoverRequests={includesCoverRequests}
          onApply={applyFilters}
          onClose={() => setFiltering(false)}
        />
      )}
      {noteTask && (
        <NoteSheet
          groupId={groupId}
          task={noteTask}
          animals={animalList}
          hint={noteTask.kind !== 'edit' && filterCount === 0 ? "You'll land back on the feed, with this one on top." : undefined}
          onSaved={noteSaved}
          onDeleted={noteDeleted}
          onClose={() => setNoteTask(null)}
        />
      )}
      {reading && (
        <AnnouncementSheet
          item={reading}
          onDelete={canManage ? () => deleteAnnouncement(reading) : undefined}
          onClose={() => setReading(null)}
        />
      )}
      <Modal isOpen={announcing} onClose={() => setAnnouncing(false)} title="Post Announcement">
        <AnnouncementForm
          groupId={groupId}
          onSuccess={() => {
            setAnnouncing(false);
            refreshToday();
            showFromTop();
          }}
          onCancel={() => setAnnouncing(false)}
        />
      </Modal>
    </div>
  );
};

export default HomePage;
