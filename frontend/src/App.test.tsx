import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import api from './api/client';
import App from './App';

vi.mock('./pages/AnimalDetailPage', () => ({
  default: () => {
    throw new RangeError('Invalid time value');
  },
}));
vi.mock('./pages/Login', () => ({ default: () => <p>Please log in</p> }));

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
