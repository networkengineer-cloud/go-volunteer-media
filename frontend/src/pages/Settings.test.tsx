import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router-dom';
import Settings from './Settings';
import { authApi, settingsApi } from '../api/client';
import type { AxiosResponse } from 'axios';
import { AuthProvider } from '../contexts/AuthContext';
import { useAuth } from '../hooks/useAuth';
import { newLookKey, saveNewLookChoice } from '../utils/newLook';
import { ToastProvider } from '../contexts/ToastContext';
import { SiteSettingsProvider } from '../contexts/SiteSettingsContext';
import { ThemeProvider } from '../contexts/ThemeContext';

// Mock the API client
vi.mock('../api/client', () => ({
  authApi: {
    login: vi.fn(),
    getCurrentUser: vi.fn(),
    getEmailPreferences: vi.fn(),
    updateEmailPreferences: vi.fn(),
    updateCurrentUserProfile: vi.fn(),
    changePassword: vi.fn(),
  },
  settingsApi: {
    getAll: vi.fn(),
    update: vi.fn(),
    uploadHeroImage: vi.fn(),
  },
}));

// Mock useNavigate
const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

describe('Settings', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default happy-path mocks so the page can render.
    vi.mocked(authApi.getCurrentUser).mockResolvedValue({
      data: {
        id: 1,
        username: 'testuser',
        email: 'test@example.com',
        phone_number: '',
        hide_email: false,
        hide_phone_number: false,
        is_admin: false,
      },
    } as AxiosResponse);

    vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
      data: {
        email_notifications_enabled: false,
        show_length_of_stay: false,
      },
    } as AxiosResponse);

    // Mock site settings API
    vi.mocked(settingsApi.getAll).mockResolvedValue({
      data: {
        site_name: 'MyHAWS',
        site_short_name: 'MyHAWS',
        site_description: 'MyHAWS Volunteer Portal',
        hero_image_url: '',
      },
    } as AxiosResponse);
  });

  const renderSettings = (page = <Settings />) => {
    return render(
      <BrowserRouter>
        <ThemeProvider>
          <AuthProvider>
            <SiteSettingsProvider>
              <ToastProvider>
                {page}
              </ToastProvider>
            </SiteSettingsProvider>
          </AuthProvider>
        </ThemeProvider>
      </BrowserRouter>
    );
  };

  describe('Loading state', () => {
    it('should display loading indicator while fetching settings', () => {
      vi.mocked(authApi.getEmailPreferences).mockImplementation(
        () => new Promise(() => {}) // Never resolves
      );

      renderSettings();
      expect(screen.getByText(/loading/i)).toBeInTheDocument();
    });
  });

  describe('Successful preference loading', () => {
    it('should load and display email notifications when enabled', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: true, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);

      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const checkbox = screen.getByLabelText(/receive announcement emails/i) as HTMLInputElement;
      expect(checkbox.checked).toBe(true);
    });

    it('should load and display email notifications when disabled', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: false, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);

      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const checkbox = screen.getByLabelText(/receive announcement emails/i) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);
    });

    it('should call the correct API endpoint', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: true, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);

      renderSettings();

      await waitFor(() => {
        expect(authApi.getCurrentUser).toHaveBeenCalledTimes(1);
        expect(authApi.getEmailPreferences).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe('Error handling', () => {
    it('should display error message when loading settings fails', async () => {
      vi.mocked(authApi.getEmailPreferences).mockRejectedValue(
        new Error('Network error')
      );

      renderSettings();

      await waitFor(() => {
        expect(screen.getByText(/failed to load settings/i)).toBeInTheDocument();
      });
      // An empty form would be saved over what the server has.
      expect(screen.queryByRole('button', { name: 'Save Profile' })).not.toBeInTheDocument();

      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: false, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);
      await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('button', { name: 'Save Profile' })).toBeInTheDocument();
      expect(screen.queryByText(/failed to load settings/i)).not.toBeInTheDocument();
    });
  });

  describe('Saving preferences', () => {
    it('should save email notification preference when save button is clicked', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: false, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);
      vi.mocked(authApi.updateEmailPreferences).mockResolvedValue({
        data: { message: 'Success', email_notifications_enabled: true, show_length_of_stay: false },
      } as AxiosResponse<{ message: string; email_notifications_enabled: boolean; show_length_of_stay: boolean }>);

      const user = userEvent.setup();
      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const checkbox = screen.getByLabelText(/receive announcement emails/i);
      await user.click(checkbox);

      const saveButton = screen.getByRole('button', { name: /save email preferences/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(authApi.updateEmailPreferences).toHaveBeenCalledWith(true, false);
        expect(screen.getByText(/email preferences saved successfully/i)).toBeInTheDocument();
      });
    });

    it('should show error message when save fails', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: false, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);
      vi.mocked(authApi.updateEmailPreferences).mockRejectedValue({
        response: { data: { error: 'Failed to update' } },
      });

      const user = userEvent.setup();
      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const checkbox = screen.getByLabelText(/receive announcement emails/i);
      await user.click(checkbox);

      const saveButton = screen.getByRole('button', { name: /save email preferences/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.getByText(/failed to update/i)).toBeInTheDocument();
      });
    });

    it('should disable save button while saving', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: false, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);
      vi.mocked(authApi.updateEmailPreferences).mockImplementation(
        () => new Promise(() => {}) // Never resolves
      );

      const user = userEvent.setup();
      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const checkbox = screen.getByLabelText(/receive announcement emails/i);
      await user.click(checkbox);

      const saveButton = screen.getByRole('button', { name: /save email preferences/i });
      await user.click(saveButton);

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /^saving\.\.\.$/i })).toBeDisabled();
      });
    });
  });

  it('saves a phone number written like the hint, with a space', async () => {
    vi.mocked(authApi.updateCurrentUserProfile).mockResolvedValue({ data: {} } as never);
    const user = userEvent.setup();
    renderSettings();
    await user.type(await screen.findByLabelText('Phone Number'), '(123) 456-7890');
    expect(screen.queryByText(/must be in format/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save Profile' }));
    expect(authApi.updateCurrentUserProfile).toHaveBeenCalledWith(expect.objectContaining({ phone_number: '(123) 456-7890' }));
  });

  describe('Changing the password', () => {
    it('says why it was refused and keeps what was typed', async () => {
      vi.mocked(authApi.changePassword).mockRejectedValue({
        response: { status: 400, data: { error: 'Current password is incorrect' } },
      });

      localStorage.setItem('token', 't');
      const user = userEvent.setup();
      renderSettings();
      await user.type(await screen.findByLabelText('Current Password'), 'mistyped');
      await user.type(screen.getByLabelText('New Password'), 'newpassword456');
      await user.type(screen.getByLabelText('Confirm New Password'), 'newpassword456');
      await user.click(screen.getByRole('button', { name: /^change password$/i }));

      expect(await screen.findByText('Current password is incorrect')).toBeInTheDocument();
      expect(screen.getByLabelText('New Password')).toHaveValue('newpassword456');
    });
  });

  describe('Navigation', () => {
    it('should navigate to dashboard when back button is clicked', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: true, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);

      const user = userEvent.setup();
      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const backButton = screen.getByRole('button', { name: /back to dashboard/i });
      await user.click(backButton);

      expect(mockNavigate).toHaveBeenCalledWith('/dashboard');
    });
  });

  describe('Accessibility', () => {
    it('should have proper labels for checkbox', async () => {
      vi.mocked(authApi.getEmailPreferences).mockResolvedValue({
        data: { email_notifications_enabled: true, show_length_of_stay: false },
      } as AxiosResponse<{ email_notifications_enabled: boolean; show_length_of_stay: boolean }>);

      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const checkbox = screen.getByLabelText(/receive announcement emails/i);
      expect(checkbox).toHaveAttribute('id', 'email-notifications');
    });
  });

  describe('Theme preference', () => {
    it('lets the user switch from a stored theme back to following the system', async () => {
      localStorage.setItem('theme', 'dark');
      const user = userEvent.setup();
      renderSettings();

      await waitFor(() => {
        expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
      });

      const select = screen.getByLabelText(/^theme$/i) as HTMLSelectElement;
      expect(select.value).toBe('dark');

      await user.selectOptions(select, 'system');

      expect(select.value).toBe('system');
      await waitFor(() => {
        expect(localStorage.getItem('theme')).toBeNull();
      });
    });
  });

  describe('Try the new look', () => {
    const ann = '00000000-0000-4000-8000-00000000000a';
    const ben = '00000000-0000-4000-8000-00000000000b';

    const signedInAs = (publicId: string, newLookAvailable?: boolean) =>
      vi.mocked(authApi.getCurrentUser).mockResolvedValue({
        data: {
          id: 1,
          public_id: publicId,
          username: 'testuser',
          email: 'test@example.com',
          is_admin: false,
          new_look_available: newLookAvailable,
        },
      } as AxiosResponse);

    // A checkbox on today's page and a switch on the new look's.
    const findSwitch = () => screen.findByLabelText(/try the new look/i);
    const querySwitch = () => screen.queryByLabelText(/try the new look/i);
    const settingsLoaded = () => screen.findByRole('button', { name: /save profile/i });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([false, undefined])('is hidden when new_look_available is %s, even after opting in', async (available) => {
      localStorage.setItem(newLookKey(ann), 'on');
      signedInAs(ann, available);
      renderSettings();
      await settingsLoaded();
      expect(querySwitch()).not.toBeInTheDocument();
    });

    it('saves the choice at once on this device, under the public_id', async () => {
      signedInAs(ann, true);
      const user = userEvent.setup();
      const { unmount } = renderSettings();

      expect(await findSwitch()).not.toBeChecked();
      await user.click(await findSwitch());
      expect(await findSwitch()).toBeChecked();
      expect(localStorage).toHaveLength(1);
      expect(localStorage.getItem(newLookKey(ann))).toBe('on');
      expect(authApi.updateEmailPreferences).not.toHaveBeenCalled();
      expect(authApi.updateCurrentUserProfile).not.toHaveBeenCalled();

      unmount();
      renderSettings();
      expect(await findSwitch()).toBeChecked();
      await user.click(await findSwitch());
      expect(await findSwitch()).not.toBeChecked();
      expect(localStorage).toHaveLength(0);
    });

    it('waits until changes are saved, which the other page would lose', async () => {
      signedInAs(ann, true);
      vi.mocked(authApi.updateCurrentUserProfile).mockResolvedValue({ data: {} } as never);
      const user = userEvent.setup();
      renderSettings();
      await user.type(await screen.findByLabelText('First Name'), 'Ann');
      await user.click(await findSwitch());
      expect(await screen.findByText(/save your changes first/i)).toBeInTheDocument();
      expect(await findSwitch()).not.toBeChecked();
      expect(localStorage).toHaveLength(0);

      await user.click(screen.getByRole('button', { name: 'Save Profile' }));
      await screen.findByText('Profile updated successfully!');
      await user.type(screen.getByLabelText('New Password'), 'x');
      await user.click(await findSwitch());
      expect(await findSwitch()).not.toBeChecked();
      await user.clear(screen.getByLabelText('New Password'));
      // The browser can have filled this in.
      await user.type(screen.getByLabelText('Current Password'), 'x');
      await user.click(await findSwitch());
      expect(await findSwitch()).toBeChecked();
    });

    it.each([true, false])('keeps what is typed when another tab switches the look (from on: %s)', async (on) => {
      const switchTo = (value: boolean) => act(() => { saveNewLookChoice(ann, value); });
      signedInAs(ann, true);
      localStorage.setItem('token', 't');
      if (on) localStorage.setItem(newLookKey(ann), 'on');
      const user = userEvent.setup();
      // As the routes do, once it is known who is signed in.
      const App = () => (useAuth().user ? <Settings /> : null);
      renderSettings(<App />);
      const name = await screen.findByLabelText(/^first name$/i);
      await user.type(name, 'Ann');
      switchTo(!on);
      expect(name).toBeInTheDocument();
      expect(name).toHaveValue('Ann');
    });

    it('also does so after its own switch was used', async () => {
      signedInAs(ann, true);
      localStorage.setItem('token', 't');
      const user = userEvent.setup();
      const App = () => (useAuth().user ? <Settings /> : null);
      renderSettings(<App />);
      await user.click(await findSwitch());
      const name = await screen.findByRole('textbox', { name: 'First name' });
      await user.type(name, 'Ann');
      act(() => { saveNewLookChoice(ann, false); });
      expect(name).toBeInTheDocument();
      expect(name).toHaveValue('Ann');
    });

    it('is gone after logout, and the next person sees only their own', async () => {
      const App = () => {
        const { isAuthenticated, login, logout } = useAuth();
        return isAuthenticated ? (
          <>
            <button onClick={logout}>Log out</button>
            <Settings />
          </>
        ) : (
          <button onClick={() => login('next', 'password')}>Log in</button>
        );
      };
      vi.mocked(authApi.login).mockResolvedValue({ data: { token: 't', user: {} } } as AxiosResponse);
      const user = userEvent.setup();
      render(
        <BrowserRouter>
          <ThemeProvider>
            <AuthProvider>
              <SiteSettingsProvider>
                <ToastProvider>
                  <App />
                </ToastProvider>
              </SiteSettingsProvider>
            </AuthProvider>
          </ThemeProvider>
        </BrowserRouter>
      );
      const logIn = async () => user.click(await screen.findByRole('button', { name: 'Log in' }));
      const logOut = () => user.click(screen.getByRole('button', { name: 'Log out' }));

      signedInAs(ann, true);
      await logIn();
      await user.click(await findSwitch());
      expect(await findSwitch()).toBeChecked();
      await logOut();
      expect(querySwitch()).not.toBeInTheDocument();

      // Ben isn't offered it.
      signedInAs(ben, false);
      await logIn();
      await settingsLoaded();
      expect(querySwitch()).not.toBeInTheDocument();
      await logOut();

      // Now he is, but Ann's choice isn't his.
      signedInAs(ben, true);
      await logIn();
      expect(await findSwitch()).not.toBeChecked();
      await logOut();

      signedInAs(ann, true);
      await logIn();
      expect(await findSwitch()).toBeChecked();
    });

    it('still shows Settings when device storage is blocked, and says the choice was not saved', async () => {
      signedInAs(ann, true);
      const blocked = () => {
        throw new DOMException('blocked', 'SecurityError');
      };
      vi.spyOn(localStorage, 'getItem').mockImplementation(blocked);
      vi.spyOn(localStorage, 'setItem').mockImplementation(blocked);

      const user = userEvent.setup();
      renderSettings();
      await user.click(await findSwitch());

      expect(await screen.findByText(/didn't let us save/i)).toBeInTheDocument();
      expect(await findSwitch()).not.toBeChecked();
      expect(await settingsLoaded()).toBeEnabled();
    });
  });
});
