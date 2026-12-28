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

// Mock the API client
vi.mock('../api/client', () => ({
  animalsApi: {
    getAllForAdmin: vi.fn(),
    bulkUpdate: vi.fn(),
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
});
