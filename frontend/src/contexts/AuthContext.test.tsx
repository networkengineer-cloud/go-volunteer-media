import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, renderHook, screen, act, waitFor } from '@testing-library/react';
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

      vi.mocked(authApi.getCurrentUser).mockRejectedValue(new Error('Unauthorized'));

      const { result } = renderHook(() => useAuth(), {
        wrapper: AuthProvider,
      });

      await waitFor(() => {
        expect(result.current.token).toBeNull();
        expect(result.current.user).toBeNull();
        expect(localStorage.getItem('token')).toBeNull();
      });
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
        slow[1].reject(new Error('expired'));
      });
      expect(result.current.user?.id).toBe(2);
      expect(localStorage.getItem('token')).toBe(tokenFor(2));
    });
  });
});
