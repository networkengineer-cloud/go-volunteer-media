import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { KeptPhoto } from './keptPhotos';

const api = vi.hoisted(() => ({ uploadImageToGallery: vi.fn(), setProfilePicture: vi.fn() }));
const kept = vi.hoisted(() => ({ keepPhoto: vi.fn(), forgetPhoto: vi.fn(), holdPhoto: vi.fn(), keptPhotos: vi.fn() }));
vi.mock('../../../api/client', () => ({ animalsApi: api }));
vi.mock('./keptPhotos', () => kept);

type Progress = { onProgress: (fraction: number) => void };

let uploads: typeof import('./uploads');
// The uploads that the server hasn't answered yet, in the order they were sent.
let sent: { caption?: string; progress: Progress['onProgress']; succeed: (id: number) => void; fail: (error?: unknown) => void }[];

const token = (userId: number) => `x.${btoa(JSON.stringify({ user_id: userId }))}.x`;
const target = { publicId: 'me', groupId: 7, animalId: 5, animalName: 'Juniper' };
const photo = (caption: string, asMain = false) => ({
  picture: { blob: new Blob([caption], { type: 'image/jpeg' }), width: 30, height: 40 }, caption, asMain,
});
const mine = (publicId = 'me') => renderHook(() => uploads.useUploads(publicId)).result;
const statuses = (result: ReturnType<typeof mine>) => result.current.map(({ caption, status }) => `${caption} ${status}`);
// Not returned: it only settles once the copies are kept.
const add = (...photos: ReturnType<typeof photo>[]) => act(async () => {
  void uploads.addUploads(target, photos);
});

beforeEach(async () => {
  // jsdom's Blob can't be read this way.
  Blob.prototype.arrayBuffer ??= () => Promise.resolve(new ArrayBuffer(1));
  URL.createObjectURL = vi.fn(() => `blob:${Math.random()}`);
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.setItem('token', token(1));
  sent = [];
  api.uploadImageToGallery.mockImplementation((_g, _a, _file, caption: string | undefined, options: Progress) =>
    new Promise((resolve, reject) => {
      sent.push({
        caption,
        progress: options.onProgress,
        succeed: (id) => resolve({ data: { id, caption } }),
        fail: (error = new Error('offline')) => reject(error),
      });
    }));
  api.setProfilePicture.mockImplementation((_g, _a, id) => Promise.resolve({ data: { message: 'Updated', image: { id, is_profile_picture: true } } }));
  kept.keepPhoto.mockResolvedValue(true);
  kept.forgetPhoto.mockResolvedValue(undefined);
  kept.holdPhoto.mockResolvedValue(() => {});
  kept.keptPhotos.mockResolvedValue([]);
  // The list lives in the module.
  vi.resetModules();
  uploads = await import('./uploads');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('uploading', () => {
  it('sends the photos one after the other and tells how far it is', async () => {
    const list = mine();
    await add(photo('one'), photo('two'));
    expect(sent.map((s) => s.caption)).toEqual(['one']);
    expect(statuses(list)).toEqual(['one uploading', 'two waiting']);

    act(() => sent[0].progress(0.4));
    expect(list.current[0].progress).toBe(0.4);

    await act(async () => sent[0].succeed(11));
    await waitFor(() => expect(statuses(list)).toEqual(['one done', 'two uploading']));
    expect(list.current[0]).toMatchObject({ progress: 1, image: { id: 11 }, told: false });
    await act(async () => sent[1].succeed(12));
    await waitFor(() => expect(statuses(list)).toEqual(['one done', 'two done']));
    expect(api.setProfilePicture).not.toHaveBeenCalled();
  });

  it('keeps a failed one with its problem, goes on, and can try it again', async () => {
    const list = mine();
    await add(photo('one'), photo('two'));
    await act(async () => sent[0].fail({ isAxiosError: true, response: { data: { error: 'file too large.' } } }));
    await waitFor(() => expect(statuses(list)).toEqual(['one failed', 'two uploading']));
    expect(list.current[0].problem).toBe('File too large.');
    await act(async () => sent[1].succeed(12));

    act(() => uploads.retryUploads([list.current[0].id]));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2].caption).toBe('one');
    await act(async () => sent[2].succeed(11));
    await waitFor(() => expect(statuses(list)).toEqual(['one done', 'two done']));
  });

  it.each([
    ['no answer', { isAxiosError: true }, 'The connection dropped.'],
    ['an answer without a reason', { isAxiosError: true, response: { data: {} } }, 'Something went wrong.'],
  ])('says why after %s', async (_, error, problem) => {
    const list = mine();
    await add(photo('one'));
    await act(async () => sent[0].fail(error));
    await waitFor(() => expect(list.current[0].problem).toBe(problem));
  });

  it('removes one that waits or failed, but not the one being sent', async () => {
    const list = mine();
    await add(photo('one'), photo('two'));
    const [first, second] = list.current;
    act(() => uploads.removeUploads([first.id, second.id]));
    expect(statuses(list)).toEqual(['one uploading']);
    expect(kept.forgetPhoto).toHaveBeenCalledWith(second.id);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(second.url);

    await act(async () => sent[0].fail());
    act(() => uploads.removeUploads([first.id]));
    expect(list.current).toEqual([]);
    expect(kept.forgetPhoto).toHaveBeenCalledWith(first.id);
    expect(sent).toHaveLength(1);
  });

  it('sends it under the same key when tried again, also one that a note tried before', async () => {
    const list = mine();
    await add(photo('one'));
    await act(async () => sent[0].fail());
    act(() => uploads.retryUploads([list.current[0].id]));
    await waitFor(() => expect(sent).toHaveLength(2));
    await act(async () => sent[1].succeed(11));
    await act(() => uploads.addFailedUploads(target, [{ ...photo('two'), id: 'tried-5' }], 'offline'));
    await act(() => uploads.addFailedUploads(target, [{ ...photo('two'), id: 'tried-5' }], 'offline')); // the same one
    expect(list.current.filter(({ caption }) => caption === 'two')).toHaveLength(1);
    act(() => uploads.retryUploads(['tried-5']));
    await waitFor(() => expect(sent).toHaveLength(3));
    const keys = api.uploadImageToGallery.mock.calls.map(([, , , , options]) => options.uploadKey);
    expect(keys).toEqual([keys[0], keys[0], 'tried-5']);
    expect(keys[0]).toBeTruthy();
    await act(async () => sent[2].succeed(12));
  });

  it('makes it the main photo when asked', async () => {
    const list = mine();
    await add(photo('one', true));
    await act(async () => sent[0].succeed(11));
    await waitFor(() => expect(list.current[0].status).toBe('done'));
    expect(api.setProfilePicture).toHaveBeenCalledWith(7, 5, 11);
    expect(list.current[0]).toMatchObject({ mainFailed: false, image: { id: 11, is_profile_picture: true } });
  });

  it('does not make it the main photo once someone else is signed in', async () => {
    const list = mine();
    await add(photo('one', true));
    localStorage.setItem('token', token(2));
    await act(async () => sent[0].succeed(11));
    await waitFor(() => expect(list.current[0]).toMatchObject({ status: 'done', mainFailed: true }));
    expect(api.setProfilePicture).not.toHaveBeenCalled();
  });

  it('does not upload twice when only making it the main photo failed', async () => {
    api.setProfilePicture.mockRejectedValue(new Error('offline'));
    const list = mine();
    await add(photo('one', true));
    await act(async () => sent[0].succeed(11));
    await waitFor(() => expect(list.current[0]).toMatchObject({ status: 'done', mainFailed: true, image: { id: 11 } }));
    act(() => uploads.retryUploads([list.current[0].id]));
    expect(sent).toHaveLength(1);
  });

  it('sends nothing once someone else is signed in', async () => {
    const list = mine();
    await add(photo('one'), photo('two'));
    localStorage.setItem('token', token(2));
    await act(async () => sent[0].succeed(11));
    await waitFor(() => expect(statuses(list)).toEqual(['one done', 'two failed']));
    expect(list.current[1].problem).toBe('You were signed out.');
    expect(sent).toHaveLength(1);
  });

  it('gives each person only their own', async () => {
    const list = mine();
    const theirs = mine('sam');
    await add(photo('one'));
    expect(statuses(list)).toEqual(['one uploading']);
    expect(theirs.current).toEqual([]);
    await act(async () => sent[0].succeed(11));
  });
});

describe('keeping on the device', () => {
  it('keeps each photo until it is uploaded', async () => {
    const list = mine();
    await add(photo('one'));
    await waitFor(() => expect(list.current[0].kept).toBe(true));
    expect(kept.keepPhoto).toHaveBeenCalledWith(expect.objectContaining({ publicId: 'me', animalId: 5, caption: 'one' }));
    expect(kept.forgetPhoto).not.toHaveBeenCalled();
    await act(async () => sent[0].succeed(11));
    await waitFor(() => expect(kept.forgetPhoto).toHaveBeenCalledWith(list.current[0].id));
  });

  it('forgets a copy that was only kept after the photo went through', async () => {
    let finishKeeping!: (ok: boolean) => void;
    kept.keepPhoto.mockImplementation(() => new Promise((resolve) => { finishKeeping = resolve; }));
    const release = vi.fn();
    kept.holdPhoto.mockResolvedValue(release);
    const list = mine();
    await add(photo('one'));
    await waitFor(() => expect(kept.keepPhoto).toHaveBeenCalled());
    await act(async () => sent[0].succeed(11));
    await waitFor(() => expect(list.current[0].status).toBe('done'));
    kept.forgetPhoto.mockClear();

    await act(async () => finishKeeping(true));
    expect(kept.forgetPhoto).toHaveBeenCalledWith(list.current[0].id);
    expect(release).toHaveBeenCalled();
  });
});

describe('the photos of a note being sent', () => {
  const photo = (id: string) => ({ id, picture: { blob: new Blob(['x']), width: 4, height: 3 }, caption: '', asMain: false });

  it('are kept and held until they are sent', async () => {
    const release = vi.fn();
    kept.holdPhoto.mockResolvedValue(release);
    await uploads.keepWhileSending(target, [photo('a'), photo('b')]);
    expect(kept.keepPhoto.mock.calls.map(([{ id }]) => id)).toEqual(['a', 'b']);
    await uploads.forgetSent(['a']);
    expect(kept.forgetPhoto.mock.calls).toEqual([['a']]);
    expect(release).toHaveBeenCalledOnce();
  });

  it('stay held when they are listed as failed, and are not listed while being sent', async () => {
    const release = vi.fn();
    kept.holdPhoto.mockResolvedValue(release);
    await uploads.keepWhileSending(target, [photo('a')]);
    const list = mine();
    kept.keptPhotos.mockResolvedValue([{ ...target, ...photo('a'), width: 4, height: 3, addedAt: 1, data: new ArrayBuffer(1) }]);
    await act(() => uploads.restoreUploads('me'));
    expect(list.current).toEqual([]);

    await act(() => uploads.addFailedUploads(target, [photo('a')], 'The connection dropped.'));
    expect(statuses(list)).toHaveLength(1);
    expect(kept.holdPhoto).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();
  });

  it('stay kept when they are needed again while an earlier try is being forgotten', async () => {
    const both = [photo('a'), photo('b')];
    await uploads.keepWhileSending(target, both);
    let answer = () => {};
    kept.forgetPhoto.mockImplementationOnce(() => new Promise<void>((resolve) => { answer = resolve; }));
    const forgetting = uploads.forgetSent(['a', 'b']);
    await uploads.keepWhileSending(target, [photo('b')]);
    await act(() => uploads.addFailedUploads(target, [photo('b')], 'The connection dropped.'));
    answer();
    await forgetting;
    expect(kept.forgetPhoto.mock.calls).toEqual([['a']]);
  });

  it('do not hold up the note when the storage does not answer, and leave no copy later', async () => {
    let answer = () => {};
    kept.keepPhoto.mockImplementation(() => new Promise((resolve) => { answer = () => resolve(true); }));
    vi.useFakeTimers();
    try {
      let goesOn = false;
      uploads.keepWhileSending(target, [photo('a')]).then(() => { goesOn = true; });
      await vi.advanceTimersByTimeAsync(1900);
      expect(goesOn).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(goesOn).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    await uploads.forgetSent(['a']);
    kept.forgetPhoto.mockClear();
    answer();
    await waitFor(() => expect(kept.forgetPhoto).toHaveBeenCalledWith('a'));
  });
});

describe('restoreUploads', () => {
  const stored = (id: string, addedAt: number): KeptPhoto => ({
    ...target, id, addedAt, caption: id, asMain: false, width: 30, height: 40, data: new ArrayBuffer(1),
  });

  it('brings back what was kept, without sending it by itself', async () => {
    kept.keptPhotos.mockResolvedValue([stored('later', 2), stored('earlier', 1)]);
    const list = mine();
    await act(() => uploads.restoreUploads('me'));
    expect(statuses(list)).toEqual(['earlier failed', 'later failed']);
    expect(list.current[0]).toMatchObject({ problem: 'The app was closed before it went through.', kept: true, told: false });
    expect(sent).toHaveLength(0);

    act(() => uploads.retryUploads(['earlier']));
    await waitFor(() => expect(sent.map((s) => s.caption)).toEqual(['earlier']));
    await act(async () => sent[0].succeed(11));
  });

  it('leaves the ones that another tab holds', async () => {
    kept.keptPhotos.mockResolvedValue([stored('theirs', 1), stored('free', 2)]);
    kept.holdPhoto.mockImplementation((id: string) => Promise.resolve(id === 'theirs' ? null : () => {}));
    const list = mine();
    await act(() => uploads.restoreUploads('me'));
    expect(statuses(list)).toEqual(['free failed']);
  });
});
