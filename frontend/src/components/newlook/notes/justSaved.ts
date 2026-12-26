import type { AnimalComment } from '../../../api/client';
import { todayInZone } from '../../../utils/shelterTime';

interface SavedSession {
  noteId: number;
  animalId: number;
  animalName: string;
  savedAt: string;
  // Its date is from before a quarantine, so the next session doesn't follow on from it.
  isEarlier: boolean;
  date?: string;
  endTime?: string;
}

// The notes that someone wrote since they opened the app, to say so on the
// animal's page and to offer the next animal. Only in memory, by person: the
// next one on a shared device sees nothing of it.
let written: { publicId: string; groupId: number; noteId?: number; sessions: SavedSession[] } | null = null;

const times = ({ metadata }: AnimalComment) => ({ date: metadata?.session_date, endTime: metadata?.session_end_time });

export function rememberSaved(
  publicId: string, groupId: number, note: AnimalComment, animalName: string, isSession: boolean, isEarlier: boolean,
) {
  const before = written?.publicId === publicId && written.groupId === groupId ? written.sessions : [];
  const session = { noteId: note.id, animalId: note.animal_id, animalName, savedAt: note.created_at, isEarlier, ...times(note) };
  written = { publicId, groupId, noteId: note.id, sessions: isSession ? [...before, session] : before };
}

export function rememberEdited(publicId: string, note: AnimalComment) {
  if (written?.publicId !== publicId) return;
  written.sessions = written.sessions.map((s) => (s.noteId === note.id ? { ...s, ...times(note) } : s));
}

export function forgetDeleted(publicId: string, noteId: number) {
  if (written?.publicId !== publicId) return;
  written.sessions = written.sessions.filter((s) => s.noteId !== noteId);
  if (written.noteId === noteId) written.noteId = undefined;
}

// Whether this is the last note they wrote.
export const wasJustSaved = (publicId: string | undefined, noteId: number) =>
  written !== null && written.publicId === publicId && written.noteId === noteId;

// The sessions they saved today, oldest first. A page can stay open overnight.
export function sessionsSavedToday(publicId: string | undefined, groupId: number, timeZone: string): SavedSession[] {
  if (written?.publicId !== publicId || written?.groupId !== groupId) return [];
  const today = todayInZone(timeZone);
  return written.sessions.filter((s) => todayInZone(timeZone, new Date(s.savedAt)) === today);
}
