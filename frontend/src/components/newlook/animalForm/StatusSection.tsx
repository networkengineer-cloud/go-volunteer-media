import React, { useState } from 'react';
import { calculateQuarantineEndDateISO } from '../../../utils/dateUtils';
import { statusLabel } from '../animal/facts';
import BottomSheet from '../BottomSheet';
import { ForwardIcon } from '../icons';
import { entersQuarantine, inQuarantine, withStatus } from './draft';
import type { AnimalDraft } from './draft';
import Field from '../Field';
import Notice from '../Notice';
import Section from './Section';
import { fieldId } from './sectionProps';
import type { SectionProps } from './sectionProps';

const STATUSES = ['available', 'foster', 'bite_quarantine', 'under_vet_care', 'under_behavior_mod', 'archived'];
const MAX_WHAT_HAPPENED = 2000;

const StatusSection: React.FC<SectionProps> = ({ draft, saved, problems, today, change }) => {
  // The status to leave Archived for, once that is confirmed.
  const [unarchiveTo, setUnarchiveTo] = useState<string | null>(null);
  const { status, biteDate, quarantineEnd, permission, whatHappened } = draft;
  const name = draft.name.trim() || 'this animal';

  const pick = (next: string) => {
    if (saved.status === 'archived' && status === 'archived' && next !== 'archived') setUnarchiveTo(next);
    else change(withStatus(draft, next, saved, today));
  };

  return (
    <Section title="Status">
      <Field id="animal-status" label="Status" hint={!inQuarantine(draft) && 'Archived animals leave the animals list.'}>
        {(control) => (
          <span className="nl-animal-form__select">
            <select {...control} value={status} onChange={(e) => pick(e.target.value)}>
              {[...new Set([...STATUSES, saved.status])].map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </select>
            <ForwardIcon />
          </span>
        )}
      </Field>

      {inQuarantine(draft) && (
        <>
          <Notice tone="danger" title="Bite quarantine">
            <p>
              {permission === 'granted'
                ? `Permission to work is granted, so volunteers can log sessions with ${name}.`
                : `Volunteers can't log sessions with ${name} from after the bite date until permission to work is granted. Quick notes still work.`}
            </p>
          </Notice>
          <div className="nl-fields__row">
            <Field id={fieldId('biteDate')} label="Bite date" required problem={problems.biteDate}>
              {(control) => (
                <input
                  {...control}
                  type="date"
                  required
                  max={today}
                  value={biteDate}
                  onChange={(e) => change({ biteDate: e.target.value, quarantineEnd: calculateQuarantineEndDateISO(e.target.value) })}
                />
              )}
            </Field>
            <Field id={fieldId('quarantineEnd')} label="Quarantine ends" problem={problems.quarantineEnd}>
              {(control) => (
                <input {...control} type="date" min={biteDate} value={quarantineEnd} onChange={(e) => change({ quarantineEnd: e.target.value })} />
              )}
            </Field>
          </div>
          <span className="nl-field__hint">
            Ends 10 days after the bite date, moved off weekends. Change it if a vet or the county gives another date.
          </span>
          <Field id="animal-permission" label="Permission to work">
            {(control) => (
              <span className="nl-animal-form__select">
                <select {...control} value={permission} onChange={(e) => change({ permission: e.target.value as AnimalDraft['permission'] })}>
                  <option value="requested">Requested, waiting to hear back</option>
                  <option value="granted">Granted, cleared to work</option>
                  <option value="">Not requested yet</option>
                </select>
                <ForwardIcon />
              </span>
            )}
          </Field>
          <Field
            id={fieldId('whatHappened')}
            label="What happened"
            required={entersQuarantine(draft, saved)}
            count={{ now: whatHappened.length, max: MAX_WHAT_HAPPENED }}
            hint={entersQuarantine(draft, saved)
              ? 'Shows on the animal\'s page. Saving also emails it to the group and adds it to the notes.'
              : 'Shows on the animal\'s page. The group isn\'t emailed again.'}
            problem={problems.whatHappened}
          >
            {(control) => (
              <textarea {...control} rows={3} maxLength={MAX_WHAT_HAPPENED} value={whatHappened} onChange={(e) => change({ whatHappened: e.target.value })} />
            )}
          </Field>
        </>
      )}

      <BottomSheet
        isOpen={unarchiveTo !== null}
        onClose={() => setUnarchiveTo(null)}
        title={`Take ${name} out of Archived?`}
        footer={
          <div className="nl-confirm__stack nl-animal-form__confirm">
            <button
              type="button"
              className="nl-button nl-button--main"
              onClick={() => {
                change(withStatus(draft, unarchiveTo!, saved, today));
                setUnarchiveTo(null);
              }}
            >
              Change the status
            </button>
            <button type="button" className="nl-button" onClick={() => setUnarchiveTo(null)}>Keep archived</button>
          </div>
        }
      >
        <p className="nl-sheet-text">
          The status changes from Archived to {statusLabel(unarchiveTo ?? '')}, and volunteers see {name} on the animals list again. It counts once you save.
        </p>
      </BottomSheet>
    </Section>
  );
};

export default StatusSection;
