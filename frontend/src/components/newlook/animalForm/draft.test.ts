import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Animal } from '../../../api/client';
import {
  draftOf, EMPTY_DRAFT, entersQuarantine, leavesQuarantine, problemsOf, requestOf, withAge, withBirthDate, withoutQuarantine, withStatus,
} from './draft';
import type { AnimalDraft } from './draft';

// A Wednesday. 10 days on is a Saturday.
const TODAY = '2026-12-16';

const animal = (more: Partial<Animal> = {}) =>
  ({ id: 5, group_id: 7, name: 'Juniper', species: 'Dog', breed: 'Shepherd mix', age: 0, description: '', image_url: '', status: 'available', is_returned: false, ...more }) as Animal;
const draft = (more: Partial<AnimalDraft> = {}): AnimalDraft => ({ ...EMPTY_DRAFT, name: 'Juniper', ...more });
const quarantined = draft({ status: 'bite_quarantine', biteDate: '2026-12-10', quarantineEnd: '2026-12-21', permission: '', whatHappened: 'Nipped.' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${TODAY}T18:00:00Z`) });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('draftOf', () => {
  it('takes days from the dates, and the age from the birth date', () => {
    expect(draftOf(animal({ age: 3, estimated_birth_date: '2023-06-10T00:00:00Z', arrival_date: '2026-10-01T00:00:00Z' })))
      .toMatchObject({ birthDate: '2023-06-10', years: '3', months: '6', arrival: '2026-10-01' });
  });

  it('leaves an unknown age empty', () => {
    expect(draftOf(animal())).toMatchObject({ years: '', months: '', birthDate: '', arrival: '' });
  });

  it('keeps tags, scripts and the protocol document', () => {
    const more = { tags: [{ id: 2 }], scripts: [{ id: 4 }], protocol_document_url: '/doc', protocol_document_name: 'Care.pdf', protocol_document_size: 10 };
    expect(draftOf(animal(more as Partial<Animal>))).toMatchObject({ tagIds: [2], scriptIds: [4], protocol: { name: 'Care.pdf', size: 10, url: '/doc' } });
  });

  it('works out the end of a quarantine that has none', () => {
    expect(draftOf(animal({ status: 'bite_quarantine', quarantine_start_date: '2026-12-16T00:00:00Z' })))
      .toMatchObject({ biteDate: '2026-12-16', quarantineEnd: '2026-12-28', permission: '' });
  });

  it('leaves out an earlier quarantine of an animal that is not in one', () => {
    const earlier = { status: 'archived', quarantine_start_date: '2026-01-05T00:00:00Z', quarantine_end_date: '2026-01-15T00:00:00Z', quarantine_incident_details: 'Old.' };
    expect(draftOf(animal(earlier))).toMatchObject({ biteDate: '', quarantineEnd: '', whatHappened: '', permission: 'requested' });
  });
});

describe('status', () => {
  it('starts a quarantine today, ending 10 days on and off the weekend', () => {
    expect(withStatus(draft(), 'bite_quarantine', draft(), TODAY)).toMatchObject({ status: 'bite_quarantine', biteDate: TODAY, quarantineEnd: '2026-12-28' });
  });

  it('brings back a quarantine as it was', () => {
    expect(withStatus(withStatus(quarantined, 'foster', quarantined, TODAY), 'bite_quarantine', quarantined, TODAY)).toEqual(quarantined);
  });

  it('tells entering from leaving', () => {
    expect(entersQuarantine(quarantined, draft())).toBe(true);
    expect(leavesQuarantine(draft(), quarantined)).toBe(true);
    expect(entersQuarantine(quarantined, quarantined)).toBe(false);
    expect(leavesQuarantine(quarantined, quarantined)).toBe(false);
  });

  it('takes out what belongs to a quarantine', () => {
    expect(withoutQuarantine({ ...quarantined, status: 'available' })).toEqual(draft());
  });
});

describe('age and birth date', () => {
  it('counts a birth date from the age', () => {
    expect(withAge(draft(), draft(), '2', '3', TODAY)).toMatchObject({ years: '2', months: '3', birthDate: '2024-09-16' });
  });

  it('never gives a birth date after the shelter\'s today', () => {
    expect(withAge(draft(), draft(), '0', '0', '2026-12-15').birthDate).toBe('2026-12-15');
  });

  it('keeps the stored birth date when the age is typed as it was', () => {
    const saved = draft({ years: '3', months: '6', birthDate: '2023-06-01' });
    const typed = withAge(saved, saved, '4', '6', TODAY);
    expect(withAge(typed, saved, '3', '6', TODAY).birthDate).toBe('2023-06-01');
  });

  it('gives no birth date for an age that cannot be', () => {
    expect(withAge(draft(), draft(), '31', '', TODAY).birthDate).toBe('');
    expect(withAge(draft(), draft(), '1', '12', TODAY).birthDate).toBe('');
  });

  it('fills the age from a birth date, and empties both', () => {
    expect(withBirthDate(draft(), '2024-09-16')).toMatchObject({ years: '2', months: '3' });
    expect(withBirthDate(draft({ years: '2', months: '3' }), '')).toMatchObject({ birthDate: '', years: '', months: '' });
  });
});

describe('problemsOf', () => {
  const problems = (more: Partial<AnimalDraft>, saved = EMPTY_DRAFT) => problemsOf(draft(more), saved, TODAY);

  it('finds nothing wrong with just a name', () => {
    expect(problems({})).toEqual({});
  });

  it('wants a name of 2 letters, not counting spaces', () => {
    expect(problems({ name: ' J ' }).name).toBe('Enter a name of at least 2 letters.');
  });

  it.each([
    [{ birthDate: '2026-12-17' }, "The birth date can't be later than today."],
    [{ years: '31' }, 'Animals here are 30 years old at most.'],
    [{ months: '12' }, 'Months go up to 11.'],
  ])('refuses the age %o', (age, message) => {
    expect(problems(age).age).toBe(message);
  });

  it('wants an age kept once there is one', () => {
    expect(problems({}, draft({ years: '2', months: '0' })).age).toBe('Enter an age. An estimate is fine.');
  });

  it('leaves a stored age alone', () => {
    const stored = draft({ years: '35', months: '0' });
    expect(problemsOf(stored, stored, TODAY)).toEqual({});
  });

  it('refuses a new arrival date after today, but not the stored one', () => {
    expect(problems({ arrival: '2026-12-17' }).arrival).toBe("This date can't be later than today.");
    expect(problems({ arrival: '2026-12-17' }, draft({ arrival: '2026-12-17' })).arrival).toBeUndefined();
  });

  it('wants the bite date and what happened for a new quarantine', () => {
    expect(problems({ status: 'bite_quarantine', whatHappened: '  ' }))
      .toEqual({ biteDate: 'Enter the date of the bite.', whatHappened: 'Write what happened.' });
  });

  it('refuses an end before the bite date', () => {
    expect(problemsOf({ ...quarantined, quarantineEnd: '2026-12-09' }, quarantined, TODAY))
      .toEqual({ quarantineEnd: "It can't end before the bite date." });
  });

  it('does not ask a stored quarantine for what happened', () => {
    const stored = { ...quarantined, whatHappened: '' };
    expect(problemsOf(stored, stored, TODAY)).toEqual({});
  });
});

describe('requestOf', () => {
  it('trims, and dates a new animal today', () => {
    const request = requestOf(draft({ name: ' Juniper ', breed: ' Mix ', years: '2' }), EMPTY_DRAFT, TODAY, true);
    expect(request).toMatchObject({ name: 'Juniper', breed: 'Mix', age: 2, arrival_date: TODAY });
    expect(request).not.toHaveProperty('quarantine_start_date');
  });

  it('sends a birth date only when it changed', () => {
    const saved = draft({ birthDate: '2023-06-10', years: '3', months: '6' });
    expect(requestOf(saved, saved, TODAY, false).estimated_birth_date).toBeUndefined();
    expect(requestOf({ ...saved, birthDate: '2023-01-01' }, saved, TODAY, false).estimated_birth_date).toBe('2023-01-01');
  });

  it('leaves a missing arrival date missing, and dates a cleared one today', () => {
    expect(requestOf(draft(), draft(), TODAY, false).arrival_date).toBeUndefined();
    expect(requestOf(draft(), draft({ arrival: '2026-10-01' }), TODAY, false).arrival_date).toBe(TODAY);
  });

  it('sends a quarantine, with permission as it is', () => {
    expect(requestOf(quarantined, quarantined, TODAY, false)).toMatchObject({
      quarantine_start_date: '2026-12-10', quarantine_end_date: '2026-12-21', quarantine_approval_status: '', quarantine_incident_details: 'Nipped.',
    });
  });

  it('sends the day a quarantine ended', () => {
    const request = requestOf({ ...quarantined, status: 'available' }, quarantined, TODAY, false, '2026-12-15');
    expect(request.quarantine_end_date).toBe('2026-12-15');
    expect(request).not.toHaveProperty('quarantine_start_date');
  });
});
