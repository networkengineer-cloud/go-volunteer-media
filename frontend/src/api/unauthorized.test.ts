import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios';
import api, { authApi } from './client';
import { sessionHasExpired } from '../utils/sessionToken';

describe('a 401 response', () => {
  const location = { pathname: '/settings', search: '', href: '' };
  const adapter = api.defaults.adapter;
  // Refuses the request, after whatever happens while it is pending.
  const refuseAfter = (meanwhile: () => void) => {
    api.defaults.adapter = (async (config) => {
      meanwhile();
      throw new AxiosError('refused', undefined, config, null, { status: 401 } as AxiosResponse);
    }) as AxiosAdapter;
  };

  beforeEach(() => {
    location.href = '';
    vi.stubGlobal('location', location);
    localStorage.setItem('token', 'old');
  });
  afterEach(() => {
    api.defaults.adapter = adapter;
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('signs out when the refused token is still the current one', async () => {
    refuseAfter(() => {});
    await expect(api.get('/me')).rejects.toThrow('refused');
    expect(localStorage.getItem('token')).toBeNull();
    expect(location.href).toBe('/login?expired=true');
    expect(sessionHasExpired()).toBe(true); // for the other tabs
  });

  it('keeps a login that replaced the refused token meanwhile', async () => {
    refuseAfter(() => localStorage.setItem('token', 'new'));
    await expect(api.get('/me')).rejects.toThrow('refused');
    expect(localStorage.getItem('token')).toBe('new');
    expect(sessionHasExpired()).toBe(false);
    expect(location.href).toBe('');
  });

  it('leaves the session alone when it is a wrong password at login', async () => {
    refuseAfter(() => {});
    await expect(authApi.login('ann', 'mistyped')).rejects.toThrow('refused');
    expect(localStorage.getItem('token')).toBe('old');
    expect(location.href).toBe('');
  });
});
