import { useToast } from '../../../hooks/useToast';
import { makePicture } from './picture';
import type { Edits, Picture } from './picture';
import { whyNot } from './uploads';

export const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
export const PICTURE_MAX_MB = 10;
const TIMEOUT_MS = 60 * 1000;

type Send = (file: File, options: { timeout: number }) => Promise<{ data: { url: string } }>;

// Uploads a picture that a form uses once it is saved, and gives its address,
// or nothing after telling what went wrong.
export function usePictureUpload(send: Send) {
  const toast = useToast();
  return async (file: File, edits?: Edits): Promise<string | undefined> => {
    if (!PICTURE_TYPES.includes(file.type)) {
      toast.showError('That file type is not supported. Pick a JPG, PNG, GIF or WebP.');
      return;
    }
    if (file.size > PICTURE_MAX_MB * 1024 * 1024) {
      toast.showError(`That photo is too big. It can be ${PICTURE_MAX_MB} MB at most.`);
      return;
    }
    let picture: Picture;
    try {
      picture = await makePicture(file, edits);
    } catch (error) {
      console.error('Failed to read the photo:', error);
      toast.showError("That photo can't be opened. Try another one.");
      return;
    }
    try {
      const { data } = await send(new File([picture.blob], 'photo.jpg', { type: 'image/jpeg' }), { timeout: TIMEOUT_MS });
      return data.url;
    } catch (error) {
      console.error('Failed to upload the photo:', error);
      toast.showError(`The photo wasn't added. ${whyNot(error)}`);
    }
  };
}
