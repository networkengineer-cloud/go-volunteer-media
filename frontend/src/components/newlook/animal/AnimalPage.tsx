import React, { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { animalsApi, groupsApi } from '../../../api/client';
import type { Animal, Group, GroupMembership } from '../../../api/client';
import { useShellTitle } from '../../../hooks/useShellTitle';
import SkeletonLoader from '../../SkeletonLoader';
import { orNull } from '../orNull';
import PhotosView from '../photos/PhotosView';
import AnimalView from './AnimalView';
import '../controls.css';
import './Animal.css';

interface AnimalPageProps {
  groupId: number;
  animalId: number;
  // Its photos, instead of its notes and the rest.
  photos?: boolean;
}

interface Loaded {
  animal: Animal;
  // Null when they couldn't be loaded. The page then offers less.
  group: Group | null;
  membership: GroupMembership | null;
}

// An animal's page in the new look. It needs a key by animal and by person.
const AnimalPage: React.FC<AnimalPageProps> = ({ groupId, animalId, photos = false }) => {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useShellTitle(loaded?.animal.name);

  useEffect(() => {
    let current = true;
    Promise.all([
      animalsApi.getById(groupId, animalId),
      orNull(groupsApi.getById(groupId)),
      orNull(groupsApi.getMembership(groupId)),
    ])
      .then(([{ data: animal }, group, membership]) => current && setLoaded({ animal, group, membership }))
      .catch((err) => {
        if (!current) return;
        console.error('Failed to load the animal:', err);
        setError((axios.isAxiosError(err) && err.response?.data?.error) || 'Please try again.');
      });
    return () => {
      current = false;
    };
  }, [groupId, animalId, attempt]);

  const setAnimal = useCallback((animal: Animal) => setLoaded((l) => l && { ...l, animal }), []);

  if (error !== null) {
    return (
      <div className="nl-page nl-animal">
        <div className="nl-card nl-animal__message">
          <p>Couldn't load this animal. {error}</p>
          <button
            type="button"
            className="nl-button"
            onClick={() => {
              setError(null);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!loaded) {
    return (
      <div className="nl-page nl-animal" aria-busy="true">
        <SkeletonLoader variant="comment" count={4} />
      </div>
    );
  }
  const View = photos ? PhotosView : AnimalView;
  return <View {...loaded} groupId={groupId} onAnimalChanged={setAnimal} />;
};

export default AnimalPage;
