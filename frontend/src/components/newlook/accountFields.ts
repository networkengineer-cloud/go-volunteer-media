// What the server accepts for an account's name to log in with, and its email.
export function usernameProblem(username: string): string | undefined {
  const name = username.trim();
  if (!name) return 'Enter a username.';
  if (name.length < 3) return 'Use at least 3 characters.';
  if (!/^[a-zA-Z0-9_.-]+$/.test(name)) return 'Use only letters, numbers, dots, hyphens and _.';
}

export function emailProblem(email: string): string | undefined {
  if (!email.trim()) return 'Enter an email address.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "This doesn't look like an email address.";
}

export function passwordProblem(password: string): string | undefined {
  // The server counts characters for the least, and bytes for the most.
  if ([...password].length < 8) return 'Use at least 8 characters.';
  if (new TextEncoder().encode(password).length > 72) return 'This is too long. Use at most 72 characters, or fewer with accents or emoji.';
}
