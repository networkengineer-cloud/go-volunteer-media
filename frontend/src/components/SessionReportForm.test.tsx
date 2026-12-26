import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import SessionReportForm from './SessionReportForm';
import { AuthProvider } from '../contexts/AuthContext';
import { useAuth } from '../hooks/useAuth';
import { authApi } from '../api/client';

vi.mock('../api/client', () => ({
  authApi: { login: vi.fn(), register: vi.fn(), getCurrentUser: vi.fn() },
}));

const ann = { id: 1, username: 'ann', public_id: '00000000-0000-4000-8000-00000000000a' };
const ben = { id: 2, username: 'ben', public_id: '00000000-0000-4000-8000-00000000000b' };
const onSubmit = vi.fn();
let auth: ReturnType<typeof useAuth>;

// As in the app: the form is only on screen while someone is signed in.
const Device = () => {
  auth = useAuth();
  return auth.isAuthenticated
    ? <SessionReportForm animalId={5} availableTags={[]} onSubmit={onSubmit} submitting={false} />
    : null;
};

const login = async (user: { username: string }) => {
  vi.mocked(authApi.login).mockResolvedValue({ data: { token: `token-${user.username}`, user } } as never);
  vi.mocked(authApi.getCurrentUser).mockResolvedValue({ data: user } as never);
  await act(() => auth.login(user.username, 'password'));
};
const logout = () => act(() => auth.logout());
const medicalNotes = () => {
  fireEvent.click(screen.getByRole('tab', { name: /escalations/i }));
  return screen.getByLabelText('Medical concerns');
};
const typeAndAutosave = (text: string) => {
  fireEvent.change(medicalNotes(), { target: { value: text } });
  act(() => { vi.advanceTimersByTime(30000); });
};
const restoreButton = () => screen.queryByRole('button', { name: 'Restore Draft' });

describe('SessionReportForm drafts on a shared device', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    render(<AuthProvider><Device /></AuthProvider>);
  });
  afterEach(() => vi.useRealTimers());

  it("offers each person only their own draft, also after logging in again", async () => {
    await login(ann);
    typeAndAutosave('Ann: limping');
    expect(screen.getByText('✓ Draft saved')).toBeInTheDocument();
    logout();

    await login(ben);
    expect(restoreButton()).toBeNull();
    expect(medicalNotes()).toHaveValue('');
    typeAndAutosave('Ben: coughing');
    logout();

    await login(ann);
    fireEvent.click(restoreButton()!);
    expect(medicalNotes()).toHaveValue('Ann: limping');
    logout();

    await login(ben);
    fireEvent.click(restoreButton()!);
    expect(medicalNotes()).toHaveValue('Ben: coughing');
  });

  it("keeps Ann's draft when Ben posts a report for the same animal", async () => {
    await login(ann);
    typeAndAutosave('Ann: limping');
    logout();

    await login(ben);
    typeAndAutosave('Ben: coughing');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Post Session Report' })); });
    expect(onSubmit.mock.calls[0][0]).toBe('**Medical:** Ben: coughing');
    logout();
    await login(ben);
    expect(restoreButton()).toBeNull();
    logout();

    await login(ann);
    expect(restoreButton()).toBeInTheDocument();
  });

  it('neither offers an old draft without an owner nor saves one', async () => {
    localStorage.setItem('session_draft_5', JSON.stringify({ medicalNotes: 'whose?' }));
    await login(ben);
    expect(restoreButton()).toBeNull();
    logout();

    // An account response without a public_id.
    await login({ username: 'cat' });
    const stored = localStorage.length;
    typeAndAutosave('Cat: sneezing');
    expect(screen.queryByText('✓ Draft saved')).toBeNull();
    expect(localStorage.length).toBe(stored);
  });
});
