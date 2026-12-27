import React, { useCallback, useState } from 'react';
import { animalsApi, groupsApi } from '../../../api/client';
import SkeletonLoader from '../../SkeletonLoader';
import { useLoad } from '../useLoad';
import AnimalFormView from './AnimalFormView';
import '../controls.css';
import './AnimalForm.css';

interface AnimalFormPageProps {
  groupId: number;
  // Undefined to add one.
  animalId?: number;
}

// Adds or edits an animal in the new look. The route lets only group admins in.
// It needs a key by animal and by person.
const AnimalFormPage: React.FC<AnimalFormPageProps> = ({ groupId, animalId }) => {
  const [attempt, setAttempt] = useState(0);
  const { data, failed } = useLoad(
    useCallback(async () => {
      const [group, animal] = await Promise.all([
        groupsApi.getById(groupId),
        animalId === undefined ? undefined : animalsApi.getById(groupId, animalId),
      ]);
      return { group: group.data, animal: animal?.data };
    }, [groupId, animalId]),
    attempt,
  );

  if (data) return <AnimalFormView groupId={groupId} {...data} />;
  return (
    <div className="nl-page nl-animal-form" aria-busy={!failed}>
      {failed ? (
        <div className="nl-card nl-animal-form__message">
          <p>Couldn't load {animalId === undefined ? 'the form' : 'this animal'}. Please try again.</p>
          <button type="button" className="nl-button" onClick={() => setAttempt(attempt + 1)}>Try again</button>
        </div>
      ) : <SkeletonLoader variant="comment" count={4} />}
    </div>
  );
};

export default AnimalFormPage;
