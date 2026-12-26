import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import axios from 'axios';
import { scheduleApi } from '../../../api/client';
import type { ActivityItem, CoverageRequestListItem } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { useToast } from '../../../hooks/useToast';
import { formatDateLabel } from '../../../pages/group/scheduleGrid';
import { blockTime, hoursTime } from '../../../pages/group/shiftBlocks';
import { groupViewPath } from '../../../utils/groupView';
import BottomSheet from '../BottomSheet';
import { dayWritten } from '../noteTime';
import type { MyHour, Today } from './useToday';

const MAX_COVER_BLOCKS = 3;

function shiftNote(block: MyHour[]): string {
  const people = [...new Set(block.map((h) => h.coveringFor).filter(Boolean))];
  return [
    people.length > 0 && `Covering for ${people.join(' and ')}`,
    block.some((h) => h.wantsCover) && 'You asked for cover',
  ]
    .filter(Boolean)
    .join(' · ');
}

interface CoverBlockProps {
  block: CoverageRequestListItem[];
  isMine: boolean;
  onCover: (hours: CoverageRequestListItem[]) => void;
}

const CoverBlock: React.FC<CoverBlockProps> = ({ block, isMine, onCover }) => {
  const free = block.filter((h) => h.claimable);
  const taken = block.filter((h) => !h.claimable);
  const optional = block.filter((h) => h.priority === 'optional');
  const label = taken.length > 0 ? `Cover ${free.length}` : 'Cover';
  const date = formatDateLabel(block[0].date);

  return (
    <li className="nl-cover">
      <div className="nl-cover__row">
        <div className="nl-cover__what">
          <span className="nl-card__label">{date}</span>
          <strong className="nl-cover__time">{blockTime(block)}</strong>
          <span className="nl-card__meta">
            {isMine ? 'Your request' : `For ${block[0].requested_by_name}`}
          </span>
        </div>
        {!isMine && free.length > 0 && (
          <button
            type="button"
            className="nl-button nl-button--main nl-button--small"
            aria-label={`${label}: ${date}, ${hoursTime(free)}, for ${block[0].requested_by_name}`}
            onClick={() => onCover(free)}
          >
            {label}
          </button>
        )}
      </div>
      {optional.length > 0 && (
        <span className="nl-card__meta">
          {optional.length === block.length ? 'Optional' : `${hoursTime(optional)} is optional`}
        </span>
      )}
      {!isMine && taken.length > 0 && (
        <span className="nl-card__meta">
          You're on {hoursTime(taken)}
          {free.length > 0 && `, so Cover ${free.length} takes ${hoursTime(free)}`}.
        </span>
      )}
    </li>
  );
};

interface CoverSheetProps {
  groupId: number;
  hours: CoverageRequestListItem[];
  onDone: () => void;
  onClose: () => void;
}

const CoverSheet: React.FC<CoverSheetProps> = ({ groupId, hours, onDone, onClose }) => {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const name = hours[0].requested_by_name;

  const cover = async () => {
    setBusy(true);
    try {
      const { data } = await scheduleApi.claimCoverageRequestsBatch(groupId, hours.map((h) => h.id));
      if (data.skipped.length === 0) {
        toast.showSuccess(`You're covering ${hoursTime(hours)} for ${name}`);
      } else if (data.claimed.length > 0) {
        toast.showWarning(`You're covering ${hoursTime(data.claimed)} for ${name}. The rest is no longer free.`);
      } else {
        toast.showError("These hours aren't free any more.");
      }
    } catch (error) {
      console.error('Failed to cover the shift:', error);
      const message = axios.isAxiosError(error) && error.response?.data?.error;
      toast.showError(message || "Couldn't save this. Please try again.");
    }
    onDone();
  };

  return (
    <BottomSheet
      isOpen
      onClose={() => !busy && onClose()}
      title={`Cover for ${name}?`}
      footer={
        <div className="nl-confirm__buttons">
          <button type="button" className="nl-button" disabled={busy} onClick={onClose}>Not now</button>
          <button type="button" className="nl-button nl-button--main" disabled={busy} onClick={cover}>
            Cover {hoursTime(hours)}
          </button>
        </div>
      }
    >
      <p className="nl-sheet-text">
        {formatDateLabel(hours[0].date)}, {hoursTime(hours)}
      </p>
    </BottomSheet>
  );
};

interface TodayPanelProps {
  groupId: number;
  userId: number | undefined;
  hasSchedule: boolean;
  today: Today;
  onCovered: () => void;
  onReadNews: (news: ActivityItem) => void;
}

// One line on phones, cards on desktop. CSS shows one or the other.
const TodayPanel: React.FC<TodayPanelProps> = ({ groupId, userId, hasSchedule, today, onCovered, onReadNews }) => {
  const timeZone = useShelterTimeZone();
  const [covering, setCovering] = useState<CoverageRequestListItem[] | null>(null);
  const { shifts, needsCover, news } = today;
  const schedule = groupViewPath(groupId, 'schedule');
  const openCount = needsCover?.length ?? 0;

  return (
    <>
      {Boolean(shifts?.length || openCount) && (
        <Link to={schedule} className="nl-strip">
          <span className="nl-strip__text">
            {shifts?.length ? (
              <>
                <strong>Your shift {hoursTime(shifts.flat())}</strong>
                {openCount > 0 && ` · ${openCount} need${openCount === 1 ? 's' : ''} cover`}
              </>
            ) : (
              <strong>{openCount === 1 ? '1 shift needs cover' : `${openCount} shifts need cover`}</strong>
            )}
          </span>
          <span className="nl-strip__chevron" aria-hidden="true">›</span>
        </Link>
      )}

      <div className="nl-today">
        {hasSchedule && shifts && (
          <section className="nl-card">
            <h2 className="nl-card__label">Your shift today</h2>
            {shifts.map((block) => (
              <div key={block[0].hour} className="nl-today__shift">
                <strong className="nl-today__time">{blockTime(block)}</strong>
                <span className="nl-card__meta">{shiftNote(block)}</span>
              </div>
            ))}
            {shifts.length === 0 && <span className="nl-card__meta">No shift today</span>}
          </section>
        )}

        {hasSchedule && needsCover && (
          <section className="nl-card">
            <h2 className="nl-card__label">Needs cover</h2>
            {openCount > 0 ? (
              <ul className="nl-today__covers">
                {needsCover.slice(0, MAX_COVER_BLOCKS).map((block) => (
                  <CoverBlock
                    key={block[0].id}
                    block={block}
                    isMine={block[0].requested_by_user_id === userId}
                    onCover={setCovering}
                  />
                ))}
              </ul>
            ) : (
              <span className="nl-card__meta">Every shift is covered</span>
            )}
            {openCount > MAX_COVER_BLOCKS && (
              <Link to={schedule} className="nl-text-button">See all {openCount}</Link>
            )}
          </section>
        )}

        {news && (
          <section className="nl-card">
            <h2 className="nl-card__label">Latest news</h2>
            <button type="button" className="nl-today__news" onClick={() => onReadNews(news)}>
              {news.title || 'Announcement'}
            </button>
            <span className="nl-card__meta">Announcement · {dayWritten(news.created_at, timeZone)}</span>
          </section>
        )}
      </div>

      {covering && (
        <CoverSheet
          groupId={groupId}
          hours={covering}
          onClose={() => setCovering(null)}
          onDone={() => {
            setCovering(null);
            onCovered();
          }}
        />
      )}
    </>
  );
};

export default TodayPanel;
