import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { animalsApi, groupsApi } from '../../../../api/client';
import type { Animal } from '../../../../api/client';
import { ToastProvider } from '../../../../contexts/ToastContext';
import { download } from '../../download';
import { countAnimals, quarantineText } from './adminAnimals';
import AnimalsPage from './AnimalsPage';

const viewer = vi.hoisted(() => ({ isAdmin: true, isDesktop: true }));
vi.mock('../../../../hooks/useAuth', () => ({ useAuth: () => ({ isAdmin: viewer.isAdmin }) }));
vi.mock('../../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../useIsDesktop', () => ({ useIsDesktop: () => viewer.isDesktop }));
vi.mock('../../download', () => ({ download: vi.fn() }));
vi.mock('../../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/client')>();
  const mocked = <T extends object>(one: T) => Object.fromEntries(Object.keys(one).map((name) => [name, vi.fn()])) as T;
  return { ...actual, animalsApi: mocked(actual.animalsApi), groupsApi: mocked(actual.groupsApi) };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const refuse = (data: object) => Promise.reject(new AxiosError('no', undefined, undefined, undefined, { status: 400, data } as never)) as never;
const animal = (id: number, name: string, status: string, group_id = 1, rest: Partial<Animal> = {}) =>
  ({ id, name, status, group_id, species: 'Dog', breed: '', ...rest }) as Animal;
const ANIMALS = [
  animal(1, 'Tater', 'available'), animal(2, 'Juniper', 'available'), animal(3, 'Otis', 'available', 2),
  animal(4, 'Biscuit', 'bite_quarantine', 1, { quarantine_start_date: '2026-06-22T00:00:00Z', quarantine_end_date: '2026-07-15T00:00:00Z' }),
  animal(5, 'Pepper', 'foster'), animal(6, 'Old Dog', 'archived'),
];

const renderPage = (search = '') =>
  render(
    <MemoryRouter initialEntries={[`/admin/animals${search}`]}>
      <ToastProvider><AnimalsPage /></ToastProvider>
    </MemoryRouter>,
  );
const user = userEvent.setup();
const names = () => screen.getAllByRole('link').map((link) => link.textContent);
const select = async (name: string) => user.click(await screen.findByRole('checkbox', { name: `Select ${name}` }));

beforeEach(() => {
  vi.clearAllMocks();
  viewer.isAdmin = true;
  viewer.isDesktop = true;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.scrollTo = vi.fn();
  vi.mocked(animalsApi.getAllForAdmin).mockImplementation(() => answer(ANIMALS));
  vi.mocked(animalsApi.bulkUpdate).mockImplementation(() => answer({}));
  vi.mocked(animalsApi.exportCSV).mockImplementation(() => answer('a,b'));
  vi.mocked(animalsApi.exportCommentsCSV).mockImplementation(() => answer('a,b'));
  vi.mocked(groupsApi.getAll).mockImplementation(() => answer([{ id: 1, name: 'Dogs' }, { id: 2, name: 'Cats' }]));
  vi.mocked(groupsApi.getMembership).mockImplementation((id) => answer({ is_group_admin: id === 1 }));
});

describe('the list', () => {
  it('shows the active ones first, and others by filter', async () => {
    renderPage();
    expect(await screen.findByText('4 animals')).toBeInTheDocument();
    expect(names()).toEqual(['Biscuit', 'Juniper', 'Otis', 'Tater']);
    expect(screen.getByText('Until Wed Jul 15 · not cleared yet')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Filter · Active' }));
    await user.click(screen.getByRole('radio', { name: 'All, also archived' }));
    await user.click(screen.getByRole('radio', { name: 'Dogs' }));
    await user.click(screen.getByRole('button', { name: 'Show 5 animals' }));
    expect(names()).toEqual(['Biscuit', 'Juniper', 'Old Dog', 'Pepper', 'Tater']);
    expect(screen.getByText('5 animals in Dogs')).toBeInTheDocument();
  });

  it('follows its address, and shows everything again when nothing matches', async () => {
    renderPage('?status=archived&group=2');
    await user.click(await screen.findByRole('button', { name: 'Show all animals' }));
    expect(names()).toHaveLength(6);
  });

  it('can be tried again', async () => {
    vi.mocked(animalsApi.getAllForAdmin).mockImplementationOnce(() => refuse({}));
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('4 animals')).toBeInTheDocument();
  });
});

describe('changing many at once', () => {
  it('changes the status of those that are selected', async () => {
    renderPage();
    await select('Tater');
    await user.click(screen.getByText('Cats')); // the row, not only its checkbox
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change status' }));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('Otis and Tater')).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Change 2 animals' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Choose a status.');
    expect(dialog.queryByRole('radio', { name: 'Archived' })).not.toBeInTheDocument();

    await user.click(dialog.getByRole('radio', { name: 'Bite quarantine' }));
    expect(dialog.getByText(/quarantine starts today/)).toBeInTheDocument();
    await user.click(dialog.getByRole('button', { name: 'Change 2 animals' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(vi.mocked(animalsApi.bulkUpdate).mock.calls).toEqual([[[3, 1], undefined, 'bite_quarantine']]);
    expect(screen.queryByText('2 selected')).not.toBeInTheDocument();
    expect(animalsApi.getAllForAdmin).toHaveBeenCalledTimes(2);
    // The button that opened the sheet is gone.
    await waitFor(() => expect(screen.getByText('4 animals')).toHaveFocus());
  });

  it('moves and archives', async () => {
    renderPage();
    await select('Tater');
    await user.click(screen.getByRole('button', { name: 'Move to group' }));
    await user.click(screen.getByRole('radio', { name: 'Cats' }));
    await user.click(screen.getByRole('button', { name: 'Move 1 animal' }));
    expect(await screen.findByText('1 animal is now in Cats')).toBeInTheDocument();

    await select('Juniper');
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('1 animal is archived')).toBeInTheDocument();
    expect(vi.mocked(animalsApi.bulkUpdate).mock.calls).toEqual([[[1], 2, undefined], [[2], undefined, 'archived']]);
  });

  it('keeps the selection after a search, and says that some of it is out of sight', async () => {
    renderPage();
    await select('Tater');
    await user.type(screen.getByRole('searchbox'), 'juni');
    expect(screen.getByText('· 1 not in this list')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('keeps the selection when it was refused', async () => {
    vi.mocked(animalsApi.bulkUpdate).mockImplementation(() => refuse({ error: 'failed to update animals' }));
    renderPage();
    await select('Tater');
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Failed to update animals.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });
});

describe('files', () => {
  it('exports the group that the filter has', async () => {
    renderPage('?group=2');
    await user.click(await screen.findByRole('button', { name: 'Export notes' }));
    await waitFor(() => expect(download).toHaveBeenCalledWith('a,b', 'Cats-notes.csv'));
    expect(animalsApi.exportCommentsCSV).toHaveBeenCalledWith(2);
  });

  const importFile = async () => {
    await user.click(await screen.findByRole('button', { name: 'Import CSV' }));
    expect(screen.getByText(/1 for Dogs/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose a CSV file.');
    await user.upload(screen.getByLabelText('CSV file'), new File(['x'], 'animals.csv', { type: 'text/csv' }));
    await user.click(screen.getByRole('button', { name: 'Import' }));
  };

  it('imports, and says what was left out', async () => {
    vi.mocked(animalsApi.importCSV).mockImplementation(() => answer({ message: '', count: 3, warnings: ['Line 4: Name is required'] }));
    renderPage();
    await importFile();
    expect(await screen.findByText('3 animals added.')).toBeInTheDocument();
    expect(screen.getByText('Line 4: Name is required')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says what is wrong with a file', async () => {
    vi.mocked(animalsApi.importCSV).mockImplementation(() => refuse({ error: 'No valid animals to import', errors: ["Line 2: Invalid group_id 'x'"] }));
    renderPage();
    await importFile();
    expect(await screen.findByText('Nothing was imported.')).toBeInTheDocument();
    expect(screen.getByText("Line 2: Invalid group_id 'x'")).toBeInTheDocument();
  });

  it('are only for site admins', async () => {
    viewer.isAdmin = false;
    renderPage();
    await select('Tater');
    expect(screen.queryByRole('button', { name: /Export|Import/ })).not.toBeInTheDocument();
    // An admin of one group has nowhere to move it.
    expect(screen.queryByRole('button', { name: 'Move to group' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change status' })).toBeInTheDocument();
  });
});

it('has rows with a Select all on phones', async () => {
  viewer.isDesktop = false;
  renderPage();
  await user.click(await screen.findByRole('button', { name: 'Select all' }));
  expect(screen.getByText('4 selected')).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

describe('the numbers', () => {
  it('count the stay of every animal but the archived ones', () => {
    const arrived = (status: string, arrival_date?: string) => animal(9, 'X', status, 1, { arrival_date });
    expect(countAnimals(
      [arrived('available', '2026-12-20'), arrived('bite_quarantine', '2026-12-10'), arrived('foster', '2026-12-25'), arrived('archived', '2020-01-01'), arrived('available')],
      '2026-12-28',
    )).toEqual({ total: 5, available: 2, foster: 1, quarantine: 1, archived: 1, averageStay: 10 });
    expect(countAnimals([], '2026-12-28').averageStay).toBeUndefined();
  });

  it('tell when a quarantine ends and whether the animal is cleared', () => {
    expect(quarantineText({ ...ANIMALS[3], quarantine_approval_status: 'granted' }, '2026-07-01')).toBe('Until Wed Jul 15 · cleared to work');
    expect(quarantineText(ANIMALS[0], '2026-07-01')).toBeUndefined();
  });
});
