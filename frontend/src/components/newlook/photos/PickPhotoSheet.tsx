import React, { useState } from 'react';
import BottomSheet from '../BottomSheet';
import { useLoad } from '../useLoad';
import './PickPhotoSheet.css';

export interface PhotoToPick {
  id: number;
  url: string;
  alt: string;
}

interface PickPhotoSheetProps {
  title: string;
  // Memoized by the caller.
  load: () => Promise<PhotoToPick[]>;
  // When there are none.
  none: string;
  chosen: string;
  onPick: (imageUrl: string) => void;
  onClose: () => void;
}

// Photos that are in the app already, to use one of them somewhere else too.
const PickPhotoSheet: React.FC<PickPhotoSheetProps> = ({ title, load, none, chosen, onPick, onClose }) => {
  const [attempt, setAttempt] = useState(0);
  const { data: photos, failed } = useLoad(load, attempt);

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title={title}
      action={<button type="button" className="nl-text-button" onClick={onClose}>Cancel</button>}
    >
      {failed ? (
        <>
          <p className="nl-sheet-text">Couldn't load the photos.</p>
          <button type="button" className="nl-button" onClick={() => setAttempt(attempt + 1)}>Try again</button>
        </>
      ) : !photos ? (
        <p className="nl-sheet-text" role="status">Loading…</p>
      ) : photos.length === 0 ? (
        <p className="nl-sheet-text">{none}</p>
      ) : (
        <ul className="nl-pick-photo">
          {photos.map(({ id, url, alt }) => (
            <li key={id}>
              <button type="button" aria-pressed={url === chosen} onClick={() => onPick(url)}>
                <img src={url} alt={alt} loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </BottomSheet>
  );
};

export default PickPhotoSheet;
