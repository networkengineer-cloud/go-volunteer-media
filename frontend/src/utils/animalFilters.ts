import type { Animal } from '../api/client';

// Which animals the new look's list shows, as it stands in the address, next to
// ?view=animals.

const ACTIVE = ['available', 'bite_quarantine', 'under_vet_care', 'under_behavior_mod'];

// Every status but archived. Those are many, and seldom asked for.
export const CURRENT_STATUSES = [...ACTIVE, 'foster'];

export const ANIMAL_SHOWS = [
  'active', 'available', 'bite_quarantine', 'under_vet_care', 'under_behavior_mod', 'foster', 'archived', 'all',
] as const;
export type AnimalShow = (typeof ANIMAL_SHOWS)[number];

export interface AnimalFilters {
  show: AnimalShow;
  tags: number[]; // an animal with any of these
  name: string;
}

export const needsArchived = (show: AnimalShow) => show === 'archived' || show === 'all';

export const hasStatus = ({ status }: Animal, show: AnimalShow) =>
  show === 'all' || (show === 'active' ? ACTIVE.includes(status) : status === show);

export function matchesFilters(animal: Animal, { show, tags, name }: AnimalFilters): boolean {
  return (
    hasStatus(animal, show) &&
    animal.name.toLowerCase().includes(name.trim().toLowerCase()) &&
    (tags.length === 0 || Boolean(animal.tags?.some(({ id }) => tags.includes(id))))
  );
}

// Someone may have typed or shortened the address, so whatever isn't a filter is left out.
export function parseAnimalFilters(params: URLSearchParams): AnimalFilters {
  const tags = (params.get('tags') ?? '').split(',').filter((id) => /^[1-9]\d{0,8}$/.test(id)).map(Number);
  return {
    show: ANIMAL_SHOWS.find((show) => show === params.get('status')) ?? 'active',
    tags: [...new Set(tags)],
    name: params.get('name') ?? '',
  };
}

// The other way round.
export function animalFilterParams({ show, tags, name }: AnimalFilters): Record<string, string> {
  return {
    ...(show !== 'active' && { status: show }),
    ...(tags.length > 0 && { tags: tags.join(',') }),
    ...(name.trim() && { name: name.trim() }),
  };
}
