import React, { useState } from 'react';
import { scheduleApi } from '../../../api/client';
import { useToast } from '../../../hooks/useToast';
import { hoursTime } from '../../../pages/group/shiftBlocks';
import BottomSheet from '../BottomSheet';
import { CheckIcon } from '../icons';
import { dayLabel } from './shifts';
import type { PersonShift } from './shifts';
import './HourSheet.css';

interface OptionalSheetProps {
  groupId: number;
  // One person's hours on one day that need cover.
  hours: PersonShift[];
  title: string;
  onCancelAsk: () => void;
  onClose: () => void;
  onDone: () => void;
}

// For group admins: which hours of an ask are optional, and the way to cancel it.
const OptionalSheet: React.FC<OptionalSheetProps> = ({ groupId, hours: allHours, title, onCancelAsk, onClose, onDone }) => {
  const toast = useToast();
  const [hours] = useState(allHours);
  const [ticked, setTicked] = useState(() => new Set(hours.filter(({ optional }) => optional).map(({ hour }) => hour)));
  const [busy, setBusy] = useState(false);
  const changed = hours.filter(({ hour, optional }) => ticked.has(hour) !== optional);

  const save = async () => {
    setBusy(true);
    // The API takes these one at a time.
    const missed: PersonShift[] = [];
    for (const hour of changed) {
      try {
        await scheduleApi.updateCoverageRequestPriority(groupId, hour.requestId!, hour.optional ? 'normal' : 'optional');
      } catch (error) {
        console.error('Failed to change an ask for cover:', error);
        missed.push(hour);
      }
    }
    if (missed.length === 0) toast.showSuccess('Saved which hours are optional');
    else toast.showError(`${hoursTime(missed)} wasn't saved. Please try again.`);
    onDone();
  };

  const toggle = (hour: number) =>
    setTicked((shown) => {
      const next = new Set(shown);
      if (!next.delete(hour)) next.add(hour);
      return next;
    });

  return (
    <BottomSheet
      isOpen
      onClose={() => !busy && onClose()}
      title={title}
      subtitle={`${dayLabel(hours[0].date)}, ${hoursTime(hours)}`}
      footer={
        <div className="nl-confirm__stack">
          <button type="button" className="nl-button nl-button--main" disabled={busy || changed.length === 0} onClick={save}>
            Save
          </button>
          <button type="button" className="nl-button nl-button--plain" disabled={busy} onClick={onCancelAsk}>
            Cancel this ask
          </button>
        </div>
      }
    >
      <fieldset className="nl-hours" disabled={busy}>
        <legend className="nl-hours__label">Tick the hours that are optional</legend>
        {hours.map((hour) => (
          <label key={hour.hour} className="nl-hour">
            <input type="checkbox" checked={ticked.has(hour.hour)} onChange={() => toggle(hour.hour)} />
            <span className="nl-hour__box" aria-hidden="true"><CheckIcon /></span>
            <span className="nl-hour__text"><span className="nl-hour__time">{hoursTime([hour])}</span></span>
          </label>
        ))}
      </fieldset>
      <p className="nl-hours__hint">Optional means there are enough people without one more.</p>
    </BottomSheet>
  );
};

export default OptionalSheet;
