import type { Animal } from '../../../api/client';

// The last day that a session with this animal can be about, if there is one.
// Nobody works with an animal in bite quarantine until permission is granted,
// but sessions are often written up a day later: one from before the
// quarantine, or from the day it began, still has to go in.
export const lastSessionDay = (animal: Animal): string | undefined =>
  animal.status === 'bite_quarantine' && animal.quarantine_approval_status !== 'granted'
    ? animal.quarantine_start_date?.slice(0, 10) || undefined
    : undefined;
