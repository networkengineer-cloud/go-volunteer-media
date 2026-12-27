import type { AnimalDraft, CheckedField, Problems } from './draft';

export interface SectionProps {
  draft: AnimalDraft;
  // What the server has.
  saved: AnimalDraft;
  problems: Problems;
  today: string;
  change: (changes: Partial<AnimalDraft>) => void;
}

export const fieldId = (field: CheckedField) => `animal-${field}`;
