import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { groupAdminApi, groupsApi, statisticsApi, userProfileApi, usersApi } from '../../../../api/client';
import type { Group, GroupMember, User } from '../../../../api/client';
import { ToastProvider } from '../../../../contexts/ToastContext';
import UsersPage from './UsersPage';

const state = vi.hoisted(() => ({ isDesktop: false, isAdmin: true }));
vi.mock('../../useIsDesktop', () => ({ useIsDesktop: () => state.isDesktop }));
vi.mock('../../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1 }, isAdmin: state.isAdmin }) }));
vi.mock('../../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/client')>();
  const mocked = <T extends object>(api: T) => Object.fromEntries(Object.keys(api).map((name) => [name, vi.fn()])) as T;
  return {
    ...actual,
    usersApi: mocked(actual.usersApi),
    groupAdminApi: mocked(actual.groupAdminApi),
    groupsApi: mocked(actual.groupsApi),
    statisticsApi: mocked(actual.statisticsApi),
    userProfileApi: mocked(actual.userProfileApi),
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const refuse = (status: number, error: string) =>
  Promise.reject(new AxiosError('no', undefined, undefined, undefined, { status, data: { error } } as never)) as never;
const [dogs, cats] = ['Dogs', 'Cats'].map((name, i) => ({ id: i + 1, name }) as Group);

let users: User[];
let deleted: User[];
let members: Record<number, GroupMember[]>;
const user = (id: number, first_name: string, more: Partial<User> = {}) => ({
  id, username: first_name.toLowerCase(), first_name, last_name: 'West', email: `${first_name.toLowerCase()}@example.org`,
  is_admin: false, groups: [dogs], last_login: '2026-01-05T15:00:00Z', created_at: '2025-03-10T15:00:00Z', ...more,
}) as User;
const member = (user_id: number, first_name: string, more: Partial<GroupMember> = {}) => ({
  user_id, username: first_name.toLowerCase(), first_name, last_name: 'West', email: `${first_name.toLowerCase()}@example.org`,
  phone_number: '555-0100', is_group_admin: false, is_site_admin: false, last_login: '2026-01-05T15:00:00Z', ...more,
}) as GroupMember;

const Address = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname}{search}</output>;
};
const address = () => screen.getByTestId('address').textContent;
const renderPage = (search = '') =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/admin/dashboard', `/users${search}`]}>
        <UsersPage />
        <Address />
      </MemoryRouter>
    </ToastProvider>,
  );
const names = () => screen.getAllByRole('listitem').map((row) => within(row).getByRole('link').textContent);

beforeEach(() => {
  Object.assign(state, { isDesktop: false, isAdmin: true });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  [usersApi, groupAdminApi, groupsApi, statisticsApi, userProfileApi].forEach((api) =>
    Object.values(api).forEach((call) => vi.mocked(call as () => void).mockReset().mockImplementation(() => answer({}))));
  users = [
    user(1, 'Ann', { is_admin: true }),
    user(2, 'Lee', { phone_number: '555-0100' }),
    user(3, 'Dana', { locked_until: new Date(Date.now() + 1_200_000).toISOString() }),
    user(4, 'Kai', { last_login: undefined, requires_password_setup: true, groups: [dogs, cats] }),
  ];
  deleted = [user(9, 'Riley', { groups: [] })];
  members = { 1: [member(1, 'Ann', { is_group_admin: true }), member(2, 'Lee')], 2: [] };
  vi.mocked(usersApi.getPage).mockImplementation(() => answer({ data: users, total: users.length }));
  vi.mocked(usersApi.getDeleted).mockImplementation(() => answer(deleted));
  vi.mocked(statisticsApi.getUserStatisticsPage).mockImplementation(() =>
    answer({ data: [{ user_id: 2, comment_count: 12, animals_interacted_with: 1, last_active: '2026-01-04T15:00:00Z' }], total: 1 }));
  vi.mocked(groupsApi.getAll).mockImplementation(() => answer(state.isAdmin ? [dogs, cats] : [dogs]));
  vi.mocked(groupsApi.getMembers).mockImplementation((id) => answer(members[id]));
});

describe('the list', () => {
  it('shows everyone by name, with what stands out', async () => {
    renderPage();
    expect(await screen.findByText('4 people')).toBeInTheDocument();
    expect(names()).toEqual(['Ann W. (you)', 'Dana W.', 'Kai W.', 'Lee W.']);
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Admin');
    expect(rows[1]).toHaveTextContent('Locked');
    expect(rows[2]).toHaveTextContent('@kai · Cats, DogsNever logged in');
    expect(rows[3]).not.toHaveTextContent(/Locked|Admin|Never/);
  });

  it('searches and filters, and keeps both in the address', async () => {
    const u = userEvent.setup();
    renderPage();
    await u.type(await screen.findByRole('searchbox', { name: 'Search people' }), 'west');
    await u.click(screen.getByRole('button', { name: 'Filter' }));
    const sheet = screen.getByRole('dialog', { name: 'Filter people' });
    await u.click(within(sheet).getByRole('checkbox', { name: 'Deleted too' }));
    await u.click(within(sheet).getByRole('checkbox', { name: 'Cats' }));
    expect(within(sheet).getByRole('button', { name: 'Show 1 person' })).toBeInTheDocument();
    await u.click(within(sheet).getByRole('checkbox', { name: 'All groups' }));
    await u.click(within(sheet).getByRole('radio', { name: 'Not admins' }));
    await u.click(within(sheet).getByRole('button', { name: 'Show 4 people' }));
    expect(names()).toEqual(['Dana W.', 'Kai W.', 'Lee W.', 'Riley W.']);
    expect(screen.getByText('Showing 4 of 5 people')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter · 2' })).toBeInTheDocument();
    expect(address()).toBe('/users?search=west&role=other&deleted=yes');
    expect(within(screen.getAllByRole('listitem')[3]).getByText('Deleted')).toBeInTheDocument();
  });

  it('says so when it could not load, and tries again', async () => {
    vi.mocked(usersApi.getPage).mockImplementationOnce(() => refuse(500, 'no'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('4 people')).toBeInTheDocument();
  });

  it('is a table on desktop, beside whoever is chosen', async () => {
    state.isDesktop = true;
    const u = userEvent.setup();
    renderPage('?role=other');
    expect(await screen.findByText('Choose someone in the list to see their account.')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map(({ textContent }) => textContent)).toEqual(['Name', 'Groups', 'Last login', 'Status']);
    await u.click(within(screen.getAllByRole('row')[3]).getByText('Dogs'));
    expect(address()).toBe('/users?role=other&person=2');
    expect(screen.getByRole('link', { name: 'Lee W.' })).toHaveAttribute('aria-current', 'true');
    expect(within(screen.getByRole('region', { name: 'Lee W.' })).getByRole('button', { name: 'Edit details' })).toBeInTheDocument();
  });
});

describe('a person', () => {
  const action = async (name: string | RegExp) => {
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name }));
    return { u, sheet: within(screen.getByRole('dialog')) };
  };

  it('shows their account', async () => {
    renderPage('?person=2');
    expect(await screen.findByRole('heading', { name: 'Lee W.' })).toBeInTheDocument();
    expect(screen.getByText('@lee · member since Mar 2025')).toBeInTheDocument();
    const facts = screen.getAllByRole('term').map((term) => `${term.textContent}: ${term.nextSibling!.textContent}`);
    expect(facts).toEqual([
      'Email: lee@example.org', 'Phone: 555-0100', expect.stringMatching(/^Last logged in: Jan 5.*, 9:00 AM$/),
      'Notes: 12 on 1 animal', expect.stringMatching(/^Last note: Jan 4/),
    ]);
    expect(screen.queryByRole('button', { name: 'Unlock account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Resend invitation/ })).not.toBeInTheDocument();
  });

  it('saves only what changed, on top of what is there now', async () => {
    vi.mocked(userProfileApi.getProfile).mockImplementation(() =>
      answer({ username: 'lee', first_name: 'Lee', last_name: 'West', email: 'new@example.org', phone_number: '555-0199' }));
    renderPage('?person=2');
    const { u, sheet } = await action(/Edit details/);
    const name = sheet.getByRole('textbox', { name: 'First name' });
    await u.clear(name);
    await u.type(name, 'Leigh');
    await u.click(sheet.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(usersApi.update).toHaveBeenCalledWith(2, {
      username: 'lee', first_name: 'Leigh', last_name: 'West', email: 'new@example.org', phone_number: '555-0199',
    }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(usersApi.getPage).toHaveBeenCalledTimes(2);
  });

  it('keeps the sheet open with why it failed', async () => {
    vi.mocked(userProfileApi.getProfile).mockImplementation(() => answer(users[1]));
    vi.mocked(usersApi.update).mockImplementation(() => refuse(409, 'username already taken'));
    renderPage('?person=2');
    const { u, sheet } = await action(/Edit details/);
    const name = sheet.getByRole('textbox', { name: /Username/ });
    await u.clear(name);
    await u.type(name, 'no spaces');
    await u.click(sheet.getByRole('button', { name: 'Save' }));
    expect(sheet.getByText('Use only letters, numbers, dots, hyphens and _.')).toBeInTheDocument();
    expect(usersApi.update).not.toHaveBeenCalled();
    await u.clear(name);
    await u.type(name, 'ann');
    await u.click(sheet.getByRole('button', { name: 'Save' }));
    expect(await sheet.findByRole('alert')).toHaveTextContent("The details weren't saved.Username already taken.");
  });

  it('sets a new password', async () => {
    renderPage('?person=2');
    const { u, sheet } = await action(/Reset password/);
    await u.type(sheet.getByLabelText('New password'), 'short');
    await u.click(sheet.getByRole('button', { name: 'Set password' }));
    expect(sheet.getByText('Use at least 8 characters.')).toBeInTheDocument();
    await u.type(sheet.getByLabelText('New password'), ' and longer');
    await u.click(sheet.getByRole('button', { name: 'Set password' }));
    await waitFor(() => expect(usersApi.resetPassword).toHaveBeenCalledWith(2, 'short and longer'));
  });

  it('changes only the groups that differ, and can finish what half failed', async () => {
    vi.mocked(usersApi.assignGroup).mockImplementation(() => {
      users = users.map((one) => (one.id === 2 ? { ...one, groups: [dogs, cats] } : one));
      return answer({});
    });
    vi.mocked(usersApi.removeGroup).mockImplementationOnce(() => refuse(500, 'Failed to remove user from group'));
    renderPage('?person=2');
    const { u, sheet } = await action('Change groups');
    await u.click(sheet.getByRole('checkbox', { name: 'Dogs' }));
    expect(sheet.getByText(/Lee leaves Dogs\. Any hours on the schedule/)).toBeInTheDocument();
    await u.click(sheet.getByRole('checkbox', { name: 'Cats' }));
    await u.click(sheet.getByRole('button', { name: 'Save groups' }));
    expect(await sheet.findByRole('alert')).toHaveTextContent('Not all of this was saved.Failed to remove user from group.');
    await waitFor(() => expect(usersApi.getPage).toHaveBeenCalledTimes(2));
    await u.click(sheet.getByRole('button', { name: 'Save groups' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(vi.mocked(usersApi.assignGroup).mock.calls).toEqual([[2, 2]]);
    expect(vi.mocked(usersApi.removeGroup).mock.calls).toEqual([[2, 1], [2, 1]]);
  });

  it('makes someone a group admin or a site admin, after asking', async () => {
    renderPage('?person=2');
    const group = await action(/Dogs/);
    await group.u.click(group.sheet.getByRole('button', { name: 'Make group admin' }));
    await waitFor(() => expect(groupAdminApi.promoteToGroupAdmin).toHaveBeenCalledWith(1, 2));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const site = await action(/Make admin/);
    await site.u.click(site.sheet.getByRole('button', { name: 'Make admin' }));
    await waitFor(() => expect(usersApi.promote).toHaveBeenCalledWith(2));
  });

  it('unlocks at once', async () => {
    renderPage('?person=3');
    expect(await screen.findByText(/It unlocks by itself (at|on) .*\d:\d\d [AP]M, or you can unlock it now/)).toBeInTheDocument();
    vi.mocked(usersApi.unlock).mockImplementation(() => {
      users = users.map((one) => (one.id === 3 ? { ...one, locked_until: null } : one));
      return answer({});
    });
    await userEvent.click(screen.getByRole('button', { name: 'Unlock account' }));
    expect(usersApi.unlock).toHaveBeenCalledWith(3);
    await waitFor(() => expect(screen.queryByText('Locked')).not.toBeInTheDocument());
  });

  it('sends a new invitation to someone without a password, and has none to reset', async () => {
    renderPage('?person=4');
    const { u, sheet } = await action(/Resend invitation/);
    expect(screen.queryByRole('button', { name: /Reset password/ })).not.toBeInTheDocument();
    await u.click(sheet.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() => expect(usersApi.resendInvitation).toHaveBeenCalledWith(4));
  });

  it('deletes after asking, and restores', async () => {
    vi.mocked(usersApi.delete).mockImplementation(() => {
      deleted = [...deleted, users[1]];
      users = users.filter(({ id }) => id !== 2);
      return answer({});
    });
    renderPage('?person=2');
    const { u, sheet } = await action('Delete Lee W.');
    expect(usersApi.delete).not.toHaveBeenCalled();
    await u.click(sheet.getByRole('button', { name: 'Delete' }));
    await u.click(await screen.findByRole('button', { name: 'Restore account' }));
    expect(usersApi.delete).toHaveBeenCalledWith(2);
    expect(usersApi.restore).toHaveBeenCalledWith(2);
    expect(screen.queryByRole('button', { name: /Edit details/ })).not.toBeInTheDocument();
  });

  it('sends you to My settings for your own account', async () => {
    renderPage('?person=1');
    expect(await screen.findByRole('link', { name: /My settings/ })).toHaveAttribute('href', '/settings');
    expect(screen.queryByRole('button', { name: /Edit details|Reset password|Delete|admin/ })).not.toBeInTheDocument();
  });

  it('says so when there is nobody by that number', async () => {
    renderPage('?person=77');
    await userEvent.click(await screen.findByRole('link', { name: 'See everyone' }));
    expect(address()).toBe('/users');
  });
});

describe('for a group admin', () => {
  beforeEach(() => {
    state.isAdmin = false;
  });

  it('is the people in their groups, without what only site admins are told', async () => {
    renderPage();
    expect(await screen.findByText('2 people')).toBeInTheDocument();
    expect(usersApi.getPage).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(screen.queryByRole('checkbox', { name: /Locked|Deleted/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Most active' })).not.toBeInTheDocument();
  });

  it('keeps a hidden phone number when the name changes', async () => {
    renderPage('?person=2');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: /Edit details/ }));
    await u.type(screen.getByRole('textbox', { name: 'First name' }), 'x');
    await u.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(groupAdminApi.updateUser).toHaveBeenCalledWith(2, expect.objectContaining({ first_name: 'Leex', phone_number: '555-0100' })));
    expect(userProfileApi.getProfile).not.toHaveBeenCalled();
    expect(usersApi.update).not.toHaveBeenCalled();
  });

  it('goes back to the list when someone is in none of their groups anymore', async () => {
    vi.mocked(groupAdminApi.removeMemberFromGroup).mockImplementation(() => {
      members[1] = members[1].slice(0, 1);
      return answer({});
    });
    renderPage('?person=2');
    const u = userEvent.setup();
    await u.click(await screen.findByRole('button', { name: 'Change groups' }));
    await u.click(screen.getByRole('checkbox', { name: 'Dogs' }));
    await u.click(screen.getByRole('button', { name: 'Save groups' }));
    await waitFor(() => expect(address()).toBe('/admin/dashboard'));
    expect(groupAdminApi.removeMemberFromGroup).toHaveBeenCalledWith(1, 2);
  });
});
