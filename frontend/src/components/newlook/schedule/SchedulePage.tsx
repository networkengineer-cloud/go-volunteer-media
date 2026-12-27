import React, { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { scheduleApi } from '../../../api/client';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { resolveScheduleTab, scheduleTabPath } from '../../../utils/groupView';
import type { ScheduleTabName } from '../../../utils/groupView';
import { addDays, todayInZone, weekStartOfIso } from '../../../utils/shelterTime';
import { BackIcon, ForwardIcon } from '../icons';
import MyShifts from './MyShifts';
import NeedsCover from './NeedsCover';
import RegularHours from './RegularHours';
import WhosOn from './WhosOn';
import { isIsoDate, requestedShifts, shiftBlocks, weekRange } from './shifts';
import { useIsOver } from './useIsOver';
import { useLoad } from '../useLoad';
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
  const { data: requests, failed } = useLoad(fetchRequests, version);
  const isOver = useIsOver();
  // The API lists all of today's, whatever the time.
  const open = requests && shiftBlocks(requestedShifts(requests).filter((hour) => !isOver(hour)));
  const openCount = open?.length ?? 0;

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
      aria-current={tab === name ? 'page' : undefined}
    >
      {label}
    </Link>
  );

  // A page of its own under My shifts, where the shell's Back leads.
  if (tab === 'hours') {
    return (
      <div className="nl-page nl-schedule">
        {viewingAs}
        <div className="nl-regular__top">
          <h1 className="nl-schedule__title">{TITLES.hours}</h1>
          <p className="nl-regular__intro">
            Click the first hour, then the last, and the hours between fill in. Click an hour you have to take it off.
          </p>
          <Link to={scheduleTabPath(groupId, 'mine')} className="nl-text-button">‹ My shifts</Link>
        </div>
        <RegularHours groupId={groupId} userId={userId} canManage={canManage} today={today} version={version} onChanged={refresh} />
      </div>
    );
  }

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
        <NeedsCover
          groupId={groupId}
          userId={userId}
          canManage={canManage}
          today={today}
          blocks={open}
          failed={failed}
          version={version}
          onChanged={refresh}
        />
      )}
    </div>
  );
};

export default SchedulePage;
