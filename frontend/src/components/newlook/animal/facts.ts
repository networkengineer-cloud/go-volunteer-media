import type { Animal, Group } from '../../../api/client';
import { CURRENT_STATUSES } from '../../../utils/animalFilters';
import { calculateAge, calculateQuarantineEndDateISO, formatAge } from '../../../utils/dateUtils';

const DAY_MS = 24 * 60 * 60 * 1000;

const isoDay = (date: string) => date.slice(0, 10);
// Both are calendar days, so neither the clock nor a time zone comes into it.
const daysBetween = (from: string, to: string) => Math.round((Date.parse(isoDay(to)) - Date.parse(isoDay(from))) / DAY_MS);

// Breed, age and, unless left out, days at the shelter, as far as they are known.
// An animal in foster is still the shelter's, so its days count, as they do in Numbers.
export function animalFacts(animal: Animal, today: string, withDays = true): { facts: string[]; daysHere?: number } {
  const { years, months } = calculateAge(animal.estimated_birth_date, animal.age);
  const age = animal.estimated_birth_date || animal.age ? formatAge(years, months) : '';
  const days = withDays && animal.arrival_date && CURRENT_STATUSES.includes(animal.status) ? daysBetween(animal.arrival_date, today) : -1;
  const facts = [animal.breed, age].filter(Boolean);
  if (days < 0) return { facts };
  return { facts: [...facts, `${days} ${days === 1 ? 'day' : 'days'}`], daysHere: days };
}

export const capitalize = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

// "Bite quarantine", "Vet care"
export const statusLabel = (status: string) => capitalize(status.replace(/^under_/, '').replace(/_/g, ' '));

export const statusTone = (status: string) =>
  ({ available: 'good', bite_quarantine: 'poor', under_vet_care: 'info' })[status] ?? 'okay';

// When it ends, and which day of it today is. The end can be moved by staff,
// and off a weekend, so the length isn't always the same.
export function quarantineDays(animal: Animal, today: string): { end?: string; day?: number; length?: number } {
  const start = animal.quarantine_start_date;
  const end = animal.quarantine_end_date || calculateQuarantineEndDateISO(start) || undefined;
  if (!start || !end) return { end };
  const day = Math.max(1, daysBetween(start, today));
  const length = daysBetween(start, end);
  return day <= length ? { end, day, length } : { end };
}

// Whether people may work with an animal in quarantine.
export const quarantinePermission = (approval: string | undefined): string =>
  ({ granted: 'cleared to work', requested: 'not cleared to work yet, permission requested' })[approval ?? '']
  ?? 'not cleared to work yet';

// "Tue Dec 29"
export const weekdayDate = (date: string) =>
  new Date(`${date.slice(0, 10)}T00:00:00`)
    .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    .replace(',', '');

// Whether there is a Scripts tab.
export const hasFiles = (animal: Animal, group: Group | null) =>
  Boolean(group?.has_protocols || animal.protocol_document_url || animal.scripts?.length);
