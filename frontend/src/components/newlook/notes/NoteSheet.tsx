import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import axios from 'axios';
import { animalCommentsApi, commentTagsApi } from '../../../api/client';
import type { ActivityItem, Animal, AnimalComment, CommentTag, SessionMetadata } from '../../../api/client';
import { useAuth } from '../../../hooks/useAuth';
import type { FormMode } from '../../../hooks/useSessionForm';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { todayInZone } from '../../../utils/shelterTime';
import AnimalPhoto from '../AnimalPhoto';
import AnimalPicker from '../AnimalPicker';
import BottomSheet from '../BottomSheet';
import ConfirmFooter from '../ConfirmFooter';
import { shortDate } from '../noteTime';
import { forgetDeleted, rememberEdited, rememberSaved } from './justSaved';
import { lastSessionDay } from './lastSessionDay';
import SessionForm from './SessionForm';
import type { SessionFormHandle } from './SessionForm';

export type NoteTask =
  | {
      kind: 'session' | 'quick';
      // Written from its page. Without it, the sheet asks.
      animal?: Animal;
      // Picked after saving a session for another one: whose that was, the how
      // manieth animal of the day this is, and the session it follows on from.
      after?: { name: string; nth: number; from?: { name: string; date?: string; endTime?: string } };
    }
  | { kind: 'edit'; note: (ActivityItem | AnimalComment) & { animal?: { id: number; name: string } } };

interface NoteSheetProps {
  groupId: number;
  task: NoteTask;
  // To pick from. Null while they load.
  animals?: Animal[] | null;
  // Under the Save button: where saving leads.
  hint?: string;
  onSaved: (saved: AnimalComment, mode: FormMode) => void;
  onDeleted: (noteId: number) => void;
  onClose: () => void;
}

const problemOf = (error: unknown, otherwise: string): string =>
  (axios.isAxiosError(error) && error.response?.data?.error) || otherwise;

const ordinal = (n: number) => {
  const suffix = { one: 'st', two: 'nd', few: 'rd', other: 'th' } as Record<string, string>;
  return n + suffix[new Intl.PluralRules('en-US', { type: 'ordinal' }).select(n)];
};

// Writes or edits a note without leaving the page.
const NoteSheet: React.FC<NoteSheetProps> = ({ groupId, task, animals = null, hint, onSaved, onDeleted, onClose }) => {
  const toast = useToast();
  const { user } = useAuth();
  const timeZone = useShelterTimeZone();
  const [today] = useState(() => todayInZone(timeZone));
  const formId = useId();
  const note = task.kind === 'edit' ? task.note : undefined;
  const fixedAnimal = task.kind === 'edit' ? undefined : task.animal;
  const after = task.kind === 'edit' ? undefined : task.after;

  const [animalId, setAnimalId] = useState(note?.animal_id ?? fixedAnimal?.id);
  const [picking, setPicking] = useState(animalId === undefined);
  const [formNumber, setFormNumber] = useState(0);
  const [tags, setTags] = useState<CommentTag[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<'close' | 'delete' | null>(null);
  const formRef = useRef<SessionFormHandle>(null);
  const [{ mode, date }, setShown] = useState<{ mode: FormMode; date: string }>({
    mode: task.kind === 'quick' || (note && !note.metadata) ? 'quick' : 'structured',
    date: today,
  });
  const onShown = useCallback((mode: FormMode, date: string) => setShown({ mode, date }), []);

  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    commentTagsApi
      .getAll(groupId)
      .then(({ data }) => current && setTags(data))
      .catch((error) => {
        console.error('Failed to load tags:', error);
        // A note can do without them, but editing one would then drop its own.
        if (current) setTags(note?.tags ?? []);
      });
    return () => {
      current = false;
    };
  }, [groupId, note]);

  const editing = useMemo<AnimalComment | undefined>(
    () => note && { is_edited: false, updated_at: note.created_at, ...note, animal_id: note.animal_id!, image_url: note.image_url ?? '' },
    [note],
  );

  const choices = useMemo(
    () => animals?.filter((a) => a.status !== 'archived') ?? null,
    [animals],
  );
  const chosen = fixedAnimal ?? (picking ? undefined : animals?.find((a) => a.id === animalId));

  const lastDay = chosen && !note ? lastSessionDay(chosen) : undefined;
  // It follows on from the last session, unless this animal was in quarantine by then.
  const nextDay = after?.from?.date ?? today;
  const isEarlier = lastDay !== undefined && lastDay < nextDay;
  const opening = isEarlier ? { date: lastDay } : { date: nextDay, startTime: after?.from?.endTime };

  const save = async (content: string, imageUrl: string, tagIds: number[], metadata?: SessionMetadata) => {
    if (animalId === undefined) return;
    const args = [content, imageUrl, tagIds.length > 0 ? tagIds : undefined, metadata] as const;
    setBusy(true);
    try {
      const { data } = note
        ? await animalCommentsApi.update(groupId, animalId, note.id, ...args)
        : await animalCommentsApi.create(groupId, animalId, ...args);
      if (user) {
        if (note) rememberEdited(user.public_id, data);
        else rememberSaved(user.public_id, groupId, data, chosen?.name ?? '', mode === 'structured', isEarlier);
      }
      if (isOpen.current) onSaved(data, mode);
      // They went to another page meanwhile, and stay there.
      else toast.showSuccess(note ? 'Changes saved' : mode === 'quick' ? 'Note saved' : 'Session saved');
    } catch (error) {
      console.error('Failed to save the note:', error);
      if (isOpen.current) toast.showError(problemOf(error, "Couldn't save the note. Please try again."));
      else {
        const what = note ? 'Your changes' : mode === 'quick' ? 'Your note' : 'Your session';
        const about = chosen ? ` for ${chosen.name}` : '';
        toast.showError(`${what}${about} couldn't be saved.${!note && mode === 'structured' ? ' Log a session again to restore it.' : ''}`);
      }
      throw error; // so the form keeps what was typed
    } finally {
      setBusy(false);
    }
  };

  const deleteNote = async () => {
    if (!note || animalId === undefined) return;
    setBusy(true);
    try {
      await animalCommentsApi.delete(groupId, animalId, note.id);
      if (user) forgetDeleted(user.public_id, note.id);
      if (isOpen.current) onDeleted(note.id);
    } catch (error) {
      console.error('Failed to delete the note:', error);
      toast.showError(problemOf(error, "Couldn't delete the note. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const pick = (id: number | undefined) => {
    setPicking(id === undefined);
    if (id === undefined || id === animalId) return;
    // What is typed moves along to the other animal. An untouched form starts over.
    if (!formRef.current?.isDirty()) setFormNumber(formNumber + 1);
    setAnimalId(id);
  };

  const close = () => {
    if (busy) return;
    if (formRef.current?.isDirty()) setAsking('close');
    else onClose();
  };

  const saveLabel = note ? 'Save changes' : mode === 'quick' ? 'Save note' : 'Save session';

  let footer = (
    <>
      <button type="submit" form={formId} className="nl-button nl-button--main" disabled={busy || !tags}>
        {busy ? 'Saving…' : saveLabel}
      </button>
      {hint && <p className="nl-note-form__hint">{hint}</p>}
    </>
  );
  if (asking === 'close') {
    footer = (
      <ConfirmFooter
        question="Close without saving?"
        cancelLabel="Keep writing"
        confirmLabel="Discard"
        onCancel={() => setAsking(null)}
        onConfirm={() => {
          formRef.current?.discard();
          onClose();
        }}
      />
    );
  } else if (asking === 'delete') {
    footer = (
      <ConfirmFooter
        question="Delete this note?"
        cancelLabel="Keep it"
        confirmLabel="Delete"
        busy={busy}
        onCancel={() => setAsking(null)}
        onConfirm={deleteNote}
      />
    );
  }

  return (
    <BottomSheet
      isOpen
      onClose={close}
      title={note ? 'Edit note' : mode === 'quick' ? 'Quick note' : 'Log a session'}
      subtitle={[
        task.kind === 'edit' ? task.note.animal?.name : chosen?.name,
        mode === 'structured' && date && (after && date === today
          ? `your ${ordinal(after.nth)} animal today`
          : shortDate(date, today.slice(0, 4))),
      ].filter(Boolean).join(' · ')}
      action={
        !note && (
          <button type="button" className="nl-text-button" disabled={busy} onClick={() => formRef.current?.toggleMode()}>
            {mode === 'quick' ? 'Log a session instead' : 'Quick note instead'}
          </button>
        )
      }
      footer={footer}
    >
      {tags ? (
        <SessionForm
          // Starts over for another account, so nobody goes on with someone else's notes.
          key={`${user?.public_id} ${formNumber}`}
          id={formId}
          ref={formRef}
          animalId={animalId}
          availableTags={tags}
          onSubmit={save}
          submitting={busy}
          editingComment={editing}
          initialMode={mode}
          opening={opening}
          quarantined={lastDay && chosen ? { name: chosen.name, since: lastDay } : undefined}
          startHint={opening.startTime && after?.from && `When ${after.from.name}'s ended`}
          onShown={onShown}
          animalError={picking ? 'Pick an animal first.' : undefined}
          animalField={
            fixedAnimal ? (
              after && (
                <div className="nl-field">
                  <span className="nl-field__label">Animal</span>
                  <span className="nl-animal-field">
                    <AnimalPhoto animal={fixedAnimal} />
                    <strong>{fixedAnimal.name}</strong>
                    <span className="nl-field__hint">Picked after {after.name}</span>
                  </span>
                </div>
              )
            ) : (
              !note && (
                <AnimalPicker
                  label="Animal"
                  placeholder="Search animals"
                  animals={choices}
                  value={picking ? undefined : animalId}
                  onChange={pick}
                  listAll
                  disabled={busy} // it is being saved to this one
                />
              )
            )
          }
        />
      ) : (
        <p className="nl-field__hint">Loading…</p>
      )}
      {note && tags && (
        <button type="button" className="nl-text-button nl-text-button--danger" disabled={busy} onClick={() => setAsking('delete')}>
          Delete note
        </button>
      )}
    </BottomSheet>
  );
};

export default NoteSheet;
