import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import GroupsPage from './GroupsPage';
import { groupsApi, animalsApi, statisticsApi } from '../api/client';
import type { Group } from '../api/client';
import type { AxiosResponse } from 'axios';
import { ToastProvider } from '../contexts/ToastContext';

vi.mock('../hooks/useNewLook', () => ({ useNewLook: () => false }));

// Covers what the Edit Group modal does about scheduling (edit-only rendering, and
// diffing against the group's current value before firing a second API call) and pictures.
vi.mock('../api/client', () => ({
  groupsApi: {
    getAll: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    updateScheduling: vi.fn(),
    updateWeeklyCoverageReminder: vi.fn(),
    uploadImage: vi.fn(),
  },
  animalsApi: {
    getAll: vi.fn(),
  },
  statisticsApi: {
    getGroupStatistics: vi.fn(),
  },
}));

const schedulingOffGroup: Group = {
  id: 1,
  name: 'Dogs',
  description: 'Dog volunteers',
  image_url: '',
  hero_image_url: '',
  has_protocols: false,
  scheduling_enabled: false,
  groupme_enabled: false,
};

const schedulingOnGroup: Group = {
  ...schedulingOffGroup,
  id: 2,
  name: 'Cats',
  scheduling_enabled: true,
};

const renderGroupsPage = () =>
  render(
    <BrowserRouter>
      <ToastProvider>
        <GroupsPage />
      </ToastProvider>
    </BrowserRouter>,
  );

describe('GroupsPage scheduling setting', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(groupsApi.getAll).mockResolvedValue({
      data: [schedulingOffGroup, schedulingOnGroup],
    } as AxiosResponse<Group[]>);
    vi.mocked(statisticsApi.getGroupStatistics).mockResolvedValue({
      data: { data: [] },
    } as unknown as Awaited<ReturnType<typeof statisticsApi.getGroupStatistics>>);
    vi.mocked(animalsApi.getAll).mockResolvedValue({ data: [] } as AxiosResponse<[]>);
    vi.mocked(groupsApi.update).mockResolvedValue({ data: schedulingOffGroup } as AxiosResponse<Group>);
    vi.mocked(groupsApi.updateScheduling).mockResolvedValue({
      data: { scheduling_enabled: true },
    } as AxiosResponse<{ scheduling_enabled: boolean }>);
  });

  it('does not show a scheduling checkbox when creating a new group', async () => {
    renderGroupsPage();
    fireEvent.click(await screen.findByRole('button', { name: /add group/i }));

    expect(await screen.findByLabelText(/name/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/enable scheduling/i)).not.toBeInTheDocument();
  });

  it('reflects the group\'s current scheduling_enabled value when editing', async () => {
    renderGroupsPage();
    // Default sort is by name ascending, so "Cats" (index 0) sorts before "Dogs" (index 1).
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[0]); // Cats - scheduling already enabled

    const checkbox = await screen.findByLabelText(/enable scheduling/i);
    expect(checkbox).toBeChecked();
  });

  it('does not call updateScheduling when the checkbox is left unchanged', async () => {
    renderGroupsPage();
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[1]); // Dogs - scheduling off

    await screen.findByLabelText(/enable scheduling/i);
    fireEvent.click(screen.getByRole('button', { name: /update/i }));

    await waitFor(() => expect(groupsApi.update).toHaveBeenCalled());
    expect(groupsApi.updateScheduling).not.toHaveBeenCalled();
  });

  it('calls updateScheduling with the new value when the checkbox is toggled', async () => {
    renderGroupsPage();
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[1]); // Dogs (id 1) - scheduling off

    const checkbox = await screen.findByLabelText(/enable scheduling/i);
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: /update/i }));

    await waitFor(() => expect(groupsApi.updateScheduling).toHaveBeenCalledWith(1, true));
  });

  it('only offers the weekly reminder once scheduling is enabled', async () => {
    renderGroupsPage();
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[1]); // Dogs - scheduling off

    await screen.findByLabelText(/enable scheduling/i);
    expect(screen.queryByLabelText(/weekly coverage reminder/i)).not.toBeInTheDocument();
  });

  it('defaults the weekly reminder off and saves it when checked', async () => {
    vi.mocked(groupsApi.updateWeeklyCoverageReminder).mockResolvedValue({
      data: { weekly_coverage_reminder_enabled: true },
    } as AxiosResponse<{ weekly_coverage_reminder_enabled: boolean }>);
    renderGroupsPage();
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[0]); // Cats (id 2) - scheduling on, reminder unset

    const checkbox = await screen.findByLabelText(/weekly coverage reminder/i);
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: /update/i }));

    await waitFor(() => expect(groupsApi.updateWeeklyCoverageReminder).toHaveBeenCalledWith(2, true));
    expect(groupsApi.updateScheduling).not.toHaveBeenCalled();
  });

  it('saves false when a previously enabled weekly reminder is unchecked', async () => {
    vi.mocked(groupsApi.getAll).mockResolvedValue({
      data: [schedulingOffGroup, { ...schedulingOnGroup, weekly_coverage_reminder_enabled: true }],
    } as AxiosResponse<Group[]>);
    vi.mocked(groupsApi.updateWeeklyCoverageReminder).mockResolvedValue({
      data: { weekly_coverage_reminder_enabled: false },
    } as AxiosResponse<{ weekly_coverage_reminder_enabled: boolean }>);
    renderGroupsPage();
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[0]); // Cats (id 2) - reminder on

    const checkbox = await screen.findByLabelText(/weekly coverage reminder/i);
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: /update/i }));

    await waitFor(() => expect(groupsApi.updateWeeklyCoverageReminder).toHaveBeenCalledWith(2, false));
  });

  describe('pictures', () => {
    const edit = async () => {
      renderGroupsPage();
      fireEvent.click((await screen.findAllByRole('button', { name: 'Edit' }))[1]); // Dogs
      return within(await screen.findByRole('dialog'));
    };
    const savedWith = (card: string, banner: string) => waitFor(() =>
      expect(vi.mocked(groupsApi.update).mock.calls[0]?.slice(0, 5)).toEqual([1, 'Dogs', 'Dog volunteers', card, banner]));

    it('uploads one for the card and one for the banner', async () => {
      vi.mocked(groupsApi.uploadImage).mockImplementation((file) =>
        Promise.resolve({ data: { url: `/api/images/${file.name}` } } as Awaited<ReturnType<typeof groupsApi.uploadImage>>));
      const dialog = await edit();
      for (const [label, name, preview] of [
        ['Group Card Image', 'card.png', 'Group Card Preview'],
        ['Hero Image (Group Page Banner)', 'banner.png', 'Hero Image Preview'],
      ]) {
        fireEvent.change(dialog.getByLabelText(label), { target: { files: [new File(['x'], name, { type: 'image/png' })] } });
        expect(await dialog.findByRole('img', { name: preview })).toHaveAttribute('src', `/api/images/${name}`);
      }
      fireEvent.click(dialog.getByRole('button', { name: 'Update' }));
      await savedWith('/api/images/card.png', '/api/images/banner.png');
    });

    it('refuses a file that is not a picture, or too big', async () => {
      const dialog = await edit();
      const big = new File(['x'], 'big.png', { type: 'image/png' });
      Object.defineProperty(big, 'size', { value: 11 * 1024 * 1024 });
      const choose = (file: File) => fireEvent.change(dialog.getByLabelText('Group Card Image'), { target: { files: [file] } });
      choose(new File(['x'], 'notes.pdf', { type: 'application/pdf' }));
      expect(await screen.findByText(/Please select an image file/)).toBeInTheDocument();
      choose(big);
      expect(await screen.findByText(/must be under 10MB/)).toBeInTheDocument();
      expect(groupsApi.uploadImage).not.toHaveBeenCalled();
    });

    it("takes the banner from an animal's picture", async () => {
      vi.mocked(animalsApi.getAll).mockResolvedValue({
        data: [{ id: 5, name: 'Milo', image_url: '/api/images/milo' }, { id: 6, name: 'Bea', image_url: '' }],
      } as Awaited<ReturnType<typeof animalsApi.getAll>>);
      const dialog = await edit();
      fireEvent.click(await dialog.findByRole('button', { name: 'Select from Animal Images' }));
      expect(dialog.queryByText('Bea')).not.toBeInTheDocument();
      fireEvent.click(dialog.getByRole('img', { name: 'Milo' }));
      expect(dialog.getByRole('img', { name: 'Hero Image Preview' })).toHaveAttribute('src', '/api/images/milo');
      fireEvent.click(dialog.getByRole('button', { name: 'Update' }));
      await savedWith('', '/api/images/milo');
    });
  });
});
