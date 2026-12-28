import React from 'react';
import { Link } from 'react-router-dom';
import type { Animal } from '../../../../api/client';
import { useShelterTimeZone } from '../../../../hooks/useShelterTimeZone';
import { todayInZone } from '../../../../utils/shelterTime';
import { animalFacts } from '../../animal/facts';
import AnimalPhoto from '../../AnimalPhoto';
import { CheckIcon } from '../../icons';
import { dayWritten } from '../../noteTime';
import { StatusPill } from '../../Pills';
import { useListPlace } from '../useListPlace';
import { daysHere, inDays, quarantineText } from './adminAnimals';

interface TickProps {
  label: string;
  checked: boolean;
  onChange: () => void;
}

const Tick: React.FC<TickProps> = ({ label, checked, onChange }) => (
  <label className="nl-tick nl-admin-animals__tick">
    <input type="checkbox" aria-label={label} checked={checked} onChange={onChange} />
    <span className="nl-tick-box" aria-hidden="true"><CheckIcon /></span>
  </label>
);

interface AnimalsListProps {
  animals: Animal[];
  look: 'rows' | 'cards' | 'table';
  groupName: (id: number) => string;
  selected: Set<number>;
  onSelect: (animal: Animal) => void;
  onSelectAll: () => void;
}

const AnimalsList: React.FC<AnimalsListProps> = ({ animals, look, groupName, selected, onSelect, onSelectAll }) => {
  const timeZone = useShelterTimeZone();
  const today = todayInZone(timeZone);
  useListPlace();

  const tick = (animal: Animal) => (
    <Tick label={`Select ${animal.name}`} checked={selected.has(animal.id)} onChange={() => onSelect(animal)} />
  );
  const pathTo = ({ id, group_id }: Animal) => `/groups/${group_id}/animals/${id}/view`;

  if (look !== 'table') {
    return (
      <ul className={look === 'rows' ? 'nl-list__rows' : 'nl-admin-animals__cards'}>
        {animals.map((animal) => {
          const days = daysHere(animal, today);
          const quarantine = quarantineText(animal, today);
          return (
            <li
              key={animal.id}
              className={`nl-list__row nl-admin-animals__row ${selected.has(animal.id) ? 'nl-admin-animals__row--selected' : ''}`}
            >
              {tick(animal)}
              <AnimalPhoto animal={animal} />
              <span className="nl-list__what">
                <Link to={pathTo(animal)} className="nl-list__open">{animal.name}</Link>
                <span className="nl-card__meta">
                  {[groupName(animal.group_id), days !== undefined && inDays(days)].filter(Boolean).join(' · ')}
                </span>
                {quarantine && <span className="nl-card__meta">{quarantine}</span>}
              </span>
              <StatusPill status={animal.status} />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="nl-list__rows">
      <table className="nl-admin-list__table nl-admin-animals__table">
        <thead>
          <tr>
            <th scope="col">
              <Tick label="Select all" checked={animals.every(({ id }) => selected.has(id))} onChange={onSelectAll} />
            </th>
            <th scope="col">Animal</th>
            <th scope="col">Group</th>
            <th scope="col">Status</th>
            <th scope="col">Days here</th>
            <th scope="col">Arrived</th>
          </tr>
        </thead>
        <tbody>
          {animals.map((animal) => {
            const quarantine = quarantineText(animal, today);
            const since = animal.last_status_change && `Since ${dayWritten(animal.last_status_change, timeZone)}`;
            return (
              // A click anywhere in the row, for a mouse. The checkbox is for everything else.
              <tr
                key={animal.id}
                className={selected.has(animal.id) ? 'nl-admin-list__chosen' : undefined}
                onClick={(e) => {
                  if (!(e.target as Element).closest('a, label')) onSelect(animal);
                }}
              >
                <td>{tick(animal)}</td>
                <td>
                  <span className="nl-admin-list__item">
                    <AnimalPhoto animal={animal} />
                    <span className="nl-list__what">
                      <Link to={pathTo(animal)} className="nl-admin-list__open">{animal.name}</Link>
                      <span className="nl-card__meta">
                        {[animal.species, ...animalFacts(animal, today, false).facts].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                  </span>
                </td>
                <td>{groupName(animal.group_id)}</td>
                <td>
                  <span className="nl-admin-animals__status">
                    <StatusPill status={animal.status} />
                    <span className="nl-card__meta">{quarantine ?? since}</span>
                  </span>
                </td>
                <td>{daysHere(animal, today) ?? '–'}</td>
                <td>{animal.arrival_date ? dayWritten(animal.arrival_date, 'UTC') : '–'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default AnimalsList;
