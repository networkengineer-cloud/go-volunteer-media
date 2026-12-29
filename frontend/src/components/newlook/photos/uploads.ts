import { useMemo, useSyncExternalStore } from 'react';
import axios from 'axios';
import { animalsApi } from '../../../api/client';
import type { AnimalImage } from '../../../api/client';
import { isSamePerson } from '../../../utils/sessionToken';
import { forgetPhoto, holdPhoto, keepPhoto, keptPhotos } from './keptPhotos';
import type { Picture } from './picture';

// The photos on their way to an animal's page, one after the other. They live
// outside the pages, so that people can go on using the app.
export interface Upload {
  id: string;
  publicId: string;
  groupId: number;
  animalId: number;
  animalName: string;
  caption: string;
  asMain: boolean;
  width: number;
  height: number;
  addedAt: number;
  // To show it.
  url: string;
  status: 'waiting' | 'uploading' | 'failed' | 'done';
  // From 0 to 1.
  progress: number;
  // Why it failed.
  problem?: string;
  // Whether it survives closing the app.
  kept: boolean;
  // Whether the person knows how it ended.
  told: boolean;
  // Once it is there.
  image?: AnimalImage;
  // It is there, but isn't the main photo.
  mainFailed?: boolean;
}

export interface PhotoTarget {
  publicId: string;
  groupId: number;
  animalId: number;
  animalName: string;
}

export interface NewPhoto {
  // From newUploadId, if it was tried before.
  id?: string;
  picture: Picture;
  caption: string;
  asMain: boolean;
}

// Long enough for a slow connection, but not forever on a dead one.
const TIMEOUT_MS = 3 * 60 * 1000;

let uploads: Upload[] = [];
const files = new Map<string, Blob>();
const releases = new Map<string, () => void>();
const listeners = new Set<() => void>();
// Whose sign-in each one was added with.
const tokens = new Map<string, string | null>();
let sending = false;

const publish = (next: Upload[]) => {
  uploads = next;
  listeners.forEach((listener) => listener());
};
const find = (id: string) => uploads.find((upload) => upload.id === id);
const update = (id: string, changes: Partial<Upload>) =>
  publish(uploads.map((upload) => (upload.id === id ? { ...upload, ...changes } : upload)));

// The server knows an upload by its id, so that trying it again doesn't add the
// photo twice when only the answer got lost.
export const newUploadId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

// So that no other tab sends it too.
async function hold(id: string) {
  if (releases.has(id)) return;
  const release = await holdPhoto(id);
  if (release) releases.set(id, release);
}
function letGo(id: string) {
  releases.get(id)?.();
  releases.delete(id);
}

// Why a photo wasn't uploaded, for people.
export function whyNot(error: unknown): string {
  if (axios.isAxiosError(error)) {
    if (!error.response) return 'The connection dropped.';
    const problem = error.response.data?.error;
    if (typeof problem === 'string' && problem) return `${problem.charAt(0).toUpperCase()}${problem.slice(1).replace(/\.$/, '')}.`;
  }
  return 'Something went wrong.';
}

async function send(upload: Upload) {
  const { id, groupId, animalId, caption, asMain } = upload;
  const file = new File([files.get(id)!], 'photo.jpg', { type: 'image/jpeg' });
  let image: AnimalImage;
  try {
    ({ data: image } = await animalsApi.uploadImageToGallery(groupId, animalId, file, caption || undefined, {
      timeout: TIMEOUT_MS,
      uploadKey: id,
      onProgress: (progress) => update(id, { progress }),
    }));
  } catch (error) {
    console.error('Failed to upload the photo:', error);
    update(id, { status: 'failed', problem: whyNot(error), told: false });
    return;
  }
  files.delete(id); // also tells add() that it doesn't need keeping any more
  await forgetPhoto(id);
  let mainFailed = false;
  if (asMain) {
    try {
      if (!isSamePerson(tokens.get(id) ?? null, localStorage.getItem('token'))) throw new Error('Someone else is signed in now');
      image = (await animalsApi.setProfilePicture(groupId, animalId, image.id)).data.image;
    } catch (error) {
      console.error('Failed to set the main photo:', error);
      mainFailed = true;
    }
  }
  letGo(id);
  tokens.delete(id);
  update(id, { status: 'done', progress: 1, image, mainFailed, told: false });
}

async function sendAll() {
  if (sending) return;
  sending = true;
  try {
    for (;;) {
      const next = uploads.find((upload) => upload.status === 'waiting');
      if (!next) return;
      // Someone else may be signed in by now. It then waits for its owner.
      if (!isSamePerson(tokens.get(next.id) ?? null, localStorage.getItem('token'))) {
        update(next.id, { status: 'failed', problem: 'You were signed out.', told: true });
        continue;
      }
      update(next.id, { status: 'uploading', progress: 0, problem: undefined });
      await send(next);
    }
  } finally {
    sending = false;
  }
}

async function add(target: PhotoTarget, photos: NewPhoto[], changes: Partial<Upload>) {
  const added = photos.filter(({ id }) => !id || !find(id)).map(({ id = newUploadId(), picture, caption, asMain }): Upload => {
    files.set(id, picture.blob);
    ofNotes.delete(id);
    tokens.set(id, localStorage.getItem('token'));
    return {
      ...target, id, caption, asMain, width: picture.width, height: picture.height, addedAt: Date.now(),
      url: URL.createObjectURL(picture.blob), status: 'waiting', progress: 0, kept: false, told: false, ...changes,
    };
  });
  // The ones that went well before make place, so that the message is about these.
  uploads.filter((u) => u.status === 'done' && u.animalId === target.animalId).forEach((u) => URL.revokeObjectURL(u.url));
  publish([...uploads.filter((u) => u.status !== 'done' || u.animalId !== target.animalId), ...added]);
  if (!changes.status) sendAll();

  for (const { id, caption, asMain, width, height, addedAt } of added) {
    await hold(id);
    const stillHere = () => files.has(id);
    if (stillHere() && await keepPhoto({ ...target, id, caption, asMain, width, height, addedAt, data: await files.get(id)!.arrayBuffer() })) {
      if (stillHere()) update(id, { kept: true });
      else await forgetPhoto(id); // it went through, or was removed, meanwhile
    }
    if (!stillHere()) letGo(id);
  }
}

export const addUploads = (target: PhotoTarget, photos: NewPhoto[]) => add(target, photos, {});

// Photos that were already tried, with a session. `told` says that the person knows.
export const addFailedUploads = (target: PhotoTarget, photos: NewPhoto[], problem: string, told = true) =>
  add(target, photos, { status: 'failed', problem, told });

// Those of notes that are being sent.
const ofNotes = new Set<string>();
const isNeeded = (id: string) => ofNotes.has(id) || files.has(id);
// Some browsers' storage doesn't answer at times. The note is sent all the same.
const KEEPING_MS = 2000;

// Keeps the photos that go with a note while it is being sent: the app may be
// closed meanwhile, or their login end, which leaves no time to keep them then.
// They are found again as uploads that failed. Until then this tab holds them, for
// addFailedUploads to take over or forgetSent to end.
export async function keepWhileSending(target: PhotoTarget, photos: (NewPhoto & { id: string })[]) {
  photos.forEach(({ id }) => ofNotes.add(id));
  const keepAll = async () => {
    for (const { id, picture, caption, asMain } of photos) {
      try {
        if (!isNeeded(id)) continue; // sent before its turn came
        await hold(id);
        const { blob, width, height } = picture;
        await keepPhoto({ ...target, id, caption, asMain, width, height, addedAt: Date.now(), data: await blob.arrayBuffer() });
      } catch (error) {
        console.error("Couldn't keep the photo on this device:", error);
      }
      if (!isNeeded(id)) await forgetSent([id]);
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([keepAll(), new Promise((resolve) => { timer = setTimeout(resolve, KEEPING_MS); })]);
  clearTimeout(timer);
}

export async function forgetSent(ids: string[]) {
  ids.forEach((id) => ofNotes.delete(id));
  for (const id of ids) {
    if (isNeeded(id)) continue; // tried again meanwhile
    await forgetPhoto(id);
    if (!isNeeded(id)) letGo(id);
  }
}

export function retryUploads(ids: string[]) {
  const again = uploads.filter((upload) => ids.includes(upload.id) && upload.status === 'failed');
  again.forEach(({ id }) => {
    tokens.set(id, localStorage.getItem('token'));
    update(id, { status: 'waiting', progress: 0 });
  });
  sendAll();
}

export function removeUploads(ids: string[]) {
  const removed = uploads.filter((upload) => ids.includes(upload.id) && upload.status !== 'uploading');
  removed.forEach(({ id, url }) => {
    if (files.delete(id)) forgetPhoto(id);
    letGo(id);
    tokens.delete(id);
    URL.revokeObjectURL(url);
  });
  publish(uploads.filter((upload) => !removed.includes(upload)));
}

export const markTold = (ids: string[]) =>
  publish(uploads.map((upload) => (ids.includes(upload.id) ? { ...upload, told: true } : upload)));

let restoredFor: string | null = null;

// Brings back what an earlier visit couldn't upload. Not by itself: the person
// may have uploaded it some other way since.
export async function restoreUploads(publicId: string) {
  if (restoredFor === publicId) return;
  restoredFor = publicId;
  const held = new Map<string, () => void>();
  for (const { id } of await keptPhotos(publicId)) {
    const release = find(id) || releases.has(id) ? null : await holdPhoto(id);
    if (release) held.set(id, release); // or else another tab is at it
  }
  if (held.size === 0) return;
  const restored: Upload[] = [];
  // Once more, now that no other tab can finish one meanwhile.
  for (const { data, ...photo } of await keptPhotos(publicId)) {
    const release = held.get(photo.id);
    if (!release) continue;
    held.delete(photo.id);
    releases.set(photo.id, release);
    const blob = new Blob([data], { type: 'image/jpeg' });
    files.set(photo.id, blob);
    restored.push({
      ...photo, url: URL.createObjectURL(blob), status: 'failed', progress: 0, kept: true, told: false,
      problem: 'The app was closed before it went through.',
    });
  }
  held.forEach((release) => release());
  if (restored.length > 0) publish([...restored.sort((a, b) => a.addedAt - b.addedAt), ...uploads]);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

// What this person has on the way, oldest first.
export function useUploads(publicId: string | undefined): Upload[] {
  const all = useSyncExternalStore(subscribe, () => uploads);
  return useMemo(() => all.filter((upload) => upload.publicId === publicId), [all, publicId]);
}
