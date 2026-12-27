import { storedKeys } from './sessionDraft';

// The text of quick notes that couldn't be sent, kept on this device for the
// next quick note about that animal. By person, because volunteers share devices.
export interface UnsentNote {
  text: string;
  animalName: string;
  // Whether the person knows that it wasn't sent.
  told: boolean;
  keptAt: number;
}

// How long one waits on a shared device for someone who doesn't come back.
const OTHERS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

const PREFIX = 'unsentNote:';
const personPrefix = (publicId: string) => `${PREFIX}${publicId}:`;
export const unsentNoteKey = (publicId: string, animalId: number) => personPrefix(publicId) + animalId;

// Null if there is none, or it can't be read.
export function readUnsentNote(key: string): UnsentNote | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

export function storeUnsentNote(key: string, note: UnsentNote): void {
  try {
    localStorage.setItem(key, JSON.stringify(note));
  } catch (error) {
    console.error("Couldn't keep the note on this device:", error);
  }
}

// Removes the old ones of other people.
export function removeOldUnsentNotes(publicId: string): void {
  for (const key of storedKeys().filter((key) => key.startsWith(PREFIX) && !key.startsWith(personPrefix(publicId)))) {
    const note = readUnsentNote(key);
    if (!note || note.keptAt < Date.now() - OTHERS_KEPT_MS) localStorage.removeItem(key);
  }
}

// The names of the animals with a note that the person doesn't know about yet.
// They count as told from then on.
export function tellUnsentNotes(publicId: string): string[] {
  const names: string[] = [];
  for (const key of storedKeys().filter((key) => key.startsWith(personPrefix(publicId)))) {
    const note = readUnsentNote(key);
    if (!note || note.told) continue;
    names.push(note.animalName);
    storeUnsentNote(key, { ...note, told: true });
  }
  return names;
}
