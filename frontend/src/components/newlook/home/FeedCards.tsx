import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import type { ActivityItem, CoverageRequestShift } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { formatDateLabel } from '../../../pages/group/scheduleGrid';
import { blockTime, toBlocks } from '../../../pages/group/shiftBlocks';
import { formatDisplayName } from '../../../utils/formatName';
import { announcementPath, groupViewPath } from '../../../utils/groupView';
import { dayWritten } from '../noteTime';

const useByline = (item: ActivityItem) => {
  const timeZone = useShelterTimeZone();
  return `${item.user ? formatDisplayName(item.user) : 'Unknown'} · ${dayWritten(item.created_at, timeZone)}`;
};

export const AnnouncementCard: React.FC<{ item: ActivityItem; groupId: number }> = ({ item, groupId }) => {
  const byline = useByline(item);
  return (
    <article className="nl-card">
      <h3 className="nl-card__title">{item.title || 'Announcement'}</h3>
      <span className="nl-card__meta">{byline}</span>
      <p className="nl-news__text">{item.content}</p>
      {item.image_url && <img className="nl-news__image" src={item.image_url} alt="" loading="lazy" />}
      <div className="nl-news__footer">
        <span className="nl-card__meta">Announcement</span>
        <Link to={announcementPath(groupId, item.id)} className="nl-text-button" aria-label={`Read ${item.title || 'announcement'}`}>
          Read
        </Link>
      </div>
    </article>
  );
};

// A claimed shift whose volunteer is gone (a deleted account) needs someone again.
const coveredBy = (shift: CoverageRequestShift) =>
  shift.status === 'claimed' && shift.claimed_by_user ? formatDisplayName(shift.claimed_by_user) : undefined;

const MAX_ROWS = 6;

// Someone's request, with the hours that belong together in one row.
export const CoverRequestCard: React.FC<{ item: ActivityItem; groupId: number }> = ({ item, groupId }) => {
  const byline = useByline(item);
  const [showAll, setShowAll] = useState(false);
  const rows = toBlocks(item.coverage_shifts ?? [], (s) => `${coveredBy(s) ?? ''}/${s.priority}`);
  const allCovered = rows.length > 0 && rows.every(([first]) => coveredBy(first));

  return (
    <article className="nl-card">
      <h3 className="nl-card__title">{allCovered ? 'Covered' : 'Needs cover'}</h3>
      <span className="nl-card__meta">{byline}</span>
      <ul className="nl-request">
        {(showAll ? rows : rows.slice(0, MAX_ROWS)).map((block) => {
          const name = coveredBy(block[0]);
          return (
            <li key={block[0].id} className="nl-request__row">
              <span>{formatDateLabel(block[0].date)} · {blockTime(block)}</span>
              <span className={`nl-request__status ${name ? 'nl-request__status--covered' : ''}`}>
                {name ? `Covered by ${name}` : block[0].priority === 'optional' ? 'Optional' : 'Open'}
              </span>
            </li>
          );
        })}
      </ul>
      <div className="nl-news__footer">
        {rows.length > MAX_ROWS ? (
          <button type="button" className="nl-text-button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll ? 'Show less' : `Show ${rows.length - MAX_ROWS} more`}
          </button>
        ) : (
          <span className="nl-card__meta">Cover request</span>
        )}
        <Link to={groupViewPath(groupId, 'schedule')} className="nl-text-button">Open schedule</Link>
      </div>
    </article>
  );
};
