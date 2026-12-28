import React, { useCallback, useRef, useState } from 'react';
import { animalsApi, groupsApi } from '../../../../api/client';
import PickPhotoSheet from '../../photos/PickPhotoSheet';
import { PICTURE_TYPES, usePictureUpload } from '../../photos/usePictureUpload';

interface PictureFieldProps {
  title: string;
  hint: string;
  shape: 'card' | 'banner';
  url: string;
  // Of the group whose animals' photos can be used too.
  animalsOf?: number;
  busy: boolean;
  onUploading: (uploading: boolean) => void;
  onChange: (url: string) => void;
}

// What the server gives a new group. There is no such picture.
const NO_BANNER = '/default-hero.svg';

const PictureField: React.FC<PictureFieldProps> = ({ title, hint, shape, url, animalsOf, busy, onUploading, onChange }) => {
  const send = usePictureUpload(groupsApi.uploadImage);
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [picking, setPicking] = useState(false);
  const hasPicture = url !== '' && url !== NO_BANNER;

  const upload = async (file: File) => {
    setUploading(true);
    onUploading(true);
    const added = await send(file);
    if (added) onChange(added);
    setUploading(false);
    onUploading(false);
  };

  const loadPhotos = useCallback(async () => {
    if (animalsOf === undefined) return [];
    const { data } = await animalsApi.getAll(animalsOf, 'all');
    return data.filter(({ image_url }) => image_url).map(({ id, name, image_url }) => ({ id, url: image_url, alt: name }));
  }, [animalsOf]);

  return (
    <div className="nl-group-form__picture-row" role="group" aria-label={title}>
      {hasPicture
        ? <img className={`nl-group-form__picture nl-group-form__picture--${shape}`} src={url} alt={`The ${title.toLowerCase()}`} />
        : <span className={`nl-group-form__picture nl-group-form__picture--${shape}`}>No picture</span>}
      <div className="nl-group-form__picture-actions">
        <strong>{title}</strong>
        <span className="nl-field__hint">{hint}</span>
        <input
          ref={inputRef}
          type="file"
          hidden
          accept={PICTURE_TYPES.join(',')}
          aria-label={title}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = ''; // so the same one can be picked again
            if (file) upload(file);
          }}
        />
        <button type="button" className="nl-button" disabled={busy} onClick={() => inputRef.current?.click()}>
          {uploading ? 'Adding…' : hasPicture ? 'Change' : 'Add a picture'}
        </button>
        {animalsOf !== undefined && (
          <button type="button" className="nl-button" disabled={busy} aria-haspopup="dialog" onClick={() => setPicking(true)}>
            Use an animal's photo
          </button>
        )}
      </div>
      {picking && (
        <PickPhotoSheet
          title="The animals' photos"
          load={loadPhotos}
          none="No animal in this group has a photo yet."
          chosen={url}
          onPick={(picked) => {
            onChange(picked);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
};

export default PictureField;
