import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter } from 'react-router-dom';
import BulkEditAnimalsPage from './BulkEditAnimalsPage';
import { animalsApi, groupsApi } from '../api/client';
import type { Animal, Group } from '../api/client';
import type { AxiosResponse } from 'axios';
import { ToastProvider } from '../contexts/ToastContext';

vi.mock('../hooks/useNewLook', () => ({ useNewLook: () => false }));
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ isAdmin: true }) }));

// Mock the API client
vi.mock('../api/client', () => ({
  animalsApi: {
    getAllForAdmin: vi.fn(),
    bulkUpdate: vi.fn(),
    importCSV: vi.fn(),
    exportCSV: vi.fn(),
    exportCommentsCSV: vi.fn(),
  },
  groupsApi: {
    getAll: vi.fn(),
  },
}));

const quarantinedAnimal: Animal = {
  id: 1,
  group_id: 1,
  name: 'Rex',
  species: 'Dog',
  breed: 'Mixed',
  age: 3,
  description: '',
  image_url: '',
  status: 'bite_quarantine',
  quarantine_start_date: '2026-06-22T00:00:00Z',
  quarantine_end_date: '2026-07-15T12:00:00Z', // manually overridden by staff (noon UTC avoids timezone-shift to previous day)
  is_returned: false,
};

const mockGroup: Group = {
  id: 1,
  name: 'Test Group',
  description: '',
  image_url: '',
  hero_image_url: '',
  has_protocols: false,
  scheduling_enabled: false,
  groupme_enabled: false,
};

describe('BulkEditAnimalsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(animalsApi.getAllForAdmin).mockResolvedValue({
      data: [quarantinedAnimal],
    } as AxiosResponse<Animal[]>);

    vi.mocked(groupsApi.getAll).mockResolvedValue({
      data: [mockGroup, { ...mockGroup, id: 2, name: 'Other Group' }],
    } as AxiosResponse<Group[]>);
  });

  const renderPage = () => {
    return render(
      <BrowserRouter>
        <ToastProvider>
          <BulkEditAnimalsPage />
        </ToastProvider>
      </BrowserRouter>
    );
  };

  it('shows the stored quarantine end date, not a recomputed one, in card view', async () => {
    renderPage();

    // The computed default (10 days after the 2026-06-22 start, rolled forward past any
    // weekend) lands in early July — different from the stored override below, so this
    // assertion would fail if the code still computed the fallback instead of reading
    // the stored field.
    expect(await screen.findByText('Jul 15, 2026')).toBeInTheDocument();
    expect(screen.queryByText('Jul 6, 2026')).not.toBeInTheDocument();
  });

  it('shows the stored quarantine end date, not a recomputed one, in table view', async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findByText('Rex');

    await user.click(screen.getByRole('button', { name: 'Table view' }));

    await waitFor(() => {
      expect(screen.getByText('Jul 15, 2026')).toBeInTheDocument();
    });
    expect(screen.queryByText('Jul 6, 2026')).not.toBeInTheDocument();
  });

  it('changes the status and the group of one animal', async () => {
    vi.mocked(animalsApi.bulkUpdate).mockResolvedValue({ data: { message: 'ok', count: 1 } } as AxiosResponse);
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Table view' }));
    const row = within(screen.getByRole('row', { name: /Rex/ }));

    await user.selectOptions(row.getByDisplayValue('Bite Quarantine'), 'available');
    await waitFor(() => expect(animalsApi.bulkUpdate).toHaveBeenCalledWith([quarantinedAnimal.id], undefined, 'available'));
    expect(await screen.findByText('Status updated successfully')).toBeInTheDocument();

    await user.selectOptions(row.getByDisplayValue('Test Group'), '2');
    await waitFor(() => expect(animalsApi.bulkUpdate).toHaveBeenCalledWith([quarantinedAnimal.id], 2));
  });

  describe('many animals at once', () => {
    const openTable = async () => {
      vi.mocked(animalsApi.getAllForAdmin).mockResolvedValue({
        data: [1, 2, 3].map((id) => ({ ...quarantinedAnimal, id, name: `Rex ${id}`, status: 'available' })),
      } as AxiosResponse<Animal[]>);
      vi.mocked(animalsApi.bulkUpdate).mockResolvedValue({ data: { message: 'All changed', count: 2 } } as AxiosResponse);
      const user = userEvent.setup();
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Table view' }));
      const select = (name: string) => user.click(within(screen.getByRole('row', { name: new RegExp(name) })).getByRole('checkbox'));
      return { user, select };
    };

    it('changes the status of the selected ones only', async () => {
      const { user, select } = await openTable();
      await select('Rex 1');
      await select('Rex 3');
      expect(screen.getByText('2 animals selected')).toBeInTheDocument();
      await user.selectOptions(screen.getByDisplayValue('Select Action'), 'Change Status');

      await user.click(screen.getByRole('button', { name: 'Apply Changes' }));
      expect(await screen.findByText('Please select a status')).toBeInTheDocument();
      expect(animalsApi.bulkUpdate).not.toHaveBeenCalled();

      await user.selectOptions(screen.getByDisplayValue('Select Status'), 'Foster');
      await user.click(screen.getByRole('button', { name: 'Apply Changes' }));
      expect(await screen.findByText('All changed')).toBeInTheDocument();
      expect(animalsApi.bulkUpdate).toHaveBeenCalledExactlyOnceWith([1, 3], undefined, 'foster');
      expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
    });

    it('moves all of them to another group', async () => {
      const { user, select } = await openTable();
      await select('Name'); // the header
      expect(screen.getByText('3 animals selected')).toBeInTheDocument();
      await user.selectOptions(screen.getByDisplayValue('Select Action'), 'Move to Group');
      await user.selectOptions(screen.getByDisplayValue('Select Group'), 'Other Group');
      await user.click(screen.getByRole('button', { name: 'Apply Changes' }));
      await waitFor(() => expect(animalsApi.bulkUpdate).toHaveBeenCalledExactlyOnceWith([1, 2, 3], 2, undefined));
    });
  });

  it('asks the server for the status, the group and the name of the filters', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.selectOptions(await screen.findByLabelText('Status'), 'foster');
    await waitFor(() => expect(animalsApi.getAllForAdmin).toHaveBeenLastCalledWith('foster', undefined, undefined));
    await user.selectOptions(await screen.findByLabelText('Group'), 'Other Group');
    await waitFor(() => expect(animalsApi.getAllForAdmin).toHaveBeenLastCalledWith('foster', 2, undefined));
    await user.type(await screen.findByLabelText('Search Name'), 'mi');
    await waitFor(() => expect(animalsApi.getAllForAdmin).toHaveBeenLastCalledWith('foster', 2, 'mi'));
    await user.click(await screen.findByRole('button', { name: 'Clear All' }));
    await waitFor(() => expect(animalsApi.getAllForAdmin).toHaveBeenLastCalledWith(undefined, undefined, undefined));
  });

  it('imports a CSV file and says what was wrong with it', async () => {
    const user = userEvent.setup();
    renderPage();
    const file = new File(['group_id,name'], 'animals.csv', { type: 'text/csv' });
    await user.click(await screen.findByRole('button', { name: 'Import CSV' }));
    const dialog = async () => within(await screen.findByRole('dialog'));
    expect((await dialog()).getByRole('button', { name: 'Import' })).toBeDisabled();
    await user.upload((await dialog()).getByLabelText('Choose CSV file'), file);

    vi.mocked(animalsApi.importCSV).mockRejectedValueOnce({ response: { data: { error: 'CSV needs a name column' } } });
    await user.click((await dialog()).getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('CSV needs a name column')).toBeInTheDocument();

    vi.mocked(animalsApi.importCSV).mockResolvedValueOnce({
      data: { message: '2 animals added', count: 2, warnings: ['Line 4: invalid group_id'] },
    } as AxiosResponse);
    await user.click((await dialog()).getByRole('button', { name: 'Import' }));
    expect(await screen.findByText('Line 4: invalid group_id')).toBeInTheDocument();
    expect((await dialog()).getByText('2 animals added')).toBeInTheDocument();
    expect(animalsApi.importCSV).toHaveBeenLastCalledWith(file);
  });

  it('says so when an export fails', async () => {
    vi.mocked(animalsApi.exportCSV).mockRejectedValue(new Error('offline'));
    vi.mocked(animalsApi.exportCommentsCSV).mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Export Animals' }));
    expect(await screen.findByText('Failed to export CSV. Please try again.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Export Comments' }));
    expect(await screen.findByText('Failed to export comments. Please try again.')).toBeInTheDocument();
  });
});
