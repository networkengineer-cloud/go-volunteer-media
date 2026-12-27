import { beforeEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { adminDashboardApi, apiTokensApi } from '../../../api/client';
import type { AnimalAlert } from '../../../api/client';
import AdminHome from './AdminHome';

vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    adminDashboardApi: { ...actual.adminDashboardApi, getStats: vi.fn() },
    apiTokensApi: { ...actual.apiTokensApi, list: vi.fn() },
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const getStats = vi.mocked(adminDashboardApi.getStats);
const alert = (animal_id: number) =>
  ({ animal_id, animal_name: `Dog ${animal_id}`, group_id: 7, group_name: 'Dogs', image_url: '', alert_tags: ['behavior,medical'] }) as AnimalAlert;
const stats = (alerts: AnimalAlert[] | null) => ({
  total_users: 1240, total_groups: 1, total_animals: 33, animals_needing_attention: alerts, system_health: { comments_last_24h: 5 },
});
const renderPage = () => render(<MemoryRouter><AdminHome /></MemoryRouter>);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getStats.mockReset().mockImplementation(() => answer(stats([1, 2, 3, 4, 5].map(alert))));
  vi.mocked(apiTokensApi.list).mockReset().mockImplementation(() =>
    answer([{ expires_at: '2999-01-01T00:00:00Z' }, { expires_at: '2020-01-01T00:00:00Z' }]));
});

it('counts, shows what needs a look, and leads to every admin page', async () => {
  renderPage();
  await screen.findByText('1,240');
  expect(screen.getAllByRole('term').map((term) => `${term.textContent} ${term.nextSibling!.textContent}`))
    .toEqual(['People 1,240', 'Groups 1', 'Animals 33', 'Notes in 24 hours 5']);
  expect(await screen.findByText('1 of yours active')).toBeInTheDocument();
  const links = screen.getAllByRole('navigation').flatMap((nav) => within(nav).getAllByRole('link')).map((link) => link.getAttribute('href'));
  expect(links).toEqual([
    '/users', '/admin/groups', '/admin/animals', '/admin/animal-tags',
    '/admin/site-settings', '/admin/site-settings?tab=announcements', '/admin/api-tokens',
  ]);

  const dog = screen.getByRole('link', { name: /Dog 1/ });
  expect(dog).toHaveAttribute('href', '/groups/7/animals/1/view');
  expect(within(dog).getByText('Behavior')).toBeInTheDocument();
  expect(within(dog).getByText('Medical')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /Dog 5/ })).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Show all 5' }));
  expect(screen.getByRole('link', { name: /Dog 5/ })).toBeInTheDocument();
});

it('leaves out Needs a look when nothing does', async () => {
  getStats.mockImplementation(() => answer(stats(null)));
  renderPage();
  await screen.findByText('1,240');
  expect(screen.queryByText('Needs a look')).not.toBeInTheDocument();
});

it('keeps the pages when the numbers fail, which can be tried again', async () => {
  getStats.mockImplementationOnce(() => Promise.reject(new Error('no')));
  renderPage();
  const again = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.getByRole('link', { name: /Users/ })).toBeInTheDocument();
  await userEvent.click(again);
  await waitFor(() => expect(screen.getByText('1,240')).toBeInTheDocument());
});
