import axios from 'axios';

// For a request with a password in it. The whole error holds what was sent, so
// this logs only how it failed.
export function logFailure(what: string, error: unknown) {
  if (axios.isAxiosError(error)) console.error(what, error.response?.status ?? error.code, error.message);
  else console.error(what, error);
}
