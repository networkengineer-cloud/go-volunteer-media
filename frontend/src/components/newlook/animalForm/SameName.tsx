import React, { useEffect, useState } from 'react';
import { animalsApi } from '../../../api/client';
import type { Animal } from '../../../api/client';
import { animalFacts, statusLabel } from '../animal/facts';
import Notice from '../Notice';

const TYPING_MS = 400;
const MAX_SHOWN = 3;

// Breed, age and status, to tell them apart. The days at the shelter don't help.
const about = (animal: Animal) => {
  const { facts } = animalFacts({ ...animal, arrival_date: undefined }, '');
  return [...facts, statusLabel(animal.status).toLowerCase()].join(', ');
};

// Says when the group already has animals with this name, archived ones too.
const SameName: React.FC<{ groupId: number; animalId?: number; name: string }> = ({ groupId, animalId, name }) => {
  const wanted = name.trim();
  const [found, setFound] = useState<{ name: string; animals: Animal[] } | null>(null);

  useEffect(() => {
    if (wanted.length < 2) return;
    let current = true;
    const timer = setTimeout(() => {
      animalsApi
        .checkDuplicates(groupId, wanted)
        .then(({ data }) => current && setFound({ name: wanted, animals: data.animals.filter(({ id }) => id !== animalId) }))
        .catch((error) => console.error('Failed to look for the same name:', error));
    }, TYPING_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [groupId, animalId, wanted]);

  if (!found || found.name !== wanted || found.animals.length === 0) return null;
  const { animals } = found;
  const more = animals.length - MAX_SHOWN;
  return (
    <Notice
      tone="okay"
      title={animals.length === 1 ? `There is already an animal called ${wanted}` : `There are already ${animals.length} animals called ${wanted}`}
    >
      {animals.slice(0, MAX_SHOWN).map((animal) => (
        <p key={animal.id}>{animal.name} (ID {animal.id}): {about(animal)}.</p>
      ))}
      {more > 0 && <p>And {more} more.</p>}
      <p>Add a color or another detail so volunteers can tell them apart.</p>
    </Notice>
  );
};

export default SameName;
