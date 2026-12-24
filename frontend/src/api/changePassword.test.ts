import { beforeEach, describe, expect, it, vi } from 'vitest';
import api, { authApi } from './client';

describe('authApi.changePassword', () => {
  beforeEach(() => localStorage.setItem('token', 'old'));

  it('keeps this session signed in with the new token', async () => {
    vi.spyOn(api, 'post').mockResolvedValue({ data: { message: 'ok', token: 'new' } });
    await authApi.changePassword(1, 'current', 'next');
    expect(localStorage.getItem('token')).toBe('new');
  });

  it('leaves the token alone when the change fails', async () => {
    vi.spyOn(api, 'post').mockRejectedValue(new Error('no'));
    await expect(authApi.changePassword(1, 'wrong', 'next')).rejects.toThrow();
    expect(localStorage.getItem('token')).toBe('old');
  });
});
