import React from 'react';
import { Link } from 'react-router-dom';
import type { Animal } from '../../../api/client';
import { animalFacts, quarantineDays, weekdayDate } from '../animal/facts';
import AnimalPhoto from '../AnimalPhoto';
import { ForwardIcon } from '../icons';
import { StatusPill, TagPill } from '../Pills';

function quarantineText(animal: Animal, today: string): string {
  const { end } = quarantineDays(animal, today);
  const permission = {
    granted: 'cleared to work',
    requested: 'not cleared to work yet, permission requested',
    '': 'not cleared to work yet',
  }[animal.quarantine_approval_status ?? ''];
  return end ? `Until ${weekdayDate(end)} · ${permission}` : permission.charAt(0).toUpperCase() + permission.slice(1);
}

interface AnimalRowProps {
  groupId: number;
  animal: Animal;
  // "1 of 2", when others have the same name.
  namesake?: string;
  today: string;
  // How long it is at the shelter: a choice in My settings.
  showDays: boolean;
}

const AnimalRow: React.FC<AnimalRowProps> = ({ groupId, animal, namesake, today, showDays }) => (
  <li>
    <Link to={`/groups/${groupId}/animals/${animal.id}/view`} className="nl-animals__row">
      <AnimalPhoto animal={animal} />
      <span className="nl-animals__what">
        <span className="nl-animals__line">
          <strong className="nl-animals__name">{animal.name}</strong>
          {namesake && <span className="nl-badge">{namesake}</span>}
          <StatusPill status={animal.status} />
          {animal.is_returned && <span className="nl-badge">Returned</span>}
        </span>
        <span className="nl-card__meta">{animalFacts(animal, today, showDays).facts.join(' · ')}</span>
        {animal.status === 'bite_quarantine' && <span className="nl-animals__quarantine">{quarantineText(animal, today)}</span>}
        {Boolean(animal.tags?.length) && (
          <span className="nl-animals__line">
            {animal.tags?.map((tag) => <TagPill key={tag.id} tag={tag} />)}
          </span>
        )}
      </span>
      <ForwardIcon />
    </Link>
  </li>
);

export default AnimalRow;
