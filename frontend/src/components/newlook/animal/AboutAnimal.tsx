import React from 'react';
import type { Animal, AnimalComment } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { formatCalendarDate } from '../../../utils/dateUtils';
import NoteCard from '../NoteCard';
import { dayWritten } from '../noteTime';

interface AboutAnimalProps {
  animal: Animal;
  // For site admins.
  deletedNotes: AnimalComment[];
}

const Fold: React.FC<{ title: string; count?: number; children: React.ReactNode }> = ({ title, count, children }) => (
  <details className="nl-fold">
    <summary>
      {title}
      {count !== undefined && <span className="nl-fold__count"> {count}</span>}
    </summary>
    {children}
  </details>
);

// What is known about an animal, apart from its notes.
const AboutAnimal: React.FC<AboutAnimalProps> = ({ animal, deletedNotes }) => {
  const timeZone = useShelterTimeZone();
  const incidents = [...(animal.bq_incidents ?? [])].sort((a, b) => b.start_date.localeCompare(a.start_date));
  const names = animal.name_history ?? [];

  return (
    <>
      <p className="nl-animal__text">{animal.description || `Nothing written about ${animal.name} yet.`}</p>
      {animal.trainer_notes && (
        <Fold title="Meet with trainer notes">
          <p className="nl-animal__text">{animal.trainer_notes}</p>
        </Fold>
      )}
      {incidents.length > 0 && (
        <Fold title="Bite quarantine history" count={incidents.length}>
          <ul className="nl-fold__list">
            {incidents.map((incident) => (
              <li key={incident.id}>
                <strong>
                  {formatCalendarDate(incident.start_date)} –{' '}
                  {incident.end_date ? formatCalendarDate(incident.end_date) : 'end date unknown'}
                </strong>
                {incident.incident_details && <p className="nl-animal__text">{incident.incident_details}</p>}
              </li>
            ))}
          </ul>
        </Fold>
      )}
      {names.length > 0 && (
        <Fold title="Previous names" count={names.length}>
          <ul className="nl-fold__list">
            {names.map((name) => (
              <li key={name.id}>
                {name.old_name} → {name.new_name} · {dayWritten(name.created_at, timeZone)}
              </li>
            ))}
          </ul>
        </Fold>
      )}
      {deletedNotes.length > 0 && (
        <Fold title="Deleted notes" count={deletedNotes.length}>
          <ul className="nl-fold__list">
            {deletedNotes.map((note) => (
              <li key={note.id}>
                <span className="nl-card__meta">Deleted {note.deleted_at && dayWritten(note.deleted_at, timeZone)}</span>
                <NoteCard note={note} authorHref={note.user && `/users/${note.user.id}/profile`} />
              </li>
            ))}
          </ul>
        </Fold>
      )}
      <p className="nl-card__meta">ID {animal.id}</p>
    </>
  );
};

export default AboutAnimal;
