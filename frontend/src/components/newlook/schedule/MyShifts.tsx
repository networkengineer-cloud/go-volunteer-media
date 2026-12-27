import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { scheduleApi } from '../../../api/client';
import type { ScheduleSlot } from '../../../api/client';
import { weekParity } from '../../../pages/group/scheduleGrid';
import RequestCoverageRangeForm from '../../../pages/group/RequestCoverageRangeForm';
import { blockTime } from '../../../pages/group/shiftBlocks';
import { scheduleTabPath } from '../../../utils/groupView';
import Modal from '../../Modal';
import SkeletonLoader from '../../SkeletonLoader';
import HourSheet from './HourSheet';
import type { HourAction } from './HourSheet';
import { dayLabel, hoursLong, myShifts, optionalNote, regularHours, shiftBlocks } from './shifts';
import type { PersonShift } from './shifts';
import { useIsOver } from './useIsOver';
import { useLoad } from '../useLoad';

const WEEKS = 4;
const MAX_WEEKS = 53; // the API's

const ACTIONS: Record<PersonShift['status'], [HourAction, string] | undefined> = {
  regular: ['ask', 'Ask for cover'],
  needsCover: ['cancelAsk', 'Cancel ask'],
  covering: ['giveBack', 'Give back'],
  away: undefined,
};

const BADGES = {
  regular: undefined,
  needsCover: { text: 'Cover asked', tone: 'okay' },
  covering: { text: 'Covering', tone: 'good' },
  away: { text: 'Covered', tone: 'plain' },
};
const COVER_GONE = { text: 'No one covers', tone: 'okay' };
const ASK_AGAIN: [HourAction, string] = ['askAgain', 'Ask again'];

const noteOf = (block: PersonShift[]): string => {
  const [first] = block;
  if (first.status === 'covering') return first.other ? `For ${first.other.name}` : 'For someone who is no longer in the portal';
  if (first.status === 'away') return first.other ? `By ${first.other.name}` : "That volunteer's account was deleted";
  return ['Your regular shift', optionalNote(block)].filter(Boolean).join(' · ');
};

interface MyShiftsProps {
  groupId: number;
  userId: number;
  today: string;
  version: number;
  onChanged: () => void;
}

const MyShifts: React.FC<MyShiftsProps> = ({ groupId, userId, today, version, onChanged }) => {
  const [weeks, setWeeks] = useState(WEEKS);
  const fetchShifts = useCallback(
    (signal: AbortSignal) =>
      scheduleApi
        .getMyUpcoming(groupId, { weeks, signal })
        .then(({ data }) => ({ weeks, shifts: myShifts(data.shifts, { id: userId, name: 'You' }) })),
    [groupId, userId, weeks],
  );
  const { data, failed } = useLoad(fetchShifts, version);
  // Shorter lists stay while a longer one loads.
  const [shown, setShown] = useState(data);
  useEffect(() => {
    if (data) setShown(data);
  }, [data]);

  const fetchRegular = useCallback(
    (signal: AbortSignal) => scheduleApi.getMine(groupId, { signal }).then(({ data }) => data.slots),
    [groupId],
  );
  const { data: slots, failed: regularFailed } = useLoad(fetchRegular, version);
  const fetchChanges = useCallback(
    (signal: AbortSignal) => scheduleApi.getMyPending(groupId, { signal }).then(({ data }) => data.changes),
    [groupId],
  );
  const { data: changes } = useLoad(fetchChanges, version);

  const [sheet, setSheet] = useState<{ action: HourAction; hours: PersonShift[] } | null>(null);
  // The regular hours when that form was opened: it starts over with new ones,
  // and a refresh must not undo what someone has ticked.
  const [askingForDays, setAskingForDays] = useState<ScheduleSlot[] | null>(null);

  const isOver = useIsOver();
  const blocks = shown && shiftBlocks(shown.shifts).filter((block) => !isOver(block[block.length - 1]));
  const regular = slots && regularHours(slots);

  return (
    <div className="nl-mine">
      <section className="nl-mine__coming">
        <h2 className="nl-card__label">Coming up</h2>
        {blocks ? (
          <>
            {blocks.length > 0 ? (
              <ul className="nl-shifts">
                {blocks.map((block) => {
                  const [first] = block;
                  const coverGone = first.status === 'away' && !first.other;
                  const action = coverGone ? ASK_AGAIN : ACTIONS[first.status];
                  const badge = coverGone ? COVER_GONE : BADGES[first.status];
                  const when = `${dayLabel(first.date)} · ${blockTime(block)}`;
                  return (
                    <li key={`${first.date} ${first.hour}`} className="nl-shift">
                      <div className="nl-shift__what">
                        <span className="nl-shift__when">
                          <strong>{when}</strong>
                          {badge && <span className={`nl-badge nl-badge--${badge.tone}`}>{badge.text}</span>}
                        </span>
                        <span className="nl-card__meta">{noteOf(block)} · {hoursLong(block)}</span>
                      </div>
                      {action && (
                        <button
                          type="button"
                          className="nl-button"
                          aria-label={`${action[1]}: ${when}`}
                          onClick={() => setSheet({ action: action[0], hours: block })}
                        >
                          {action[1]}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="nl-schedule__empty">You have no shifts in the next {shown?.weeks} weeks.</p>
            )}
            {weeks < MAX_WEEKS && (
              <button
                type="button"
                className="nl-text-button"
                disabled={shown?.weeks !== weeks && !failed}
                onClick={() => (failed ? onChanged() : setWeeks(Math.min(weeks + WEEKS, MAX_WEEKS)))}
              >
                {failed ? "Couldn't load more. Try again" : 'Show later shifts'}
              </button>
            )}
          </>
        ) : failed ? (
          <div className="nl-card nl-schedule__message" role="alert">
            <p>Couldn't load your shifts.</p>
            <button type="button" className="nl-button" onClick={onChanged}>Try again</button>
          </div>
        ) : (
          <div aria-busy="true"><SkeletonLoader variant="card" count={2} /></div>
        )}
      </section>

      <section className="nl-card nl-mine__regular">
        <h2 className="nl-card__label">Your regular hours</h2>
        {regular?.map(({ day, time, weeks }) => (
          <p key={`${day} ${time} ${weeks}`}><strong>{day}</strong> {time}, {weeks}</p>
        ))}
        {regular?.length === 0 && <p>You have no regular hours yet.</p>}
        {regularFailed && <p role="alert">Couldn't load your regular hours.</p>}
        {regular?.some(({ weeks }) => weeks !== 'every week') && (
          <span className="nl-card__meta">This week is week {weekParity(today).toUpperCase()}.</span>
        )}
        {changes && changes.length > 0 && (
          <span className="nl-card__meta">
            Already planned to change from {changes.map((change) => dayLabel(change.effective_date)).join(' and ')}.
          </span>
        )}
        <Link to={scheduleTabPath(groupId, 'hours')} className="nl-button">Change regular hours</Link>
        <span className="nl-card__meta">Changes start on a date you pick.</span>
        {slots && slots.length > 0 && (
          <button type="button" className="nl-text-button" onClick={() => setAskingForDays(slots)}>
            Away for longer? Ask for cover for several days
          </button>
        )}
      </section>

      {sheet && (
        <HourSheet
          groupId={groupId}
          action={sheet.action}
          hours={sheet.hours}
          onClose={() => setSheet(null)}
          onDone={() => {
            setSheet(null);
            onChanged();
          }}
        />
      )}
      <Modal isOpen={askingForDays !== null} onClose={() => setAskingForDays(null)} title="Ask for cover for several days">
        <RequestCoverageRangeForm
          groupId={groupId}
          slots={askingForDays ?? []}
          onSuccess={onChanged}
          onCancel={() => setAskingForDays(null)}
        />
      </Modal>
    </div>
  );
};

export default MyShifts;
