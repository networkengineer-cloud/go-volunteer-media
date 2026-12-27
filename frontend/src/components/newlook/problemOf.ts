import axios from 'axios';

// What the server says is wrong, if it says so.
export const problemOf = (error: unknown, otherwise: string): string =>
  (axios.isAxiosError(error) && error.response?.data?.error) || otherwise;
