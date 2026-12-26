import React, { useEffect, useMemo, useState } from 'react';
import axios from 'axios';
import { animalCommentsApi, commentTagsApi } from '../../../api/client';
import type { ActivityItem, Animal, AnimalComment, CommentTag, SessionMetadata } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { sessionDraftKey } from '../../../utils/sessionDraft';
import SessionReportForm from '../../SessionReportForm';
import BottomSheet from '../BottomSheet';
import AnimalPicker from './AnimalPicker';
import ConfirmFooter from './ConfirmFooter';

export type NoteTask = { kind: 'session' | 'quick' } | { kind: 'edit'; note: ActivityItem };

interface NoteSheetProps {
  groupId: number;
  task: NoteTask;
  animals: Animal[] | null;
  onSaved: (saved: AnimalComment) => void;
  onClose: () => void;
}

const TITLES = { session: 'Log a session', quick: 'Quick note', edit: 'Edit note' };

// Nobody works with an animal in bite quarantine until permission is granted.
const mayHaveSession = (animal: Animal) =>
  animal.status !== 'bite_quarantine' || animal.quarantine_approval_status === 'granted';

// Writes or edits a note without leaving the feed. The form is today's.
const NoteSheet: React.FC<NoteSheetProps> = ({ groupId, task, animals, onSaved, onClose }) => {
  const toast = useToast();
  const note = task.kind === 'edit' ? task.note : undefined;
  const [animalId, setAnimalId] = useState(note?.animal_id);
  const [picking, setPicking] = useState(!note);
  const [formFor, setFormFor] = useState(animalId);
  const [tags, setTags] = useState<CommentTag[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [changed, setChanged] = useState(false);
  const [askingToClose, setAskingToClose] = useState(false);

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
    () =>
      note && {
        ...note,
        animal_id: note.animal_id!,
        image_url: note.image_url ?? '',
        is_edited: false,
        updated_at: note.created_at,
      },
    [note],
  );

  const choices = useMemo(
    () => animals?.filter((a) => a.status !== 'archived' && (task.kind !== 'session' || mayHaveSession(a))) ?? null,
    [animals, task.kind],
  );

  const save = async (content: string, imageUrl: string, tagIds: number[], metadata?: SessionMetadata) => {
    if (animalId === undefined) return;
    const args = [content, imageUrl, tagIds.length > 0 ? tagIds : undefined, metadata] as const;
    setSubmitting(true);
    try {
      const { data } = note
        ? await animalCommentsApi.update(groupId, animalId, note.id, ...args)
        : await animalCommentsApi.create(groupId, animalId, ...args);
      onSaved(data);
    } catch (error) {
      console.error('Failed to save the note:', error);
      const message = axios.isAxiosError(error) && error.response?.data?.error;
      toast.showError(message || "Couldn't save the note. Please try again.");
      throw error; // so the form keeps what was typed
    } finally {
      setSubmitting(false);
    }
  };

  // The form saves a draft for its animal every 30 seconds. Left behind for an
  // animal the note turned out not to be about, it would be offered there.
  const forgetDraft = () => {
    if (!note && changed && animalId !== undefined) localStorage.removeItem(sessionDraftKey(animalId));
  };

  const pick = (id: number | undefined) => {
    setPicking(id === undefined);
    if (id === undefined || id === animalId) return;
    forgetDraft();
    setAnimalId(id);
    // What is typed moves along to the other animal. An untouched form starts
    // over instead, so that it offers that animal's own draft.
    if (!changed) setFormFor(id);
  };

  const close = () => {
    if (submitting) return;
    if (changed) setAskingToClose(true);
    else onClose();
  };

  return (
    <BottomSheet
      isOpen
      onClose={close}
      title={TITLES[task.kind]}
      footer={
        askingToClose && (
          <ConfirmFooter
            question="Close without saving?"
            cancelLabel="Keep writing"
            confirmLabel="Discard"
            onCancel={() => setAskingToClose(false)}
            onConfirm={() => {
              forgetDraft();
              onClose();
            }}
          />
        )
      }
    >
      <div className="nl-fields">
        {!note && (
          <AnimalPicker
            label="Animal"
            placeholder="Search animals"
            animals={choices}
            value={picking ? undefined : animalId}
            onChange={pick}
            listAll
          />
        )}
        {animalId !== undefined && tags && (
          <div className="nl-note-form" hidden={picking} onChange={() => setChanged(true)}>
            <SessionReportForm
              key={formFor}
              animalId={animalId}
              availableTags={tags}
              onSubmit={save}
              submitting={submitting}
              editingComment={editing}
              onCancelEdit={close}
              initialMode={task.kind === 'quick' || (note && !note.metadata) ? 'quick' : 'structured'}
            />
          </div>
        )}
      </div>
    </BottomSheet>
  );
};

export default NoteSheet;
