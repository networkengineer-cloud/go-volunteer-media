// The user_id in a login token, or null if it can't be read. Only for telling
// people apart in the browser: the server is what verifies the token.
function tokenUserId(token: string | null): number | null {
  try {
    const payload = token!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).user_id ?? null;
  } catch {
    return null;
  }
}

// Whether two tokens sign in the same person. Changing your password replaces
// your token, so different tokens don't have to mean different people.
export function isSamePerson(a: string | null, b: string | null): boolean {
  if (a === b) return true;
  const id = tokenUserId(a);
  return id !== null && id === tokenUserId(b);
}

// Why the shared token went away. Set when the server refused it, so tabs that
// follow the sign-out can say so and come back to their page after login, which
// they must not do after a logout: someone else may be next at the device.
const expiredKey = 'sessionExpired';

export function markSessionExpired(expired: boolean): void {
  try {
    if (expired) {
      localStorage.setItem(expiredKey, 'true');
    } else {
      localStorage.removeItem(expiredKey);
    }
  } catch {
    // ignore storage errors
  }
}

export function sessionHasExpired(): boolean {
  try {
    return localStorage.getItem(expiredKey) === 'true';
  } catch {
    return false;
  }
}
