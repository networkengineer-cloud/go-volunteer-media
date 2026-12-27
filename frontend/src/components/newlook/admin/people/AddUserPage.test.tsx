import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { groupAdminApi, groupsApi, usersApi } from '../../../../api/client';
import type { Group } from '../../../../api/client';
import { ToastProvider } from '../../../../contexts/ToastContext';
import AddUserPage from './AddUserPage';

const state = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('../../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1 }, isAdmin: state.isAdmin }) }));
vi.mock('../../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/client')>();
  return {
    ...actual,
    usersApi: { ...actual.usersApi, create: vi.fn() },
    groupAdminApi: { ...actual.groupAdminApi, createUser: vi.fn() },
    groupsApi: { ...actual.groupsApi, getAll: vi.fn(), getMembership: vi.fn() },
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const create = vi.mocked(usersApi.create);
const createInGroup = vi.mocked(groupAdminApi.createUser);
const riley = { id: 12, username: 'rileyb', first_name: 'Riley' };

const Address = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname}{search}</output>;
};
const renderPage = async () => {
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/users/new']}>
        <AddUserPage />
        <Address />
      </MemoryRouter>
    </ToastProvider>,
  );
  await screen.findByRole('button', { name: 'Add user' });
  return userEvent.setup();
};
const fill = async (u: ReturnType<typeof userEvent.setup>) => {
  await u.type(screen.getByRole('textbox', { name: /Username/ }), ' rileyb ');
  await u.type(screen.getByRole('textbox', { name: 'First name' }), 'Riley');
  await u.type(screen.getByRole('textbox', { name: /Email/ }), 'riley@example.org');
};
const add = (u: ReturnType<typeof userEvent.setup>) => u.click(screen.getByRole('button', { name: 'Add user' }));

beforeEach(() => {
  state.isAdmin = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  create.mockReset().mockImplementation(() => answer({ user: riley, message: 'sent' }));
  createInGroup.mockReset().mockImplementation(() => answer({ user: riley, message: 'sent' }));
  vi.mocked(groupsApi.getAll).mockReset().mockImplementation(() => answer([{ id: 2, name: 'ModSquad' }, { id: 1, name: 'Dogs' }] as Group[]));
  vi.mocked(groupsApi.getMembership).mockReset().mockImplementation((id) => answer({ is_group_admin: id === 1 }));
});

it('emails a link, and opens the new person', async () => {
  const u = await renderPage();
  await fill(u);
  await u.click(screen.getByRole('checkbox', { name: 'ModSquad' }));
  expect(screen.getByRole('checkbox', { name: 'Dogs' })).toBeChecked();
  await add(u);
  await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/users?person=12'));
  expect(create).toHaveBeenCalledWith({
    username: 'rileyb', first_name: 'Riley', last_name: undefined, email: 'riley@example.org',
    password: undefined, send_setup_email: true, group_ids: [2, 1], is_admin: false,
  });
  expect(screen.getByText('Riley is added, and the link is on its way')).toBeInTheDocument();
});

it('says when they were added but the email failed', async () => {
  create.mockImplementation(() => answer({ user: riley, warning: 'smtp: no' }));
  const u = await renderPage();
  await fill(u);
  await add(u);
  expect(await screen.findByText(/Riley is added, but the email couldn't be sent/)).toBeInTheDocument();
});

it('takes a password instead of the email', async () => {
  create.mockImplementation(() => answer(riley));
  const u = await renderPage();
  await fill(u);
  await u.click(screen.getByRole('switch', { name: /Email a link/ }));
  await add(u);
  expect(screen.getByText('Use at least 8 characters.')).toBeInTheDocument();
  expect(create).not.toHaveBeenCalled();
  await u.type(screen.getByLabelText(/^Password/), 'long enough');
  await u.click(screen.getByRole('checkbox', { name: /^Admin/ }));
  await add(u);
  await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ password: 'long enough', send_setup_email: false, is_admin: true })));
});

it('asks for what is missing before it sends anything', async () => {
  const u = await renderPage();
  await add(u);
  expect(screen.getByText('Enter a username.')).toBeInTheDocument();
  expect(screen.getByText('Enter an email address.')).toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: /Username/ })).toHaveFocus();
  expect(create).not.toHaveBeenCalled();
});

it.each([
  ['refused', { status: 409, data: { error: 'Username or email already exists' } }, "They weren't added.Username or email already exists."],
  ['lost', undefined, 'They may not be added.The connection dropped before we heard back.'],
])('keeps the form when the answer is %s', async (_, response, text) => {
  create.mockImplementation(() => Promise.reject(new AxiosError('no', undefined, undefined, undefined, response as never)));
  const u = await renderPage();
  await fill(u);
  await add(u);
  expect(await screen.findByRole('alert')).toHaveTextContent(text);
  expect(screen.getByRole('textbox', { name: 'First name' })).toHaveValue('Riley');
  expect(screen.getByTestId('address')).toHaveTextContent('/users/new');
});

it('has a group admin choose from their own groups, and make no site admins', async () => {
  state.isAdmin = false;
  const u = await renderPage();
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  await fill(u);
  await add(u);
  expect(screen.getByText('Choose at least one group.')).toBeInTheDocument();
  await u.click(screen.getByRole('checkbox', { name: 'Dogs' }));
  await add(u);
  await waitFor(() => expect(createInGroup).toHaveBeenCalledWith(expect.objectContaining({ username: 'rileyb', group_ids: [1] })));
  expect(createInGroup.mock.calls[0][0]).not.toHaveProperty('is_admin');
  expect(create).not.toHaveBeenCalled();
});
