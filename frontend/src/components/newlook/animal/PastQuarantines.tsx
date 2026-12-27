import React, { useState } from 'react';
import type { Animal } from '../../../api/client';
import BottomSheet from '../BottomSheet';
import { ForwardIcon, HistoryIcon } from '../icons';
import { useIsDesktop } from '../useIsDesktop';
import { pastQuarantines } from './facts';

// Quarantines that are over: background for whoever handles the animal, so it is
// one quiet line and never looks like the warning for a current one.
const PastQuarantines: React.FC<{ animal: Animal }> = ({ animal }) => {
  const isDesktop = useIsDesktop();
  const [open, setOpen] = useState(false);
  const past = pastQuarantines(animal);
  if (!past) return null;
  const { summary, quarantines } = past;

  const line = (
    <>
      <HistoryIcon />
      <span>{summary}</span>
      <ForwardIcon />
    </>
  );
  const list = (
    <ul className="nl-past-quarantine__list">
      {quarantines.map((quarantine) => (
        <li key={quarantine.id}>
          <strong>{quarantine.dates}</strong>
          {quarantine.note && <span className="nl-past-quarantine__note">{quarantine.note}</span>}
          {quarantine.details && <p className="nl-past-quarantine__details">{quarantine.details}</p>}
        </li>
      ))}
    </ul>
  );

  // There is room beside the notes to open it in place.
  if (isDesktop) {
    return (
      <details className="nl-past-quarantine nl-past-quarantine--fold">
        <summary className="nl-past-quarantine__line">{line}</summary>
        {list}
      </details>
    );
  }

  return (
    <>
      <button type="button" className="nl-past-quarantine nl-past-quarantine__line" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {line}
      </button>
      <BottomSheet
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Past bite quarantines"
        action={<button type="button" className="nl-text-button" onClick={() => setOpen(false)}>Close</button>}
      >
        <p className="nl-past-quarantine__intro">
          {quarantines.length === 1 ? 'This quarantine is over. It stays' : 'These quarantines are over. They stay'} here as
          background for handling {animal.name}.
        </p>
        {list}
        <p className="nl-past-quarantine__outro">The same history is under About.</p>
      </BottomSheet>
    </>
  );
};

export default PastQuarantines;
