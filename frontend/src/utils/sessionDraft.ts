// Unfinished session reports, kept on this device only. They can hold medical
// and behavior notes and volunteers share devices, so each is saved under its
// author's public_id and is only ever offered back to them.
export interface SessionDraft {
  sessionGoal: string;
  sessionOutcome: string;
  behaviorNotes: string;
  medicalNotes: string;
  sessionRating: number;
  otherNotes: string;
  sessionDate: string;
  sessionStartTime: string;
  sessionEndTime: string;
  savedAt: string;
}

// Null if we don't know who is signed in: a draft without an owner would be
// offered to the next person, so it must not be saved at all.
export function sessionDraftKey(publicId: string | null | undefined, animalId: number): string | null {
  return publicId ? `sessionDraft:${publicId}:${animalId}` : null;
}

export function loadSessionDraft(key: string | null): Partial<SessionDraft> | null {
  if (!key) return null;
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

// Returns false if the draft wasn't stored.
export function saveSessionDraft(key: string | null, draft: SessionDraft): boolean {
  if (!key) return false;
  try {
    localStorage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

export function clearSessionDraft(key: string | null): void {
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

// Drafts used to be saved as session_draft_<animalId>, without saying whose they
// were. Nobody can safely be offered those, so they are deleted.
export function removeOwnerlessSessionDrafts(): void {
  try {
    Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
      .filter((key) => key?.startsWith('session_draft_'))
      .forEach((key) => localStorage.removeItem(key!));
  } catch {
    // ignore storage errors
  }
}
