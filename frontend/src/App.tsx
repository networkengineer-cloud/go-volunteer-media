import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { SiteSettingsProvider } from './contexts/SiteSettingsContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { useAuth } from './hooks/useAuth';
import { ToastProvider } from './contexts/ToastContext';
import { ShellHeaderProvider } from './contexts/ShellHeaderContext';
import { useNewLook } from './hooks/useNewLook';
import { groupsApi } from './api/client';
import CrashBoundary from './components/CrashBoundary';
import Navigation from './components/Navigation';
import NewLookShell from './components/newlook/NewLookShell';
import AddUserPage from './components/newlook/admin/people/AddUserPage';
import AddGroupPage from './components/newlook/admin/groups/AddGroupPage';
import AnnouncementPage from './components/newlook/announcements/AnnouncementPage';
import NewAnnouncementPage from './components/newlook/announcements/NewAnnouncementPage';
import NumbersPage from './components/newlook/numbers/NumbersPage';
import LoadingSpinner from './components/LoadingSpinner';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import GroupPage from './pages/GroupPage';
import AnimalForm from './pages/AnimalForm';
import AnimalDetailPage from './pages/AnimalDetailPage';
import PhotoGallery from './pages/PhotoGallery';
import Home from './pages/Home';
import UsersPage from './pages/UsersPage';
import AdminSettingsPage from './pages/AdminSettingsPage';
import AdminAnimalTagsPage from './pages/AdminAnimalTagsPage';
import GroupsPage from './pages/GroupsPage';
import BulkEditAnimalsPage from './pages/BulkEditAnimalsPage';
import ResetPassword from './pages/ResetPassword';
import SetupPassword from './pages/SetupPassword';
import Settings from './pages/Settings';
import UserProfilePage from './pages/UserProfilePage';
import AdminDashboard from './pages/AdminDashboard';
import AdminApiTokensPage from './pages/AdminApiTokensPage';
import AuthorizeClaudePage from './pages/AuthorizeClaudePage';
import { groupViewPath } from './utils/groupView';
import type { GroupView } from './utils/groupView';
import { sessionHasExpired } from './utils/sessionToken';
import './App.css';

// Goes to the login page. If the session expired, it says so and login comes back
// here, as when this tab makes the refused request itself (api/client.ts). Both ways
// replace the entry in the history, or Back would stop at the login page, which sends
// people who are logged in on to their default group.
const ToLogin: React.FC<{ comeBack?: boolean }> = ({ comeBack = false }) => {
  const { pathname, search } = useLocation();
  const [from] = useState(pathname + search);
  const [expired] = useState(sessionHasExpired);
  useEffect(() => {
    if (expired || comeBack) sessionStorage.setItem('redirectAfterLogin', from);
  }, [expired, comeBack, from]);
  return <Navigate to={expired ? '/login?expired=true' : '/login'} replace />;
};

const PrivateRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return <LoadingSpinner label="Loading" />;
  return isAuthenticated ? <>{children}</> : <ToLogin />;
};

// Like PrivateRoute, but always comes back to this page (with its query) after login.
const ReturnAfterLoginRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return <LoadingSpinner label="Loading" />;
  return isAuthenticated ? <>{children}</> : <ToLogin comeBack />;
};

// Leaves the login page: back to the page that needed the login, if any.
const RedirectAfterLogin: React.FC = () => {
  const [to] = useState(() => sessionStorage.getItem('redirectAfterLogin') || '/dashboard');
  useEffect(() => sessionStorage.removeItem('redirectAfterLogin'), []);
  return <Navigate to={to} replace />;
};

const PublicRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();
  if (isLoading) return <LoadingSpinner label="Loading" />;
  return !isAuthenticated ? <>{children}</> : <RedirectAfterLogin />;
};

const AdminRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isAdmin, isLoading } = useAuth();
  if (isLoading) return <LoadingSpinner label="Loading" />;
  if (!isAuthenticated) return <ToLogin />;
  if (!isAdmin) return <Navigate to="/dashboard" />;
  return <>{children}</>;
};

// GroupAdminRoute - allows access if user is site admin OR group admin for the specific group
// The groupId is extracted from URL params (supports both :id and :groupId patterns)
const GroupAdminRouteInner: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isAdmin, isLoading } = useAuth();
  const params = useParams();
  const groupId = params.groupId || params.id;
  const [hasAccess, setHasAccess] = useState<boolean | null>(null);

  useEffect(() => {
    // Site admins have access to everything
    if (isAdmin) {
      setHasAccess(true);
      return;
    }

    // Check if user is group admin for this group
    if (groupId) {
      groupsApi.getMembership(parseInt(groupId))
        .then(response => {
          setHasAccess(response.data.is_group_admin || response.data.is_site_admin);
        })
        .catch(() => {
          setHasAccess(false);
        });
    } else {
      setHasAccess(false);
    }
  }, [groupId, isAdmin]);

  if (isLoading) return <LoadingSpinner label="Loading" />;
  if (!isAuthenticated) return <ToLogin />;
  if (hasAccess === null) return <LoadingSpinner label="Loading" />;
  if (!hasAccess) return <Navigate to="/dashboard" />;
  return <>{children}</>;
};

const GroupAdminRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return <GroupAdminRouteInner>{children}</GroupAdminRouteInner>;
};

// UsersRoute - allows access if user is site admin or group admin
const UsersRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, isAdmin, user, isLoading } = useAuth();
  // Check if user is a group admin (has is_group_admin flag set)
  const isGroupAdmin = isAuthenticated && user ? (user.is_group_admin || false) : false;

  if (isLoading) return <LoadingSpinner label="Loading" />;
  if (!isAuthenticated) return <ToLogin />;
  if (!isAdmin && !isGroupAdmin) return <Navigate to="/dashboard" />;
  return <>{children}</>;
};

interface NewLookOnlyProps {
  children: React.ReactNode;
  otherwise?: string;
  // The group's tab to show instead, without another address.
  tab?: GroupView;
}

// For pages that only the new look has. Today's look shows another page, the
// group's feed unless told otherwise.
const NewLookOnly: React.FC<NewLookOnlyProps> = ({ children, otherwise, tab = 'activity' }) => {
  const { groupId = '' } = useParams();
  return useNewLook() ? <>{children}</> : <Navigate to={otherwise ?? groupViewPath(groupId, tab)} replace />;
};

// What surrounds every page: today's navigation bar, or the new look's shell.
const Frame: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const newLook = useNewLook();
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  return (
    <>
      {newLook ? <NewLookShell /> : <Navigation />}
      <main id="main-content" role="main" className={newLook ? 'nl-main' : undefined}>
        {/* The menus stay when a page crashes. Logging out must still lead to the login page. */}
        <CrashBoundary resetKey={`${pathname}${search} ${user?.public_id}`}>{children}</CrashBoundary>
      </main>
    </>
  );
};

function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <SiteSettingsProvider>
          <AuthProvider>
            <ToastProvider>
              <ShellHeaderProvider>
                <Frame>
                  <Routes>
          <Route
            path="/"
            element={
              <PublicRoute>
                <Home />
              </PublicRoute>
            }
          />
          <Route
            path="/login"
            element={
              <PublicRoute>
                <Login />
              </PublicRoute>
            }
          />
          <Route
            path="/reset-password"
            element={
              <PublicRoute>
                <ResetPassword />
              </PublicRoute>
            }
          />
          <Route
            path="/setup-password"
            element={
              <PublicRoute>
                <SetupPassword />
              </PublicRoute>
            }
          />
          <Route
            path="/dashboard"
            element={
              <PrivateRoute>
                <Dashboard />
              </PrivateRoute>
            }
          />
          <Route
            path="/groups/:id"
            element={
              <PrivateRoute>
                <GroupPage />
              </PrivateRoute>
            }
          />
          <Route
            path="/groups/:groupId/announcements/new"
            element={
              <GroupAdminRoute>
                <NewLookOnly>
                  <NewAnnouncementPage />
                </NewLookOnly>
              </GroupAdminRoute>
            }
          />
          <Route
            path="/groups/:groupId/announcements/:id"
            element={
              <ReturnAfterLoginRoute>
                <NewLookOnly>
                  <AnnouncementPage />
                </NewLookOnly>
              </ReturnAfterLoginRoute>
            }
          />
          <Route
            path="/groups/:groupId/animals/numbers"
            element={
              <PrivateRoute>
                <NewLookOnly tab="animals">
                  <NumbersPage />
                </NewLookOnly>
              </PrivateRoute>
            }
          />
          <Route
            path="/groups/:groupId/animals/new"
            element={
              <GroupAdminRoute>
                <AnimalForm />
              </GroupAdminRoute>
            }
          />
          <Route
            path="/groups/:groupId/animals/:id"
            element={
              <GroupAdminRoute>
                <AnimalForm />
              </GroupAdminRoute>
            }
          />
          <Route
            path="/groups/:groupId/animals/:id/view"
            element={
              <PrivateRoute>
                <AnimalDetailPage />
              </PrivateRoute>
            }
          />
          <Route
            path="/groups/:groupId/animals/:id/photos"
            element={
              <PrivateRoute>
                <PhotoGallery />
              </PrivateRoute>
            }
          />
          <Route
            path="/oauth/authorize"
            element={
              <ReturnAfterLoginRoute>
                <AuthorizeClaudePage />
              </ReturnAfterLoginRoute>
            }
          />
          <Route
            path="/settings"
            element={
              <PrivateRoute>
                <Settings />
              </PrivateRoute>
            }
          />
          <Route
            path="/users/:id/profile"
            element={
              <PrivateRoute>
                <UserProfilePage />
              </PrivateRoute>
            }
          />
          <Route
            path="/users"
            element={
              <UsersRoute>
                <UsersPage />
              </UsersRoute>
            }
          />
          <Route
            path="/users/new"
            element={
              <UsersRoute>
                <NewLookOnly otherwise="/users">
                  <AddUserPage />
                </NewLookOnly>
              </UsersRoute>
            }
          />
          <Route
            path="/admin/dashboard"
            element={
              <AdminRoute>
                <AdminDashboard />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/users"
            element={<Navigate to="/users" replace />}
          />
          <Route
            path="/admin/groups"
            element={
              <AdminRoute>
                <GroupsPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/groups/new"
            element={
              <AdminRoute>
                <NewLookOnly otherwise="/admin/groups">
                  <AddGroupPage />
                </NewLookOnly>
              </AdminRoute>
            }
          />
          <Route
            path="/admin/site-settings"
            element={
              <AdminRoute>
                <AdminSettingsPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/api-tokens"
            element={
              <AdminRoute>
                <AdminApiTokensPage />
              </AdminRoute>
            }
          />
          <Route
            path="/admin/animal-tags"
            element={
              <PrivateRoute>
                <AdminAnimalTagsPage />
              </PrivateRoute>
            }
          />
          <Route
            path="/admin/animals"
            element={
              <UsersRoute>
                <BulkEditAnimalsPage />
              </UsersRoute>
            }
          />
                  </Routes>
                </Frame>
              </ShellHeaderProvider>
            </ToastProvider>
          </AuthProvider>
        </SiteSettingsProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

export default App;
