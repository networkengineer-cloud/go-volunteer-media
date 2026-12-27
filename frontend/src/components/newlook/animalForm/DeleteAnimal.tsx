import React, { useCallback, useState } from 'react';
import { animalCommentsApi, animalsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import BottomSheet from '../BottomSheet';
import { problemOf } from '../problemOf';
import { useIsDesktop } from '../useIsDesktop';
import { useIsOpen } from '../useIsOpen';
import { useLoad } from '../useLoad';

interface DeleteAnimalProps {
  groupId: number;
  animal: Animal;
  onDeleted: () => void;
}

const DeleteAnimal: React.FC<DeleteAnimalProps> = ({ groupId, animal, onDeleted }) => {
  const toast = useToast();
  const isDesktop = useIsDesktop();
  const isOpen = useIsOpen();
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { id, name, image_count: photos = 0, video_count: videos = 0 } = animal;
  const { data: notes } = useLoad(
    useCallback(async () => (await animalCommentsApi.getAll(groupId, id, { limit: 1 })).data.total, [groupId, id]),
    0,
  );

  // "43 notes and 9 photos", or nothing while the notes aren't counted.
  const counts = notes === null ? null : new Intl.ListFormat('en-US').format(
    [[notes, 'note'] as const, [photos, 'photo'] as const, [videos, 'video'] as const]
      .filter(([count]) => count > 0)
      .map(([count, what]) => `${count} ${what}${count === 1 ? '' : 's'}`),
  );

  const remove = async () => {
    setDeleting(true);
    try {
      await animalsApi.delete(groupId, id);
      toast.showSuccess(`${name} is deleted`);
      if (isOpen.current) onDeleted();
    } catch (error) {
      console.error('Failed to delete the animal:', error);
      toast.showError(problemOf(error, `Couldn't delete ${name}. Please try again.`));
      setDeleting(false);
    }
  };

  return (
    <div className="nl-animal-form__delete">
      <button type="button" className="nl-button nl-button--danger" onClick={() => setAsking(true)}>Delete {name}</button>
      <span className="nl-field__hint">
        {counts === '' ? '' : `Deletes ${name}'s ${(isDesktop && counts) || 'notes and photos'} too. `}You can't undo it.
      </span>
      <BottomSheet
        isOpen={asking}
        onClose={() => !deleting && setAsking(false)}
        title={`Delete ${name}?`}
        action={<button type="button" className="nl-text-button" disabled={deleting} onClick={() => setAsking(false)}>Cancel</button>}
        footer={
          <div className="nl-confirm__stack nl-animal-form__confirm">
            <button type="button" className="nl-button nl-button--danger" disabled={deleting} onClick={remove}>
              {deleting ? 'Deleting…' : `Delete ${name}`}
            </button>
            <button type="button" className="nl-button" disabled={deleting} onClick={() => setAsking(false)}>Keep {name}</button>
          </div>
        }
      >
        <p className="nl-sheet-text">
          This deletes {name}{counts === null ? ' and all notes and photos' : counts && ` and ${/^1 /.test(counts) ? '' : 'all '}${counts}`}. You can't undo it.
        </p>
        {animal.status !== 'archived' && (
          <p className="nl-sheet-text nl-animal-form__aside">
            To take {name} off the animals list but keep the notes, set the status to Archived instead.
          </p>
        )}
      </BottomSheet>
    </div>
  );
};

export default DeleteAnimal;
