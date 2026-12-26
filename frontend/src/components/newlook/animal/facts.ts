import type { Animal } from '../../../api/client';
import { calculateAge, calculateQuarantineEndDateISO, formatAge } from '../../../utils/dateUtils';

const DAY_MS = 24 * 60 * 60 * 1000;

const isoDay = (date: string) => date.slice(0, 10);
// Both are calendar days, so neither the clock nor a time zone comes into it.
const daysBetween = (from: string, to: string) => Math.round((Date.parse(isoDay(to)) - Date.parse(isoDay(from))) / DAY_MS);

const AT_THE_SHELTER = ['available', 'bite_quarantine'];

// Breed, age and days at the shelter, as far as they are known.
export function animalFacts(animal: Animal, today: string): { breedAndAge: string[]; daysHere?: number } {
  const { years, months } = calculateAge(animal.estimated_birth_date, animal.age);
  const age = animal.estimated_birth_date || animal.age ? formatAge(years, months) : '';
  const days = animal.arrival_date && AT_THE_SHELTER.includes(animal.status) ? daysBetween(animal.arrival_date, today) : -1;
  return { breedAndAge: [animal.breed, age].filter(Boolean), daysHere: days >= 0 ? days : undefined };
}

// "Bite quarantine"
export const statusLabel = (status: string) => {
  const words = status.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const statusTone = (status: string) =>
  ({ available: 'good', bite_quarantine: 'poor' })[status] ?? 'okay';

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
