import React, { useRef } from 'react';
import { CameraIcon, CloseIcon } from '../icons';
import { isUnsent, MAX_NOTE_PHOTOS } from './notePhotos';
import type { NotePhoto } from './notePhotos';
import './PhotoField.css';

interface PhotoFieldProps {
  photos: NotePhoto[];
  // Whose photos page the new ones go to as well, or not.
  animalName?: string;
  alsoAdd: boolean;
  disabled: boolean;
  onAdd: (files: File[]) => void;
  onRemove: (key: string) => void;
  onAlsoAdd: (alsoAdd: boolean) => void;
}

// The photos of a note, in their own shape.
const PhotoField: React.FC<PhotoFieldProps> = ({ photos, animalName, alsoAdd, disabled, onAdd, onRemove, onAlsoAdd }) => {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="nl-field" role="group" aria-label="Photos">
      <span className="nl-field__label">Photos <span className="nl-note-photos__optional">(optional)</span></span>
      <input
        ref={inputRef}
        type="file"
        hidden
        multiple
        accept="image/*"
        aria-label="Photos to add"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = ''; // so the same one can be picked again
          onAdd(files);
        }}
      />
      <div className="nl-note-photos">
        {photos.map(({ key, url }, i) => (
          <div key={key} className="nl-note-photos__item">
            <img src={url} alt={`Photo ${i + 1}`} />
            <button type="button" className="nl-note-photos__remove" aria-label={`Remove photo ${i + 1}`} disabled={disabled} onClick={() => onRemove(key)}>
              <CloseIcon />
            </button>
          </div>
        ))}
        {photos.length < MAX_NOTE_PHOTOS && (
          <div className="nl-note-photos__item">
            <button type="button" className="nl-note-photos__add" aria-label="Add photos" disabled={disabled} onClick={() => inputRef.current?.click()}>
              <CameraIcon />
              Add
            </button>
          </div>
        )}
      </div>
      {photos.some(isUnsent) && (
        <label className="nl-note-photos__also">
          <input type="checkbox" checked={alsoAdd} disabled={disabled} onChange={(e) => onAlsoAdd(e.target.checked)} />
          Also add to {animalName ? `${animalName}'s` : "the animal's"} photos
        </label>
      )}
    </div>
  );
};

export default PhotoField;
