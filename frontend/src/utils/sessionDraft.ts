// Where SessionReportForm keeps an unfinished session report on this device. By
// person as well as animal: volunteers share devices, and a draft can hold
// medical and behavior notes that aren't posted yet.
export const sessionDraftKey = (publicId: string, animalId: number) => `sessionDraft:${publicId}:${animalId}`;

// Drafts used to be kept by animal alone, so nobody can tell whose they are.
export function removeUnownedSessionDrafts() {
  const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '');
  keys.filter((key) => /^session_draft_\d+$/.test(key)).forEach((key) => localStorage.removeItem(key));
}
