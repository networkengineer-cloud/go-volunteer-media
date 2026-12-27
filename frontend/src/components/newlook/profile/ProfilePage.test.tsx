import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { userProfileApi } from '../../../api/client';
import type { AnimalInteraction, Group, User, UserProfile } from '../../../api/client';
import ProfilePage from './ProfilePage';

const desktop = vi.hoisted(() => ({ is: false }));
const viewer = vi.hoisted(() => ({ user: null as unknown }));
vi.mock('../useIsDesktop', () => ({ useIsDesktop: () => desktop.is }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => viewer }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return { ...actual, userProfileApi: { ...actual.userProfileApi, getWithAllAnimals: vi.fn() } };
});

const getProfile = vi.mocked(userProfileApi.getWithAllAnimals);
const answers = (profile: Partial<UserProfile>) => getProfile.mockImplementation(() => Promise.resolve({ data: profile }) as never);

const group = (id: number, name: string, description = '') => ({ id, name, description, image_url: '' }) as Group;
const dogs = group(7, 'Dogs', 'Walks and training');
const cats = group(8, 'Cats', 'The cat rooms');
const animal = (animal_id: number, animal_name = `Dog ${animal_id}`): AnimalInteraction =>
  ({ animal_id, animal_name, group_id: 7, group_name: 'Dogs', image_url: '', comment_count: 1, last_comment_at: '' });

// What a fellow member gets.
const basics: UserProfile = {
  id: 4, public_id: 'x', username: 'leew', first_name: 'Lee', last_name: 'West', created_at: '2025-04-01T03:00:00Z', groups: [dogs],
};
// What Lee and site admins get.
const whole: UserProfile = {
  ...basics,
  email: 'lee@example.org',
  is_admin: false,
  groups: [cats, dogs, group(9, 'Birds')],
  statistics: {
    total_comments: 1280, total_announcements: 3, animals_interacted: 9, last_active_date: '2024-12-27T03:00:00Z',
    most_active_group: { group_id: 7, group_name: 'Dogs', comment_count: 1210 },
  },
  skill_tags: [
    { group_id: 7, group_name: 'Dogs', id: 2, name: 'Dog walker', color: '#00ff00' },
    { group_id: 7, group_name: 'Dogs', id: 1, name: 'Beginner', color: '#ff0000' },
  ],
  animals_interacted_with: [animal(11, 'Juniper'), ...[12, 13, 14, 15, 16, 17, 18, 19].map((id) => animal(id))],
  recent_comments: [{
    id: 90, animal_id: 11, animal_name: 'Juniper', group_id: 7, group_name: 'Dogs', content: 'Goal: Walk', image_url: '',
    metadata: { session_goal: 'Loose leash' }, created_at: '2025-12-20T15:00:00Z',
  }],
  recent_announcements: [],
};

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const renderPage = (address = '/users/4/profile') =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <ProfilePage userId="4" />
      <Address />
    </MemoryRouter>,
  );
const tile = (label: string) => screen.queryByText(label, { selector: 'dt' })?.nextSibling?.textContent;
const section = (heading: string | RegExp) => within(screen.getByRole('heading', { level: 2, name: heading }).closest('section')!);

beforeEach(() => {
  desktop.is = false;
  viewer.user = { id: 1, is_admin: true, groups: [] } as Partial<User>;
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getProfile.mockReset();
  answers(whole);
});

describe('ProfilePage', () => {
  it('shows who it is, and dates on the shelter\'s calendar', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Lee W.');
    expect(screen.getByText('@leew')).toBeInTheDocument();
    expect(screen.getByText('Member since Mar 2025')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'lee@example.org' })).toHaveAttribute('href', 'mailto:lee@example.org');
    expect(tile('Notes')).toBe('1,280');
    expect(tile('Animals')).toBe('9');
    expect(tile('Last active')).toBe('Dec 26, 2024');
    expect(tile('Announcements')).toBeUndefined();
    expect(getProfile).toHaveBeenCalledWith('4', expect.any(AbortSignal));
  });

  it('says that there is no phone number only to who would see it', async () => {
    renderPage();
    await waitFor(() => expect(tile('Phone')).toBe('None'));
  });

  it('shows a fellow member the basics, and says so', async () => {
    answers(basics);
    renderPage();
    expect(await screen.findByText(/Only Lee and site admins see the notes/)).toBeInTheDocument();
    expect(tile('Email')).toBe('Not shared');
    expect(tile('Phone')).toBe('Not shared');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Groups']);
  });

  it('shows a group admin the tags and contact details too', async () => {
    const { email, skill_tags } = whole;
    answers({ ...basics, email, skill_tags, phone_number: '' });
    renderPage();
    expect(await screen.findByText(/You see part of this profile/)).toBeInTheDocument();
    expect(tile('Phone')).toBe('None');
    expect(section('Member tags').getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Beginner', 'Dog walker']);
  });

  it('links to the groups that the viewer can open', async () => {
    viewer.user = { id: 5, is_admin: false, groups: [dogs] };
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    const groups = section('Groups');
    expect(groups.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/groups/7']);
    expect(groups.getAllByRole('listitem').map((li) => li.querySelector('strong')!.textContent)).toEqual(['Dogs', 'Birds', 'Cats']);
    expect(groups.getByText('Most notes here: 1,210')).toBeInTheDocument();
    expect(groups.getByText('The cat rooms')).toBeInTheDocument();
  });

  it('links on one\'s own profile go by the groups one is in now', async () => {
    viewer.user = { id: 4, is_admin: false, groups: [dogs] };
    answers({ ...whole, groups: [cats] });
    renderPage();
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Lee W. (you)');
    expect(section('Groups').getByRole('link')).toHaveAttribute('href', '/groups/8');
    const animals = section("Animals you've worked with");
    expect(animals.getByText('Juniper')).toBeInTheDocument();
    expect(animals.queryByRole('link')).not.toBeInTheDocument();
    const notes = section('Recent notes');
    expect(notes.getByRole('heading', { name: 'Juniper' })).toBeInTheDocument();
    expect(notes.queryByRole('link')).not.toBeInTheDocument();
  });

  it('names the group of tags only when there are several', async () => {
    renderPage();
    await screen.findByText('Beginner');
    expect(section('Member tags').queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
  });

  it('names the groups of tags from several', async () => {
    answers({ ...whole, skill_tags: [...whole.skill_tags!, { group_id: 8, group_name: 'Cats', id: 3, name: 'Beginner', color: '#0000ff' }] });
    renderPage();
    await screen.findByText('Dog walker');
    expect(section('Member tags').getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Cats', 'Dogs']);
  });

  it('shows a row of animals, and all of them on request, which stays in the address', async () => {
    const user = userEvent.setup();
    renderPage();
    const all = await screen.findByRole('button', { name: 'See all 9' });
    const animals = section('Animals Lee has worked with');
    expect(animals.getAllByRole('link')).toHaveLength(4);
    expect(animals.getByRole('link', { name: 'Juniper' })).toHaveAttribute('href', '/groups/7/animals/11/view');
    await user.click(all);
    expect(animals.getAllByRole('link')).toHaveLength(9);
    expect(screen.getByTestId('address')).toHaveTextContent('?animals=all');
    await user.click(screen.getByRole('button', { name: 'Show fewer' }));
    expect(animals.getAllByRole('link')).toHaveLength(4);
    expect(screen.getByTestId('address')).toBeEmptyDOMElement();
    expect(getProfile).toHaveBeenCalledTimes(1);
  });

  it('shows more animals in a row on desktop', async () => {
    desktop.is = true;
    renderPage();
    await screen.findByRole('button', { name: 'See all 9' });
    expect(section('Animals Lee has worked with').getAllByRole('link')).toHaveLength(7);
  });

  it('shows recent notes as elsewhere, each with a link to it', async () => {
    renderPage();
    expect(await screen.findByText('Loose leash')).toBeInTheDocument();
    const notes = section('Recent notes');
    expect(notes.getByRole('link', { name: 'Juniper' })).toHaveAttribute('href', '/groups/7/animals/11/view?comment=90');
    expect(notes.getByText(/^Lee W\. · /)).toBeInTheDocument();
  });

  it('shows an admin\'s announcements, and no last day without notes', async () => {
    answers({
      ...basics, email: 'a@example.org', is_admin: true, skill_tags: [], animals_interacted_with: [], recent_comments: [],
      statistics: { total_comments: 0, total_announcements: 1, animals_interacted: 0 },
      recent_announcements: [{ id: 5, group_id: 0, group_name: 'Site-wide', title: 'Photo day', content: 'Bring treats', created_at: '2025-12-20T15:00:00Z' }],
    });
    renderPage();
    expect(await screen.findByText('Site admin')).toBeInTheDocument();
    expect(tile('Announcements')).toBe('1');
    expect(tile('Last active')).toBeUndefined();
    expect(section('Recent announcements').getByRole('heading', { name: 'Photo day' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /worked with/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Recent notes' })).not.toBeInTheDocument();
  });

  it('says why it could not be opened, and tries again', async () => {
    const user = userEvent.setup();
    getProfile.mockRejectedValueOnce({ isAxiosError: true, response: { data: { error: 'You can only view members of your groups' } } });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't open this profile. You can only view members of your groups");
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Lee W.');
  });
});
