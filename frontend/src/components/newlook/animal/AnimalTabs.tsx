import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { Animal, Group } from '../../../api/client';
import { hasFiles } from './facts';

export type AnimalTab = 'notes' | 'about' | 'scripts' | 'photos';

interface AnimalTabsProps {
  groupId: number;
  animal: Animal;
  group: Group | null;
  tab: AnimalTab;
  noteCount?: number;
  pictureCount?: number;
}

// The parts of an animal's page. Photos is an address of its own, as in today's
// look. The others keep the filter of the notes, there and back.
const AnimalTabs: React.FC<AnimalTabsProps> = ({ groupId, animal, group, tab, noteCount, pictureCount }) => {
  const { search, state } = useLocation();

  const link = (target: AnimalTab, label: string, count?: number) => {
    const params = new URLSearchParams(search);
    ['tab', 'photo', 'video'].forEach((name) => params.delete(name));
    if (target === 'about' || target === 'scripts') params.set('tab', target);
    return (
      <Link
        to={{ pathname: `/groups/${groupId}/animals/${animal.id}/${target === 'photos' ? 'photos' : 'view'}`, search: params.toString() }}
        replace // so that Back leaves the animal
        state={state}
        className="nl-tabs__tab"
        aria-current={tab === target ? 'page' : undefined}
      >
        {label}{count ? ` ${count}` : ''}
      </Link>
    );
  };

  return (
    <nav className="nl-tabs nl-animal__tabs" aria-label={animal.name}>
      {link('notes', 'Notes', noteCount)}
      {link('about', 'About')}
      {hasFiles(animal, group) && link('scripts', 'Scripts', (animal.scripts?.length ?? 0) + (animal.protocol_document_url ? 1 : 0))}
      {link('photos', 'Photos', pictureCount ?? (animal.image_count ?? 0) + (animal.video_count ?? 0))}
    </nav>
  );
};

export default AnimalTabs;
