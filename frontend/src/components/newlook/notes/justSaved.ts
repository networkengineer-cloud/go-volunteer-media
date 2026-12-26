import type { AnimalComment } from '../../../api/client';

interface SavedSession {
  noteId: number;
  animalId: number;
  animalName: string;
  date?: string;
  endTime?: string;
}

// The notes that someone wrote since they opened the app, to say so on the
// animal's page and to offer the next animal. Only in memory, by person: the
// next one on a shared device sees nothing of it.
let written: { publicId: string; groupId: number; noteId: number; sessions: SavedSession[] } | null = null;

export function rememberSaved(publicId: string, groupId: number, note: AnimalComment, animalName: string, isSession: boolean) {
  const before = written?.publicId === publicId && written.groupId === groupId ? written.sessions : [];
  const { session_date: date, session_end_time: endTime } = note.metadata ?? {};
  const session = { noteId: note.id, animalId: note.animal_id, animalName, date, endTime };
  written = { publicId, groupId, noteId: note.id, sessions: isSession ? [...before, session] : before };
}

// Whether this is the last note they wrote.
export const wasJustSaved = (publicId: string | undefined, noteId: number) =>
  written !== null && written.publicId === publicId && written.noteId === noteId;

export const sessionsJustSaved = (publicId: string | undefined, groupId: number): SavedSession[] =>
  written && written.publicId === publicId && written.groupId === groupId ? written.sessions : [];
