import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { scheduleApi } from '../../../api/client';
import type { CoverageRequestListItem } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import NeedsCoverageList from '../../../pages/group/NeedsCoverageList';
import ScheduleTab from '../../../pages/group/ScheduleTab';
import { resolveScheduleTab, scheduleTabPath } from '../../../utils/groupView';
import type { ScheduleTabName } from '../../../utils/groupView';
import { addDays, todayInZone, weekStartOfIso } from '../../../utils/shelterTime';
import { BackIcon, ForwardIcon } from '../icons';
import MyShifts from './MyShifts';
import WhosOn from './WhosOn';
import { isIsoDate, requestedShifts, shiftBlocks, weekRange } from './shifts';
import { useLoad } from './useLoad';
import '../controls.css';
import './Schedule.css';

interface SchedulePageProps {
  groupId: number;
  userId: number;
  canManage: boolean;
  // The site admin's "Viewing as" control.
  viewingAs?: React.ReactNode;
}

const TITLES: Record<ScheduleTabName, string> = {
  mine: 'My shifts', on: "Who's on", cover: 'Needs cover', hours: 'Regular hours',
};

// A group's schedule in the new look. It needs a key by group.
const SchedulePage: React.FC<SchedulePageProps> = ({ groupId, userId, canManage, viewingAs }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const timeZone = useShelterTimeZone();
  const today = todayInZone(timeZone);
  const tab = resolveScheduleTab(searchParams.get('tab'));
  const chosenDate = searchParams.get('date');
  const date = isIsoDate(chosenDate) ? chosenDate : today;
  const weekStart = weekStartOfIso(date);

  // Raised when something changed, to load everything shown again.
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  // Phones keep a page for days, while others take and ask for shifts.
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const fetchRequests = useCallback(
    (signal: AbortSignal) => scheduleApi.listCoverageRequests(groupId, { signal }).then(({ data }) => data),
    [groupId],
  );
  const { data: requests } = useLoad(fetchRequests, version);
  // The list on the Needs cover tab loads its own, and has the last word.
  const [listed, setListed] = useState<CoverageRequestListItem[] | null>(null);
  useEffect(() => setListed(null), [requests]);
  const open = listed ?? requests;
  const openCount = open ? shiftBlocks(requestedShifts(open)).length : 0;

  // A day isn't a page of its own, so Back leaves the schedule.
  const setDate = (day: string) => {
    const params = new URLSearchParams(searchParams);
    if (day === today) params.delete('date');
    else params.set('date', day);
    setSearchParams(params, { replace: true });
  };

  const tabLink = (name: ScheduleTabName, label: string) => (
    <Link
      to={scheduleTabPath(groupId, name)}
      replace={tab === name}
      className="nl-segments__item"
      aria-current={tab === name || (tab === 'hours' && name === 'mine') ? 'page' : undefined}
    >
      {label}
    </Link>
  );

  return (
    <div className="nl-page nl-schedule">
      {viewingAs}
      <div className="nl-schedule__top">
        <h1 className="nl-schedule__title" aria-live="polite">
          {TITLES[tab]}
          {tab === 'on' && ` · ${weekRange(weekStart)}`}
        </h1>
        <nav className="nl-segments" aria-label="Schedule">
          {tabLink('mine', 'My shifts')}
          {tabLink('on', "Who's on")}
          {tabLink('cover', openCount > 0 ? `Needs cover ${openCount}` : 'Needs cover')}
        </nav>
        {tab === 'on' && (
          <div className="nl-weeknav">
            <button type="button" className="nl-weeknav__button" aria-label="Previous week" onClick={() => setDate(addDays(date, -7))}>
              <BackIcon /><span>Prev</span>
            </button>
            <strong className="nl-weeknav__range" aria-hidden="true">{weekRange(weekStart)}</strong>
            <button type="button" className="nl-weeknav__button" aria-label="Next week" onClick={() => setDate(addDays(date, 7))}>
              <span>Next</span><ForwardIcon />
            </button>
          </div>
        )}
      </div>

      {tab === 'on' && (
        <WhosOn
          groupId={groupId}
          userId={userId}
          canManage={canManage}
          today={today}
          date={date}
          onDate={setDate}
          version={version}
          onChanged={refresh}
        />
      )}
      {tab === 'mine' && <MyShifts groupId={groupId} userId={userId} today={today} version={version} onChanged={refresh} />}
      {tab === 'cover' && (
        <NeedsCoverageList groupId={groupId} currentUserId={userId} canManageMembers={canManage} onLoaded={setListed} />
      )}
      {tab === 'hours' && (
        <>
          <Link to={scheduleTabPath(groupId, 'mine')} className="nl-text-button">‹ My shifts</Link>
          <ScheduleTab groupId={groupId} currentUserId={userId} canManageMembers={canManage} regularHoursOnly />
        </>
      )}
    </div>
  );
};

export default SchedulePage;
