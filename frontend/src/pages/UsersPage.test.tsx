import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router-dom';
import type { AxiosResponse } from 'axios';
import UsersPage from './UsersPage';
import { authApi, groupAdminApi, usersApi, groupsApi, statisticsApi } from '../api/client';
import { useAuth } from '../hooks/useAuth';

// Mock the API client
vi.mock('../api/client', () => ({
  authApi: { updateCurrentUserProfile: vi.fn() },
  usersApi: {
    getAll: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    promote: vi.fn(),
    demote: vi.fn(),
    getDeleted: vi.fn(),
    restore: vi.fn(),
    resetPassword: vi.fn(),
    resendInvitation: vi.fn(),
    assignGroup: vi.fn(),
    removeGroup: vi.fn(),
    unlock: vi.fn(),
  },
  groupsApi: {
    getAll: vi.fn(),
    getMembers: vi.fn(),
  },
  groupAdminApi: {
    createUser: vi.fn(),
    updateUser: vi.fn(),
    promoteToGroupAdmin: vi.fn(),
    demoteFromGroupAdmin: vi.fn(),
    addMemberToGroup: vi.fn(),
    removeMemberFromGroup: vi.fn(),
  },
  statisticsApi: {
    getUserStatistics: vi.fn(),
  },
}));

// Mock the auth hook
vi.mock('../hooks/useAuth', () => ({
  useAuth: vi.fn(),
}));

const mockGroups = [
  { id: 1, name: 'Dogs', description: 'Dog group', image_url: '', hero_image_url: '', has_protocols: false, groupme_bot_id: '', groupme_enabled: false },
  { id: 2, name: 'Cats', description: 'Cat group', image_url: '', hero_image_url: '', has_protocols: false, groupme_bot_id: '', groupme_enabled: false },
];

const mockUsers = [
  { id: 1, username: 'admin_user', email: 'admin@example.com', is_admin: true, groups: [], first_name: 'Admin', last_name: 'User' },
  { id: 2, username: 'john_doe', email: 'john@example.com', is_admin: false, groups: [mockGroups[0]], first_name: 'John', last_name: 'Doe' },
  { id: 3, username: 'jane_smith', email: 'jane@example.com', is_admin: false, groups: [mockGroups[1]], first_name: '', last_name: '' },
];

const mockAdminAuth = {
  user: { id: 1, public_id: '00000000-0000-4000-8000-000000000001', username: 'admin_user', email: 'admin@example.com', is_admin: true, groups: [] },
  isAdmin: true,
  isGroupAdmin: false,
  isAuthenticated: true,
  isLoading: false,
  token: 'admin-token',
  login: vi.fn(),
  logout: vi.fn(),
  setDefaultGroupId: vi.fn(),
  updateUser: vi.fn(),
  register: vi.fn(),
};

const mockRegularAuth = {
  user: { id: 2, public_id: '00000000-0000-4000-8000-000000000002', username: 'john_doe', email: 'john@example.com', is_admin: false, groups: [] },
  isAdmin: false,
  isGroupAdmin: false,
  isAuthenticated: true,
  isLoading: false,
  token: 'user-token',
  login: vi.fn(),
  logout: vi.fn(),
  setDefaultGroupId: vi.fn(),
  updateUser: vi.fn(),
  register: vi.fn(),
};

describe('UsersPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default: admin user
    vi.mocked(useAuth).mockReturnValue(mockAdminAuth);

    // Default happy-path API mocks
    vi.mocked(usersApi.getAll).mockResolvedValue({
      data: { data: mockUsers, total: 3, limit: 100, offset: 0, hasMore: false },
    } as AxiosResponse);

    vi.mocked(statisticsApi.getUserStatistics).mockResolvedValue({
      data: { data: [], total: 0, limit: 100, offset: 0, hasMore: false },
    } as AxiosResponse);

    vi.mocked(groupsApi.getAll).mockResolvedValue({
      data: mockGroups,
    } as AxiosResponse);

    vi.mocked(groupsApi.getMembers).mockResolvedValue({
      data: [],
    } as AxiosResponse);
  });

  const renderUsersPage = () =>
    render(
      <BrowserRouter>
        <UsersPage />
      </BrowserRouter>
    );

  const waitForLoad = () =>
    waitFor(() => {
      expect(screen.queryAllByRole('status')).toHaveLength(0);
    });

  // ---------------------------------------------------------------------------
  // Loading state
  // ---------------------------------------------------------------------------
  describe('Loading state', () => {
    it('shows loading indicator while fetching users', () => {
      vi.mocked(usersApi.getAll).mockImplementation(() => new Promise(() => {}));
      renderUsersPage();
      expect(screen.getAllByRole('status').length).toBeGreaterThan(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Error state
  // ---------------------------------------------------------------------------
  describe('Error state', () => {
    it('shows a fallback error message when the API call fails', async () => {
      vi.mocked(usersApi.getAll).mockRejectedValue(new Error('Network error'));
      renderUsersPage();
      await waitFor(() => {
        expect(screen.getByText(/failed to fetch users/i)).toBeInTheDocument();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Admin view
  // ---------------------------------------------------------------------------
  describe('Admin view', () => {
    it('renders "Manage Users" heading for admins', async () => {
      renderUsersPage();
      await waitForLoad();
      expect(screen.getByRole('heading', { name: /manage users/i })).toBeInTheDocument();
    });

    it('shows "Add User" button for admins', async () => {
      renderUsersPage();
      await waitForLoad();
      expect(screen.getByRole('button', { name: /add user/i })).toBeInTheDocument();
    });

    it('renders a card for each user after loading', async () => {
      renderUsersPage();
      expect(await screen.findByText('admin_user')).toBeInTheDocument();
      expect(screen.getByText('john_doe')).toBeInTheDocument();
      expect(screen.getByText('jane_smith')).toBeInTheDocument();
    });

    it('displays full name on user cards when first and last name are set', async () => {
      renderUsersPage();
      expect(await screen.findByText('Admin User')).toBeInTheDocument();
      expect(screen.getByText('John Doe')).toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------------------
  // Non-admin / non-group-admin view
  // ---------------------------------------------------------------------------
  describe('Non-admin view', () => {
    beforeEach(() => {
      vi.mocked(useAuth).mockReturnValue(mockRegularAuth);
    });

    it('renders "Team Members" heading for non-admins', async () => {
      renderUsersPage();
      await waitFor(() => {
        expect(screen.getByRole('heading', { name: /team members/i })).toBeInTheDocument();
      });
    });

    it('does not show "Add User" button when user has no management permissions', async () => {
      renderUsersPage();
      await waitFor(() => {
        expect(screen.getByRole('heading', { name: /team members/i })).toBeInTheDocument();
      });
      expect(screen.queryByRole('button', { name: /add user/i })).not.toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------------------
  // Search / filter
  // ---------------------------------------------------------------------------
  describe('Search', () => {
    it('filters the user list by username', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.type(screen.getByPlaceholderText(/search by username or email/i), 'john');

      await waitFor(() => {
        expect(screen.getByText('john_doe')).toBeInTheDocument();
        expect(screen.queryByText('jane_smith')).not.toBeInTheDocument();
      });
    });

    it('filters the user list by email', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.type(screen.getByPlaceholderText(/search by username or email/i), 'jane@');

      await waitFor(() => {
        expect(screen.getByText('jane_smith')).toBeInTheDocument();
        expect(screen.queryByText('john_doe')).not.toBeInTheDocument();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Create User form — opening and fields
  // ---------------------------------------------------------------------------
  describe('Create User form — structure', () => {
    it('opens the form when "Add User" is clicked', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      expect(screen.getByRole('heading', { name: /add new user/i })).toBeInTheDocument();
    });

    it('renders username, first name, last name, and email fields', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/first name/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/last name/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/email address/i)).toBeInTheDocument();
    });

    it('shows the "send setup email" checkbox checked by default', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      const checkbox = screen.getByRole('checkbox', {
        name: /send password setup email/i,
      }) as HTMLInputElement;
      expect(checkbox.checked).toBe(true);
    });

    it('hides the password field when "send setup email" is checked', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      // Default is checked — password should not be visible
      expect(screen.queryByLabelText(/^password/i)).not.toBeInTheDocument();
    });

    it('shows the password field when "send setup email" is unchecked', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      await user.click(screen.getByRole('checkbox', { name: /send password setup email/i }));

      await waitFor(() => {
        expect(screen.getByLabelText(/^password/i)).toBeInTheDocument();
      });
    });

    it('enforces maxLength={100} on first name and last name inputs', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      const firstNameInput = screen.getByLabelText(/first name/i) as HTMLInputElement;
      const lastNameInput = screen.getByLabelText(/last name/i) as HTMLInputElement;

      expect(firstNameInput).toHaveAttribute('maxLength', '100');
      expect(lastNameInput).toHaveAttribute('maxLength', '100');
    });

    it('closes the form when Cancel is clicked', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      expect(screen.getByRole('heading', { name: /add new user/i })).toBeInTheDocument();

      // Two "Cancel" buttons exist: the toolbar toggle and the form button.
      // Click the form's own Cancel (btn-secondary).
      const cancelButtons = screen.getAllByRole('button', { name: /cancel/i });
      await user.click(cancelButtons[cancelButtons.length - 1]);

      await waitFor(() => {
        expect(screen.queryByRole('heading', { name: /add new user/i })).not.toBeInTheDocument();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Create User form — validation
  // ---------------------------------------------------------------------------
  describe('Create User form — validation', () => {
    it('shows a username error when username is too short', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      const usernameInput = screen.getByLabelText(/username/i);
      await user.type(usernameInput, 'ab');
      await user.tab();

      await waitFor(() => {
        expect(screen.getByText(/at least 3 characters/i)).toBeInTheDocument();
      });
    });

    it.each([
      ['jane.doe-2_b', false],
      ['jane doe', true],
      ['jane@doe', true],
    ])('takes dots, hyphens and underscores in a username, and nothing else: %s', async (username, refused) => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      const input = screen.getByLabelText(/username/i);
      await user.type(input, username);
      await user.tab();

      await waitFor(() => expect(input).toHaveAttribute('aria-invalid', String(refused)));
      expect(screen.queryAllByText(/can only contain letters, numbers, dots, hyphens, and underscores/i)).toHaveLength(refused ? 1 : 0);
    });

    it('shows an email error for an invalid email', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      const emailInput = screen.getByLabelText(/email address/i);
      await user.type(emailInput, 'not-valid');
      await user.tab();

      await waitFor(() => {
        expect(screen.getByText(/valid email address/i)).toBeInTheDocument();
      });
    });

    it('shows a password error when sending setup email is disabled and no password is given', async () => {
      const user = userEvent.setup();
      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));

      // Fill required fields to avoid unrelated validation errors
      await user.type(screen.getByLabelText(/username/i), 'validuser');
      await user.type(screen.getByLabelText(/email address/i), 'valid@example.com');

      // Disable setup email to expose password field
      await user.click(screen.getByRole('checkbox', { name: /send password setup email/i }));

      // Submit without filling in password
      await user.click(screen.getByRole('button', { name: /create user/i }));

      await waitFor(() => {
        expect(screen.getByText(/password is required/i)).toBeInTheDocument();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Create User form — successful submission
  // ---------------------------------------------------------------------------
  describe('Create User form — submission', () => {
    it('sends trimmed first_name and last_name to the API', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.create).mockResolvedValue({
        data: {
          user: { id: 4, username: 'newuser', email: 'new@example.com', is_admin: false },
          message: 'User created successfully. Password setup email sent to new@example.com',
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      await user.type(screen.getByLabelText(/username/i), 'newuser');
      await user.type(screen.getByLabelText(/first name/i), '  Jane  ');
      await user.type(screen.getByLabelText(/last name/i), '  Doe  ');
      await user.type(screen.getByLabelText(/email address/i), 'new@example.com');

      await user.click(screen.getByRole('button', { name: /create user/i }));

      await waitFor(() => {
        expect(usersApi.create).toHaveBeenCalledWith(
          expect.objectContaining({
            username: 'newuser',
            first_name: 'Jane',
            last_name: 'Doe',
            email: 'new@example.com',
            send_setup_email: true,
          })
        );
      });
    });

    it('omits first_name and last_name from the API call when left blank', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.create).mockResolvedValue({
        data: {
          user: { id: 4, username: 'newuser', email: 'new@example.com', is_admin: false },
          message: 'User created successfully.',
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      await user.type(screen.getByLabelText(/username/i), 'newuser');
      // Leave first/last name blank
      await user.type(screen.getByLabelText(/email address/i), 'new@example.com');

      await user.click(screen.getByRole('button', { name: /create user/i }));

      await waitFor(() => {
        expect(usersApi.create).toHaveBeenCalledWith(
          expect.objectContaining({
            first_name: undefined,
            last_name: undefined,
          })
        );
      });
    });

    it('shows a success message after creation with setup email (wrapped response)', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.create).mockResolvedValue({
        data: {
          user: { id: 4, username: 'newuser', email: 'new@example.com', is_admin: false },
          message: 'User created successfully. Password setup email sent to new@example.com',
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      await user.type(screen.getByLabelText(/username/i), 'newuser');
      await user.type(screen.getByLabelText(/email address/i), 'new@example.com');

      await user.click(screen.getByRole('button', { name: /create user/i }));

      await waitFor(() => {
        expect(screen.getByText(/password setup email sent/i)).toBeInTheDocument();
      });
    });

    it('shows a success message after creation with a direct password (User response)', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.create).mockResolvedValue({
        data: { id: 4, username: 'newuser', email: 'new@example.com', is_admin: false },
      } as AxiosResponse);

      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      await user.type(screen.getByLabelText(/username/i), 'newuser');
      await user.type(screen.getByLabelText(/email address/i), 'new@example.com');

      // Switch to direct password mode
      await user.click(screen.getByRole('checkbox', { name: /send password setup email/i }));
      await user.type(screen.getByLabelText(/^password/i), 'securepass123');

      await user.click(screen.getByRole('button', { name: /create user/i }));

      await waitFor(() => {
        expect(screen.getByText(/user created successfully/i)).toBeInTheDocument();
      });
    });

    it('shows a warning when user is created but setup email fails', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.create).mockResolvedValue({
        data: {
          user: { id: 4, username: 'newuser', email: 'new@example.com', is_admin: false },
          warning: 'User created successfully, but the setup email could not be sent.',
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      await user.type(screen.getByLabelText(/username/i), 'newuser');
      await user.type(screen.getByLabelText(/email address/i), 'new@example.com');

      await user.click(screen.getByRole('button', { name: /create user/i }));

      await waitFor(() => {
        expect(screen.getByText(/setup email could not be sent/i)).toBeInTheDocument();
      });
    });

    it('shows an error message when the API returns a conflict', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.create).mockRejectedValue({
        response: { data: { error: 'Username or email already exists' } },
      });

      renderUsersPage();
      await waitForLoad();

      await user.click(screen.getByRole('button', { name: /add user/i }));
      await user.type(screen.getByLabelText(/username/i), 'existinguser');
      await user.type(screen.getByLabelText(/email address/i), 'existing@example.com');

      await user.click(screen.getByRole('button', { name: /create user/i }));

      await waitFor(() => {
        expect(screen.getByText(/username or email already exists/i)).toBeInTheDocument();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Account lockout display — isUserLocked edge cases
  // ---------------------------------------------------------------------------
  describe('Account lockout display', () => {
    const futureTimestamp = new Date(Date.now() + 30 * 60 * 1000).toISOString(); // 30 min from now
    const pastTimestamp = new Date(Date.now() - 30 * 60 * 1000).toISOString();   // 30 min ago

    it('shows Locked badge for a user whose locked_until is in the future', async () => {
      vi.mocked(usersApi.getAll).mockResolvedValue({
        data: {
          data: [{ id: 10, username: 'locked_user', email: 'locked@example.com', is_admin: false, groups: [], locked_until: futureTimestamp, failed_login_attempts: 5 }],
          total: 1, limit: 100, offset: 0, hasMore: false,
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitFor(() => expect(screen.getByText('locked_user')).toBeInTheDocument());

      expect(screen.getByText('Locked')).toBeInTheDocument();
    });

    it('does not show Locked badge when locked_until is in the past', async () => {
      vi.mocked(usersApi.getAll).mockResolvedValue({
        data: {
          data: [{ id: 11, username: 'prev_locked', email: 'prev@example.com', is_admin: false, groups: [], locked_until: pastTimestamp, failed_login_attempts: 0 }],
          total: 1, limit: 100, offset: 0, hasMore: false,
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitFor(() => expect(screen.getByText('prev_locked')).toBeInTheDocument());

      expect(screen.queryByText('Locked')).not.toBeInTheDocument();
    });

    it('does not show Locked badge when locked_until is null', async () => {
      vi.mocked(usersApi.getAll).mockResolvedValue({
        data: {
          data: [{ id: 12, username: 'unlocked_user', email: 'unl@example.com', is_admin: false, groups: [], locked_until: null, failed_login_attempts: 0 }],
          total: 1, limit: 100, offset: 0, hasMore: false,
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitFor(() => expect(screen.getByText('unlocked_user')).toBeInTheDocument());

      expect(screen.queryByText('Locked')).not.toBeInTheDocument();
    });

    it('does not show Locked badge for a locked user when the viewer is non-admin', async () => {
      vi.mocked(useAuth).mockReturnValue(mockRegularAuth);
      // Non-admins with no groups see an empty list; locked badge is never rendered
      renderUsersPage();
      await waitFor(() => expect(screen.getByRole('heading', { name: /team members/i })).toBeInTheDocument());

      expect(screen.queryByText('Locked')).not.toBeInTheDocument();
    });

    it('shows Unlock Account button for admin viewing a locked user', async () => {
      vi.mocked(usersApi.getAll).mockResolvedValue({
        data: {
          data: [{ id: 14, username: 'btn_locked', email: 'btnl@example.com', is_admin: false, groups: [], locked_until: futureTimestamp, failed_login_attempts: 3 }],
          total: 1, limit: 100, offset: 0, hasMore: false,
        },
      } as AxiosResponse);

      renderUsersPage();
      await waitFor(() => expect(screen.getByText('btn_locked')).toBeInTheDocument());

      expect(screen.getByRole('button', { name: /unlock account/i })).toBeInTheDocument();
    });

    it('does not show Unlock Account button when viewer is non-admin', async () => {
      vi.mocked(useAuth).mockReturnValue(mockRegularAuth);
      // Non-admins with no groups see an empty list; Unlock Account button is never rendered
      renderUsersPage();
      await waitFor(() => expect(screen.getByRole('heading', { name: /team members/i })).toBeInTheDocument());

      expect(screen.queryByRole('button', { name: /unlock account/i })).not.toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------------------
  // Unlock action — click path
  // ---------------------------------------------------------------------------
  describe('Unlock account action', () => {
    const futureTimestamp = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    const lockedUser = {
      id: 20,
      username: 'locked_person',
      email: 'lp@example.com',
      is_admin: false,
      groups: [],
      locked_until: futureTimestamp,
      failed_login_attempts: 5,
    };

    beforeEach(() => {
      vi.mocked(usersApi.getAll).mockResolvedValue({
        data: { data: [lockedUser], total: 1, limit: 100, offset: 0, hasMore: false },
      } as AxiosResponse);
    });

    it('calls usersApi.unlock and removes the Locked badge on success', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.unlock).mockResolvedValue({ data: { message: 'unlocked', user: { ...lockedUser, locked_until: null, failed_login_attempts: 0 } } } as AxiosResponse);

      renderUsersPage();
      await waitFor(() => expect(screen.getByText('locked_person')).toBeInTheDocument());

      expect(screen.getByText('Locked')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /unlock account/i }));

      await waitFor(() => {
        expect(usersApi.unlock).toHaveBeenCalledWith(lockedUser.id);
      });

      await waitFor(() => {
        expect(screen.queryByText('Locked')).not.toBeInTheDocument();
      });
    });

    it('shows an error message when usersApi.unlock rejects', async () => {
      const user = userEvent.setup();
      vi.mocked(usersApi.unlock).mockRejectedValue({
        isAxiosError: true,
        response: { data: { error: 'Unable to unlock account' } },
      });

      renderUsersPage();
      await waitFor(() => expect(screen.getByText('locked_person')).toBeInTheDocument());

      await user.click(screen.getByRole('button', { name: /unlock account/i }));

      await waitFor(() => {
        expect(screen.getByText(/unable to unlock account/i)).toBeInTheDocument();
      });
    });
  });

  it("lets a group admin change someone else's username, but not their own", async () => {
    vi.mocked(useAuth).mockReturnValue({
      ...mockRegularAuth,
      isGroupAdmin: true,
      user: { ...mockRegularAuth.user, is_group_admin: true, groups: [{ ...mockGroups[0], scheduling_enabled: false }] },
    });
    vi.mocked(groupsApi.getAll).mockResolvedValue({ data: [mockGroups[0]] } as AxiosResponse);
    vi.mocked(groupsApi.getMembers).mockResolvedValue({
      data: [
        { user_id: 2, username: 'john_doe', email: 'john@example.com', is_group_admin: true, is_site_admin: false },
        { user_id: 3, username: 'jane_smith', email: 'jane@example.com', is_group_admin: false, is_site_admin: false },
      ],
    } as AxiosResponse);
    render(<BrowserRouter><UsersPage /></BrowserRouter>);
    const edit = await screen.findAllByRole('button', { name: /^edit/i });
    const fixed: Record<string, boolean> = {};
    for (const button of edit) {
      await userEvent.click(button);
      const input = await screen.findByLabelText<HTMLInputElement>(/^Username/);
      fixed[input.value] = input.readOnly;
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    }
    expect(fixed).toEqual({ john_doe: true, jane_smith: false });

    // Not sent either, or a save is refused after an admin changed it meanwhile.
    vi.mocked(authApi.updateCurrentUserProfile).mockResolvedValue({ data: {} } as never);
    await userEvent.click(edit[Object.keys(fixed).indexOf('john_doe')]);
    await userEvent.type(screen.getByLabelText('First Name'), 'Jo');
    await userEvent.click(screen.getByRole('button', { name: /^(save|update)/i }));
    await waitFor(() => expect(authApi.updateCurrentUserProfile).toHaveBeenCalledWith(expect.objectContaining({ first_name: 'Jo' })));
    const sent = vi.mocked(authApi.updateCurrentUserProfile).mock.calls[0][0];
    expect(sent.username).toBeUndefined();
    // This page doesn't know whether they hide their contact details.
    expect(sent).not.toHaveProperty('hide_email');
    expect(sent).not.toHaveProperty('hide_phone_number');
  });

  it('keeps the hidden phone number of someone who is also in a group the group admin only belongs to', async () => {
    const [mine, other] = [{ ...mockGroups[0], scheduling_enabled: false }, { ...mockGroups[1], scheduling_enabled: false }];
    vi.mocked(useAuth).mockReturnValue({
      ...mockRegularAuth,
      isGroupAdmin: true,
      user: { ...mockRegularAuth.user, is_group_admin: true, groups: [other, mine] },
    });
    const jane = { user_id: 3, username: 'jane_smith', first_name: 'Jane', is_group_admin: false, is_site_admin: false };
    const me = { user_id: 2, username: 'john_doe', email: 'john@example.com', is_site_admin: false };
    vi.mocked(groupsApi.getMembers).mockImplementation(async (id) => ({
      data: id === mine.id
        ? [{ ...me, is_group_admin: true }, { ...jane, email: 'jane@example.com', phone_number: '555-123-4567' }]
        : [{ ...me, is_group_admin: false }, { ...jane, email: '', phone_number: '' }],
    }) as AxiosResponse);
    vi.mocked(groupAdminApi.updateUser).mockResolvedValue({ data: {} } as never);
    render(<BrowserRouter><UsersPage /></BrowserRouter>);
    for (const button of await screen.findAllByRole('button', { name: /^edit/i })) {
      await userEvent.click(button);
      if ((await screen.findByLabelText<HTMLInputElement>(/^Username/)).value === 'jane_smith') break;
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    }
    await userEvent.type(screen.getByLabelText('First Name'), 't');
    await userEvent.click(screen.getByRole('button', { name: /^(save|update)/i }));
    await waitFor(() => expect(groupAdminApi.updateUser).toHaveBeenCalledWith(3, expect.objectContaining({
      first_name: 'Janet', email: 'jane@example.com', phone_number: '555-123-4567',
    })));
  });
});
