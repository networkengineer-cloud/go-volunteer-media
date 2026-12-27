import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import type { AxiosResponse } from 'axios';
import { authApi } from '../../../api/client';
import type { User } from '../../../api/client';
import { newLookKey } from '../../../utils/newLook';
import SettingsPage from './SettingsPage';

const mocks = vi.hoisted(() => ({ updateUser: vi.fn(), showSuccess: vi.fn(), showError: vi.fn(), setPreference: vi.fn() }));
vi.mock('../../../hooks/useAuth', () => {
  const user = { public_id: 'ann', new_look_available: true };
  return { useAuth: () => ({ user, updateUser: mocks.updateUser }) };
});
vi.mock('../../../hooks/useToast', () => ({ useToast: () => mocks }));
vi.mock('../../../hooks/useTheme', () => ({ useTheme: () => ({ preference: 'dark', setPreference: mocks.setPreference }) }));
vi.mock('../../../api/client', () => ({
  authApi: { getCurrentUser: vi.fn(), updateCurrentUserProfile: vi.fn(), updateEmailPreferences: vi.fn(), changePassword: vi.fn() },
}));

const api = vi.mocked(authApi);
const answer = (data: unknown) => Promise.resolve({ data }) as never;
const refusal = (status: number, error: string) =>
  Promise.reject(new AxiosError('refused', undefined, undefined, undefined, { status, data: { error } } as AxiosResponse)) as never;

const ann: User = {
  id: 7, public_id: 'ann', username: 'ann', first_name: 'Ann', last_name: 'Lee', email: 'ann@example.com', phone_number: '555.0100',
  hide_email: false, hide_phone_number: true, is_admin: false, new_look_available: true,
  email_notifications_enabled: false, show_length_of_stay: true,
};

const box = (name: string) => screen.getByRole('textbox', { name });
const toggle = (name: string | RegExp) => screen.getByRole('switch', { name });
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const retype = async (name: string, text: string) => {
  await userEvent.clear(box(name));
  if (text) await userEvent.type(box(name), text);
};
const open = async (justSwitched = false) => {
  const view = render(<SettingsPage justSwitched={justSwitched} />);
  await screen.findByRole('button', { name: 'Save changes' });
  return view;
};
const status = () => screen.getByRole('status').textContent;

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  localStorage.setItem(newLookKey('ann'), 'on');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  api.getCurrentUser.mockImplementation(() => answer(ann));
  api.updateCurrentUserProfile.mockImplementation((sent) => answer({ ...ann, ...sent }));
  api.updateEmailPreferences.mockImplementation(() => answer({}));
  api.changePassword.mockImplementation(() => answer({}));
});

describe('SettingsPage', () => {
  it('shows what is saved, and can be tried again when that fails', async () => {
    api.getCurrentUser.mockImplementationOnce(() => refusal(500, 'oops'));
    render(<SettingsPage />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load your settings.");
    await press('Try again');
    expect(await screen.findByRole('textbox', { name: 'First name' })).toHaveValue('Ann');
    expect(box('Last name')).toHaveValue('Lee');
    expect(box('Email')).toHaveValue('ann@example.com');
    expect(box('Phone')).toHaveValue('555.0100');
    expect(toggle('Hide my email from other volunteers')).not.toBeChecked();
    expect(toggle('Hide my phone number')).toBeChecked();
    expect(toggle('Email me group notifications')).not.toBeChecked();
    expect(toggle('Show days at shelter on cards')).toBeChecked();
    expect(status()).toBe('');
  });

  it('saves the profile only, and tells the rest of the app the new name', async () => {
    await open();
    await retype('First name', ' Anna ');
    expect(status()).toBe('Not saved yet');
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(api.updateCurrentUserProfile).toHaveBeenCalledWith({
      first_name: 'Anna', last_name: 'Lee', email: 'ann@example.com', phone_number: '555.0100', hide_email: false, hide_phone_number: true,
    });
    expect(api.updateEmailPreferences).not.toHaveBeenCalled();
    expect(box('First name')).toHaveValue('Anna');
    expect(mocks.updateUser).toHaveBeenCalledWith('ann', expect.objectContaining({ first_name: 'Anna' }));
  });

  it('saves the choices only', async () => {
    await open();
    await userEvent.click(toggle('Email me group notifications'));
    await userEvent.click(toggle('Show days at shelter on cards'));
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(api.updateEmailPreferences).toHaveBeenCalledWith(true, false);
    expect(api.updateCurrentUserProfile).not.toHaveBeenCalled();
    expect(mocks.updateUser).toHaveBeenCalledWith('ann', { email_notifications_enabled: true, show_length_of_stay: false });
  });

  it('shows your username, which only a site admin can change', async () => {
    const { unmount } = await open();
    expect(box('Username')).toHaveValue('ann');
    expect(box('Username')).toHaveAttribute('readonly');
    expect(screen.getByText('You log in with it. An admin can change it.')).toBeInTheDocument();
    unmount();

    api.getCurrentUser.mockImplementation(() => answer({ ...ann, is_admin: true }));
    await open();
    await retype('Username', 'a b');
    await press('Save changes');
    expect(screen.getByText('Use only letters, numbers, dots, hyphens and _.')).toBeInTheDocument();
    expect(box('Username')).toHaveFocus();
    expect(api.updateCurrentUserProfile).not.toHaveBeenCalled();

    api.updateCurrentUserProfile.mockImplementationOnce(() => refusal(409, 'username is already in use'));
    await retype('Username', ' Annie ');
    await press('Save changes');
    expect(await screen.findByText('Username is already in use.')).toBeInTheDocument();
    expect(box('Username')).toHaveFocus();
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(api.updateCurrentUserProfile).toHaveBeenLastCalledWith(expect.objectContaining({ username: 'annie', first_name: 'Ann' }));
    expect(box('Username')).toHaveValue('annie');
    expect(mocks.updateUser).toHaveBeenCalledWith('ann', expect.objectContaining({ username: 'annie' }));

    // Password managers save the new password under this name.
    await userEvent.click(screen.getByRole('button', { name: /Change password/ }));
    expect(screen.getByRole('dialog').querySelector('input[autocomplete="username"]')).toHaveValue('annie');
  });

  it('leaves the username out when only the rest changed', async () => {
    await open();
    await retype('First name', 'Anna');
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(api.updateCurrentUserProfile.mock.calls[0][0]).not.toHaveProperty('username');
  });

  it('sends nothing when nothing changed', async () => {
    await open();
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(api.updateCurrentUserProfile).not.toHaveBeenCalled();
    expect(api.updateEmailPreferences).not.toHaveBeenCalled();
  });

  it('leaves alone what another tab or device changed since', async () => {
    await open();
    api.getCurrentUser.mockImplementation(() => answer({ ...ann, phone_number: '555.0199', hide_email: true, email_notifications_enabled: true }));
    await userEvent.click(toggle('Hide my phone number'));
    await userEvent.click(toggle('Show days at shelter on cards'));
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(api.updateCurrentUserProfile).toHaveBeenCalledWith(
      expect.objectContaining({ phone_number: '555.0199', hide_email: true, hide_phone_number: false }),
    );
    expect(api.updateEmailPreferences).toHaveBeenCalledWith(true, false);
    expect(box('Phone')).toHaveValue('555.0199');
    expect(toggle('Hide my email from other volunteers')).toBeChecked();
  });

  it('saves nothing to the account of someone else who logged in meanwhile', async () => {
    await open();
    await retype('First name', 'Anna');
    api.getCurrentUser.mockImplementation(() => answer({ ...ann, id: 8, public_id: 'ben' }));
    await press('Save changes');
    expect(await screen.findByRole('alert')).toHaveTextContent("weren't saved");
    expect(api.updateCurrentUserProfile).not.toHaveBeenCalled();
  });

  const tokenOf = (id: number) => `h.${btoa(JSON.stringify({ user_id: id }))}.s`;
  it.each([['someone else logged in', tokenOf(8)], ['they logged out', null]])('sends nothing more once %s', async (_, now) => {
    localStorage.setItem('token', tokenOf(7));
    await open();
    await retype('First name', 'Anna');
    await userEvent.click(toggle('Email me group notifications'));
    let finish: (result: unknown) => void = () => {};
    api.getCurrentUser.mockImplementation(() => new Promise((resolve) => { finish = resolve; }) as never);
    await press('Save changes');
    if (now) localStorage.setItem('token', now);
    else localStorage.removeItem('token');
    // The answer is still about the person who asked.
    finish({ data: ann });
    expect(await screen.findByRole('alert')).toHaveTextContent("weren't saved");
    expect(api.updateCurrentUserProfile).not.toHaveBeenCalled();
    expect(api.updateEmailPreferences).not.toHaveBeenCalled();
  });

  it('gives the rest of the app the choices it loaded', async () => {
    await open();
    expect(mocks.updateUser).toHaveBeenCalledWith('ann', expect.objectContaining({ show_length_of_stay: true }));
  });

  it('says which part failed, keeps it, and sends only that again', async () => {
    api.updateEmailPreferences.mockImplementationOnce(() => refusal(500, 'server is busy'));
    await open();
    await retype('Last name', 'Kim');
    await userEvent.click(toggle('Email me group notifications'));
    await press('Save changes');
    expect(await screen.findByRole('alert')).toHaveTextContent("Your choices for emails and days at shelter weren't saved. Server is busy.");
    expect(status()).toBe('Not saved yet');
    expect(toggle('Email me group notifications')).toBeChecked();
    await userEvent.click(toggle('Hide my phone number'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.click(toggle('Hide my phone number'));
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(api.updateCurrentUserProfile).toHaveBeenCalledTimes(1);
    expect(api.updateEmailPreferences).toHaveBeenCalledTimes(2);
  });

  it('puts an email that is taken at its field', async () => {
    api.updateCurrentUserProfile.mockImplementation(() => refusal(409, 'email address is already in use'));
    await open();
    await retype('Email', 'ben@example.com');
    await press('Save changes');
    await waitFor(() => expect(box('Email')).toHaveAccessibleDescription('Email address is already in use.'));
    expect(box('Email')).toHaveFocus();
    expect(box('Email')).toHaveValue('ben@example.com');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('checks the email and phone before it sends anything', async () => {
    await open();
    await retype('Email', '');
    await retype('Phone', '555-0100');
    await press('Save changes');
    expect(box('Email')).toHaveFocus();
    expect(box('Email')).toHaveAccessibleDescription('Enter your email address.');
    expect(box('Phone')).toHaveAccessibleDescription(/all 10 digits/);
    await retype('Email', 'ann@home.org');
    await retype('Phone', '(123) 456-7890');
    expect(api.updateCurrentUserProfile).not.toHaveBeenCalled();
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(api.updateCurrentUserProfile).toHaveBeenCalledWith(expect.objectContaining({ email: 'ann@home.org', phone_number: '(123) 456-7890' }));
  });

  it.each([
    ['Email', 'ann@home', /look like an email/],
    ['Phone', '+1 ( 555 ) 100 - 0003', /20 characters/],
  ])('refuses the %s %s, as the server does', async (name, text, problem) => {
    await open();
    await retype(name, text);
    await press('Save changes');
    expect(box(name)).toHaveAccessibleDescription(problem);
    expect(api.updateCurrentUserProfile).not.toHaveBeenCalled();
  });

  it('keeps what is on the page as it was sent while it saves, and saves once', async () => {
    let finish: (result: unknown) => void = () => {};
    api.updateCurrentUserProfile.mockImplementation(() => new Promise((resolve) => { finish = resolve; }) as never);
    await open();
    await retype('First name', 'Anna');
    await press('Save changes');
    await press('Saving…');
    expect(box('First name')).toHaveAttribute('readonly');
    await userEvent.type(box('First name'), 'bel');
    await userEvent.click(toggle(/Try the new look/));
    expect(screen.getByRole('alert')).toHaveTextContent('Save your changes first.');
    expect(box('First name')).toHaveValue('Anna');
    expect(api.updateCurrentUserProfile).toHaveBeenCalledTimes(1);
    finish({ data: { ...ann, first_name: 'Anna' } });
    await waitFor(() => expect(status()).toBe('Saved'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says in a toast that a save failed after leaving the page', async () => {
    let fail: (error: unknown) => void = () => {};
    api.updateCurrentUserProfile.mockImplementation(() => new Promise((_, reject) => { fail = reject; }) as never);
    const { unmount } = await open();
    await retype('First name', 'Anna');
    await press('Save changes');
    unmount();
    fail(new AxiosError('offline'));
    await waitFor(() => expect(mocks.showError).toHaveBeenCalledWith("Your profile and who sees it weren't saved. The connection dropped."));
  });

  it('goes back to today’s look, but not with unsaved changes', async () => {
    await open(true);
    expect(toggle(/Try the new look/)).toHaveFocus();
    await retype('First name', 'Anna');
    await userEvent.click(toggle(/Try the new look/));
    expect(screen.getByRole('alert')).toHaveTextContent('Save your changes first.');
    expect(localStorage.getItem(newLookKey('ann'))).toBe('on');
    await press('Save changes');
    await waitFor(() => expect(status()).toBe('Saved'));
    await userEvent.click(toggle(/Try the new look/));
    expect(localStorage.getItem(newLookKey('ann'))).toBeNull();
  });

  it('hides the switch from people who are not offered the new look', async () => {
    api.getCurrentUser.mockImplementation(() => answer({ ...ann, new_look_available: false }));
    await open();
    expect(screen.queryByRole('switch', { name: /Try the new look/ })).not.toBeInTheDocument();
  });

  it('offers to follow the system theme', async () => {
    await open();
    const theme = screen.getByRole('combobox', { name: 'Theme' });
    expect(theme).toHaveDisplayValue('Dark');
    await userEvent.selectOptions(theme, 'Follow system');
    expect(mocks.setPreference).toHaveBeenCalledWith('system');
  });
});

describe('Change password', () => {
  const field = (label: string) => screen.getByLabelText(label, { selector: 'input' });
  const fill = async (current: string, next: string, again: string) => {
    for (const [label, text] of [['Current password', current], ['New password', next], ['Type it again', again]]) {
      await userEvent.clear(field(label));
      if (text) await userEvent.type(field(label), text);
    }
  };
  const openSheet = async () => {
    const view = await open();
    await press('Change password');
    return view;
  };

  it.each([
    ['', 'long enough', 'long enough', 'Current password', /Enter your current password/],
    ['old password', 'short', 'short', 'New password', /at least 8/i],
    ['old password', 'x'.repeat(73), 'x'.repeat(73), 'New password', /at most 72/],
    ['old password', 'é'.repeat(40), 'é'.repeat(40), 'New password', /at most 72/],
    ['old password', '🐕'.repeat(4), '🐕'.repeat(4), 'New password', /at least 8/i],
    ['old password', 'old password', 'old password', 'New password', /Choose another/],
    ['old password', 'long enough', 'long enoug', 'Type it again', /doesn't match/],
  ])('refuses %j, %j, %j', async (current, next, again, label, problem) => {
    await openSheet();
    await fill(current, next, again);
    await press('Save password');
    expect(field(label)).toHaveFocus();
    expect(field(label)).toHaveAccessibleDescription(problem);
    expect(api.changePassword).not.toHaveBeenCalled();
  });

  it('changes it, and keeps unsaved changes on the page', async () => {
    await open();
    await retype('First name', 'Anna');
    await press('Change password');
    await fill('old password', 'long enough', 'long enough');
    await press('Save password');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.changePassword).toHaveBeenCalledWith(7, 'old password', 'long enough');
    expect(mocks.showSuccess).toHaveBeenCalledWith('Your password is changed');
    expect(box('First name')).toHaveValue('Anna');
  });

  it('keeps what was typed when it is refused, and says why', async () => {
    api.changePassword.mockImplementationOnce(() => refusal(400, 'Current password is incorrect'));
    api.changePassword.mockImplementationOnce(() => refusal(500, 'server is busy'));
    await openSheet();
    await fill('wrong', 'long enough', 'long enough');
    await press('Save password');
    await waitFor(() => expect(field('Current password')).toHaveAccessibleDescription('Current password is incorrect.'));
    expect(field('Current password')).toHaveFocus();
    expect(field('New password')).toHaveValue('long enough');
    await press('Save password');
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent("Your password wasn't changed.Server is busy.");
  });

  it("doesn't say it wasn't changed when the answer got lost, and keeps the focus", async () => {
    api.changePassword.mockImplementation(() => Promise.reject(new AxiosError('offline')) as never);
    await openSheet();
    await fill('old password', 'long enough', 'long enough');
    await press('Save password');
    const sheet = within(screen.getByRole('dialog'));
    expect(await sheet.findByRole('alert')).toHaveTextContent(/may have changed.*try the new password first/);
    expect(sheet.getByRole('button', { name: 'Save password' })).toHaveFocus();
    await userEvent.type(field('Current password'), '!');
    expect(sheet.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says how it went after the sheet is closed', async () => {
    let finish: (result: unknown) => void = () => {};
    api.changePassword.mockImplementation(() => new Promise((resolve) => { finish = resolve; }) as never);
    await openSheet();
    await fill('old password', 'long enough', 'long enough');
    await press('Save password');
    await press('Close');
    finish({ data: {} });
    await waitFor(() => expect(mocks.showSuccess).toHaveBeenCalledWith('Your password is changed'));
  });

  it('shows one password at a time', async () => {
    await openSheet();
    await press('Show new password');
    expect(field('New password')).toHaveAttribute('type', 'text');
    expect(field('Current password')).toHaveAttribute('type', 'password');
    await press('Hide new password');
    expect(field('New password')).toHaveAttribute('type', 'password');
  });
});
