import type { AnimalComment } from '../api/client';

// All images of a note. The API lists them only when there are several.
export const noteImages = ({ image_url, image_urls }: Pick<AnimalComment, 'image_urls'> & { image_url?: string }): string[] =>
  image_urls ?? (image_url ? [image_url] : []);
