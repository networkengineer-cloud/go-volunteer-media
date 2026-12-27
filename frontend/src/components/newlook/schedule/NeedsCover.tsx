import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { blockTime, hoursTime } from '../../../pages/group/shiftBlocks';
import { scheduleTabPath } from '../../../utils/groupView';
import SkeletonLoader from '../../SkeletonLoader';
import { CheckIcon, CloseIcon } from '../icons';
import CoveringShifts from './CoveringShifts';
import HourSheet from './HourSheet';
import OptionalSheet from './OptionalSheet';
import ReminderSheet from './ReminderSheet';
import { dayLabel, hoursAre, hoursLong, sentences } from './shifts';
import type { PersonShift } from './shifts';

interface NeedsCoverProps {
  groupId: number;
  userId: number;
  canManage: boolean;
  today: string;
  // Blocks of open hours, soonest first. Null until they are loaded.
  blocks: PersonShift[][] | null;
  failed: boolean;
  version: number;
  onChanged: () => void;
}

type Sheet = { type: 'cover' | 'cancelAsk' | 'optional'; hours: PersonShift[] } | { type: 'reminder' };

const NeedsCover: React.FC<NeedsCoverProps> = ({ groupId, userId, canManage, today, blocks, failed, version, onChanged }) => {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [saved, setSaved] = useState<{ message: string; left: PersonShift[]; coveredDate?: string } | null>(null);
  // Takes the focus after saving and when it is closed, as the button that had
  // it is gone then. It also brings the message into view.
  const messageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (saved) messageRef.current?.focus();
  }, [saved]);
  // Also when the button that had the focus went with its hours, as someone else took them.
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    const isLost = focused.current?.isConnected === false && document.activeElement === document.body;
    if (isLost) messageRef.current?.focus({ preventScroll: true });
    focused.current = document.activeElement;
  });
  // Someone else can take these while the message is there.
  const left = saved?.left.filter(({ requestId }) => blocks?.flat().some((hour) => hour.requestId === requestId)) ?? [];
  const close = () => setSheet(null);
  const done = () => {
    close();
    onChanged();
  };

  const isMine = (block: PersonShift[]) => block[0].person.id === userId;
  const days = [...new Set(blocks?.map(([first]) => first.date))];

  const shift = (block: PersonShift[]) => {
    const [{ date, hour, person }] = block;
    const mine = isMine(block);
    const optional = block.filter((h) => h.optional);
    const taken = mine ? [] : block.filter((h) => h.viewerIsBusy);
    const free = block.length - taken.length;
    const which = `${mine ? 'You' : person.name}, ${dayLabel(date)}, ${blockTime(block)}`;
    const label = mine ? 'Cancel ask' : taken.length > 0 ? `Cover ${free}` : 'Cover';
    return (
      <li key={`${person.id} ${hour}`} className="nl-shift">
        <div className="nl-shift__what">
          <span className="nl-shift__when">
            <strong className="nl-open__time">{blockTime(block)}</strong>
            {optional.length === block.length && <span className="nl-badge">Optional</span>}
          </span>
          <span className="nl-card__meta">{mine ? 'You asked for cover' : `For ${person.name}`} · {hoursLong(block)}</span>
          {optional.length > 0 && optional.length < block.length && (
            <span className="nl-card__meta">
              {hoursAre(optional)} marked <span className="nl-badge">Optional</span>
            </span>
          )}
          {taken.length > 0 && (
            <span className="nl-card__meta">
              You're on {hoursTime(taken)} already{free > 0 && `, so you can cover ${free}`}
            </span>
          )}
          {canManage && (
            <button
              type="button"
              className="nl-text-button nl-open__change"
              aria-label={`Change: ${which}`}
              onClick={() => setSheet({ type: 'optional', hours: block })}
            >
              Change
            </button>
          )}
        </div>
        {(mine || free > 0) && (
          <button
            type="button"
            className={`nl-button ${mine ? '' : 'nl-button--main'}`}
            aria-label={`${label}: ${which}`}
            onClick={() => setSheet({ type: mine ? 'cancelAsk' : 'cover', hours: block })}
          >
            {label}
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="nl-mine">
      <div className="nl-open">
        <div ref={messageRef} role="status" className="nl-open__saved" tabIndex={-1}>
          {saved && (
            <div className="nl-saved">
              <div className="nl-saved__message">
                <CheckIcon />
                <span>{sentences(saved.message, left.length > 0 ? `${hoursAre(left)} still open` : undefined)}</span>
                <button
                  type="button"
                  className="nl-saved__close"
                  aria-label="Close"
                  onClick={() => {
                    messageRef.current?.focus();
                    setSaved(null);
                  }}
                >
                  <CloseIcon />
                </button>
              </div>
            </div>
          )}
        </div>
        {blocks ? (
          <>
            {days.map((date) => (
              <section key={date} className="nl-open__section">
                <h2 className="nl-card__label">{dayLabel(date)}</h2>
                <ul className="nl-shifts">{blocks.filter(([first]) => first.date === date).map(shift)}</ul>
              </section>
            ))}
            {blocks.length === 0 && <p className="nl-schedule__empty">Nothing needs cover now.</p>}
          </>
        ) : failed ? (
          <div className="nl-card nl-schedule__message" role="alert">
            <p>Couldn't load the shifts that need cover.</p>
            <button type="button" className="nl-button" onClick={onChanged}>Try again</button>
          </div>
        ) : (
          <div aria-busy="true"><SkeletonLoader variant="card" count={2} /></div>
        )}
      </div>

      <div className="nl-open">
        {saved?.coveredDate && (
          <CoveringShifts groupId={groupId} userId={userId} today={today} through={saved.coveredDate} version={version} />
        )}
        <Link to={scheduleTabPath(groupId, 'mine')} className="nl-button nl-open__ask">Ask for cover</Link>
        {canManage && blocks && blocks.length > 0 && (
          <button type="button" className="nl-button" onClick={() => setSheet({ type: 'reminder' })}>Send a reminder</button>
        )}
      </div>

      {(sheet?.type === 'cover' || sheet?.type === 'cancelAsk') && (
        <HourSheet
          groupId={groupId}
          action={sheet.type}
          hours={sheet.hours}
          onSaved={(message, left) => setSaved({ message, left, coveredDate: sheet.type === 'cover' ? sheet.hours[0].date : undefined })}
          onClose={close}
          onDone={done}
        />
      )}
      {sheet?.type === 'optional' && (
        <OptionalSheet
          groupId={groupId}
          hours={sheet.hours}
          title={isMine(sheet.hours) ? 'Your ask' : `Ask from ${sheet.hours[0].person.name}`}
          onCancelAsk={() => setSheet({ type: 'cancelAsk', hours: sheet.hours })}
          onClose={close}
          onDone={done}
        />
      )}
      {sheet?.type === 'reminder' && <ReminderSheet groupId={groupId} onClose={close} />}
    </div>
  );
};

export default NeedsCover;
