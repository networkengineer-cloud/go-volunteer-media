import type { User } from '../api/client';

// The "Try the new look" choice from Settings. It is saved on this device only,
// under the user's public_id so people sharing a device each keep their own.
export const newLookKey = (publicId: string) => `newLook:${publicId}`;

const CHANGED = 'newlookchange';

// Calls back when the choice changes, in this tab or another one. Returns the
// function that stops it. Components use hooks/useNewLook instead.
export function onNewLookChange(callback: () => void): () => void {
  window.addEventListener(CHANGED, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(CHANGED, callback);
    window.removeEventListener('storage', callback);
  };
}

// Whether this user should get the new look: they are still offered it (the
// new-look-toggle flag, from GET /me) and they turned it on here. The answer is
// as fresh as the user passed in: useAuth()'s only updates on reload or login.
export function newLookChosen(user: Pick<User, 'public_id' | 'new_look_available'> | null): boolean {
  if (!user?.new_look_available) return false;
  try {
    return localStorage.getItem(newLookKey(user.public_id)) === 'on';
  } catch {
    return false;
  }
}

// Returns false if the browser refused to store the choice.
export function saveNewLookChoice(publicId: string, on: boolean): boolean {
  try {
    if (on) {
      localStorage.setItem(newLookKey(publicId), 'on');
    } else {
      localStorage.removeItem(newLookKey(publicId));
    }
    window.dispatchEvent(new Event(CHANGED));
    return true;
  } catch {
    return false;
  }
}
