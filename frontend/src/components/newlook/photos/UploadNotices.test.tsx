import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter } from 'react-router-dom';
import { readUnsentNote, storeUnsentNote, unsentNoteKey } from '../../../utils/unsentNote';

const api = vi.hoisted(() => ({ uploadImageToGallery: vi.fn(), setProfilePicture: vi.fn() }));
const kept = vi.hoisted(() => ({ keepPhoto: vi.fn(), forgetPhoto: vi.fn(), holdPhoto: vi.fn(), keptPhotos: vi.fn() }));
vi.mock('../../../api/client', () => ({ animalsApi: api }));
vi.mock('./keptPhotos', () => kept);

const HERE = '/groups/7/animals/5/photos';

let uploads: typeof import('./uploads');
let UploadNotices: typeof import('./UploadNotices').default;
let ToastProvider: typeof import('../../../contexts/ToastContext').ToastProvider;
let sent: { succeed: () => void; fail: () => void }[];

const target = { publicId: 'me', groupId: 7, animalId: 5, animalName: 'Juniper' };
const photo = () => ({ picture: { blob: new Blob(['x']), width: 30, height: 40 }, caption: '', asMain: false });

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <UploadNotices publicId="me" />
        <Link to="/elsewhere">Leave</Link>
      </ToastProvider>
    </MemoryRouter>,
  );
const add = (count = 1) => act(() => uploads.addUploads(target, Array.from({ length: count }, photo)));
const answer = async (how: 'succeed' | 'fail', index = 0) => {
  await waitFor(() => expect(sent.length).toBeGreaterThan(index));
  await act(async () => sent[index][how]());
};
const list = () => {
  let seen: import('./uploads').Upload[] = [];
  const Look = () => {
    seen = uploads.useUploads('me');
    return null;
  };
  render(<Look />).unmount();
  return seen;
};
const closingWarns = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

beforeEach(async () => {
  Blob.prototype.arrayBuffer ??= () => Promise.resolve(new ArrayBuffer(1));
  URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  sent = [];
  api.uploadImageToGallery.mockImplementation(() =>
    new Promise((resolve, reject) => {
      sent.push({ succeed: () => resolve({ data: { id: sent.length } }), fail: () => reject(new Error('offline')) });
    }));
  kept.keepPhoto.mockResolvedValue(true);
  kept.forgetPhoto.mockResolvedValue(undefined);
  kept.holdPhoto.mockResolvedValue(() => {});
  kept.keptPhotos.mockResolvedValue([]);
  vi.resetModules();
  uploads = await import('./uploads');
  UploadNotices = (await import('./UploadNotices')).default;
  ({ ToastProvider } = await import('../../../contexts/ToastContext'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('UploadNotices', () => {
  it('tells once about a quick note that was stopped, and only its author', async () => {
    storeUnsentNote(unsentNoteKey('me', 5), { text: 'Ate well', animalName: 'Juniper', told: false, keptAt: Date.now() });
    storeUnsentNote(unsentNoteKey('other', 5), { text: 'Slept', animalName: 'Rex', told: false, keptAt: Date.now() });
    const { unmount } = renderAt('/groups/7');
    expect(await screen.findByText(/^Your note for Juniper wasn't saved\./)).toBeInTheDocument();
    expect(screen.queryByText(/Rex/)).not.toBeInTheDocument();
    unmount();
    renderAt('/groups/7');
    expect(screen.queryByText(/Juniper/)).not.toBeInTheDocument();
    localStorage.clear();
  });

  it("removes other people's notes after 30 days, not their own", () => {
    const keptAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
    for (const who of ['me', 'other']) storeUnsentNote(unsentNoteKey(who, 5), { text: 'Slept', animalName: 'Rex', told: true, keptAt });
    storeUnsentNote(unsentNoteKey('other', 6), { text: 'Ate', animalName: 'Rex', told: true, keptAt: Date.now() });
    renderAt('/groups/7');
    expect(readUnsentNote(unsentNoteKey('me', 5))).not.toBeNull();
    expect(readUnsentNote(unsentNoteKey('other', 5))).toBeNull();
    expect(readUnsentNote(unsentNoteKey('other', 6))).not.toBeNull();
    localStorage.clear();
  });

  it('tells on another page how many went through, and forgets them', async () => {
    renderAt('/groups/7');
    await add(2);
    await answer('succeed', 0);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(screen.queryByText(/added to Juniper/)).not.toBeInTheDocument();
    await answer('succeed', 1);
    expect(await screen.findByText('2 photos added to Juniper')).toBeInTheDocument();
    expect(list()).toEqual([]);
  });

  it('tells on another page that one did not upload, once, and keeps it', async () => {
    renderAt('/groups/7/animals/6/photos');
    await add();
    await answer('fail');
    expect(await screen.findByText("A photo of Juniper didn't upload. Try again on Juniper's photos page.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Leave' }));
    expect(screen.getAllByText(/didn't upload/)).toHaveLength(1);
    expect(list()).toHaveLength(1);
  });

  it('says nothing on that animal’s photos page, and drops done ones after leaving', async () => {
    renderAt(HERE);
    await add();
    await answer('succeed');
    await waitFor(() => expect(list()).toMatchObject([{ status: 'done', told: true }]));
    expect(screen.queryByText(/Photo added/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: 'Leave' }));
    expect(list()).toEqual([]);
    expect(screen.queryByText(/Photo added/)).not.toBeInTheDocument();
  });

  it('warns before closing only while something unfinished is not kept', async () => {
    kept.keepPhoto.mockResolvedValue(false);
    renderAt(HERE);
    expect(closingWarns()).toBe(false);
    await add();
    expect(closingWarns()).toBe(true);
    await answer('fail');
    expect(closingWarns()).toBe(true);
    const ids = list().map(({ id }) => id);
    act(() => uploads.removeUploads(ids));
    expect(closingWarns()).toBe(false);
  });

  it('does not warn about one that is kept on the device', async () => {
    renderAt(HERE);
    await add();
    await waitFor(() => expect(list()[0].kept).toBe(true));
    expect(closingWarns()).toBe(false);
    await answer('succeed');
  });

  it('brings back what an earlier visit could not upload, and tells', async () => {
    kept.keptPhotos.mockResolvedValue([
      { ...target, id: 'old', addedAt: 1, caption: '', asMain: false, width: 30, height: 40, data: new ArrayBuffer(1) },
    ]);
    renderAt('/groups/7');
    expect(await screen.findByText(/A photo of Juniper didn't upload/)).toBeInTheDocument();
    expect(sent).toHaveLength(0);
  });
});
