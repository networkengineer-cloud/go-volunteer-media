import React, { useState } from 'react';
import BottomSheet from '../BottomSheet';
import type { AnimalDraft } from './draft';
import Field from '../Field';

interface EndQuarantineSheetProps {
  draft: AnimalDraft;
  // With the quarantine that ends.
  saved: AnimalDraft;
  today: string;
  onEnd: (endedOn: string) => void;
  onKeep: () => void;
  onClose: () => void;
}

// Asks for the day a quarantine ended, for the animal's history. When the planned
// day is over, that is most likely it. Before that, it was cut short.
const EndQuarantineSheet: React.FC<EndQuarantineSheetProps> = ({ draft, saved, today, onEnd, onKeep, onClose }) => {
  const planned = saved.quarantineEnd;
  const [endedOn, setEndedOn] = useState(planned && planned <= today ? planned : today);
  const [showProblem, setShowProblem] = useState(false);
  const name = draft.name.trim();
  const problem = !endedOn ? 'Enter the day it ended.'
    : endedOn < saved.biteDate ? "It can't end before the bite date."
    : endedOn > today ? "This date can't be later than today."
    : undefined;

  return (
    <BottomSheet
      isOpen
      onClose={onClose}
      title="End bite quarantine?"
      action={<button type="button" className="nl-text-button" onClick={onClose}>Cancel</button>}
      footer={
        <div className="nl-confirm__stack nl-animal-form__confirm">
          <button type="button" className="nl-button nl-button--main" onClick={() => (problem ? setShowProblem(true) : onEnd(endedOn))}>
            End quarantine
          </button>
          <button type="button" className="nl-button" onClick={onKeep}>Keep in quarantine</button>
        </div>
      }
    >
      <p className="nl-sheet-text">
        {name} leaves bite quarantine
        {draft.status !== 'archived' && saved.permission !== 'granted' && ', and volunteers can log sessions as usual again'}.
        {' '}The end date is kept in the quarantine history.
      </p>
      <Field
        id="quarantine-ended"
        label="Quarantine ended"
        hint={endedOn === today ? 'Today. Change it if it ended on another day.' : endedOn === planned ? 'The planned day. Change it if it ended on another day.' : undefined}
        problem={showProblem ? problem : undefined}
      >
        {(control) => <input {...control} type="date" min={saved.biteDate} max={today} value={endedOn} onChange={(e) => setEndedOn(e.target.value)} />}
      </Field>
    </BottomSheet>
  );
};

export default EndQuarantineSheet;
