import { beforeEach, describe, expect, it, vi } from 'vitest';
import { animalsApi } from '../../../api/client';
import { noteImages } from '../../../utils/noteImages';
import { uploadNotePhotos } from './notePhotos';
import type { NotePhoto } from './notePhotos';

vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return { ...actual, animalsApi: { ...actual.animalsApi, uploadImage: vi.fn(), uploadImageToGallery: vi.fn() } };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const added = (key: string): NotePhoto => ({ key, url: `blob:${key}`, picture: { blob: new Blob([key]), width: 1, height: 1 } });
const kept = (url: string): NotePhoto => ({ key: url, url });
const to = { groupId: 7, animalId: 5 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('noteImages', () => {
  it('lists all the photos of a note, however the API sends them', () => {
    expect(noteImages({})).toEqual([]);
    expect(noteImages({ image_url: '' })).toEqual([]);
    expect(noteImages({ image_url: '/a' })).toEqual(['/a']);
    expect(noteImages({ image_url: '/a', image_urls: ['/a', '/b'] })).toEqual(['/a', '/b']);
  });
});

describe('uploadNotePhotos', () => {
  it("keeps the order, and uploads the new ones to the animal's photos", async () => {
    vi.mocked(animalsApi.uploadImageToGallery)
      .mockImplementationOnce(() => answer({ image_url: '/one' }))
      .mockImplementationOnce(() => answer({ image_url: '/two' }));
    const onNext = vi.fn();
    const result = await uploadNotePhotos([added('a'), kept('/old'), added('b')], to, new Map(), () => true, onNext);
    expect(result).toEqual({ urls: ['/one', '/old', '/two'], failed: [], problem: '' });
    expect(onNext.mock.calls).toEqual([[1], [2]]);
    expect(animalsApi.uploadImageToGallery).toHaveBeenCalledWith(7, 5, expect.any(File), undefined, expect.anything());
    expect(animalsApi.uploadImage).not.toHaveBeenCalled();
  });

  it('uses the plain upload without an animal', async () => {
    vi.mocked(animalsApi.uploadImage).mockImplementation(() => answer({ url: '/plain' }));
    const result = await uploadNotePhotos([added('a')], null, new Map(), () => true, () => {});
    expect(result.urls).toEqual(['/plain']);
    expect(animalsApi.uploadImageToGallery).not.toHaveBeenCalled();
  });

  it('goes on after a failure, and only sends what is not there when tried again', async () => {
    const upload = vi.mocked(animalsApi.uploadImageToGallery);
    upload
      .mockImplementationOnce(() => answer({ image_url: '/one' }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(() => answer({ image_url: '/three' }));
    const photos = [added('a'), added('b'), added('c')];
    const there = new Map<string, string>();

    const first = await uploadNotePhotos(photos, to, there, () => true, () => {});
    expect(first).toEqual({ urls: ['/one', '/three'], failed: [photos[1]], problem: 'Something went wrong.' });

    upload.mockClear();
    upload.mockImplementationOnce(() => answer({ image_url: '/two' }));
    const second = await uploadNotePhotos(photos, to, there, () => true, () => {});
    expect(second).toEqual({ urls: ['/one', '/two', '/three'], failed: [], problem: '' });
    expect(upload).toHaveBeenCalledOnce();
  });

  it('stops when someone else is signed in by then', async () => {
    const upload = vi.mocked(animalsApi.uploadImageToGallery).mockImplementation(() => answer({ image_url: '/one' }));
    await expect(uploadNotePhotos([added('a'), added('b')], to, new Map(), () => upload.mock.calls.length < 1, () => {})).rejects.toThrow();
    expect(upload).toHaveBeenCalledOnce();
  });
});
