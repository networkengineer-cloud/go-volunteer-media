import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../../contexts/ToastContext';
import NewPhotoSheet from './NewPhotoSheet';
import { makePicture } from './picture';
import type { Area } from './picture';

vi.mock('./picture', async (importOriginal) => ({ ...(await importOriginal<typeof import('./picture')>()), makePicture: vi.fn() }));
// The real frame needs a canvas and a size. This one crops to the top left quarter.
vi.mock('./PhotoEditor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PhotoEditor')>()),
  CropStage: ({ onArea }: { onArea: (area: Area) => void }) => (
    <button type="button" onClick={() => onArea({ x: 0, y: 0, width: 50, height: 50 })}>Crop to a quarter</button>
  ),
}));

const file = (name: string) => new File([name], `${name}.jpg`, { type: 'image/jpeg' });
const files = [file('one'), file('two'), file('three')];

const renderSheet = (picked: Blob[] = [files[0]], props: { asMain?: boolean; copyOf?: { caption: string } } = {}) => {
  const onUpload = vi.fn();
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <NewPhotoSheet animalName="Juniper" files={picked} {...props} onUpload={onUpload} onClose={onClose} />
    </ToastProvider>,
  );
  return { onUpload, onClose };
};
const caption = () => screen.getByRole('textbox', { name: /Caption/ });
const main = () => screen.getByRole('switch', { name: /Use as Juniper's main photo/ });
const click = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const shown = () => screen.findByRole('img', { name: 'Your photo' });

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // What is "made" remembers its original, to tell the photos apart.
  vi.mocked(makePicture).mockImplementation(async (source) => ({ blob: source, width: 300, height: 400 }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('NewPhotoSheet: one photo', () => {
  it('is read only once while the caption is typed', async () => {
    let read = () => {};
    vi.mocked(makePicture).mockImplementation((source) =>
      new Promise((resolve) => { read = () => resolve({ blob: source, width: 300, height: 400 }); }));
    renderSheet();
    await userEvent.type(caption(), 'Lobby walk');
    await act(async () => read());
    await shown();
    expect(makePicture).toHaveBeenCalledOnce();
  });

  it('uploads it whole, with its caption and as the main photo', async () => {
    const { onUpload } = renderSheet();
    expect(screen.getByRole('dialog', { name: 'New photo · Juniper' })).toBeInTheDocument();
    await shown();
    expect(screen.getByText('Whole photo, 3:4')).toBeInTheDocument();
    await userEvent.type(caption(), '  Lobby walk ');
    await userEvent.click(main());
    await click('Upload photo');
    expect(onUpload).toHaveBeenCalledWith([{ picture: { blob: files[0], width: 300, height: 400 }, caption: 'Lobby walk', asMain: true }]);
  });

  it('starts as the main photo when picked for that', async () => {
    const { onUpload } = renderSheet([files[0]], { asMain: true });
    expect(main()).toBeChecked();
    await shown();
    await click('Upload photo');
    expect(onUpload).toHaveBeenCalledWith([expect.objectContaining({ asMain: true })]);
  });

  it('sends what was cropped', async () => {
    const { onUpload } = renderSheet();
    await shown();
    await click('Edit');
    await click('Crop to a quarter');
    await click('Done');
    expect(await screen.findByText(/^Cropped/)).toBeInTheDocument();
    await click('Upload photo');
    await waitFor(() => expect(onUpload).toHaveBeenCalled());
    expect(makePicture).toHaveBeenLastCalledWith(files[0], expect.objectContaining({ area: { x: 0, y: 0, width: 50, height: 50 } }));
  });

  it('closes at once when nothing would be lost', async () => {
    const { onClose } = renderSheet();
    await click('Cancel');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks before throwing away what was typed', async () => {
    const { onClose } = renderSheet();
    await userEvent.type(caption(), 'Lobby walk');
    await userEvent.keyboard('{Escape}');
    expect(screen.getByText('Close without uploading?')).toBeInTheDocument();
    await click('Keep going');
    expect(caption()).toHaveValue('Lobby walk');
    expect(onClose).not.toHaveBeenCalled();
    await click('Cancel');
    await click('Discard');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('says so and closes when the file cannot be read', async () => {
    vi.mocked(makePicture).mockRejectedValue(new Error('not a picture'));
    const { onClose, onUpload } = renderSheet();
    expect(await screen.findByText("That photo can't be opened here. Try saving it as a JPEG first.")).toBeInTheDocument();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onUpload).not.toHaveBeenCalled();
  });

  it('opens a copy to edit, with the old caption', () => {
    renderSheet([files[0]], { copyOf: { caption: 'Old words' } });
    expect(screen.getByRole('dialog', { name: 'Edit photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });
});

describe('NewPhotoSheet: several photos', () => {
  const step = () => screen.getByText(/^\d of \d$/).textContent;

  it('steps through them, each with its own caption and one main photo', async () => {
    const { onUpload } = renderSheet(files);
    expect(step()).toBe('1 of 3');
    await userEvent.type(caption(), 'First');
    await userEvent.click(main());
    await click('Next photo');
    expect(step()).toBe('2 of 3');
    expect(caption()).toHaveValue('');
    expect(main()).not.toBeChecked();
    await userEvent.type(caption(), 'Second');
    await userEvent.click(main());
    await click('Upload all 3');
    await waitFor(() => expect(onUpload).toHaveBeenCalled());
    expect(onUpload.mock.calls[0][0]).toMatchObject([
      { picture: { blob: files[0] }, caption: 'First', asMain: false },
      { picture: { blob: files[1] }, caption: 'Second', asMain: true },
      { picture: { blob: files[2] }, caption: '', asMain: false },
    ]);
  });

  it('leaves one out', async () => {
    const { onUpload } = renderSheet(files);
    await click('Next photo');
    await click('Leave out');
    expect(step()).toBe('2 of 2');
    await click('Upload all 2');
    await waitFor(() => expect(onUpload).toHaveBeenCalled());
    expect(onUpload.mock.calls[0][0]).toMatchObject([{ picture: { blob: files[0] } }, { picture: { blob: files[2] } }]);
  });

  it('asks before throwing them away', async () => {
    const { onClose } = renderSheet(files);
    await click('Cancel');
    expect(screen.getByText('Close without uploading these 3 photos?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await click('Discard');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('keeps the crop of the photo shown after an unreadable one was dropped', async () => {
    vi.mocked(makePicture).mockImplementation(async (source) => {
      if (source === files[0]) throw new Error('not a picture');
      return { blob: source, width: 300, height: 400 };
    });
    const { onUpload } = renderSheet(files);
    await screen.findByText(/can't be opened here/);
    await shown();
    expect(step()).toBe('1 of 2');
    await click('Edit');
    await click('Crop to a quarter');
    await click('Done');
    await click('Upload all 2');
    await waitFor(() => expect(onUpload).toHaveBeenCalled());
    expect(makePicture).toHaveBeenCalledWith(files[1], expect.objectContaining({ area: { x: 0, y: 0, width: 50, height: 50 } }));
  });
});
