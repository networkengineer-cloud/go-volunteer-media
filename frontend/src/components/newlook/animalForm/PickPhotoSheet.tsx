import React, { useCallback, useState } from 'react';
import { animalsApi } from '../../../api/client';
import BottomSheet from '../BottomSheet';
import { useLoad } from '../useLoad';

interface PickPhotoSheetProps {
  groupId: number;
  animalId: number;
  name: string;
  chosen: string;
  onPick: (imageUrl: string) => void;
  onClose: () => void;
}

// The photos on the animal's photos page, to make one the main photo.
const PickPhotoSheet: React.FC<PickPhotoSheetProps> = ({ groupId, animalId, name, chosen, onPick, onClose }) => {
  const [attempt, setAttempt] = useState(0);
  const { data: images, failed } = useLoad(
    useCallback(async () => (await animalsApi.getImages(groupId, animalId)).data, [groupId, animalId]),
    attempt,
  );

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title={`${name}'s photos`}
      action={<button type="button" className="nl-text-button" onClick={onClose}>Cancel</button>}
    >
      {failed ? (
        <>
          <p className="nl-sheet-text">Couldn't load the photos.</p>
          <button type="button" className="nl-button" onClick={() => setAttempt(attempt + 1)}>Try again</button>
        </>
      ) : !images ? (
        <p className="nl-sheet-text" role="status">Loading…</p>
      ) : images.length === 0 ? (
        <p className="nl-sheet-text">{name} has no photos yet.</p>
      ) : (
        <ul className="nl-pick-photo">
          {images.map(({ id, image_url, caption }, i) => (
            <li key={id}>
              <button type="button" aria-pressed={image_url === chosen} onClick={() => onPick(image_url)}>
                <img src={image_url} alt={caption || `Photo ${i + 1}`} loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </BottomSheet>
  );
};

export default PickPhotoSheet;
