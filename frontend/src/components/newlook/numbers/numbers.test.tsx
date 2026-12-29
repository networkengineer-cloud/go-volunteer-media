import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { animalsApi, groupsApi } from '../../../api/client';
import type { AnimalNumbers } from '../../../api/client';
import NumbersPage from './NumbersPage';
import NumbersRow from './NumbersRow';

vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    animalsApi: { ...actual.animalsApi, getNumbers: vi.fn() },
    groupsApi: { ...actual.groupsApi, getById: vi.fn() },
  };
});

const getNumbers = vi.mocked(animalsApi.getNumbers);
const getGroup = vi.mocked(groupsApi.getById);
const answer = <T,>(data: T) => Promise.resolve({ data }) as never;

const numbers: AnimalNumbers = {
  as_of: '2026-12-27',
  animals: {
    total: 6,
    by_status: [
      { status: 'available', count: 3 }, { status: 'under_behavior_mod', count: 1 }, { status: 'under_vet_care', count: 1 },
      { status: 'bite_quarantine', count: 1 }, { status: 'foster', count: 0 },
    ],
    in_quarantine: [{ id: 2, name: 'Biscuit', quarantine_end_date: '2026-12-29', quarantine_approval_status: '' }],
    arrived_this_month: 3,
  },
  sessions: {
    this_month: 64,
    by_week: [{ start: '2026-11-29', count: 17 }, { start: '2026-12-06', count: 47 }],
    by_rating: [{ rating: 5, count: 14 }, { rating: 4, count: 25 }, { rating: 3, count: 12 }, { rating: 2, count: 6 }, { rating: 1, count: 4 }],
    rough_week: [
      { id: 3, name: 'Pepper', status: 'under_behavior_mod', fair_or_poor: 3, rated: 4 },
      { id: 6, name: 'Mochi', status: 'available', fair_or_poor: 2, rated: 5 },
    ],
    last_logged: [
      { id: 5, name: 'Olive', date: null, none_lately: true },
      { id: 2, name: 'Biscuit', date: '2025-12-18', none_lately: true },
      { id: 3, name: 'Pepper', date: '2026-12-26', none_lately: false },
      { id: 1, name: 'Juniper', date: '2026-12-27', none_lately: false },
    ],
  },
};
const withStay: AnimalNumbers = {
  ...numbers,
  length_of_stay: { average_days: 46, longest: [{ id: 4, name: 'Tater', days: 140 }, { id: 1, name: 'Juniper', days: 1 }] },
};
const empty: AnimalNumbers = {
  as_of: '2026-12-27',
  animals: { total: 0, by_status: numbers.animals.by_status.map(({ status }) => ({ status, count: 0 })), in_quarantine: [], arrived_this_month: 0 },
  sessions: {
    this_month: 0, by_week: [{ start: '2026-11-29', count: 0 }], rough_week: [], last_logged: [],
    by_rating: numbers.sessions.by_rating.map(({ rating }) => ({ rating, count: 0 })),
  },
  length_of_stay: { average_days: null, longest: [] },
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/groups/7/animals/numbers']}>
      <Routes>
        <Route path="/groups/:groupId/animals/numbers" element={<NumbersPage />} />
        <Route path="/groups/:groupId" element={<p>The animals</p>} />
      </Routes>
    </MemoryRouter>,
  );
const sections = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);
const rows = (list: string) => within(screen.getByRole('list', { name: list })).getAllByRole('listitem').map((row) => row.textContent);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getNumbers.mockReset();
  getNumbers.mockImplementation(() => answer(numbers));
  getGroup.mockReset();
  getGroup.mockImplementation(() => answer({ id: 7, name: 'Dog Mod Squad' }));
});

describe('NumbersPage', () => {
  it('writes every number out', async () => {
    renderPage();
    expect(await screen.findByText(/^Dog Mod Squad · as of Sun Dec 27/)).toBeInTheDocument();
    expect(getNumbers.mock.calls[0][0]).toBe(7);
    expect(screen.getByText(/animals in the group/)).toHaveTextContent('6 animals in the group');
    expect(rows('Animals by status')).toEqual(['Available 3', 'Behavior mod 1', 'Vet care 1', 'Bite quarantine 1', 'Foster 0']);
    expect(screen.getByText('Biscuit · bite quarantine until Tue Dec 29').parentElement).toHaveTextContent(/Not cleared to work yet$/);
    expect(screen.getByText('3 arrived in December.')).toBeInTheDocument();

    expect(screen.getByText(/logged in December/)).toHaveTextContent('64 sessions logged in December');
    expect(rows('Sessions by week')).toEqual(['17 Nov 29', '47 Dec 6']);
    expect(rows('Sessions by rating')).toEqual(['Great 23% 14', 'Good 41% 25', 'Okay 20% 12', 'Fair 10% 6', 'Poor 7% 4']);
    expect(screen.getByText('3 sessions without a rating are left out here.')).toBeInTheDocument();
    expect(rows('Rough week')).toEqual(['Pepper Behavior mod 3 of 4 Fair or Poor', 'Mochi 2 of 5 Fair or Poor']);
    expect(rows('Last session logged')).toEqual([
      'Olive No session logged None yet', 'Biscuit No session logged Dec 18, 2025', 'Pepper Dec 26', 'Juniper Today',
    ]);
  });

  it('has no length of stay with that setting off, and says where to turn it on', async () => {
    renderPage();
    await screen.findByText(/animals in the group/);
    expect(sections()).toEqual(['Right now', 'Sessions']);
    expect(document.body).not.toHaveTextContent(/\d days? on average|Longest stays/);
    expect(screen.getByRole('link', { name: 'Show days at the shelter' })).toHaveAttribute('href', '/settings');
  });

  it('starts with the length of stay with that setting on', async () => {
    getNumbers.mockImplementation(() => answer(withStay));
    renderPage();
    await screen.findByText(/animals in the group/);
    expect(sections()).toEqual(['Length of stay', 'Right now', 'Sessions']);
    expect(screen.getByText('on average')).toHaveTextContent('46 days on average');
    expect(rows('Longest stays')).toEqual(['Tater 140 days', 'Juniper 1 day']);
    expect(screen.queryByRole('link', { name: 'Show days at the shelter' })).not.toBeInTheDocument();
  });

  it('shows a group without animals', async () => {
    getNumbers.mockImplementation(() => answer(empty));
    renderPage();
    expect(await screen.findByText(/animals in the group/)).toHaveTextContent('0 animals in the group');
    expect(screen.getByText('No arrival dates yet.')).toBeInTheDocument();
    expect(screen.getByText('None arrived in December.')).toBeInTheDocument();
    expect(rows('Sessions by rating')).toEqual(['Great 0', 'Good 0', 'Okay 0', 'Fair 0', 'Poor 0']);
    expect(screen.getByText('None in the last 7 days.')).toBeInTheDocument();
    expect(screen.queryByText('Last session logged')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/NaN|undefined|null|without a rating/);
  });

  it('does without the name of the group', async () => {
    getGroup.mockImplementation(() => Promise.reject(new Error('offline')));
    renderPage();
    expect(await screen.findByText(/^as of Sun Dec 27/)).toBeInTheDocument();
  });

  it('says when it failed, tries again, and goes back to the animals', async () => {
    getNumbers.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the numbers.");
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/animals in the group/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Animals' }));
    expect(screen.getByText('The animals')).toBeInTheDocument();
  });
});

describe('NumbersRow', () => {
  const renderRow = () => render(<MemoryRouter><NumbersRow groupId={7} /></MemoryRouter>);

  it.each([
    ['off', numbers, 'Numbers2 had a rough week · 2 with no session logged in 2 weeks'],
    ['on', withStay, 'NumbersAverage stay 46 days · 2 had a rough week · 2 with no session logged in 2 weeks'],
    ['on, in an empty group', empty, 'NumbersAnimals by status, and their sessions'],
  ])('sums them up, with days at the shelter %s', async (_, data, text) => {
    getNumbers.mockImplementation(() => answer(data));
    renderRow();
    await vi.waitFor(() => expect(screen.getByRole('link')).toHaveTextContent(text));
    expect(screen.getByRole('link')).toHaveAttribute('href', '/groups/7/animals/numbers');
  });

  it('counts only animals without a session in the last 14 days, not ones that came back since', async () => {
    const last_logged = [
      { id: 1, name: 'Never', date: null, none_lately: true },
      { id: 2, name: 'Long ago', date: '2026-12-13', none_lately: true },
      { id: 3, name: 'Edge', date: '2026-12-14', none_lately: false },
      { id: 4, name: 'Came back', date: '2026-12-25', none_lately: true },
    ];
    getNumbers.mockImplementation(() => answer({ ...numbers, sessions: { ...numbers.sessions, rough_week: [], last_logged } }));
    renderRow();
    await vi.waitFor(() => expect(screen.getByRole('link')).toHaveTextContent('Numbers2 with no session logged in 2 weeks'));
  });

  it('still leads there when they fail to load', async () => {
    getNumbers.mockImplementation(() => Promise.reject(new Error('offline')));
    renderRow();
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());
    expect(screen.getByRole('link', { name: 'Numbers' })).toBeInTheDocument();
  });
});
