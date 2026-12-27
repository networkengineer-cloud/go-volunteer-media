import { describe, expect, it } from 'vitest';
import type { Animal } from '../api/client';
import { animalFilterParams, matchesFilters, parseAnimalFilters } from './animalFilters';

const parse = (search: string) => parseAnimalFilters(new URLSearchParams(search));

describe('animal filters', () => {
  it('reads the address, without what is no filter', () => {
    expect(parse('')).toEqual({ show: 'active', tags: [], name: '' });
    expect(parse('status=foster&tags=3,x,3,-1,12&name=Bis')).toEqual({ show: 'foster', tags: [3, 12], name: 'Bis' });
    expect(parse('status=gone')).toMatchObject({ show: 'active' });
  });

  it('writes the address it reads', () => {
    const filters = { show: 'all', tags: [3, 12], name: 'Bis & co' } as const;
    expect(parse(new URLSearchParams(animalFilterParams({ ...filters, tags: [...filters.tags] })).toString())).toEqual(filters);
    expect(animalFilterParams({ show: 'active', tags: [], name: ' ' })).toEqual({});
  });

  it('matches status, any of the tags and part of the name', () => {
    const animal = { name: 'Biscuit', status: 'under_vet_care', tags: [{ id: 3 }] } as Animal;
    const matches = (search: string) => matchesFilters(animal, parse(search));
    expect(matches('')).toBe(true);
    expect(matches('status=all&tags=3,4&name=CUIT ')).toBe(true);
    expect(matches('status=available')).toBe(false);
    expect(matches('tags=4')).toBe(false);
    expect(matches('name=max')).toBe(false);
    expect(matchesFilters({ ...animal, status: 'foster' }, parse(''))).toBe(false);
  });
});
