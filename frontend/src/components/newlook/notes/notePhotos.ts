import type { AnimalComment } from '../../../api/client';
import { animalsApi } from '../../../api/client';
import { whyNot } from '../photos/uploads';
import type { Picture } from '../photos/picture';

export const MAX_NOTE_PHOTOS = 10; // the API's limit
const TIMEOUT_MS = 60 * 1000;

// A photo in the form for a note: one that the note has already, or a new one.
export interface NotePhoto {
  key: string;
  // To show it. The note's own have the address on the server.
  url: string;
  picture?: Picture;
}

export const isUnsent = (photo: NotePhoto) => photo.picture !== undefined;

// All photos of a note. The API lists them only when there are several.
export const noteImages = ({ image_url, image_urls }: Pick<AnimalComment, 'image_urls'> & { image_url?: string }): string[] =>
  image_urls ?? (image_url ? [image_url] : []);

interface Uploaded {
  // The photos that are there, in their order.
  urls: string[];
  failed: NotePhoto[];
  problem: string;
}

// Uploads the new ones, one after the other. `there` remembers them by where
// they went, for when saving the note itself fails and is tried again.
export async function uploadNotePhotos(
  photos: NotePhoto[],
  to: { groupId: number; animalId: number } | null, // the animal's photos page, or only the note
  there: Map<string, string>,
  onNext: (nth: number) => void,
): Promise<Uploaded> {
  const result: Uploaded = { urls: [], failed: [], problem: '' };
  let nth = 0;
  for (const photo of photos) {
    if (!photo.picture) {
      result.urls.push(photo.url);
      continue;
    }
    nth += 1;
    const place = `${photo.key} ${to ? to.animalId : 'note'}`;
    let url = there.get(place);
    if (!url) {
      onNext(nth);
      const file = new File([photo.picture.blob], 'photo.jpg', { type: 'image/jpeg' });
      try {
        url = to
          ? (await animalsApi.uploadImageToGallery(to.groupId, to.animalId, file, undefined, { timeout: TIMEOUT_MS })).data.image_url
          : (await animalsApi.uploadImage(file, { timeout: TIMEOUT_MS })).data.url;
        there.set(place, url);
      } catch (error) {
        console.error('Failed to upload a photo of the note:', error);
        result.failed.push(photo);
        result.problem = whyNot(error);
        continue;
      }
    }
    result.urls.push(url);
  }
  return result;
}
