import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { animalCommentsApi, animalsApi, commentTagsApi } from '../../../api/client';
import type { Animal, AnimalComment, CommentHistory, CommentTag, Group, GroupMembership } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import { useConfirmDialog } from '../../../hooks/useConfirmDialog';
import type { FormMode } from '../../../hooks/useSessionForm';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { todayInZone } from '../../../utils/shelterTime';
import CommentHistoryModal from '../../CommentHistoryModal';
import ConfirmDialog from '../../ConfirmDialog';
import SkeletonLoader from '../../SkeletonLoader';
import { CheckIcon, CloseIcon, PlusIcon } from '../icons';
import NoteCard from '../NoteCard';
import { forgetDeleted, sessionsSavedToday, wasJustSaved } from '../notes/justSaved';
import { lastSessionDay } from '../notes/lastSessionDay';
import NoteSheet from '../notes/NoteSheet';
import type { NoteTask } from '../notes/NoteSheet';
import { usePagedList } from '../usePagedList';
import AboutAnimal from './AboutAnimal';
import AnimalFiles from './AnimalFiles';
import { animalFacts, statusLabel, statusTone } from './facts';
import LogAnother from './LogAnother';
import QuarantineCard from './QuarantineCard';

interface AnimalViewProps {
  groupId: number;
  animal: Animal;
  group: Group | null;
  membership: GroupMembership | null;
  onAnimalChanged: (animal: Animal) => void;
}

// What the browser's history keeps with the page after saving a note.
interface PageState {
  saved?: { noteId: number; mode: FormMode };
}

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
  const { confirmDialog, openConfirmDialog, closeConfirmDialog } = useConfirmDialog();

  const [tags, setTags] = useState<CommentTag[]>([]);
  const [deletedNotes, setDeletedNotes] = useState<AnimalComment[]>([]);
  const [noteTask, setNoteTask] = useState<NoteTask | null>(null);
  const [history, setHistory] = useState<CommentHistory[] | null>(null);

  const canManage = isAdmin || Boolean(membership?.is_group_admin);
  const hasFiles = Boolean(group?.has_protocols || animal.protocol_document_url || animal.scripts?.length);
  const fileCount = (animal.scripts?.length ?? 0) + (animal.protocol_document_url ? 1 : 0);
  const inQuarantine = lastSessionDay(animal) !== undefined;

  // The tabs are for phones. On desktop everything is there at once.
  const wantedTab = searchParams.get('tab');
  const tab = wantedTab === 'about' || (wantedTab === 'scripts' && hasFiles) ? wantedTab : 'notes';
  const tagFilter = searchParams.get('tags') ?? '';
  const chosenTags = tagFilter ? tagFilter.split(',') : [];
  const order = searchParams.get('sort') === 'oldest' ? 'asc' : 'desc';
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
  const addressOf = (target: string) => {
    const params = new URLSearchParams(searchParams);
    if (target === 'notes') params.delete('tab');
    else params.set('tab', target);
    return { pathname, search: params.toString() };
  };

  const { page, start, error, loadingMore, loadMore, reload, replace, remove } = usePagedList({
    source: JSON.stringify([tagFilter, order, wantedNote]),
    fetchPage: async (request) => {
      const { data } = await animalCommentsApi.getAll(groupId, animal.id, { ...request, order, tagFilter: tagFilter || undefined });
      return { ...data, items: data.comments };
    },
    keyOf: (note: AnimalComment) => note.id,
    find: wantedNote === undefined ? undefined : {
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

  const { saved } = (state ?? {}) as PageState;
  const justSaved = saved && wasJustSaved(user?.public_id, saved.noteId) ? saved : undefined;
  const sessions = sessionsSavedToday(user?.public_id, groupId, timeZone);

  const noteSaved = (note: AnimalComment, mode: FormMode) => {
    const isEdit = noteTask?.kind === 'edit';
    setNoteTask(null);
    if (isEdit) {
      replace(note);
      toast.showSuccess('Changes saved');
      return;
    }
    // To where the new note is at the top: this page, or the next animal's.
    const here = note.animal_id === animal.id;
    navigate(`/groups/${groupId}/animals/${note.animal_id}/view`, {
      replace: here,
      state: { saved: { noteId: note.id, mode } } satisfies PageState,
    });
    if (here) {
      window.scrollTo(0, 0);
      reload();
    }
  };

  const noteDeleted = (id: number) => {
    const note = page?.items.find((item) => item.id === id);
    if (note) remove(note);
    setNoteTask(null);
    toast.showSuccess('Note deleted');
    loadDeletedNotes();
  };

  const askToDelete = (note: AnimalComment) =>
    openConfirmDialog('Delete note', 'Are you sure you want to delete this note?', async () => {
      try {
        await animalCommentsApi.delete(groupId, animal.id, note.id);
        if (user) forgetDeleted(user.public_id, note.id);
        noteDeleted(note.id);
      } catch (err) {
        console.error('Failed to delete the note:', err);
        toast.showError("Couldn't delete the note. Please try again.");
      }
    });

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
      const url = URL.createObjectURL(new Blob([data]));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${[animal.name, 'notes', ...chosenTags].join('-')}.csv`;
      link.click();
      URL.revokeObjectURL(url);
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

  const { breedAndAge, daysHere } = animalFacts(animal, today);
  const facts = daysHere === undefined ? breedAndAge : [...breedAndAge, `${daysHere} ${daysHere === 1 ? 'day' : 'days'}`];
  const photosAddress = `/groups/${groupId}/animals/${animal.id}/photos`;
  const pictureCount = (animal.image_count ?? 0) + (animal.video_count ?? 0);
  const taskAnimal = noteTask && noteTask.kind !== 'edit' ? noteTask.animal : undefined;

  const tabLink = (target: string, label: string, count?: number) => (
    <Link
      to={addressOf(target)}
      replace
      state={state}
      className="nl-tabs__tab"
      aria-current={tab === target ? 'page' : undefined}
    >
      {label}{count ? ` ${count}` : ''}
    </Link>
  );

  return (
    <div className="nl-page nl-animal">
      <div className={`nl-animal__columns nl-animal__columns--${tab}`}>
        <section className="nl-animal__profile" aria-label="Profile">
          <div className="nl-animal__who">
            {animal.image_url
              ? <img className="nl-animal__photo" src={animal.image_url} alt={animal.name} />
              : <span className="nl-animal__photo" aria-hidden="true">{animal.name.charAt(0)}</span>}
            <h1 className="nl-animal__name">{animal.name}</h1>
            <span className="nl-animal__facts">
              {facts.join(' · ')}
              {daysHere !== undefined && <span className="nl-animal__at-shelter"> at shelter</span>}
            </span>
            <ul className="nl-animal__tags" aria-label="Status and tags">
              <li className={`nl-pill nl-pill--${statusTone(animal.status)}`}>{statusLabel(animal.status)}</li>
              {animal.tags?.map((tag) => (
                <li key={tag.id} className="nl-pill nl-pill--tag" style={{ '--tag': tag.color } as React.CSSProperties}>
                  {tag.name}
                </li>
              ))}
            </ul>
          </div>
          {animal.status === 'bite_quarantine' && <QuarantineCard animal={animal} />}
        </section>

        <nav className="nl-tabs nl-animal__tabs" aria-label={animal.name}>
          {tabLink('notes', 'Notes', page?.total)}
          {tabLink('about', 'About')}
          {hasFiles && tabLink('scripts', 'Scripts', fileCount)}
          <Link to={photosAddress} className="nl-tabs__tab">Photos{pictureCount ? ` ${pictureCount}` : ''}</Link>
        </nav>

        <div className="nl-animal__details">
          {hasFiles && (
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

        <section className="nl-animal__notes" aria-label="Notes" aria-busy={!page && !error}>
          {justSaved && (
            <div className="nl-saved">
              <div className="nl-saved__message">
                <CheckIcon />
                <span role="status">
                  {justSaved.mode === 'quick' ? 'Note' : 'Session'} saved for {animal.name}.
                  {!tagFilter && order === 'desc' && " It's at the top of the notes."}
                </span>
                <button
                  type="button"
                  className="nl-saved__close"
                  aria-label="Close"
                  onClick={() => navigate({ pathname, search: searchParams.toString() }, { replace: true })}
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
              <p>{chosenTags.length > 0 ? 'No notes with these tags.' : `No notes about ${animal.name} yet.`}</p>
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
                    onDelete={isAdmin && !isOwn ? () => askToDelete(note) : undefined}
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
      {history && <CommentHistoryModal history={history} onClose={() => setHistory(null)} />}
      <ConfirmDialog
        isOpen={confirmDialog.isOpen}
        title={confirmDialog.title}
        message={confirmDialog.message}
        variant="danger"
        confirmLabel="Delete"
        onConfirm={confirmDialog.onConfirm}
        onCancel={closeConfirmDialog}
      />
    </div>
  );
};

export default AnimalView;
