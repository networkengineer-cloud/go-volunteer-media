import React from 'react';
import type { Animal } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { todayInZone } from '../../../utils/shelterTime';
import { WarningIcon } from '../icons';
import { dayWritten } from '../noteTime';
import { quarantineDays } from './facts';

const weekdayDate = (date: string) =>
  new Date(`${date.slice(0, 10)}T00:00:00`)
    .toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
    .replace(',', '');

// What someone has to know before going near an animal in bite quarantine.
const QuarantineCard: React.FC<{ animal: Animal }> = ({ animal }) => {
  const timeZone = useShelterTimeZone();
  const { end, day, length } = quarantineDays(animal, todayInZone(timeZone));
  const changed = animal.quarantine_approval_date ? ` ${dayWritten(animal.quarantine_approval_date, timeZone)}` : '';
  const permission = {
    granted: `granted${changed}`,
    requested: `requested${changed}, waiting to hear back`,
    '': 'not requested yet',
  }[animal.quarantine_approval_status ?? ''];

  return (
    <section className="nl-quarantine" aria-labelledby="nl-quarantine-title">
      <h2 id="nl-quarantine-title" className="nl-quarantine__title">
        <WarningIcon />
        {end ? `Bite quarantine until ${weekdayDate(end)}` : 'Bite quarantine'}
      </h2>
      <p>
        <strong>Permission to work:</strong> {permission}
      </p>
      {day !== undefined && <p>Day {day} of {length}</p>}
      {animal.quarantine_incident_details && (
        <details>
          <summary>What happened</summary>
          <p className="nl-animal__text">{animal.quarantine_incident_details}</p>
        </details>
      )}
    </section>
  );
};

export default QuarantineCard;
