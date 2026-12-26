import type { Animal } from '../../../api/client';

// Nobody works with an animal in bite quarantine until permission is granted.
export const mayHaveSession = (animal: Animal) =>
  animal.status !== 'bite_quarantine' || animal.quarantine_approval_status === 'granted';
