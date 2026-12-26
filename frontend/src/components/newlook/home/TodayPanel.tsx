import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ActivityItem, CoverageRequestListItem } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { formatDateLabel } from '../../../pages/group/scheduleGrid';
import { blockTime, hoursTime } from '../../../pages/group/shiftBlocks';
import { scheduleTabPath } from '../../../utils/groupView';
import { dayWritten } from '../noteTime';
import HourSheet from '../schedule/HourSheet';
import { requestedShifts } from '../schedule/shifts';
import { useIsOver } from '../schedule/useIsOver';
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
  onCover: () => void;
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
            onClick={onCover}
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
  const isOver = useIsOver();
  const { shifts, news } = today;
  // The API lists all of today's, whatever the time.
  const needsCover = today.needsCover
    ?.map((block) => block.filter((hour) => !isOver(hour)))
    .filter((block) => block.length > 0);
  const needsCoverPage = scheduleTabPath(groupId, 'cover');
  const openCount = needsCover?.length ?? 0;

  return (
    <>
      {Boolean(shifts?.length || openCount) && (
        <Link to={shifts?.length ? scheduleTabPath(groupId, 'on') : needsCoverPage} className="nl-strip">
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
                    onCover={() => setCovering(block)}
                  />
                ))}
              </ul>
            ) : (
              <span className="nl-card__meta">Nothing needs cover now</span>
            )}
            {openCount > MAX_COVER_BLOCKS && (
              <Link to={needsCoverPage} className="nl-text-button">See all {openCount}</Link>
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
        <HourSheet
          groupId={groupId}
          action="cover"
          hours={requestedShifts(covering)}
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
