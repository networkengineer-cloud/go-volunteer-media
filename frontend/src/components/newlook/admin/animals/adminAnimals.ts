import type { Animal } from '../../../../api/client';
import { animalFilterParams, ANIMAL_SHOWS, matchesFilters, parseAnimalFilters } from '../../../../utils/animalFilters';
import type { AnimalShow } from '../../../../utils/animalFilters';
import { animalFacts, quarantineDays, statusLabel, weekdayDate } from '../../animal/facts';

// Which animals the admins' list shows, as it stands in the address.
export interface AdminAnimalFilters {
  show: AnimalShow;
  group: number | null;
  name: string;
  look: 'table' | 'cards'; // on desktop
}

// Without archived, which has a button of its own.
export const STATUSES = ANIMAL_SHOWS.filter((show) => !['active', 'archived', 'all'].includes(show));

export const showLabel = (show: AnimalShow) => (show === 'all' ? 'All, also archived' : statusLabel(show));

export function parseFilters(params: URLSearchParams): AdminAnimalFilters {
  const { show, name } = parseAnimalFilters(params);
  return { show, name, group: Number(params.get('group')) || null, look: params.get('look') === 'cards' ? 'cards' : 'table' };
}

export const filterParams = ({ show, group, name, look }: AdminAnimalFilters): Record<string, string> => ({
  ...animalFilterParams({ show, name, tags: [] }),
  ...(group !== null && { group: String(group) }),
  ...(look === 'cards' && { look }),
});

export const isShown = (animal: Animal, { show, group, name }: AdminAnimalFilters) =>
  (group === null || animal.group_id === group) && matchesFilters(animal, { show, name, tags: [] });

export const count = (animals: number) => `${animals} ${animals === 1 ? 'animal' : 'animals'}`;
export const inDays = (days: number) => `${days} ${days === 1 ? 'day' : 'days'}`;

// Undefined for one that is archived or has no arrival date.
export const daysHere = (animal: Animal, today: string) => animalFacts(animal, today).daysHere;

export function countAnimals(animals: Animal[], today: string) {
  const having = (status: string) => animals.filter((animal) => animal.status === status).length;
  const stays = animals.map((animal) => daysHere(animal, today)).filter((days) => days !== undefined);
  return {
    total: animals.length,
    available: having('available'),
    foster: having('foster'),
    quarantine: having('bite_quarantine'),
    archived: having('archived'),
    averageStay: stays.length > 0 ? Math.round(stays.reduce((sum, days) => sum + days, 0) / stays.length) : undefined,
  };
}

// "Until Tue Dec 29 · cleared to work"
export function quarantineText(animal: Animal, today: string): string | undefined {
  if (animal.status !== 'bite_quarantine') return undefined;
  const { end } = quarantineDays(animal, today);
  const cleared = animal.quarantine_approval_status === 'granted' ? 'cleared to work' : 'not cleared yet';
  return end ? `Until ${weekdayDate(end)} · ${cleared}` : cleared.charAt(0).toUpperCase() + cleared.slice(1);
}
