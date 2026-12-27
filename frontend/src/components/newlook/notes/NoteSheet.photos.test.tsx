import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { animalCommentsApi, animalsApi, commentTagsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import { makePicture } from '../photos/picture';
import { addFailedUploads } from '../photos/uploads';
import NoteSheet from './NoteSheet';
import type { NoteTask } from './NoteSheet';

const account = vi.hoisted(() => ({ user: { id: 1, public_id: 'me', username: 'me' } }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => account }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../photos/picture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../photos/picture')>()),
  makePicture: vi.fn(),
}));
vi.mock('../photos/uploads', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../photos/uploads')>()),
  addFailedUploads: vi.fn(),
}));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    animalsApi: { ...actual.animalsApi, uploadImage: vi.fn(), uploadImageToGallery: vi.fn() },
    animalCommentsApi: { ...actual.animalCommentsApi, create: vi.fn(), update: vi.fn() },
    commentTagsApi: { ...actual.commentTagsApi, getAll: vi.fn() },
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const juniper = { id: 5, group_id: 7, name: 'Juniper', status: 'available', image_url: '' } as Animal;
const quick: NoteTask = { kind: 'quick', animal: juniper };

const onSaved = vi.fn();
const onClose = vi.fn();
const openSheet = async (task: NoteTask = quick, props: Partial<ComponentProps<typeof NoteSheet>> = {}) => {
  render(
    <ToastProvider>
      <NoteSheet groupId={7} task={task} onSaved={onSaved} onDeleted={() => {}} onClose={onClose} {...props} />
    </ToastProvider>,
  );
  await screen.findByRole('group', { name: 'Photos' });
};
const jpeg = (name: string) => new File([name], `${name}.jpg`, { type: 'image/jpeg' });
const addPhotos = async (count: number) => {
  await userEvent.upload(screen.getByLabelText('Photos to add'), Array.from({ length: count }, (_, i) => jpeg(`p${i}`)));
  await waitFor(() => expect(screen.getByRole('button', { name: /^Save/ })).toBeEnabled());
};
const save = () => userEvent.click(screen.getByRole('button', { name: /^Save/ }));
const shown = () => screen.queryAllByRole('img', { name: /^Photo \d+$/ });
const alsoAdd = () => screen.getByRole('checkbox', { name: "Also add to Juniper's photos" });

// The uploads answer /1, /2 and so on.
let uploadCount: number;
const nextUpload = () => answer({ image_url: `/api/images/${++uploadCount}`, url: `/api/images/${uploadCount}` });

const { createObjectURL, revokeObjectURL } = URL;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-27T18:00:00Z') });
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  uploadCount = 0;
  let urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++urls}`);
  URL.revokeObjectURL = vi.fn();
  vi.mocked(makePicture).mockResolvedValue({ blob: new Blob(['x']), width: 4, height: 3 });
  vi.mocked(commentTagsApi.getAll).mockImplementation(() => answer([]));
  vi.mocked(animalsApi.uploadImage).mockImplementation(nextUpload);
  vi.mocked(animalsApi.uploadImageToGallery).mockImplementation(nextUpload);
  vi.mocked(animalCommentsApi.create).mockImplementation(() => answer({ id: 100, animal_id: 5 }));
  vi.mocked(animalCommentsApi.update).mockImplementation(() => answer({ id: 9, animal_id: 5 }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});

const sent = () => {
  const [, , content, imageUrl, , , imageUrls] = vi.mocked(animalCommentsApi.create).mock.calls[0];
  return { content, imageUrl, imageUrls };
};

describe('NoteSheet: photos of a new note', () => {
  it("uploads them to the animal's photos before the note is created", async () => {
    await openSheet();
    await userEvent.type(screen.getByLabelText('Note'), 'Ate well');
    await addPhotos(2);
    expect(shown()).toHaveLength(2);
    expect(alsoAdd()).toBeChecked();
    expect(animalsApi.uploadImageToGallery).not.toHaveBeenCalled();
    await save();

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()).toEqual({ content: 'Ate well', imageUrl: '/api/images/1', imageUrls: ['/api/images/1', '/api/images/2'] });
    expect(vi.mocked(animalsApi.uploadImageToGallery).mock.invocationCallOrder[1])
      .toBeLessThan(vi.mocked(animalCommentsApi.create).mock.invocationCallOrder[0]);
    expect(animalsApi.uploadImage).not.toHaveBeenCalled();
  });

  it('is not saved in the name of someone who signed in while its photo was uploading', async () => {
    const token = (id: number) => `x.${btoa(JSON.stringify({ user_id: id }))}.x`;
    localStorage.setItem('token', token(1));
    let uploaded = () => {};
    vi.mocked(animalsApi.uploadImageToGallery).mockImplementation(() =>
      new Promise((resolve) => { uploaded = () => resolve({ data: { image_url: '/api/images/1' } } as never); }));
    await openSheet();
    await userEvent.type(screen.getByLabelText('Note'), 'Ate well');
    await addPhotos(1);
    await save();
    localStorage.setItem('token', token(2));
    await act(async () => uploaded());

    expect(animalCommentsApi.create).not.toHaveBeenCalled();
    expect(addFailedUploads).not.toHaveBeenCalled();
  });

  it("uses the plain upload when they aren't to go to the animal's photos", async () => {
    await openSheet();
    await addPhotos(1);
    await userEvent.click(alsoAdd());
    await save();

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()).toEqual({ content: '', imageUrl: '/api/images/1', imageUrls: ['/api/images/1'] });
    expect(animalsApi.uploadImage).toHaveBeenCalledOnce();
    expect(animalsApi.uploadImageToGallery).not.toHaveBeenCalled();
  });

  it('saves the note without a photo that failed, and keeps that one for the photos page', async () => {
    vi.mocked(animalsApi.uploadImageToGallery).mockRejectedValueOnce(new Error('offline'));
    await openSheet();
    await addPhotos(2);
    await save();

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent().imageUrls).toEqual(['/api/images/1']);
    expect(addFailedUploads).toHaveBeenCalledWith(
      { publicId: 'me', groupId: 7, animalId: 5, animalName: 'Juniper' },
      [expect.objectContaining({ caption: '', asMain: false })],
      'Something went wrong.',
    );
    expect(screen.getByText("Saved, but the photo didn't upload. Try again on Juniper's photos page.")).toBeInTheDocument();
  });

  it("says to edit the note when the failed photo wasn't for the animal's photos", async () => {
    vi.mocked(animalsApi.uploadImage).mockRejectedValueOnce(new Error('offline'));
    await openSheet();
    await addPhotos(2);
    await userEvent.click(alsoAdd());
    await save();

    expect(await screen.findByText("Saved, but the photo didn't upload. To try again, edit the note and add it once more.")).toBeInTheDocument();
    expect(addFailedUploads).not.toHaveBeenCalled();
  });

  it('creates nothing when a note of only photos gets none through, and can be tried again', async () => {
    vi.mocked(animalsApi.uploadImageToGallery).mockRejectedValueOnce(new Error('offline'));
    await openSheet();
    await addPhotos(1);
    await save();

    expect(await screen.findByText("The photo didn't upload. Something went wrong.")).toBeInTheDocument();
    expect(animalCommentsApi.create).not.toHaveBeenCalled();
    expect(addFailedUploads).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(shown()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save note' })).toBeEnabled();

    await save();
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent().imageUrls).toEqual(['/api/images/1']);
  });

  it("doesn't upload a photo twice when saving the note failed", async () => {
    vi.mocked(animalCommentsApi.create).mockRejectedValueOnce(new Error('offline'));
    await openSheet();
    await addPhotos(2);
    await save();
    expect(await screen.findByText("Couldn't save the note. Please try again.")).toBeInTheDocument();
    await save();

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(animalsApi.uploadImageToGallery).toHaveBeenCalledTimes(2);
    expect(vi.mocked(animalCommentsApi.create).mock.calls[1][6]).toEqual(['/api/images/1', '/api/images/2']);
  });

  it('takes no session with only photos, which says nothing about it', async () => {
    await openSheet({ kind: 'session', animal: juniper });
    await addPhotos(1);
    await save();
    expect(await screen.findByText(/For just photos, send a quick note instead\.$/)).toBeInTheDocument();
    expect(animalsApi.uploadImageToGallery).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Quick note instead' }));
    await save();
    await waitFor(() => expect(animalCommentsApi.create).toHaveBeenCalled());
  });
});

describe('NoteSheet: the form for photos', () => {
  it('shows the photos of a note being edited, and sends the ones left', async () => {
    await openSheet({
      kind: 'edit',
      note: {
        id: 9, animal_id: 5, user_id: 1, content: 'Ate well', created_at: '2026-12-20T18:00:00Z', tags: [],
        image_url: '/api/images/a', image_urls: ['/api/images/a', '/api/images/b'],
      } as never,
    });
    expect(shown().map((img) => img.getAttribute('src'))).toEqual(['/api/images/a', '/api/images/b']);
    expect(screen.queryByRole('checkbox', { name: /Also add/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Remove photo 1' }));
    await save();

    await waitFor(() => expect(animalCommentsApi.update).toHaveBeenCalled());
    expect(animalCommentsApi.update).toHaveBeenCalledWith(7, 5, 9, 'Ate well', '/api/images/b', undefined, undefined, ['/api/images/b']);
    expect(animalsApi.uploadImage).not.toHaveBeenCalled();
    expect(animalsApi.uploadImageToGallery).not.toHaveBeenCalled();
  });

  it('asks before closing over an added photo', async () => {
    await openSheet();
    await addPhotos(1);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByText('Close without saving?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('takes 10 photos at most', async () => {
    await openSheet();
    await addPhotos(11);
    expect(shown()).toHaveLength(10);
    expect(screen.getByText('A note can have 10 photos at most.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add photos' })).not.toBeInTheDocument();
  });

  it("says so when a file can't be read, and takes the others", async () => {
    vi.mocked(makePicture).mockRejectedValueOnce(new Error('not a picture'));
    await openSheet();
    await addPhotos(2);
    expect(screen.getByText("That photo can't be opened here. Try saving it as a JPEG first.")).toBeInTheDocument();
    expect(shown()).toHaveLength(1);
  });
});
