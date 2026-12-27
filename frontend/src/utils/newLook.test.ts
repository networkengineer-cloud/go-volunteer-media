import { describe, expect, it } from 'vitest';
import { newLookChosen, saveNewLookChoice } from './newLook';

describe('newLookChosen', () => {
  const user = { public_id: '00000000-0000-4000-8000-00000000000a', new_look_available: true };

  it('needs both the flag and the choice', () => {
    expect(newLookChosen(user)).toBe(false);
    saveNewLookChoice(user.public_id, true);
    expect(newLookChosen(user)).toBe(true);

    // The flag was turned off for them, or the response didn't carry it.
    expect(newLookChosen({ ...user, new_look_available: false })).toBe(false);
    expect(newLookChosen({ public_id: user.public_id })).toBe(false);
  });

  it('is off for someone else and when nobody is signed in', () => {
    saveNewLookChoice(user.public_id, true);
    expect(newLookChosen({ ...user, public_id: '00000000-0000-4000-8000-00000000000b' })).toBe(false);
    expect(newLookChosen(null)).toBe(false);
  });
});
