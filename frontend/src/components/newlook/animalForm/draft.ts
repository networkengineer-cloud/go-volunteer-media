import type { Animal } from '../../../api/client';
import { calculateAge, calculateQuarantineEndDateISO, computeEstimatedBirthDate } from '../../../utils/dateUtils';

export interface Protocol {
  name: string;
  size?: number;
  // On the server, or picked here and sent on save.
  url?: string;
  file?: File;
}

// What the form holds, as it is typed. Dates are days: YYYY-MM-DD, or ''.
export interface AnimalDraft {
  name: string;
  species: string;
  breed: string;
  years: string;
  months: string;
  birthDate: string;
  arrival: string;
  returned: boolean;
  status: string;
  biteDate: string;
  quarantineEnd: string;
  permission: NonNullable<Animal['quarantine_approval_status']>;
  whatHappened: string;
  imageUrl: string;
  description: string;
  trainerNotes: string;
  // These have requests of their own.
  tagIds: number[];
  scriptIds: number[];
  protocol: Protocol | null;
}

const QUARANTINE = 'bite_quarantine';
const MAX_YEARS = 30;

export const EMPTY_DRAFT: AnimalDraft = {
  name: '', species: '', breed: '', years: '', months: '', birthDate: '', arrival: '', returned: false,
  status: 'available', biteDate: '', quarantineEnd: '', permission: 'requested', whatHappened: '',
  imageUrl: '', description: '', trainerNotes: '', tagIds: [], scriptIds: [], protocol: null,
};

const day = (date?: string) => date?.slice(0, 10) ?? '';

export function draftOf(animal: Animal): AnimalDraft {
  const { estimated_birth_date: birthDate, age, protocol_document_url: url } = animal;
  const { years, months } = calculateAge(day(birthDate), age);
  const isKnown = Boolean(birthDate || age);
  // An archived animal can still have the dates of an earlier quarantine.
  const quarantine = animal.status === QUARANTINE;
  const biteDate = quarantine ? day(animal.quarantine_start_date) : '';
  return {
    name: animal.name,
    species: animal.species,
    breed: animal.breed,
    years: isKnown ? String(years) : '',
    months: isKnown ? String(months) : '',
    birthDate: day(birthDate),
    arrival: day(animal.arrival_date),
    returned: animal.is_returned,
    status: animal.status,
    biteDate,
    quarantineEnd: quarantine ? day(animal.quarantine_end_date) || calculateQuarantineEndDateISO(biteDate) : '',
    permission: quarantine ? animal.quarantine_approval_status ?? '' : 'requested',
    whatHappened: quarantine ? animal.quarantine_incident_details ?? '' : '',
    imageUrl: animal.image_url,
    description: animal.description,
    trainerNotes: animal.trainer_notes ?? '',
    tagIds: animal.tags?.map(({ id }) => id) ?? [],
    scriptIds: animal.scripts?.map(({ id }) => id) ?? [],
    protocol: url ? { name: animal.protocol_document_name || 'Protocol', size: animal.protocol_document_size, url } : null,
  };
}

// Without what belongs to a quarantine, once that is over.
export const withoutQuarantine = (draft: AnimalDraft): AnimalDraft => {
  const { biteDate, quarantineEnd, permission, whatHappened } = EMPTY_DRAFT;
  return { ...draft, biteDate, quarantineEnd, permission, whatHappened };
};

export const inQuarantine = ({ status }: AnimalDraft) => status === QUARANTINE;
export const entersQuarantine = (draft: AnimalDraft, saved: AnimalDraft) => inQuarantine(draft) && !inQuarantine(saved);
export const leavesQuarantine = (draft: AnimalDraft, saved: AnimalDraft) => inQuarantine(saved) && !inQuarantine(draft);

// Another status. A quarantine typed before, or the stored one, comes back as it was.
export function withStatus(draft: AnimalDraft, status: string, saved: AnimalDraft, today: string): AnimalDraft {
  if (status !== QUARANTINE || draft.biteDate) return { ...draft, status };
  if (!inQuarantine(saved)) return { ...draft, status, biteDate: today, quarantineEnd: calculateQuarantineEndDateISO(today) };
  const { biteDate, quarantineEnd, permission, whatHappened } = saved;
  return { ...draft, status, biteDate, quarantineEnd, permission, whatHappened };
}

// The two ways to give an age follow each other. The stored birth date stays when
// the age is typed as it was.
export function withAge(draft: AnimalDraft, saved: AnimalDraft, years: string, months: string, today: string): AnimalDraft {
  if (years === saved.years && months === saved.months) return { ...draft, years, months, birthDate: saved.birthDate };
  const isPossible = (years || months) && Number(years) <= MAX_YEARS && Number(months) <= 11;
  const birthDate = isPossible ? computeEstimatedBirthDate(Number(years), Number(months)) : '';
  // It counts back from the browser's day, which can be ahead of the shelter's.
  return { ...draft, years, months, birthDate: birthDate > today ? today : birthDate };
}

export function withBirthDate(draft: AnimalDraft, birthDate: string): AnimalDraft {
  if (!birthDate) return { ...draft, birthDate, years: '', months: '' };
  const { years, months } = calculateAge(birthDate);
  return { ...draft, birthDate, years: String(years), months: String(months) };
}

// The fields that can be wrong, in the order of the form.
export const CHECKED_FIELDS = ['name', 'age', 'arrival', 'biteDate', 'quarantineEnd', 'whatHappened'] as const;
export type CheckedField = (typeof CHECKED_FIELDS)[number];
export type Problems = Partial<Record<CheckedField, string>>;

function ageProblem({ years, months, birthDate }: AnimalDraft, saved: AnimalDraft, today: string): string | undefined {
  if (years === saved.years && months === saved.months && birthDate === saved.birthDate) return undefined;
  if (birthDate > today) return "The birth date can't be later than today.";
  if (Number(years) > MAX_YEARS) return `Animals here are ${MAX_YEARS} years old at most.`;
  if (Number(months) > 11) return 'Months go up to 11.';
  // The API can change an age, but not take it out.
  if (!years && !months && saved.years) return 'Enter an age. An estimate is fine.';
}

export function problemsOf(draft: AnimalDraft, saved: AnimalDraft, today: string): Problems {
  const problems: Problems = {};
  if (draft.name.trim().length < 2) problems.name = 'Enter a name of at least 2 letters.';
  const age = ageProblem(draft, saved, today);
  if (age) problems.age = age;
  // The server's own date for a new animal can be tomorrow, as it isn't the shelter's.
  if (draft.arrival > today && draft.arrival !== saved.arrival) problems.arrival = "This date can't be later than today.";
  if (inQuarantine(draft)) {
    if (!draft.biteDate) problems.biteDate = 'Enter the date of the bite.';
    else if (draft.biteDate > today && draft.biteDate !== saved.biteDate) problems.biteDate = "This date can't be later than today.";
    else if (draft.quarantineEnd && draft.quarantineEnd < draft.biteDate) problems.quarantineEnd = "It can't end before the bite date.";
    if (entersQuarantine(draft, saved) && !draft.whatHappened.trim()) problems.whatHappened = 'Write what happened.';
  }
  return problems;
}

// What the API gets. It takes a date that isn't there as "leave it as it is".
export function requestOf(draft: AnimalDraft, saved: AnimalDraft, today: string, isNew: boolean, endedOn?: string): Partial<Animal> {
  return {
    name: draft.name.trim(),
    species: draft.species.trim(),
    breed: draft.breed.trim(),
    age: Number(draft.years),
    estimated_birth_date: draft.birthDate !== saved.birthDate && draft.birthDate ? draft.birthDate : undefined,
    description: draft.description,
    trainer_notes: draft.trainerNotes,
    image_url: draft.imageUrl,
    status: draft.status,
    arrival_date: draft.arrival || (isNew || saved.arrival ? today : undefined),
    is_returned: draft.returned,
    ...(inQuarantine(draft) && {
      quarantine_start_date: draft.biteDate,
      quarantine_end_date: draft.quarantineEnd || calculateQuarantineEndDateISO(draft.biteDate),
      quarantine_approval_status: draft.permission,
      quarantine_incident_details: draft.whatHappened,
    }),
    ...(leavesQuarantine(draft, saved) && { quarantine_end_date: endedOn }),
  };
}
