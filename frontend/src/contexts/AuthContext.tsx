import React, { createContext, useCallback, useState, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { authApi } from '../api/client';
import type { User } from '../api/client';
import { clearPreviewRoleState } from '../utils/previewRole';
import { isSamePerson, markSessionExpired } from '../utils/sessionToken';
import ErrorState from '../components/ErrorState';
import LoadingSpinner from '../components/LoadingSpinner';

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  // Keeps user.default_group_id right after a switch; doesn't save it (see useSwitchGroup).
  setDefaultGroupId: (groupId: number) => void;
  // Keeps user right after a save of their settings, if they are still signed in; doesn't save it.
  updateUser: (publicId: string, changes: Partial<User>) => void;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isGroupAdmin: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

// Export the context so it can be used by the hook in a separate file
export { AuthContext };

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem('token');
    } catch {
      return null;
    }
  });
  const [isLoading, setIsLoading] = useState<boolean>(!!token);
  // The token this tab is signed in with, current even before a re-render, so a
  // slow /me response for an earlier login can be told apart and ignored.
  const currentToken = useRef(token);
  const [isReloading, setIsReloading] = useState(false);
  // Signed in, but the server couldn't say as whom.
  const [loadFailed, setLoadFailed] = useState(false);
  // login() has its own answer to a failed /me.
  const isLoggingIn = useRef(false);

  const startSession = (newToken: string) => {
    currentToken.current = newToken;
    setToken(newToken);
    setLoadFailed(false);
    markSessionExpired(false);
    try {
      localStorage.setItem('token', newToken);
    } catch {
      // ignore storage errors
    }
  };

  // Signs out this tab only; logout() also removes the shared token.
  const endSession = () => {
    currentToken.current = null;
    setToken(null);
    setUser(null);
    setLoadFailed(false);
    clearPreviewRoleState();
  };

  // Reloads as whoever now holds the shared token. The page stays usable until
  // the new one arrives, so take the previous person's off the screen first.
  const reloadAs = (newToken: string) => {
    // Reloading can cancel a pending /me; it must not count as a failed login.
    currentToken.current = newToken;
    clearPreviewRoleState();
    setIsReloading(true);
    window.location.reload();
  };

  // Tabs share the token in localStorage, and every request uses it. When it
  // becomes someone else's, this tab must stop showing the previous person, or
  // it would save their details to the new person's account. Phones can freeze
  // background tabs, which then miss the storage event, so also check whenever
  // the tab is used again.
  useEffect(() => {
    const followOtherTabs = () => {
      let stored: string | null;
      try {
        stored = localStorage.getItem('token');
      } catch {
        return;
      }
      if (isSamePerson(stored, currentToken.current)) return;
      if (!stored) {
        endSession();
      } else if (currentToken.current || window.location.pathname === '/login') {
        // Other signed-out pages (resetting a password) are left alone.
        reloadAs(stored);
      }
    };
    window.addEventListener('storage', followOtherTabs);
    window.addEventListener('focus', followOtherTabs);
    window.addEventListener('pageshow', followOtherTabs);
    document.addEventListener('visibilitychange', followOtherTabs);
    return () => {
      window.removeEventListener('storage', followOtherTabs);
      window.removeEventListener('focus', followOtherTabs);
      window.removeEventListener('pageshow', followOtherTabs);
      document.removeEventListener('visibilitychange', followOtherTabs);
    };
  }, []);

  useEffect(() => {
    if (!token) {
      setIsLoading(false);
      return;
    }

    // If we already have a user (e.g. immediately after login/register),
    // don't refetch on mount/rehydration.
    if (user || loadFailed) {
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    authApi
      .getCurrentUser()
      .then((response) => {
        if (currentToken.current === token) setUser(response.data);
      })
      .catch((err: unknown) => {
        if (currentToken.current !== token) return;
        const refused = (err as { response?: { status?: number } })?.response?.status === 401;
        try {
          const stored = localStorage.getItem('token');
          if (stored && stored !== token) {
            // Another tab has logged in since, so that login isn't the one that failed.
            reloadAs(stored);
            return;
          }
          if (refused) localStorage.removeItem('token');
        } catch {
          // ignore storage errors
        }
        if (refused) {
          endSession();
        } else if (!isLoggingIn.current) {
          // Offline, or the server is restarting. The token is still good, and
          // removing it would sign out every other tab too.
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (currentToken.current === token) setIsLoading(false);
      });
  }, [token, user, loadFailed]);

  const login = async (username: string, password: string) => {
    const response = await authApi.login(username, password);
    startSession(response.data.token);
    
    // Fetch the full user data after login to ensure groups are populated
    let loggedInUser = response.data.user;
    isLoggingIn.current = true;
    try {
      loggedInUser = (await authApi.getCurrentUser()).data;
    } catch {
      // Fallback to the login response user if getCurrentUser fails
    } finally {
      isLoggingIn.current = false;
    }
    if (currentToken.current === response.data.token) setUser(loggedInUser);
  };

  const register = async (username: string, email: string, password: string) => {
    const response = await authApi.register(username, email, password);
    startSession(response.data.token);
    setUser(response.data.user);
  };

  const logout = () => {
    endSession();
    markSessionExpired(false);
    try {
      localStorage.removeItem('token');
    } catch {
      // ignore storage errors
    }
  };

  const setDefaultGroupId = (groupId: number) => {
    setUser((current) => current && { ...current, default_group_id: groupId });
  };

  // Always the same function, so that effects and loads can depend on it.
  const updateUser = useCallback((publicId: string, changes: Partial<User>) => {
    setUser((current) => (current?.public_id === publicId ? { ...current, ...changes } : current));
  }, []);

  const retryLoading = () => {
    setIsLoading(true);
    setLoadFailed(false);
  };

  let content = children;
  if (isReloading) {
    content = <LoadingSpinner />;
  } else if (loadFailed && !user) {
    content = (
      <ErrorState
        title="We couldn't load your account"
        message="You're still signed in. Check your connection and try again."
        onRetry={retryLoading}
        onGoBack={logout}
        goBackLabel="Log Out"
      />
    );
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        login,
        register,
        logout,
        setDefaultGroupId,
        updateUser,
        isAuthenticated: !!token && !!user,
        isAdmin: user?.is_admin || false,
        isGroupAdmin: user?.is_group_admin || false,
      }}
    >
      {content}
    </AuthContext.Provider>
  );
};
