import type { FormMode } from '../../../hooks/useSessionForm';

// What the browser's history keeps with an animal's page.
export interface AnimalPageState {
  // The note that was just saved.
  saved?: { noteId: number; mode: FormMode };
  // Picked for a new animal, which was saved without them, and by whom.
  unsavedScripts?: { by?: string; ids: number[] };
}
