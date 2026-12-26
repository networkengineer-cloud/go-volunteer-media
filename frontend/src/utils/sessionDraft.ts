// Unfinished session reports that SessionReportForm keeps on this device. By
// person as well as animal: volunteers share devices, and a draft can hold
// medical and behavior notes that aren't posted yet. Each open form has a draft
// of its own, so that none is written over by another.
export interface SessionDraft {
  sessionGoal?: string;
  sessionOutcome?: string;
  behaviorNotes?: string;
  medicalNotes?: string;
  sessionRating?: number;
  otherNotes?: string;
  sessionDate?: string;
  sessionStartTime?: string;
  sessionEndTime?: string;
  savedAt?: string;
}

export const sessionDraftPrefix = (publicId: string, animalId: number) => `sessionDraft:${publicId}:${animalId}:`;

const storedKeys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '');

// A key that no other form uses, also not one in another tab.
export function newSessionDraftKey(prefix: string): string {
  let id = Date.now();
  while (localStorage.getItem(prefix + id)) id += 1;
  return prefix + id;
}

// Null if it is gone, or can't be read.
export function readSessionDraft(key: string): SessionDraft | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

export function latestSessionDraft(prefix: string): string | null {
  const ids = storedKeys().filter((key) => key.startsWith(prefix)).map((key) => Number(key.slice(prefix.length)));
  for (const id of ids.sort((a, b) => b - a)) {
    const key = prefix + id;
    if (readSessionDraft(key)) return key;
    localStorage.removeItem(key);
  }
  return null;
}

// Drafts used to be kept by animal alone, so nobody can tell whose they are.
export function removeUnownedSessionDrafts() {
  storedKeys().filter((key) => /^session_draft_\d+$/.test(key)).forEach((key) => localStorage.removeItem(key));
}
