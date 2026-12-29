import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCallback, useState } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { animalCommentsApi, animalsApi } from '../../../api/client';
import type { Animal, AnimalImage, AnimalVideo } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import PhotosView from './PhotosView';
import { makePicture } from './picture';

const account = vi.hoisted(() => ({ user: { id: 1, public_id: 'me', username: 'me' }, isAdmin: false }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => account }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('./picture', async (importOriginal) => ({ ...(await importOriginal<typeof import('./picture')>()), makePicture: vi.fn() }));
vi.mock('./keptPhotos', () => ({
  keepPhoto: vi.fn(async () => true), forgetPhoto: vi.fn(async () => {}), holdPhoto: vi.fn(async () => () => {}), keptPhotos: vi.fn(async () => []),
}));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    animalsApi: {
      ...actual.animalsApi, getById: vi.fn(), getMedia: vi.fn(), getDeletedImages: vi.fn(), uploadImageToGallery: vi.fn(),
      setProfilePicture: vi.fn(), deleteImage: vi.fn(), deleteVideo: vi.fn(),
    },
    animalCommentsApi: { ...actual.animalCommentsApi, getAll: vi.fn() },
  };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const sam = { id: 2, username: 'sam', first_name: 'Sam', last_name: 'Reed' };
const image = (id: number, more: Partial<AnimalImage> = {}) =>
  ({ id, animal_id: 5, user_id: 2, user: sam, image_url: `/${id}.jpg`, caption: `Photo ${id}`, is_profile_picture: false, width: 30, height: 40, created_at: `2026-12-${10 + id}T18:00:00Z`, ...more }) as AnimalImage;
const juniper = { id: 5, group_id: 7, name: 'Juniper', breed: 'Shepherd mix', status: 'available', image_url: '/1.jpg' } as Animal;

let images: AnimalImage[];
let videos: AnimalVideo[];
// Uploads that the server hasn't answered yet.
let sent: { succeed: () => void; fail: () => void }[];

const Address = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="address">{pathname + search}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate('?photo=1')}>Another photo</button>
      <button onClick={() => navigate('?here')}>Elsewhere on the page</button>
    </>
  );
};
const Page = () => {
  const [animal, setAnimal] = useState(juniper);
  const changed = useCallback((next: Animal) => setAnimal(next), []);
  return <PhotosView groupId={7} animal={animal} group={null} onAnimalChanged={changed} />;
};
const address = () => screen.getByTestId('address').textContent;
const renderView = (search = '') =>
  render(
    <MemoryRouter initialEntries={[`/groups/7/animals/5/photos${search}`]}>
      <ToastProvider>
        <Page />
        <Address />
      </ToastProvider>
    </MemoryRouter>,
  );

const desktop = () => vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
  ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
const file = (name = 'walk.jpg', type = 'image/jpeg') => new File(['x'], name, { type });
const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const tiles = () => screen.getByLabelText('Photos and videos');
const tileNames = () => within(tiles()).getAllByRole('button').map((b) => b.querySelector('img')!.alt);
// Picks a file and sends it from the sheet.
const uploadOne = async () => {
  await screen.findByRole('button', { name: /Photo 1/ });
  await userEvent.upload(screen.getByLabelText('Photos to add'), file());
  await screen.findByRole('img', { name: 'Your photo' });
  await click('Upload photo');
  await waitFor(() => expect(sent.length).toBeGreaterThan(0));
};
const answerUpload = (how: 'succeed' | 'fail', index = 0) => act(async () => sent[index][how]());

beforeEach(() => {
  Blob.prototype.arrayBuffer ??= () => Promise.resolve(new ArrayBuffer(1));
  URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  account.user = { id: 1, public_id: `me-${Math.random()}`, username: 'me' }; // nothing on the way yet
  account.isAdmin = false;
  images = [image(1, { is_profile_picture: true }), image(2, { user_id: 1 })];
  videos = [{ id: 9, animal_id: 5, user_id: 2, user: sam, video_url: '/9.mp4', thumbnail_url: '/9.jpg', caption: 'Zoomies', created_at: '2026-12-11T20:00:00Z' } as AnimalVideo];
  sent = [];
  vi.mocked(makePicture).mockImplementation(async (source) => ({ blob: source, width: 300, height: 400 }));
  vi.mocked(animalsApi.getMedia).mockImplementation(() => answer({ images: [...images], videos: [...videos] }));
  vi.mocked(animalsApi.getById).mockImplementation(() => answer({ ...juniper }));
  vi.mocked(animalsApi.getDeletedImages).mockImplementation(() =>
    answer({ data: [image(3, { deleted_at: '2026-12-20T18:00:00Z' }), image(4, { animal_id: 6 })] }));
  vi.mocked(animalCommentsApi.getAll).mockImplementation(() => answer({ comments: [], total: 4, hasMore: false }));
  vi.mocked(animalsApi.uploadImageToGallery).mockImplementation(() =>
    new Promise((resolve, reject) => {
      sent.push({
        succeed: () => {
          const added = image(15, { user_id: 1, caption: 'Fresh' });
          images = [added, ...images];
          resolve({ data: added } as never);
        },
        fail: () => reject({ isAxiosError: true }),
      });
    }));
  vi.mocked(animalsApi.setProfilePicture).mockImplementation((_, __, id) => {
    images = images.map((i) => ({ ...i, is_profile_picture: i.id === id }));
    return answer({ message: 'Updated', image: images.find((i) => i.id === id)! });
  });
  vi.mocked(animalsApi.deleteImage).mockImplementation((_, __, id) => {
    images = images.filter((i) => i.id !== id);
    return answer({});
  });
  vi.mocked(animalsApi.deleteVideo).mockImplementation(() => {
    videos = [];
    return answer({});
  });
});

afterEach(async () => {
  // Nothing may be left on its way for the next test.
  await act(async () => sent.forEach((upload) => upload.fail()));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('PhotosView: what there is', () => {
  it('shows photos and videos, newest first, with the main one marked', async () => {
    renderView();
    await screen.findByRole('button', { name: /Photo 1/ });
    expect(tileNames()).toEqual(['Photo 2', 'Zoomies', 'Photo 1']);
    expect(within(tiles()).getByRole('button', { name: /^Photo 1 ?Main$/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Photos 3' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByText(/Deleted photos/)).not.toBeInTheDocument();
    expect(animalsApi.getDeletedImages).not.toHaveBeenCalled();
  });

  it('shows deleted photos of this animal to site admins', async () => {
    account.isAdmin = true;
    renderView();
    const fold = (await screen.findByText('Deleted photos')).closest('details')!;
    expect(within(fold).getAllByRole('listitem')).toHaveLength(1);
    expect(within(fold).getByText('Photo 3')).toBeInTheDocument();
  });

  it('can be tried again when it does not load', async () => {
    vi.mocked(animalsApi.getMedia).mockRejectedValueOnce(new Error('offline'));
    renderView();
    expect(await screen.findByText("Couldn't load the photos.")).toBeInTheDocument();
    await click('Try again');
    expect(await screen.findByRole('button', { name: /Photo 2/ })).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load the photos.")).not.toBeInTheDocument();
  });

  it('keeps the open one in the address', async () => {
    renderView();
    await userEvent.click(await screen.findByRole('button', { name: /Photo 2/ }));
    expect(address()).toBe('/groups/7/animals/5/photos?photo=2');
    expect(screen.getByRole('dialog', { name: 'Photo 1 of 3' })).toBeInTheDocument();
    await click('Next');
    expect(address()).toBe('/groups/7/animals/5/photos?video=9');
    await click('Close');
    expect(address()).toBe('/groups/7/animals/5/photos');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes it on Back', async () => {
    renderView();
    await userEvent.click(await screen.findByRole('button', { name: /Photo 2/ }));
    fireEvent.click(screen.getByText('Browser back'));
    expect(address()).toBe('/groups/7/animals/5/photos');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('goes back only once when it is closed twice', async () => {
    renderView();
    await click('Elsewhere on the page');
    await userEvent.click(await screen.findByRole('button', { name: /Photo 2/ }));
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(address()).toBe('/groups/7/animals/5/photos?here');
  });

  it('opens the editor in place of it, with the focus', async () => {
    let loaded = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
      loaded = () => resolve({ ok: true, blob: async () => new Blob(['x']) });
    })));
    renderView();
    await userEvent.click(await screen.findByRole('button', { name: /Photo 2/ }));
    await click('Edit');
    await act(async () => loaded());
    const editor = await screen.findByRole('dialog', { name: /Edit photo/ });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(editor.contains(document.activeElement)).toBe(true);
    expect(document.body.style.overflow).toBe('hidden');
  });

  it('opens no editor when it was closed before the photo had loaded', async () => {
    let loaded = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => {
      loaded = () => resolve({ ok: true, blob: async () => new Blob(['x']) });
    })));
    renderView();
    await click('Elsewhere on the page');
    await userEvent.click(await screen.findByRole('button', { name: /Photo 2/ }));
    await click('Edit');
    await click('Close');
    await act(async () => loaded());
    expect(address()).toBe('/groups/7/animals/5/photos?here');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps new photos and their captions when one is opened by its address', async () => {
    renderView();
    await screen.findByRole('button', { name: /Photo 1/ });
    await userEvent.upload(screen.getByLabelText('Photos to add'), file());
    await userEvent.type(await screen.findByRole('textbox', { name: /caption/i }), 'On the beach');
    fireEvent.click(screen.getByText('Another photo'));
    expect(screen.getByRole('textbox', { name: /caption/i })).toHaveValue('On the beach');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('says when the one in the address is not there', async () => {
    renderView('?photo=99');
    expect(await screen.findByText("That one couldn't be found. It may have been deleted.")).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('PhotosView: adding', () => {
  it('uploads a picked photo and can then make it the main one', async () => {
    renderView();
    await uploadOne();
    expect(screen.getByText('Uploading 1 photo. You can keep using the app.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await answerUpload('succeed');
    expect(await screen.findByText('Photo added to Juniper.')).toBeInTheDocument();
    expect(await within(tiles()).findByRole('button', { name: /^Fresh ?New$/ })).toBeInTheDocument();
    const loads = vi.mocked(animalsApi.getMedia).mock.calls.length;

    await click('Make main photo');
    expect(animalsApi.setProfilePicture).toHaveBeenCalledWith(7, 5, 15);
    expect(await within(tiles()).findByRole('button', { name: /^Fresh ?Main$/ })).toBeInTheDocument();
    expect(within(tiles()).getByRole('button', { name: 'Photo 1' })).toBeInTheDocument();
    expect(vi.mocked(animalsApi.getMedia).mock.calls.length).toBeGreaterThan(loads);
    expect(screen.queryByText('Photo added to Juniper.')).not.toBeInTheDocument();
  });

  it('picks a new main photo from the camera on the profile', async () => {
    renderView();
    await screen.findByRole('button', { name: /Photo 1/ });
    await click('Add a new main photo');
    await userEvent.upload(screen.getByLabelText('Photos to add'), file());
    expect(screen.getByRole('switch', { name: /main photo/ })).toBeChecked();
  });

  it('uploads an edited copy of the main photo, which becomes the main one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) })));
    renderView('?photo=1');
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }));
    await click('Upload copy');
    await waitFor(() => expect(sent).toHaveLength(1));

    await answerUpload('succeed');
    expect(await screen.findByText('Photo added to Juniper.')).toBeInTheDocument();
    expect(animalsApi.setProfilePicture).toHaveBeenCalledWith(7, 5, 15);
    expect(await within(tiles()).findByRole('button', { name: /^Fresh ?Main ?New$/ })).toBeInTheDocument();
    expect(within(tiles()).getByRole('button', { name: 'Photo 1' })).toBeInTheDocument();
  });

  it('can try a failed one again', async () => {
    renderView();
    await uploadOne();
    await answerUpload('fail');
    expect(await screen.findByRole('alert')).toHaveTextContent("The photo didn't upload. The connection dropped.");
    await click('Try again');
    await waitFor(() => expect(sent).toHaveLength(2));
    await answerUpload('succeed', 1);
    expect(await screen.findByText('Photo added to Juniper.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('can remove a failed one', async () => {
    renderView();
    await uploadOne();
    await answerUpload('fail');
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Not uploaded')).not.toBeInTheDocument();
  });

  it('has the buttons on the failed tile on desktop', async () => {
    desktop();
    renderView();
    await uploadOne();
    await answerUpload('fail');
    const tile = within((await screen.findByText('Not uploaded')).closest('li')!);
    expect(tile.getByText('The connection dropped.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
    await userEvent.click(tile.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    await answerUpload('fail', 1);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.queryByText('Not uploaded')).not.toBeInTheDocument();
  });

  it.each([
    ['dropped', (files: File[]) => fireEvent.drop(window, { dataTransfer: { types: ['Files'], files } })],
    ['pasted', (files: File[]) => fireEvent.paste(window, { clipboardData: { files } })],
  ])('takes files that are %s on desktop', async (_, give) => {
    desktop();
    renderView();
    await screen.findByRole('button', { name: /Photo 1/ });
    give([file('a.jpg'), file('b.jpg')]);
    expect(await screen.findByRole('dialog', { name: 'New photo · Juniper' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload all 2' })).toBeInTheDocument();
  });
});

describe('PhotosView: changing', () => {
  const openPhoto = async (name: RegExp) => {
    renderView();
    await userEvent.click(await screen.findByRole('button', { name }));
    return within(screen.getByRole('dialog'));
  };

  it('deletes their own photo after asking', async () => {
    const viewer = await openPhoto(/Photo 2/);
    await userEvent.click(viewer.getByRole('button', { name: 'Delete' }));
    expect(viewer.getByText(/^Delete this photo\?/)).toBeInTheDocument();
    await userEvent.click(viewer.getByRole('button', { name: 'Keep it' }));
    expect(animalsApi.deleteImage).not.toHaveBeenCalled();

    await userEvent.click(viewer.getByRole('button', { name: 'Delete' }));
    await userEvent.click(viewer.getByRole('button', { name: 'Delete' }));
    expect(animalsApi.deleteImage).toHaveBeenCalledWith(7, 5, 2);
    expect(await screen.findByText('Photo deleted')).toBeInTheDocument();
    await waitFor(() => expect(tileNames()).toEqual(['Zoomies', 'Photo 1']));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/couldn't be found/)).not.toBeInTheDocument();
  });

  it('stays on another one that they went to while it was deleted', async () => {
    let deleted = () => {};
    vi.mocked(animalsApi.deleteImage).mockImplementation(() => new Promise((resolve) => { deleted = () => resolve({} as never); }));
    const viewer = await openPhoto(/Photo 2/);
    await userEvent.click(viewer.getByRole('button', { name: 'Delete' }));
    await userEvent.click(viewer.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByText('Another photo'));
    await act(async () => deleted());
    expect(address()).toBe('/groups/7/animals/5/photos?photo=1');
  });

  it('does not let them delete what others added', async () => {
    const viewer = await openPhoto(/Zoomies/);
    expect(viewer.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(viewer.queryByRole('button', { name: 'Make main photo' })).not.toBeInTheDocument();
  });

  it('lets a site admin delete what others added', async () => {
    account.isAdmin = true;
    const viewer = await openPhoto(/Zoomies/);
    await userEvent.click(viewer.getByRole('button', { name: 'Delete' }));
    await userEvent.click(viewer.getByRole('button', { name: 'Delete' }));
    expect(animalsApi.deleteVideo).toHaveBeenCalledWith(7, 5, 9);
  });

  it('never deletes the main photo', async () => {
    account.isAdmin = true;
    const viewer = await openPhoto(/Photo 1/);
    expect(viewer.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(viewer.getByText('To delete it, make another photo the main one first.')).toBeInTheDocument();
  });

  it('says what the server says when making it the main photo fails', async () => {
    vi.mocked(animalsApi.setProfilePicture).mockRejectedValue({ isAxiosError: true, response: { data: { error: 'Not allowed' } } });
    const viewer = await openPhoto(/Photo 2/);
    await userEvent.click(viewer.getByRole('button', { name: 'Make main photo' }));
    expect(await screen.findByText('Not allowed')).toBeInTheDocument();
  });
});
