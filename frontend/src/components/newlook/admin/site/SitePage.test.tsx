import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import api, { announcementsApi, groupsApi, settingsApi, usersApi } from '../../../../api/client';
import { ToastProvider } from '../../../../contexts/ToastContext';
import SitePage from './SitePage';
import { timeZoneChoices, timeZoneLabel } from './timeZones';

const refetch = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('../../../../hooks/useSiteSettings', () => ({ useSiteSettings: () => ({ refetch }) }));
vi.mock('../../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../photos/picture', () => ({ makePicture: () => Promise.resolve({ blob: new Blob(['x']) }) }));
vi.mock('../../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/client')>();
  const mocked = <T extends object>(one: T) => Object.fromEntries(Object.keys(one).map((name) => [name, vi.fn()])) as T;
  return {
    ...actual, default: { get: vi.fn() }, announcementsApi: mocked(actual.announcementsApi), groupsApi: mocked(actual.groupsApi),
    settingsApi: mocked(actual.settingsApi), usersApi: mocked(actual.usersApi),
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const refuse = (error?: string) =>
  Promise.reject(new AxiosError('no', undefined, undefined, undefined, error ? ({ status: 400, data: { error } } as never) : undefined)) as never;

const renderPage = (search = '') =>
  render(
    <MemoryRouter initialEntries={[`/admin/site-settings${search}`]}>
      <ToastProvider><SitePage /></ToastProvider>
    </MemoryRouter>,
  );
const user = userEvent.setup();

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(api.get).mockImplementation(() => answer({ is_development: false }));
  vi.mocked(settingsApi.getAll).mockImplementation(() => answer({
    site_name: 'Volunteer Hub', site_short_name: 'VH', site_description: 'For volunteers', shelter_timezone: 'America/Chicago', hero_image_url: '/old.jpg',
  }));
  vi.mocked(settingsApi.update).mockImplementation(() => answer({}));
  vi.mocked(settingsApi.uploadHeroImage).mockImplementation(() => answer({ url: '/new.jpg' }));
  vi.mocked(groupsApi.getAll).mockImplementation(() => answer([
    { id: 1, name: 'Dogs', groupme_enabled: true, groupme_bot_id: 'x' }, { id: 2, name: 'Cats', groupme_enabled: true, groupme_bot_id: '' },
  ]));
  vi.mocked(usersApi.getPage).mockImplementation(() => answer({
    total: 2, data: [{ id: 1, email_notifications_enabled: true }, { id: 2, email_notifications_enabled: false }],
  }));
  vi.mocked(announcementsApi.getAll).mockImplementation(() => answer([
    { id: 5, title: 'Parking lot repaving', content: 'Use the back lot.', send_email: true, send_groupme: true, created_at: '2025-12-14T18:00:00Z', user: { first_name: 'Lee', last_name: 'W.', username: 'lee' } },
    { id: 6, title: 'Muddy yard', content: 'Bring boots.', send_email: true, send_groupme: false, created_at: '2025-11-30T18:00:00Z', group_id: 1 },
  ]));
  vi.mocked(announcementsApi.create).mockImplementation((_title, _content, send_email) => answer({ send_email }));
  vi.mocked(announcementsApi.delete).mockImplementation(() => answer({}));
});

describe('the site settings', () => {
  it('saves only what changed, and shows it in the rest of the app', async () => {
    renderPage();
    const name = await screen.findByLabelText('Site name');
    expect(name).toHaveValue('Volunteer Hub');
    await user.clear(name);
    await user.type(name, ' Shelter Hub ');
    await user.selectOptions(screen.getByLabelText('Shelter time zone'), 'Mountain time (Denver)');
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('The settings are saved')).toBeInTheDocument();
    expect(vi.mocked(settingsApi.update).mock.calls).toEqual([['site_name', 'Shelter Hub'], ['shelter_timezone', 'America/Denver']]);
    expect(refetch).toHaveBeenCalled();
    expect(name).toHaveValue('Shelter Hub');
    expect(screen.queryByText('Not saved yet')).not.toBeInTheDocument();
  });

  it('uploads a picture, which counts once it is saved', async () => {
    renderPage();
    await screen.findByLabelText('Site name');
    await user.upload(screen.getByLabelText('Home page picture'), new File(['x'], 'dogs.webp', { type: 'image/webp' }));
    await waitFor(() => expect(screen.getByRole('img', { name: 'The home page picture' })).toHaveAttribute('src', '/new.jpg'));
    expect(settingsApi.update).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(settingsApi.update).toHaveBeenCalledWith('hero_image_url', '/new.jpg'));
  });

  it('needs a name and a short name', async () => {
    renderPage();
    await user.clear(await screen.findByLabelText('Short name'));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Give the site a short name.');
    expect(screen.getByLabelText('Short name')).toHaveFocus();
    expect(settingsApi.update).not.toHaveBeenCalled();
  });

  it('says what was not saved, and sends only that again', async () => {
    vi.mocked(settingsApi.update).mockImplementation((key) => (key === 'site_short_name' ? refuse('site_short_name is too long') : answer({})));
    renderPage();
    await user.type(await screen.findByLabelText('Site name'), '!');
    await user.type(screen.getByLabelText('Short name'), '!');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText("The short name isn't saved.")).toBeInTheDocument();
    vi.mocked(settingsApi.update).mockClear();
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(vi.mocked(settingsApi.update).mock.calls).toEqual([['site_short_name', 'VH!']]));
  });

  it('shows no form, which could wipe them, when they cannot be loaded', async () => {
    vi.mocked(settingsApi.getAll).mockImplementationOnce(() => refuse());
    renderPage();
    await screen.findByText(/Couldn't load the settings/);
    expect(screen.queryByRole('button', { name: 'Save settings' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Site name')).toBeInTheDocument();
  });

  it('has the developer tab only in development', async () => {
    const { unmount } = renderPage();
    await screen.findByLabelText('Site name');
    expect(screen.queryByRole('link', { name: 'Developer' })).not.toBeInTheDocument();
    unmount();
    vi.mocked(api.get).mockImplementation(() => answer({ is_development: true }));
    renderPage();
    expect(await screen.findByRole('link', { name: 'Developer' })).toBeInTheDocument();
  });
});

describe('site announcements', () => {
  const write = async () => {
    await user.type(await screen.findByLabelText('Title'), 'Shelter closed Jan 1');
    // Not typed, which is slow.
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'There are no shifts that day.' } });
  };

  it('says who gets it, and sends it', async () => {
    renderPage('?tab=announcements');
    expect(await screen.findByText('To the 1 person with email turned on')).toBeInTheDocument();
    // Cats has no bot.
    expect(screen.getByText('Posts in 1 group: Dogs')).toBeInTheDocument();
    await write();
    await user.click(screen.getByRole('button', { name: 'Send to every group' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose email, GroupMe or both.');
    expect(announcementsApi.create).not.toHaveBeenCalled();

    await user.click(screen.getByRole('switch', { name: /^Email/ }));
    expect(screen.getByText("Emails can't be unsent. It goes to every group.")).toBeInTheDocument();
    // Enter in the title asks too.
    await user.type(screen.getByLabelText('Title'), '{Enter}');
    expect(screen.getByRole('dialog')).toHaveTextContent('By email to the 1 person with email turned on.');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('GroupMe');
    expect(announcementsApi.create).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    expect(await screen.findByText('The announcement is on its way')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveValue(''));
    expect(vi.mocked(announcementsApi.create).mock.calls).toEqual([['Shelter closed Jan 1', 'There are no shifts that day.', true, false]]);
    expect(announcementsApi.getAll).toHaveBeenCalledTimes(2);
  });

  it('keeps what was written when it is not sent, and on the other tab', async () => {
    vi.mocked(announcementsApi.create).mockImplementation(() => refuse());
    renderPage('?tab=announcements');
    await write();
    await user.click(screen.getByRole('switch', { name: /^Email/ }));
    await user.click(screen.getByRole('button', { name: 'Send to every group' }));
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    expect(await screen.findByText('This may not be saved.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('link', { name: 'Settings' }));
    await user.click(screen.getByRole('link', { name: 'Announcements' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Shelter closed Jan 1');
  });

  it("doesn't say that it was emailed where email isn't set up", async () => {
    vi.mocked(announcementsApi.create).mockImplementation(() => answer({ send_email: false }));
    renderPage('?tab=announcements');
    await write();
    await user.click(screen.getByRole('switch', { name: /^Email/ }));
    await user.click(screen.getByRole('switch', { name: /^GroupMe/ }));
    await user.click(screen.getByRole('button', { name: 'Send to every group' }));
    await user.click(screen.getByRole('button', { name: 'Send now' }));
    expect(await screen.findByText(/^The GroupMe posts are on their way. Email isn't set up/)).toBeInTheDocument();
  });

  it('lists what was sent, to read or to delete', async () => {
    renderPage('?tab=announcements');
    const sent = within(await screen.findByRole('region', { name: 'Sent' }));
    expect(await sent.findByText(/Dec 14.* · email and GroupMe$/)).toBeInTheDocument();
    expect(sent.getByText(/Nov 30.* · email · only Dogs$/)).toBeInTheDocument();
    await user.click(sent.getByRole('button', { name: 'Parking lot repaving' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Use the back lot.');
    await user.click(screen.getByRole('button', { name: 'Close' }));

    await user.click(sent.getByRole('button', { name: 'Delete Muddy yard' }));
    expect(announcementsApi.delete).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete announcement' }));
    await waitFor(() => expect(announcementsApi.delete).toHaveBeenCalledWith(6));
  });
});

describe('time zones', () => {
  it('are called what people call them', () => {
    expect(timeZoneLabel('America/Chicago')).toBe('Central time (Chicago)');
    expect(timeZoneLabel('America/New_York')).toBe('Eastern time (New York)');
    expect(timeZoneLabel('Nowhere/Land')).toBe('Nowhere/Land');
  });

  it('include the one that is saved, once', () => {
    const zones = (saved: string) => timeZoneChoices(saved).flatMap((choice) => choice.zones.map(([zone]) => zone));
    for (const saved of ['America/Chicago', 'Asia/Tokyo', 'Nowhere/Land']) {
      expect(zones(saved).filter((zone) => zone === saved)).toHaveLength(1);
    }
  });
});
