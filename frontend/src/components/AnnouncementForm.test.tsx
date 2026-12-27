import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AnnouncementForm from './AnnouncementForm';
import { animalsApi, groupsApi, updatesApi } from '../api/client';

vi.mock('../api/client', () => ({
  animalsApi: { uploadImage: vi.fn() },
  groupsApi: { getById: vi.fn(), uploadImage: vi.fn() },
  updatesApi: { create: vi.fn() },
}));
vi.mock('../hooks/useToast', () => ({
  useToast: () => ({ showError: vi.fn(), showSuccess: vi.fn(), showWarning: vi.fn() }),
}));

describe('AnnouncementForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(groupsApi.getById).mockResolvedValue({ data: { id: 1, name: 'Dogs' } } as never);
    vi.mocked(animalsApi.uploadImage).mockResolvedValue({ data: { url: '/api/images/photo' } } as never);
    vi.mocked(updatesApi.create).mockResolvedValue({ data: {} } as never);
  });

  it('adds a photo through the upload that group admins may use', async () => {
    render(<AnnouncementForm groupId={1} />);
    const photo = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.getElementById('announcement-image')!, { target: { files: [photo] } });
    await waitFor(() => expect(animalsApi.uploadImage).toHaveBeenCalledWith(photo));
    // The upload for groups refuses everyone but site admins.
    expect(groupsApi.uploadImage).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Meeting' } });
    fireEvent.change(screen.getByLabelText(/^Content/), { target: { value: 'This Saturday at ten.' } });
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() =>
      expect(updatesApi.create).toHaveBeenCalledWith(1, 'Meeting', 'This Saturday at ten.', true, false, '/api/images/photo'),
    );
  });
});
