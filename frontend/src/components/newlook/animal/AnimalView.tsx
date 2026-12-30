import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { animalCommentsApi, animalsApi, commentTagsApi } from '../../../api/client';
import type { Animal, AnimalComment, CommentHistory, CommentTag, Group, GroupMembership } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import type { FormMode } from '../../../hooks/useSessionForm';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { todayInZone } from '../../../utils/shelterTime';
import CommentHistoryModal from '../../CommentHistoryModal';
import SkeletonLoader from '../../SkeletonLoader';
import { download } from '../download';
import { CheckIcon, CloseIcon, PlusIcon } from '../icons';
import NoteCard from '../NoteCard';
import { sessionsSavedToday, wasJustSaved } from '../notes/justSaved';
import { lastSessionDay } from '../notes/lastSessionDay';
import NoteSheet from '../notes/NoteSheet';
import type { NoteTask } from '../notes/NoteSheet';
import { useDeleteNote } from '../notes/useDeleteNote';
import PhotoViewer from '../photos/PhotoViewer';
import SearchField from '../SearchField';
import { usePagedList } from '../usePagedList';
import AboutAnimal from './AboutAnimal';
import AnimalFiles from './AnimalFiles';
import AnimalTabs from './AnimalTabs';
import { StatusPill, TagPill } from '../Pills';
import { animalFacts, hasFiles } from './facts';
import LogAnother from './LogAnother';
import QuarantineCard from './QuarantineCard';
import UnsavedScripts from './UnsavedScripts';
import type { AnimalPageState } from './pageState';

interface AnimalViewProps {
  groupId: number;
  animal: Animal;
  group: Group | null;
  membership: GroupMembership | null;
  onAnimalChanged: (animal: Animal) => void;
}

const SEARCH_DELAY_MS = 300;

const noteElementId = (id: number | string) => `comment-${id}`;

// Behavior and medical come first, as the design has them.
const byImportance = (tags: CommentTag[]) => {
  const place = ({ name }: CommentTag) => ['behavior', 'medical'].indexOf(name.toLowerCase());
  return [...tags].sort((a, b) => (place(b) >= 0 ? 1 : 0) - (place(a) >= 0 ? 1 : 0) || place(a) - place(b));
};

const AnimalView: React.FC<AnimalViewProps> = ({ groupId, animal, group, membership, onAnimalChanged }) => {
  const { user, isAdmin } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { pathname, state } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const timeZone = useShelterTimeZone();
  const today = todayInZone(timeZone);

  const [tags, setTags] = useState<CommentTag[]>([]);
  const [deletedNotes, setDeletedNotes] = useState<AnimalComment[]>([]);
  const [noteTask, setNoteTask] = useState<NoteTask | null>(null);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [history, setHistory] = useState<CommentHistory[] | null>(null);

  const canManage = isAdmin || Boolean(membership?.is_group_admin);
  const showFiles = hasFiles(animal, group);
  const inQuarantine = lastSessionDay(animal) !== undefined;

  // The tabs are for phones. On desktop everything is there at once.
  const wantedTab = searchParams.get('tab');
  const tab = wantedTab === 'about' || (wantedTab === 'scripts' && showFiles) ? wantedTab : 'notes';
  const tagFilter = searchParams.get('tags') ?? '';
  const chosenTags = tagFilter ? tagFilter.split(',') : [];
  const order = searchParams.get('sort') === 'oldest' ? 'asc' : 'desc';
  const search = searchParams.get('q') ?? '';
  const wantedNote = Number(searchParams.get('comment')) || undefined;

  // Replaces the address, so that Back leaves the page.
  const change = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    for (const [name, value] of Object.entries(changes)) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    setSearchParams(next, { replace: true, state });
  };

  // Typed here, and in the address once someone stops typing. An address that
  // changed otherwise, like after saving a note, changes the field.
  const [typed, setTyped] = useState(search);
  const searched = useRef(search);
  useEffect(() => {
    if (search === searched.current) return;
    searched.current = search;
    setTyped(search);
  }, [search]);
  useEffect(() => {
    const next = typed.trim();
    if (next === searched.current) return;
    const timer = setTimeout(() => {
      searched.current = next;
      change({ q: next, comment: null });
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }); // every time, so that it changes the address as it is by then

  const { page, start, error, loadingMore, loadMore, reload, replace, remove } = usePagedList({
    source: JSON.stringify([tagFilter, order, wantedNote, search]),
    fetchPage: async (request) => {
      const { data } = await animalCommentsApi.getAll(groupId, animal.id, {
        ...request, order, tagFilter: tagFilter || undefined, search: search || undefined,
      });
      return { ...data, items: data.comments };
    },
    keyOf: (note: AnimalComment) => note.id,
    // Its place is only known without a search.
    find: wantedNote === undefined || search ? undefined : {
      offset: async (signal) => {
        try {
          const { data } = await animalCommentsApi.getPosition(groupId, animal.id, wantedNote, { order, tagFilter: tagFilter || undefined, signal });
          if (data.found) return data.offset;
        } catch (err) {
          if (signal.aborted) return;
          console.error('Failed to find the note:', err);
          if (!axios.isAxiosError(err) || err.response?.status !== 404) {
            toast.showWarning("Couldn't look for that note. These are the others.");
            return;
          }
        }
        toast.showWarning("That note couldn't be found. It may have been deleted.");
      },
      show: () => document.getElementById(noteElementId(wantedNote))?.scrollIntoView({ block: 'center' }),
    },
  });

  useEffect(() => {
    let current = true;
    commentTagsApi
      .getAll(groupId)
      .then(({ data }) => current && setTags(byImportance(data)))
      .catch((err) => console.error('Failed to load tags:', err));
    return () => {
      current = false;
    };
  }, [groupId]);

  const loadDeletedNotes = useCallback(async () => {
    if (!isAdmin) return;
    try {
      const { data } = await animalCommentsApi.getDeleted(groupId);
      setDeletedNotes((data ?? []).filter((note) => note.animal_id === animal.id));
    } catch (err) {
      console.error('Failed to load deleted notes:', err);
    }
  }, [isAdmin, groupId, animal.id]);
  useEffect(() => {
    loadDeletedNotes();
  }, [loadDeletedNotes]);

  const { saved, unsavedScripts } = (state ?? {}) as AnimalPageState;
  const justSaved = saved && wasJustSaved(user?.public_id, saved.noteId) ? saved : undefined;
  const sessions = sessionsSavedToday(user?.public_id, groupId, timeZone);

  const noteSaved = (note: AnimalComment, mode: FormMode) => {
    const isEdit = noteTask?.kind === 'edit';
    setNoteTask(null);
    if (note.image_url && note.animal_id === animal.id) {
      // Its photos may count with the animal's now.
      animalsApi.getById(groupId, animal.id)
        .then(({ data }) => onAnimalChanged(data))
        .catch((error) => console.error('Failed to load the animal again:', error));
    }
    if (isEdit) {
      replace(note);
      toast.showSuccess('Changes saved');
      return;
    }
    // To where the new note is at the top: this page, or the next animal's.
    const here = note.animal_id === animal.id;
    navigate(`/groups/${groupId}/animals/${note.animal_id}/view`, {
      replace: here,
      state: { saved: { noteId: note.id, mode }, ...(here && { unsavedScripts }) } satisfies AnimalPageState,
    });
    if (here) {
      window.scrollTo(0, 0);
      reload();
    }
  };

  // Replaces what the history keeps with the page. The rest of the address stays.
  const keepState = (next: AnimalPageState) =>
    navigate({ pathname, search: searchParams.toString() }, { replace: true, state: next });

  const noteDeleted = (id: number) => {
    const note = page?.items.find((item) => item.id === id);
    if (note) remove(note);
    setNoteTask(null);
    toast.showSuccess('Note deleted');
    loadDeletedNotes();
  };

  const { askToDelete, deleteDialog } = useDeleteNote(groupId, noteDeleted);

  const showHistory = async (note: AnimalComment) => {
    try {
      setHistory((await animalCommentsApi.getHistory(groupId, animal.id, note.id)).data);
    } catch (err) {
      console.error('Failed to load the history:', err);
      toast.showError("Couldn't load the earlier versions. Please try again.");
    }
  };

  const exportNotes = async () => {
    try {
      const { data } = await animalsApi.exportCommentsCSV(groupId, animal.id, tagFilter || undefined);
      download(data, `${[animal.name, 'notes', ...chosenTags].join('-')}.csv`);
    } catch (err) {
      console.error('Failed to export the notes:', err);
      toast.showError("Couldn't export the notes. Please try again.");
    }
  };

  const logAnother = (next: Animal) => {
    // As it is now: they may have gone home since, with the page open.
    const now = sessionsSavedToday(user?.public_id, groupId, timeZone);
    const last = now[now.length - 1];
    const from = now.filter((s) => !s.isEarlier).pop();
    const others = now.filter((s) => s.date === todayInZone(timeZone) && s.animalId !== next.id).map((s) => s.animalId);
    setNoteTask({
      kind: 'session',
      animal: next,
      after: last && {
        name: last.animalName,
        nth: new Set(others).size + 1,
        from: from && { name: from.animalName, date: from.date, endTime: from.endTime },
      },
    });
  };

  const { facts, daysHere } = animalFacts(animal, today);
  const photosAddress = `/groups/${groupId}/animals/${animal.id}/photos`;
  const pictureCount = (animal.image_count ?? 0) + (animal.video_count ?? 0);
  const taskAnimal = noteTask && noteTask.kind !== 'edit' ? noteTask.animal : undefined;

  return (
    <div className="nl-page nl-animal">
      <div className={`nl-animal__columns nl-animal__columns--${tab}`}>
        <div className="nl-animal__side">
          <section className="nl-animal__profile" aria-label="Profile">
            <div className="nl-animal__who">
              {animal.image_url
                ? (
                  <button type="button" className="nl-animal__photo" aria-label={`See ${animal.name}'s photo`} onClick={() => setPhotoOpen(true)}>
                    <img src={animal.image_url} alt={animal.name} />
                  </button>
                )
                : <span className="nl-animal__photo" aria-hidden="true">{animal.name.charAt(0)}</span>}
              <h1 className="nl-animal__name">{animal.name}</h1>
              <span className="nl-animal__facts">
                {facts.join(' · ')}
                {daysHere !== undefined && <span className="nl-animal__at-shelter"> at shelter</span>}
              </span>
              <ul className="nl-animal__tags" aria-label="Status and tags">
                <li><StatusPill status={animal.status} /></li>
                {animal.tags?.map((tag) => <li key={tag.id}><TagPill tag={tag} /></li>)}
              </ul>
            </div>
            {animal.status === 'bite_quarantine' && <QuarantineCard animal={animal} />}
            {canManage && unsavedScripts && unsavedScripts.by === user?.public_id && (
              <UnsavedScripts
                groupId={groupId}
                animal={animal}
                scriptIds={unsavedScripts.ids}
                onChanged={onAnimalChanged}
                onClose={() => keepState({ saved })}
              />
            )}
          </section>

          <AnimalTabs groupId={groupId} animal={animal} group={group} tab={tab} noteCount={page?.total} />

          <div className="nl-animal__details">
            {showFiles && (
              <section className="nl-animal__scripts" aria-labelledby="nl-scripts-title">
                <h2 id="nl-scripts-title" className="nl-card__label">Protocol and scripts</h2>
                <AnimalFiles groupId={groupId} animal={animal} canManage={canManage && Boolean(group?.has_protocols)} onChanged={onAnimalChanged} />
              </section>
            )}
            <section className="nl-animal__about" aria-labelledby="nl-about-title">
              <h2 id="nl-about-title" className="nl-card__label">About</h2>
              <AboutAnimal animal={animal} deletedNotes={deletedNotes} />
              <Link to={photosAddress} className="nl-text-button nl-animal__photos-link">
                Photos and videos{pictureCount ? ` ${pictureCount}` : ''}
              </Link>
              {canManage && (
                <Link to={`/groups/${groupId}/animals/${animal.id}`} className="nl-text-button">Edit details</Link>
              )}
            </section>
          </div>
        </div>

        <section className="nl-animal__notes" aria-label="Notes" aria-busy={!page && !error}>
          {justSaved && (
            <div className="nl-saved">
              <div className="nl-saved__message">
                <CheckIcon />
                <span role="status">
                  {justSaved.mode === 'quick' ? 'Note' : 'Session'} saved for {animal.name}.
                  {!tagFilter && !search && order === 'desc' && " It's at the top of the notes."}
                </span>
                <button
                  type="button"
                  className="nl-saved__close"
                  aria-label="Close"
                  onClick={() => keepState({ unsavedScripts })}
                >
                  <CloseIcon />
                </button>
              </div>
              {justSaved.mode !== 'quick' && (
                <LogAnother groupId={groupId} loggedIds={sessions.map((s) => s.animalId)} onPick={logAnother} />
              )}
            </div>
          )}

          <div className="nl-animal__actions">
            <h2 className="nl-animal__notes-title">Notes <span>{page?.total}</span></h2>
            <button
              type="button"
              className={`nl-button ${inQuarantine ? '' : 'nl-button--main'}`}
              onClick={() => setNoteTask({ kind: 'session', animal })}
            >
              <PlusIcon />
              {inQuarantine ? 'Log an earlier session' : 'Log a session'}
            </button>
            <button type="button" className="nl-button" onClick={() => setNoteTask({ kind: 'quick', animal })}>
              Quick note
            </button>
          </div>

          <SearchField label="Search notes" value={typed} onChange={setTyped} />
          <div className="nl-animal__filter">
            <button
              type="button"
              className="nl-filter-chip"
              aria-pressed={chosenTags.length === 0}
              onClick={() => change({ tags: null, comment: null })}
            >
              All
            </button>
            {tags.map((tag) => {
              const isChosen = chosenTags.includes(tag.name);
              const next = isChosen ? chosenTags.filter((name) => name !== tag.name) : [...chosenTags, tag.name];
              return (
                <button
                  key={tag.id}
                  type="button"
                  className="nl-filter-chip"
                  style={{ borderColor: tag.color }}
                  aria-pressed={isChosen}
                  onClick={() => change({ tags: next.join(','), comment: null })}
                >
                  {tag.name.charAt(0).toUpperCase() + tag.name.slice(1)}
                </button>
              );
            })}
            <button
              type="button"
              className="nl-filter-chip nl-animal__sort"
              title="Change the order"
              onClick={() => change({ sort: order === 'desc' ? 'oldest' : null, comment: null })}
            >
              {order === 'desc' ? 'Newest first' : 'Oldest first'}
            </button>
            {isAdmin && <button type="button" className="nl-filter-chip" onClick={exportNotes}>Export</button>}
          </div>

          {error ? (
            <div className="nl-card nl-animal__message">
              <p>Couldn't load the notes. {error}</p>
              <button type="button" className="nl-button" onClick={reload}>Try again</button>
            </div>
          ) : !page ? (
            <SkeletonLoader variant="comment" count={3} />
          ) : page.items.length === 0 ? (
            <div className="nl-card nl-animal__message">
              <p>
                {search
                  ? `No notes ${chosenTags.length > 0 ? 'with these tags ' : ''}match “${search}”.`
                  : chosenTags.length > 0 ? 'No notes with these tags.' : `No notes about ${animal.name} yet.`}
              </p>
            </div>
          ) : (
            <>
              {start > 0 && (
                <button type="button" className="nl-button" onClick={() => change({ comment: null })}>
                  Show from the {order === 'desc' ? 'newest' : 'oldest'}
                </button>
              )}
              {page.items.map((note) => {
                const isOwn = note.user_id === user?.id;
                return (
                  <NoteCard
                    key={note.id}
                    id={noteElementId(note.id)}
                    note={note}
                    isOwn={isOwn}
                    highlight={note.id === justSaved?.noteId ? 'new' : note.id === wantedNote ? 'found' : undefined}
                    authorHref={note.user && `/users/${note.user.id}/profile`}
                    onEdit={() => setNoteTask({ kind: 'edit', note: { ...note, animal } })}
                    onHistory={canManage && note.is_edited ? () => showHistory(note) : undefined}
                    onDelete={isAdmin || isOwn ? () => askToDelete(animal.id, note.id) : undefined}
                  />
                );
              })}
              {page.hasMore && (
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

      {noteTask && (
        <NoteSheet
          groupId={groupId}
          task={noteTask}
          hint={taskAnimal && `You'll land ${taskAnimal.id === animal.id ? 'back ' : ''}on ${taskAnimal.name}'s notes, with this one on top.`}
          onSaved={noteSaved}
          onDeleted={noteDeleted}
          onClose={() => setNoteTask(null)}
        />
      )}
      {photoOpen && animal.image_url && (
        <PhotoViewer
          items={[{ key: 'main', url: animal.image_url, alt: animal.name }]}
          current="main"
          onShow={() => {}}
          onClose={() => setPhotoOpen(false)}
          actions={<Link to={photosAddress} className="nl-button">All photos</Link>}
        />
      )}
      {history && <CommentHistoryModal history={history} onClose={() => setHistory(null)} />}
      {deleteDialog}
    </div>
  );
};

export default AnimalView;
