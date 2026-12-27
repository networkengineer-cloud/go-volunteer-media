import type { Animal, Group } from '../../../api/client';
import { calculateAge, calculateQuarantineEndDateISO, formatAge } from '../../../utils/dateUtils';

const DAY_MS = 24 * 60 * 60 * 1000;

const isoDay = (date: string) => date.slice(0, 10);
// Both are calendar days, so neither the clock nor a time zone comes into it.
const daysBetween = (from: string, to: string) => Math.round((Date.parse(isoDay(to)) - Date.parse(isoDay(from))) / DAY_MS);

const AT_THE_SHELTER = ['available', 'bite_quarantine', 'under_vet_care', 'under_behavior_mod'];

// Breed, age and, unless left out, days at the shelter, as far as they are known.
export function animalFacts(animal: Animal, today: string, withDays = true): { facts: string[]; daysHere?: number } {
  const { years, months } = calculateAge(animal.estimated_birth_date, animal.age);
  const age = animal.estimated_birth_date || animal.age ? formatAge(years, months) : '';
  const days = withDays && animal.arrival_date && AT_THE_SHELTER.includes(animal.status) ? daysBetween(animal.arrival_date, today) : -1;
  const facts = [animal.breed, age].filter(Boolean);
  if (days < 0) return { facts };
  return { facts: [...facts, `${days} ${days === 1 ? 'day' : 'days'}`], daysHere: days };
}

// "Bite quarantine", "Vet care"
export const statusLabel = (status: string) => {
  const words = status.replace(/^under_/, '').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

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

// "Tue Dec 29"
export const weekdayDate = (date: string) =>
  new Date(`${date.slice(0, 10)}T00:00:00`)
    .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    .replace(',', '');

// Whether there is a Scripts tab.
export const hasFiles = (animal: Animal, group: Group | null) =>
  Boolean(group?.has_protocols || animal.protocol_document_url || animal.scripts?.length);

const written = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${isoDay(date)}T00:00:00`).toLocaleDateString('en-US', options);
const DAY: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
const DAY_AND_YEAR: Intl.DateTimeFormatOptions = { ...DAY, year: 'numeric' };

// "10 days, during an earlier stay". One that was still going on when the animal
// arrived belongs to this stay.
function quarantineNote(start: string, end: string | null, arrival?: string): string {
  const days = end ? daysBetween(start, end) : -1;
  const length = days < 0 ? '' : days === 0 ? 'Same day' : `${days} ${days === 1 ? 'day' : 'days'}`;
  if (!arrival || isoDay(end ?? start) >= isoDay(arrival)) return length;
  return length ? `${length}, during an earlier stay` : 'During an earlier stay';
}

// "Nov 3 – Nov 13, 2026"
function quarantineDates(start: string, end: string | null): string {
  if (!end) return `${written(start, DAY_AND_YEAR)} – end date unknown`;
  const sameYear = start.slice(0, 4) === end.slice(0, 4);
  return `${written(start, sameYear ? DAY : DAY_AND_YEAR)} – ${written(end, DAY_AND_YEAR)}`;
}

// The quarantines that are over, newest first, and a line that sums them up.
export function pastQuarantines(animal: Animal) {
  const incidents = [...(animal.bq_incidents ?? [])].sort((a, b) => b.start_date.localeCompare(a.start_date));
  if (incidents.length === 0) return undefined;
  const count = `${incidents.length} past ${incidents.length === 1 ? 'quarantine' : 'quarantines'}`;
  return {
    summary: `${count} · ${written(incidents[0].start_date, { month: 'short', year: 'numeric' })}`,
    quarantines: incidents.map(({ id, start_date, end_date, incident_details }) => ({
      id,
      dates: quarantineDates(start_date, end_date),
      note: quarantineNote(start_date, end_date, animal.arrival_date),
      details: incident_details,
    })),
  };
}
