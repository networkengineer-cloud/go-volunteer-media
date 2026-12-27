import React, { useRef, useState } from 'react';
import { animalsApi } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { CameraIcon } from '../icons';
import { makePicture } from '../photos/picture';
import type { Picture } from '../photos/picture';
import { whyNot } from '../photos/uploads';
import PickPhotoSheet from './PickPhotoSheet';
import Section from './Section';

const TYPES = ['image/jpeg', 'image/png', 'image/gif'];
const MAX_MB = 10;
const TIMEOUT_MS = 60 * 1000;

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
  const toast = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [picking, setPicking] = useState(false);

  const upload = async (file: File) => {
    if (!TYPES.includes(file.type)) {
      toast.showError('That file type is not supported. Pick a JPG, PNG or GIF.');
      return;
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      toast.showError(`That photo is too big. It can be ${MAX_MB} MB at most.`);
      return;
    }
    onUploading(true);
    try {
      let picture: Picture;
      try {
        picture = await makePicture(file);
      } catch (error) {
        console.error('Failed to read the photo:', error);
        toast.showError("That photo can't be opened. Try another one.");
        return;
      }
      const { data } = await animalsApi.uploadImage(new File([picture.blob], 'photo.jpg', { type: 'image/jpeg' }), { timeout: TIMEOUT_MS });
      onChange(data.url);
    } catch (error) {
      console.error('Failed to upload the photo:', error);
      toast.showError(`The photo wasn't added. ${whyNot(error)}`);
    } finally {
      onUploading(false);
    }
  };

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
            accept={TYPES.join(',')}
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
          {animalId !== undefined && (
            <button type="button" className="nl-button" disabled={uploading} onClick={() => setPicking(true)}>
              Pick from {name}'s photos
            </button>
          )}
          {!imageUrl && <span className="nl-field__hint">Photos stay whole. JPG, PNG or GIF, up to {MAX_MB} MB.</span>}
        </div>
      </div>
      {animalId !== undefined && picking && (
        <PickPhotoSheet
          groupId={groupId}
          animalId={animalId}
          name={name}
          chosen={imageUrl}
          onPick={(url) => {
            onChange(url);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </Section>
  );
};

export default PhotoSection;
