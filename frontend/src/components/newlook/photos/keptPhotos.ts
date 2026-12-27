// Photos on their way to the server, kept on this device until they are there:
// a phone can lose its connection, or close the app in the background. By
// person, because volunteers share devices.

export interface KeptPhoto {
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
  // Not a Blob, which Safari can't always store.
  data: ArrayBuffer;
}

const STORE = 'photos';

const open = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('unsentPhotos', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

async function inStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

// False if this browser has no room for it, or doesn't keep anything.
export async function keepPhoto(photo: KeptPhoto): Promise<boolean> {
  try {
    await inStore('readwrite', (store) => store.put(photo));
    return true;
  } catch (error) {
    console.error("Couldn't keep the photo on this device:", error);
    return false;
  }
}

export async function forgetPhoto(id: string): Promise<void> {
  try {
    await inStore('readwrite', (store) => store.delete(id));
  } catch (error) {
    console.error("Couldn't remove the photo from this device:", error);
  }
}

// How long a photo waits on a shared device for someone who doesn't come back.
const OTHERS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

export async function keptPhotos(publicId: string): Promise<KeptPhoto[]> {
  try {
    const all = await inStore<KeptPhoto[]>('readonly', (store) => store.getAll());
    const mine = all.filter((photo) => photo.publicId === publicId);
    const old = all.filter((photo) => !mine.includes(photo) && photo.addedAt < Date.now() - OTHERS_KEPT_MS);
    await Promise.all(old.map(({ id }) => forgetPhoto(id)));
    return mine;
  } catch (error) {
    console.error("Couldn't look for photos on this device:", error);
    return [];
  }
}

// Holds a photo for this tab, so that no other tab sends it too, until the
// returned function is called or the tab is gone. Null if another tab has it.
export async function holdPhoto(id: string): Promise<(() => void) | null> {
  if (!navigator.locks) return () => {};
  return new Promise((resolve) => {
    navigator.locks
      .request(`unsentPhoto:${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => resolve(() => {}));
  });
}
