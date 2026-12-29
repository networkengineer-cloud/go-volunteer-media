import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { animalsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import AnimalsPage from './AnimalsPage';

const me = vi.hoisted(() => ({ show_length_of_stay: false }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: me }) }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return { ...actual, animalsApi: { ...actual.animalsApi, getAll: vi.fn(), getNumbers: vi.fn() } };
});

const getAll = vi.mocked(animalsApi.getAll);
const getNumbers = vi.mocked(animalsApi.getNumbers);
const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const animal = (id: number, name: string, status: string, more: Partial<Animal> = {}) => ({ id, name, status, ...more }) as Animal;
const shy = { id: 3, name: 'Shy', color: '#ff0000' } as NonNullable<Animal['tags']>[number];
const strong = { id: 4, name: 'Strong', color: '#00ff00' } as typeof shy;

const current = [
  animal(1, 'Rex', 'available', { breed: 'Shepherd mix', tags: [strong] }),
  animal(2, 'Bella', 'bite_quarantine', { tags: [shy], quarantine_start_date: '2026-12-19T00:00:00Z' }),
  animal(9, 'rex', 'under_vet_care'),
  animal(4, 'Milo', 'under_behavior_mod', { tags: [shy, strong], is_returned: true }),
  animal(5, 'Daisy', 'foster', { tags: [shy] }),
];
const archived = animal(6, 'Old Rex', 'archived');

const Address = () => {
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="address">{useLocation().search}</output>
      <button onClick={() => navigate('/groups/7?view=animals')}>Animals tab</button>
    </>
  );
};
const address = () => screen.getByTestId('address').textContent;
const renderPage = (search = '', canManage = false) =>
  render(
    <MemoryRouter initialEntries={[`/groups/7?view=animals${search}`]}>
      <AnimalsPage groupId={7} canManage={canManage} />
      <Address />
    </MemoryRouter>,
  );
const names = () => screen.queryAllByRole('listitem').map((row) => row.querySelector('strong')?.textContent);
const shows = (...expected: string[]) => waitFor(() => expect(names()).toEqual(expected));

beforeEach(() => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getNumbers.mockReset();
  getNumbers.mockImplementation(() => new Promise(() => {}));
  getAll.mockReset();
  getAll.mockImplementation((_, status) => answer(status === 'all' ? [...current, archived] : current));
});

describe('AnimalsPage', () => {
  it.each([true, false])('has the tools to edit many animals and the tags only for admins: %s', async (canManage) => {
    renderPage('', canManage);
    await screen.findAllByRole('listitem');
    const links = ['Edit several', 'Manage tags'].map((name) => screen.queryByRole('link', { name })?.getAttribute('href'));
    expect(links).toEqual(canManage ? ['/admin/animals', '/admin/animal-tags?group=7'] : [undefined, undefined]);
  });

  it.each([
    [true, 'available'], [false, 'available'], [true, 'foster'], [false, 'foster'],
  ])('shows the days at the shelter as chosen in My settings: %s, %s', async (chosen, status) => {
    me.show_length_of_stay = chosen;
    getAll.mockImplementation(() => answer([animal(1, 'Rex', status, { breed: 'Shepherd mix', arrival_date: '2026-01-02T00:00:00Z' })]));
    renderPage(`&status=${status}`);
    await shows('Rex');
    const row = screen.getByRole('listitem');
    expect(row).toHaveTextContent('Shepherd mix');
    expect(/\d+ days/.test(row.textContent!)).toBe(chosen);
  });

  it('lists the active animals by name, with what to know about each', async () => {
    renderPage();
    await shows('Bella', 'Milo', 'Rex', 'rex');
    expect(getAll.mock.calls[0].slice(0, 3)).toEqual([7, 'available,bite_quarantine,under_vet_care,under_behavior_mod,foster', '']);

    const rows = within(screen.getByRole('list')).getAllByRole('link').map((row) => row.textContent);
    expect(rows[0]).toMatch(/Bella.*Bite quarantine.*Until Tue Dec 29 · not cleared to work yet.*Shy/);
    expect(rows[1]).toMatch(/Milo.*Behavior mod.*Returned.*Shy.*Strong/);
    expect(rows[2]).toMatch(/Rex1 of 2Available.*Shepherd mix/);
    expect(rows[3]).toMatch(/rex2 of 2Vet care/);
    expect(screen.getByRole('link', { name: /Bella/ })).toHaveAttribute('href', '/groups/7/animals/2/view');
    expect(screen.queryByRole('link', { name: 'Add animal' })).not.toBeInTheDocument();
  });

  it('says what permission there is to work with an animal in quarantine', async () => {
    getAll.mockImplementation(() => answer([
      animal(1, 'A', 'bite_quarantine', { quarantine_approval_status: 'granted' }),
      animal(2, 'B', 'bite_quarantine', { quarantine_approval_status: 'requested' }),
    ]));
    renderPage('', true);
    expect(await screen.findByText(/cleared to work$/i)).toHaveTextContent(/^Cleared to work$|Until .* · cleared to work$/);
    expect(screen.getByText(/permission requested$/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add animal' })).toHaveAttribute('href', '/groups/7/animals/new');
  });

  it('counts and picks a status, kept in the address', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Quarantine 1' }));
    await shows('Bella');
    expect(address()).toBe('?view=animals&status=bite_quarantine');
    expect(screen.getByRole('button', { name: 'Active 4' })).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'Animals tab' }));
    await shows('Bella', 'Milo', 'Rex', 'rex');
  });

  it('finds a name while typing, and offers the archived ones', async () => {
    renderPage();
    await shows('Bella', 'Milo', 'Rex', 'rex');
    const field = screen.getByRole('searchbox', { name: 'Search by name' });
    await userEvent.type(field, 'REX');
    await shows('Rex', 'rex');
    expect(address()).toBe('?view=animals');
    await userEvent.type(field, '{Enter}');
    expect(address()).toBe('?view=animals&name=REX');

    await userEvent.clear(field);
    await userEvent.type(field, 'old');
    expect(await screen.findByText('No animals match.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Search all animals, also archived' }));
    await shows('Old Rex');
    expect(address()).toBe('?view=animals&status=all&name=old');

    await userEvent.click(screen.getByRole('button', { name: 'Animals tab' }));
    await shows('Bella', 'Milo', 'Rex', 'rex');
    expect(field).toHaveValue('');
  });

  it('filters by status and any of the tags in a sheet, with a count', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Filter' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Filter the animals' }));
    await userEvent.click(sheet.getByRole('checkbox', { name: 'Shy' }));
    expect(sheet.getByRole('button', { name: 'Show 2 animals' })).toBeInTheDocument();
    await userEvent.click(sheet.getByRole('radio', { name: 'Archived' }));
    expect(sheet.getByRole('button', { name: 'Show' })).toBeInTheDocument();
    await userEvent.click(sheet.getByRole('radio', { name: 'Foster' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Show 1 animal' }));

    await shows('Daisy');
    expect(address()).toBe('?view=animals&status=foster&tags=3');
    await userEvent.click(screen.getByRole('button', { name: 'Filter · 2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show 4 animals' }));
    await shows('Bella', 'Milo', 'Rex', 'rex');
  });

  it('says when it failed, and tries again', async () => {
    getAll.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    renderPage();
    expect(await screen.findByText(/Couldn't load the animals/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await shows('Bella', 'Milo', 'Rex', 'rex');
  });
});
