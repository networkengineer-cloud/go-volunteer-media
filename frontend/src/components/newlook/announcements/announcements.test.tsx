import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { animalsApi, groupsApi, updatesApi } from '../../../api/client';
import type { Group, GroupMembership, Update } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import AnnouncementPage from './AnnouncementPage';
import NewAnnouncementPage from './NewAnnouncementPage';

const account = vi.hoisted(() => ({ user: { id: 1, public_id: 'me' }, isAdmin: false }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => account }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    animalsApi: { ...actual.animalsApi, uploadImage: vi.fn() },
    groupsApi: { ...actual.groupsApi, getById: vi.fn(), getMembership: vi.fn() },
    updatesApi: { getAll: vi.fn(), getById: vi.fn(), create: vi.fn(), delete: vi.fn() },
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const create = vi.mocked(updatesApi.create);
let update: Partial<Update>;
let isGroupAdmin: boolean;

let navigate: ReturnType<typeof useNavigate>;
const Address = () => {
  const { pathname, search } = useLocation();
  navigate = useNavigate();
  return <output data-testid="address">{pathname + search}</output>;
};
const address = () => screen.getByTestId('address').textContent;
const renderAt = (page: string, before = ['/before']) =>
  render(
    <MemoryRouter initialEntries={[...before, `/groups/7/announcements/${page}`]}>
      <ToastProvider>
        <Routes>
          <Route path="/groups/:groupId/announcements/new" element={<NewAnnouncementPage />} />
          <Route path="/groups/:groupId/announcements/:id" element={<AnnouncementPage />} />
          <Route path="*" element={null} />
        </Routes>
        <Address />
      </ToastProvider>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sessionStorage.clear();
  account.user = { id: 1, public_id: 'me' };
  account.isAdmin = false;
  isGroupAdmin = false;
  update = {
    id: 50, title: 'New muzzles', content: 'In the closet.\nTake one.', image_url: '/api/images/a', send_email: true, send_groupme: true,
    created_at: '2026-12-21T01:00:00Z', user: { id: 2, username: 'sam', first_name: 'Sam', last_name: 'Reed' },
  };
  vi.mocked(updatesApi.getById).mockImplementation(() => answer(update));
  vi.mocked(updatesApi.delete).mockImplementation(() => answer({}));
  vi.mocked(groupsApi.getById).mockImplementation(() => answer({ id: 7, name: 'Dogs', groupme_enabled: true } as Group));
  vi.mocked(groupsApi.getMembership).mockImplementation(() => answer({ is_group_admin: isGroupAdmin } as GroupMembership));
  create.mockImplementation(() => answer({}));
});

describe('AnnouncementPage', () => {
  it('shows it whole, with where it was sent', async () => {
    renderAt('50');
    expect(await screen.findByRole('heading', { level: 1, name: 'New muzzles' })).toBeInTheDocument();
    expect(screen.getByText(/In the closet\./)).toHaveTextContent('In the closet. Take one.');
    expect(screen.getByText('Sam R.')).toBeInTheDocument();
    expect(screen.getByText(/^Dec 20.* · Dogs$/)).toBeInTheDocument();
    expect(screen.getByText("Also sent by email and to the group's GroupMe.")).toBeInTheDocument();
    expect(updatesApi.getById).toHaveBeenCalledWith(7, 50, expect.anything());
    expect(screen.queryByRole('button', { name: 'Delete announcement' })).not.toBeInTheDocument();
  });

  it('does without what the extra requests give, and says nothing of sending when it was not', async () => {
    update = { ...update, send_email: false, send_groupme: false, user: undefined };
    vi.mocked(groupsApi.getById).mockImplementation(() => Promise.reject(new Error('offline')));
    vi.mocked(groupsApi.getMembership).mockImplementation(() => Promise.reject(new Error('offline')));
    renderAt('50');
    expect(await screen.findByRole('heading', { name: 'New muzzles' })).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.queryByText(/Also sent/)).not.toBeInTheDocument();
  });

  it('goes back to where they were, or to the feed when it was opened directly', async () => {
    const fromElsewhere = renderAt('50');
    await userEvent.click(await screen.findByRole('button', { name: 'Home' }));
    expect(address()).toBe('/before');
    fromElsewhere.unmount();
    renderAt('50', []);
    await userEvent.click(await screen.findByRole('button', { name: 'Home' }));
    expect(address()).toBe('/groups/7?view=activity');
  });

  it('is deleted by group admins, who are asked first', async () => {
    isGroupAdmin = true;
    vi.mocked(updatesApi.delete).mockImplementationOnce(() => Promise.reject(new Error('offline')));
    renderAt('50');
    const remove = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Delete announcement' }));
      await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    };
    await remove();
    expect(await screen.findByText(/Couldn't delete the announcement/)).toBeInTheDocument();
    await remove();
    expect(await screen.findByText('Announcement deleted')).toBeInTheDocument();
    expect(updatesApi.delete).toHaveBeenLastCalledWith(7, 50);
    expect(address()).toBe('/before');
  });

  it('gives the focus back when they keep it', async () => {
    isGroupAdmin = true;
    renderAt('50');
    const button = await screen.findByRole('button', { name: 'Delete announcement' });
    await userEvent.click(button);
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(button).toHaveFocus();
    expect(updatesApi.delete).not.toHaveBeenCalled();
  });

  it('is deleted once, and leaves alone someone who has moved on', async () => {
    isGroupAdmin = true;
    let finish = () => {};
    vi.mocked(updatesApi.delete).mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }) as never);
    renderAt('50');
    await userEvent.click(await screen.findByRole('button', { name: 'Delete announcement' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Deleting…' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => navigate('/elsewhere'));
    await act(async () => finish());
    expect(await screen.findByText('Announcement deleted')).toBeInTheDocument();
    expect(updatesApi.delete).toHaveBeenCalledTimes(1);
    expect(address()).toBe('/elsewhere');
  });

  it('has no Delete for a site admin who views the group as a member', async () => {
    account.isAdmin = true;
    sessionStorage.setItem('previewRole:7', 'member');
    const asMember = renderAt('50');
    await screen.findByRole('heading', { name: 'New muzzles' });
    expect(screen.queryByRole('button', { name: 'Delete announcement' })).not.toBeInTheDocument();
    asMember.unmount();
    sessionStorage.clear();
    renderAt('50');
    expect(await screen.findByRole('button', { name: 'Delete announcement' })).toBeInTheDocument();
  });

  it('says when it is gone', async () => {
    vi.mocked(updatesApi.getById).mockImplementationOnce(() => Promise.reject(new Error('404')));
    renderAt('50');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this announcement.");
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'New muzzles' })).toBeInTheDocument();
  });
});

describe('NewAnnouncementPage', () => {
  const title = () => screen.getByRole('textbox', { name: /^Title/ });
  const message = () => screen.getByRole('textbox', { name: /^Message/ });
  const post = () => screen.findByRole('button', { name: 'Post to Dogs' });

  it('emails unless that is turned off, and goes back to where they were', async () => {
    renderAt('new');
    await userEvent.type(title(), ' Open day ');
    await userEvent.type(message(), 'Come along on Sunday');
    expect(screen.getByRole('switch', { name: /Email/ })).toBeChecked();
    expect(screen.getByText("Shows in everyone's home feed. Emails can't be unsent.")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('switch', { name: /GroupMe/ }));
    await userEvent.click(await post());
    expect(create).toHaveBeenCalledWith(7, 'Open day', 'Come along on Sunday', true, true, undefined);
    expect(await screen.findByText('Announcement posted')).toBeInTheDocument();
    expect(address()).toBe('/before');
    expect(sessionStorage).toHaveLength(0);
  });

  it('posts without email or GroupMe', async () => {
    vi.mocked(groupsApi.getById).mockImplementation(() => answer({ id: 7, name: 'Dogs', groupme_enabled: false } as Group));
    renderAt('new', []);
    await userEvent.type(title(), 'Open day');
    await userEvent.type(message(), 'Come along on Sunday');
    await userEvent.click(screen.getByRole('switch', { name: /Email/ }));
    expect(screen.getByText("Shows in everyone's home feed.")).toBeInTheDocument();
    await userEvent.click(await post());
    expect(screen.queryByRole('switch', { name: /GroupMe/ })).not.toBeInTheDocument();
    expect(create).toHaveBeenCalledWith(7, 'Open day', 'Come along on Sunday', false, false, undefined);
    await waitFor(() => expect(address()).toBe('/groups/7?view=activity'));
  });

  it('says what is missing', async () => {
    renderAt('new');
    await userEvent.click(await post());
    expect(title()).toHaveFocus();
    expect(title()).toHaveAccessibleDescription('Add a title.');
    await userEvent.type(title(), 'Open day');
    await userEvent.type(message(), 'Sunday');
    await userEvent.click(await post());
    expect(message()).toHaveFocus();
    expect(message()).toHaveAccessibleDescription('Write a message of at least 10 characters.');
    expect(create).not.toHaveBeenCalled();
  });

  it('adds a photo with the upload that group admins may use', async () => {
    vi.mocked(animalsApi.uploadImage).mockImplementation(() => answer({ url: '/api/images/b' }));
    renderAt('new');
    const input = screen.getByLabelText('Photo');
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(11 * 1024 * 1024)], 'big.jpg', { type: 'image/jpeg' })] } });
    expect(await screen.findByText(/too big/)).toBeInTheDocument();
    expect(animalsApi.uploadImage).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { files: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })] } });
    expect(await screen.findByRole('img', { name: 'Your photo' })).toHaveAttribute('src', '/api/images/b');
    await userEvent.type(title(), 'Open day');
    await userEvent.type(message(), 'Come along on Sunday');
    await userEvent.click(await post());
    expect(create.mock.calls[0][5]).toBe('/api/images/b');
  });

  it('starts afresh for another group', async () => {
    renderAt('new');
    await userEvent.type(title(), 'For group 7');
    act(() => navigate('/groups/8/announcements/new'));
    expect(title()).toHaveValue('');
    await userEvent.type(title(), 'For group 8');
    act(() => navigate(-1));
    expect(title()).toHaveValue('For group 7');
  });

  it('keeps what was written after a failure and for later, by person', async () => {
    create.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    const first = renderAt('new');
    await userEvent.type(title(), 'Open day');
    await userEvent.type(message(), 'Come along on Sunday');
    await userEvent.click(await post());
    expect(await screen.findByText(/Couldn't post the announcement/)).toBeInTheDocument();
    expect(title()).toHaveValue('Open day');
    first.unmount();

    account.user = { id: 2, public_id: 'other' };
    const other = renderAt('new');
    expect(title()).toHaveValue('');
    other.unmount();

    account.user = { id: 1, public_id: 'me' };
    renderAt('new');
    expect(title()).toHaveValue('Open day');
    expect(screen.getByText('This is what you wrote earlier.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start over' }));
    expect(title()).toHaveValue('');
    expect(title()).toHaveFocus();
    expect(sessionStorage).toHaveLength(0);
  });
});
