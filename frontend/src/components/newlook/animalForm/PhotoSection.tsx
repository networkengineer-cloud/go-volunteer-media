import React, { useCallback, useRef, useState } from 'react';
import { animalsApi } from '../../../api/client';
import { CameraIcon } from '../icons';
import EditPhotoSheet from '../photos/EditPhotoSheet';
import { NO_EDITS } from '../photos/picture';
import type { Edits } from '../photos/picture';
import PickPhotoSheet from '../photos/PickPhotoSheet';
import { PICTURE_MAX_MB, PICTURE_TYPES, usePictureUpload } from '../photos/usePictureUpload';
import Section from './Section';

interface PhotoSectionProps {
  groupId: number;
  // Undefined for a new one, which has no photos to pick from.
  animalId?: number;
  name: string;
  imageUrl: string;
  uploading: boolean;
  onUploading: (uploading: boolean) => void;
  onChange: (imageUrl: string) => void;
}

const PhotoSection: React.FC<PhotoSectionProps> = ({ groupId, animalId, name, imageUrl, uploading, onUploading, onChange }) => {
  const send = usePictureUpload(animalsApi.uploadImage);
  const inputRef = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);
  // The original of the one that was added here, so that editing it again
  // doesn't start from a cropped one.
  const [added, setAdded] = useState<{ file: File; edits: Edits; url: string } | null>(null);
  const [editing, setEditing] = useState(false);

  const upload = async (file: File, edits: Edits = NO_EDITS) => {
    onUploading(true);
    const url = await send(file, edits);
    if (url) {
      setAdded({ file, edits, url });
      onChange(url);
    }
    onUploading(false);
    return url !== undefined;
  };

  // The ones on the animal's photos page.
  const loadPhotos = useCallback(async () => {
    if (animalId === undefined) return [];
    const { data } = await animalsApi.getImages(groupId, animalId);
    return data.map(({ id, image_url, caption }, i) => ({ id, url: image_url, alt: caption || `Photo ${i + 1}` }));
  }, [groupId, animalId]);

  return (
    <Section title="Photo">
      <div className="nl-animal-form__photo-row">
        {imageUrl
          ? <img className="nl-animal-form__photo" src={imageUrl} alt="The main photo" />
          : <span className="nl-animal-form__photo">No photo</span>}
        <div className="nl-animal-form__photo-actions">
          {imageUrl && <span className="nl-field__hint">This photo shows on cards and the feed.</span>}
          <input
            ref={inputRef}
            type="file"
            hidden
            accept={PICTURE_TYPES.join(',')}
            aria-label="Photo"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ''; // so the same one can be picked again
              if (file) upload(file);
            }}
          />
          <button type="button" className="nl-button" disabled={uploading} onClick={() => inputRef.current?.click()}>
            <CameraIcon />
            {uploading ? 'Adding photo…' : imageUrl ? 'Change photo' : 'Take or pick a photo'}
          </button>
          {added && added.url === imageUrl && (
            <button type="button" className="nl-button" disabled={uploading} onClick={() => setEditing(true)}>Edit photo</button>
          )}
          {animalId !== undefined && (
            <button type="button" className="nl-button" disabled={uploading} onClick={() => setPicking(true)}>
              Pick from {name}'s photos
            </button>
          )}
          {!imageUrl && <span className="nl-field__hint">Photos stay whole. JPG, PNG, GIF or WebP, up to {PICTURE_MAX_MB} MB.</span>}
        </div>
      </div>
      {animalId !== undefined && picking && (
        <PickPhotoSheet
          title={`${name}'s photos`}
          load={loadPhotos}
          none={`${name} has no photos yet.`}
          chosen={imageUrl}
          onPick={(url) => {
            onChange(url);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
      {editing && added && (
        <EditPhotoSheet
          file={added.file}
          edits={added.edits}
          onDone={(edits) => upload(added.file, edits)}
          onClose={() => setEditing(false)}
        />
      )}
    </Section>
  );
};

export default PhotoSection;
