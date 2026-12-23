import React from 'react';
import type { PendingScheduleChange, ScheduleSlot } from '../../api/client';
import { DAYS, formatDateLabel, formatSlotRangeLabel } from './scheduleGrid';
import './UpcomingScheduleChanges.css';

export interface UpcomingScheduleChangesProps {
  changes: PendingScheduleChange[];
  onCancel: (change: PendingScheduleChange) => void;
  cancellingId?: number | null;
}

function formatPendingSlot(slot: ScheduleSlot): string {
  const cadence = slot.cadence === 'biweekly_a' ? ' (Week A)' : slot.cadence === 'biweekly_b' ? ' (Week B)' : '';
  return `${DAYS[slot.day_of_week]} ${formatSlotRangeLabel(slot.day_of_week, slot.hour)}${cadence}`;
}

// Compact list of a volunteer's future-dated schedule changes. Renders
// nothing when there are none, so the Individual view looks as before.
const UpcomingScheduleChanges: React.FC<UpcomingScheduleChangesProps> = ({ changes, onCancel, cancellingId }) => {
  if (changes.length === 0) return null;
  return (
    <section className="upcoming-schedule-changes" aria-labelledby="upcoming-schedule-changes-heading">
      <h3 id="upcoming-schedule-changes-heading" className="upcoming-schedule-changes__heading">Upcoming changes</h3>
      <ul className="upcoming-schedule-changes__list">
        {changes.map(change => {
          const noDiff = change.added.length === 0 && change.removed.length === 0;
          return (
            <li key={change.id} className="upcoming-schedule-changes__item">
              <div className="upcoming-schedule-changes__body">
                <span className="upcoming-schedule-changes__date">From {formatDateLabel(change.effective_date)}</span>
                {change.added.length > 0 && (
                  <span className="upcoming-schedule-changes__added">
                    Adds {change.added.map(formatPendingSlot).join(', ')}
                  </span>
                )}
                {change.removed.length > 0 && (
                  <span className="upcoming-schedule-changes__removed">
                    Drops {change.removed.map(formatPendingSlot).join(', ')}
                  </span>
                )}
                {noDiff && <span className="upcoming-schedule-changes__none">No change from the schedule before it</span>}
              </div>
              <button
                type="button"
                className="upcoming-schedule-changes__cancel"
                onClick={() => onCancel(change)}
                disabled={cancellingId === change.id}
                aria-label={`Cancel change from ${formatDateLabel(change.effective_date)}`}
              >
                {cancellingId === change.id ? 'Cancelling…' : 'Cancel'}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};

export default UpcomingScheduleChanges;
