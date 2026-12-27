import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, renderHook, screen, act, waitFor } from '@testing-library/react';
import { AuthProvider } from './AuthContext';
import { useAuth } from '../hooks/useAuth';
import { authApi } from '../api/client';
import type { User } from '../api/client';
import type { AxiosResponse } from 'axios';

// Mock the API client
vi.mock('../api/client', () => ({
  authApi: {
    login: vi.fn(),
    register: vi.fn(),
    getCurrentUser: vi.fn(),
  },
}));

// What the client rejects with when the server answers with this status.
const answered = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

describe('AuthContext', () => {
  beforeEach(() => {
    // Clear all mocks before each test
    vi.clearAllMocks();
    // Clear localStorage
    localStorage.clear();
    sessionStorage.clear();

    // Mock getCurrentUser to return a rejected promise by default
    // This prevents the useEffect from trying to fetch user on mount
    vi.mocked(authApi.getCurrentUser).mockRejectedValue(new Error('Not authenticated'));
  });

  describe('login', () => {
    it('should login successfully and store token', async () => {
      const mockResponse = {
        data: {
          token: 'fake-token-123',
          user: {
            id: 1,
            username: 'testuser',
            email: 'test@example.com',
            is_admin: false,
          },
        },
      };

      vi.mocked(authApi.login).mockResolvedValue(mockResponse as never);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.user).toBeNull();

      await act(async () => {
        await result.current.login('testuser', 'password123');
      });

      await waitFor(() => {
        expect(result.current.isAuthenticated).toBe(true);
        expect(result.current.user).toEqual({
          id: 1,
          username: 'testuser',
          email: 'test@example.com',
          is_admin: false,
        });
        expect(result.current.token).toBe('fake-token-123');
        expect(localStorage.getItem('token')).toBe('fake-token-123');
      });

      expect(authApi.login).toHaveBeenCalledWith('testuser', 'password123');
    });

    it.each([
      ['login itself', 0],
      ['the effect', 1],
    ])('still signs in when /me fails, first for %s', async (_, first) => {
      const fail: Array<(e: Error) => void> = [];
      vi.mocked(authApi.getCurrentUser).mockImplementation(() => new Promise((_resolve, reject) => fail.push(reject)));
      vi.mocked(authApi.login).mockResolvedValue({ data: { token: 't', user: { id: 1, username: 'ann' } } } as never);
      const Page = () => {
        const { user, login } = useAuth();
        return <button onClick={() => void login('ann', 'pw')}>{user?.username ?? 'log in'}</button>;
      };
      render(<AuthProvider><Page /></AuthProvider>);
      fireEvent.click(screen.getByText('log in'));
      await waitFor(() => expect(fail).toHaveLength(2));

      await act(async () => fail[first](answered(503)));
      expect(screen.getByRole('button')).not.toHaveTextContent('Try Again');
      await act(async () => fail[1 - first](answered(503)));
      expect(screen.getByText('ann')).toBeInTheDocument();
    });

    it('should handle login failure', async () => {
      vi.mocked(authApi.login).mockRejectedValue(new Error('Invalid credentials'));

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await expect(async () => {
        await act(async () => {
          await result.current.login('testuser', 'wrongpassword');
        });
      }).rejects.toThrow('Invalid credentials');

      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.user).toBeNull();
    });
  });

  describe('register', () => {
    it('should register successfully and store token', async () => {
      const mockResponse = {
        data: {
          token: 'new-user-token',
          user: {
            id: 2,
            username: 'newuser',
            email: 'new@example.com',
            is_admin: false,
          },
        },
      };

      vi.mocked(authApi.register).mockResolvedValue(mockResponse as never);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await act(async () => {
        await result.current.register('newuser', 'new@example.com', 'password123');
      });

      await waitFor(() => {
        expect(result.current.isAuthenticated).toBe(true);
        expect(result.current.user?.username).toBe('newuser');
        expect(localStorage.getItem('token')).toBe('new-user-token');
      });

      expect(authApi.register).toHaveBeenCalledWith('newuser', 'new@example.com', 'password123');
    });
  });

  describe('updateUser', () => {
    it('changes only what it is given, and only for the person it is about', async () => {
      const ann = { id: 1, public_id: 'ann', username: 'ann', first_name: 'Ann', email: 'ann@example.com', is_admin: true };
      vi.mocked(authApi.login).mockResolvedValue({ data: { token: 't', user: ann } } as never);
      const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
      const { updateUser } = result.current;
      act(() => updateUser('ann', { first_name: 'Nobody' }));
      expect(result.current.user).toBeNull();

      await act(() => result.current.login('ann', 'password'));
      act(() => updateUser('ben', { first_name: 'Ben' }));
      expect(result.current.user).toEqual(ann);
      act(() => updateUser('ann', { first_name: 'Anna', show_length_of_stay: true }));
      expect(result.current.user).toEqual({ ...ann, first_name: 'Anna', show_length_of_stay: true });
    });
  });

  describe('logout', () => {
    it('should logout successfully and clear token', async () => {
      // First login
      const mockResponse = {
        data: {
          token: 'fake-token',
          user: {
            id: 1,
            username: 'testuser',
            email: 'test@example.com',
            is_admin: false,
          },
        },
      };

      vi.mocked(authApi.login).mockResolvedValue(mockResponse as never);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await act(async () => {
        await result.current.login('testuser', 'password123');
      });

      await waitFor(() => {
        expect(result.current.isAuthenticated).toBe(true);
      });

      // Now logout
      act(() => {
        result.current.logout();
      });

      expect(result.current.isAuthenticated).toBe(false);
      expect(result.current.user).toBeNull();
      expect(result.current.token).toBeNull();
      expect(localStorage.getItem('token')).toBeNull();
    });

    // Regression test: sessionStorage isn't cleared by logging out, only by
    // closing the tab, so a site admin's "viewing as" preview (GroupPage.tsx)
    // used to survive into whichever user logged into the same tab next.
    it('clears any stored group-preview role so it cannot leak into the next user in this tab', async () => {
      sessionStorage.setItem('previewRole:1', 'member');
      sessionStorage.setItem('previewRole:2', 'group_admin');

      const mockResponse = {
        data: {
          token: 'fake-token',
          user: {
            id: 1,
            username: 'testuser',
            email: 'test@example.com',
            is_admin: false,
          },
        },
      };

      vi.mocked(authApi.login).mockResolvedValue(mockResponse as never);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await act(async () => {
        await result.current.login('testuser', 'password123');
      });

      await waitFor(() => {
        expect(result.current.isAuthenticated).toBe(true);
      });

      act(() => {
        result.current.logout();
      });

      expect(sessionStorage.getItem('previewRole:1')).toBeNull();
      expect(sessionStorage.getItem('previewRole:2')).toBeNull();
    });
  });

  describe('isAdmin', () => {
    it('should return true for admin users', async () => {
      const mockResponse = {
        data: {
          token: 'admin-token',
          user: {
            id: 1,
            username: 'admin',
            email: 'admin@example.com',
            is_admin: true,
          },
        },
      };

      vi.mocked(authApi.login).mockResolvedValue(mockResponse as never);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await act(async () => {
        await result.current.login('admin', 'password');
      });

      await waitFor(() => {
        expect(result.current.isAdmin).toBe(true);
      });
    });

    it('should return false for non-admin users', async () => {
      const mockResponse = {
        data: {
          token: 'user-token',
          user: {
            id: 2,
            username: 'regularuser',
            email: 'user@example.com',
            is_admin: false,
          },
        },
      };

      vi.mocked(authApi.login).mockResolvedValue(mockResponse as never);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await act(async () => {
        await result.current.login('regularuser', 'password');
      });

      await waitFor(() => {
        expect(result.current.isAdmin).toBe(false);
      });
    });
  });

  describe('token persistence', () => {
    it('should restore session from localStorage on mount', async () => {
      // Set up localStorage with existing token
      localStorage.setItem('token', 'existing-token');

      const mockUser: User = {
        id: 1,
        public_id: '00000000-0000-4000-8000-000000000001',
        username: 'existinguser',
        email: 'existing@example.com',
        is_admin: false,
      };

      vi.mocked(authApi.getCurrentUser).mockResolvedValue({
        data: mockUser,
      } as AxiosResponse<User>);

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      // Initially, token should be set but user not yet loaded
      expect(result.current.token).toBe('existing-token');

      // Wait for user to be fetched
      await waitFor(() => {
        expect(result.current.user).toEqual(mockUser);
        expect(result.current.isAuthenticated).toBe(true);
      });

      expect(authApi.getCurrentUser).toHaveBeenCalled();
    });

    it('should clear invalid token from localStorage', async () => {
      localStorage.setItem('token', 'invalid-token');

      vi.mocked(authApi.getCurrentUser).mockRejectedValue(answered(401));

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.token).toBeNull();
        expect(result.current.user).toBeNull();
        expect(localStorage.getItem('token')).toBeNull();
      });
    });

    const signedInPage = () => {
      const Page = () => {
        const { user, isLoading } = useAuth();
        return <p>{user?.username ?? (isLoading ? 'loading' : 'signed out')}</p>;
      };
      render(<AuthProvider><Page /></AuthProvider>);
    };

    it.each([
      ['the network is down', new Error('Network Error')],
      ['the server is restarting', answered(503)],
      ['a proxy answers instead of the server', answered(404)],
    ])('keeps the token and offers a retry when %s', async (_, error) => {
      localStorage.setItem('token', 'good-token');
      vi.mocked(authApi.getCurrentUser).mockRejectedValue(error);
      signedInPage();

      const retry = await screen.findByRole('button', { name: 'Try Again' });
      expect(localStorage.getItem('token')).toBe('good-token');
      expect(authApi.getCurrentUser).toHaveBeenCalledTimes(1);

      // Never "signed out" in between: that would send the tab to /login.
      let answer!: (r: AxiosResponse<User>) => void;
      vi.mocked(authApi.getCurrentUser).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
      fireEvent.click(retry);
      expect(screen.getByText('loading')).toBeInTheDocument();
      await act(async () => answer({ data: { id: 1, username: 'ann' } } as AxiosResponse<User>));
      expect(screen.getByText('ann')).toBeInTheDocument();
      expect(authApi.getCurrentUser).toHaveBeenCalledTimes(2);
    });

    it('can log out when the account keeps failing to load', async () => {
      localStorage.setItem('token', 'good-token');
      vi.mocked(authApi.getCurrentUser).mockRejectedValue(answered(500));
      signedInPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Log Out' }));
      expect(screen.getByText('signed out')).toBeInTheDocument();
      expect(localStorage.getItem('token')).toBeNull();
    });
  });

  describe('when the login changes', () => {
    // Shaped like the server's tokens; n makes two tokens for one person differ.
    const tokenFor = (userId: number, n = 0) => `header.${btoa(JSON.stringify({ user_id: userId, iat: n }))}.sig`;
    const person = (id: number) => ({ data: { id, username: `user${id}` } }) as AxiosResponse<User>;
    const reload = vi.fn();
    const at = (pathname: string) => vi.stubGlobal('location', { ...window.location, pathname, reload });

    beforeEach(() => at('/settings'));
    afterEach(() => vi.unstubAllGlobals());

    const signedInTab = async () => {
      localStorage.setItem('token', tokenFor(1));
      sessionStorage.setItem('previewRole:1', 'member');
      vi.mocked(authApi.getCurrentUser).mockResolvedValue(person(1));
      const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
      await waitFor(() => expect(result.current.isAuthenticated).toBe(true));
      return result;
    };
    const tell = (target: EventTarget, event: string) => act(() => void target.dispatchEvent(new Event(event)));

    it.each([
      ['storage', window],
      ['focus', window],
      ['pageshow', window],
      ['visibilitychange', document],
    ])('reloads on %s once another tab is signed in as someone else', async (event, target) => {
      await signedInTab();
      tell(target, event);
      expect(reload).not.toHaveBeenCalled();

      localStorage.setItem('token', tokenFor(2));
      tell(target, event);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem('previewRole:1')).toBeNull();
      expect(localStorage.getItem('token')).toBe(tokenFor(2));
    });

    it("takes the previous person's page away while it reloads", async () => {
      localStorage.setItem('token', tokenFor(1));
      vi.mocked(authApi.getCurrentUser).mockResolvedValue(person(1));
      const Page = () => <p>{useAuth().user?.username}</p>;
      render(<AuthProvider><Page /></AuthProvider>);
      await screen.findByText('user1');

      localStorage.setItem('token', tokenFor(2));
      tell(window, 'storage');
      expect(reload).toHaveBeenCalledTimes(1);
      expect(screen.queryByText('user1')).not.toBeInTheDocument();
      expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();

      // Later events must not restart a reload that is already under way.
      tell(window, 'focus');
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['after the reload starts', true],
      ['before this tab hears of the login', false],
    ])("keeps the new person's login when the old /me fails %s", async (_, told) => {
      let fail!: (e: Error) => void;
      vi.mocked(authApi.getCurrentUser).mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
      localStorage.setItem('token', tokenFor(1));
      renderHook(() => useAuth(), { wrapper: AuthProvider });

      localStorage.setItem('token', tokenFor(2));
      if (told) tell(window, 'storage');
      await act(async () => fail(new Error('Request aborted')));
      expect(localStorage.getItem('token')).toBe(tokenFor(2));
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps the page when the same person gets a new token, as after a password change', async () => {
      const result = await signedInTab();
      localStorage.setItem('token', tokenFor(1, 1));
      tell(window, 'storage');
      expect(reload).not.toHaveBeenCalled();
      expect(result.current.isAuthenticated).toBe(true);
    });

    it('signs this tab out when another tab logs out', async () => {
      const result = await signedInTab();
      localStorage.removeItem('token');
      tell(window, 'storage');
      expect(result.current.user).toBeNull();
      expect(result.current.isAuthenticated).toBe(false);
      expect(sessionStorage.getItem('previewRole:1')).toBeNull();
      expect(reload).not.toHaveBeenCalled();
    });

    it.each([
      ['/login', 1],
      ['/reset-password', 0],
    ])('signed out on %s, a login in another tab reloads it %i times', (pathname, times) => {
      at(pathname);
      renderHook(() => useAuth(), { wrapper: AuthProvider });
      localStorage.setItem('token', tokenFor(2));
      tell(window, 'storage');
      expect(reload).toHaveBeenCalledTimes(times);
    });

    it('stays signed in when device storage is blocked', async () => {
      const result = await signedInTab();
      const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      tell(window, 'focus');
      getItem.mockRestore();
      expect(result.current.isAuthenticated).toBe(true);
    });

    it("ignores the previous person's slow responses after someone else logs in", async () => {
      const slow: Array<{ resolve: (r: AxiosResponse<User>) => void; reject: (e: Error) => void }> = [];
      vi.mocked(authApi.getCurrentUser).mockImplementation(
        () => new Promise((resolve, reject) => slow.push({ resolve, reject }))
      );
      vi.mocked(authApi.login).mockImplementation(async (name) =>
        ({ data: { token: tokenFor(name === 'ann' ? 1 : 2), user: {} } }) as never);
      const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });

      // Each login asks for /me twice: once itself, once from the effect.
      await act(async () => void result.current.login('ann', 'pw'));
      await waitFor(() => expect(slow).toHaveLength(2));
      act(() => result.current.logout());
      await act(async () => void result.current.login('ben', 'pw'));
      await waitFor(() => expect(slow).toHaveLength(4));

      await act(async () => {
        slow[2].resolve(person(2));
        slow[3].resolve(person(2));
      });
      expect(result.current.user?.id).toBe(2);
      await act(async () => {
        slow[0].resolve(person(1));
        slow[1].reject(answered(401));
      });
      expect(result.current.user?.id).toBe(2);
      expect(localStorage.getItem('token')).toBe(tokenFor(2));
    });
  });
});
