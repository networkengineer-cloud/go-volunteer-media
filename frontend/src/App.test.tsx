import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import api from './api/client';
import App from './App';
import { useAuth } from './hooks/useAuth';

vi.mock('./pages/AnimalDetailPage', () => ({
  default: () => {
    throw new RangeError('Invalid time value');
  },
}));
vi.mock('./pages/Login', () => ({
  default: function Login() {
    const { login } = useAuth();
    return <><p>Please log in</p><button onClick={() => login('sam', 'secret')}>Log in</button></>;
  },
}));

describe('App: a page that crashed', () => {
  const adapter = api.defaults.adapter;

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    api.defaults.adapter = async (config) => ({
      data: config.url === '/me' ? { id: 1, public_id: 'me', username: 'sam' } : config.url === '/settings' ? {} : [],
      status: 200, statusText: 'OK', headers: {}, config,
    });
    localStorage.setItem('token', 'token');
    window.history.replaceState(null, '', '/groups/7/animals/5/view');
    render(<App />);
    await screen.findByText('Somebody chewed through this page');
  });
  afterEach(() => {
    api.defaults.adapter = adapter;
    window.history.replaceState(null, '', '/');
    vi.restoreAllMocks();
  });

  it('goes to the login page after logging out', async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Logout' }));
    expect(await screen.findByText('Please log in')).toBeInTheDocument();
    expect(screen.queryByText('Somebody chewed through this page')).not.toBeInTheDocument();
  });

  it('goes to the login page after logging out in another tab', async () => {
    localStorage.removeItem('token');
    act(() => {
      window.dispatchEvent(new Event('storage'));
    });
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
    expect(screen.getByText('Please log in')).toBeInTheDocument();
  });
});

describe('App: a link opened while signed out', () => {
  const adapter = api.defaults.adapter;
  const user = { id: 1, public_id: 'me', username: 'sam', new_look_available: true, default_group_id: 1 };
  const announcement = { id: 5, title: 'New muzzles', content: 'In the closet.', created_at: '2026-12-21T01:00:00Z' };

  beforeEach(() => {
    const answers: Record<string, unknown> = {
      '/login': { token: 'token', user }, '/me': user, '/settings': {}, '/groups/7/updates/5': announcement,
    };
    api.defaults.adapter = async (config) => ({
      data: answers[config.url ?? ''] ?? [], status: 200, statusText: 'OK', headers: {}, config,
    });
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('newLook:me', 'on');
    window.history.replaceState(null, '', '/groups/7/announcements/5');
  });
  afterEach(() => {
    api.defaults.adapter = adapter;
    localStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  // Back at the login page, they would be sent on to their default group.
  it("leaves no login page to go back to, so Home is that group's", async () => {
    render(<App />);
    await userEvent.click(await screen.findByRole('button', { name: 'Log in' }));
    await screen.findByRole('heading', { name: 'New muzzles' });
    expect(window.location.pathname).toBe('/groups/7/announcements/5');
    await userEvent.click(screen.getByRole('button', { name: 'Home' }));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/groups/7?view=activity'));
  });
});
