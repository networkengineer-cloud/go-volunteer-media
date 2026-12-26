import React, { useCallback, useState } from 'react';
import { scheduleApi } from '../../../api/client';
import { hoursTime } from '../../../pages/group/shiftBlocks';
import { addDays, weekStartOfIso } from '../../../utils/shelterTime';
import SkeletonLoader from '../../SkeletonLoader';
import DayView from './DayView';
import HourSheet from './HourSheet';
import PeopleSheet from './PeopleSheet';
import type { ShiftAction } from './PeopleSheet';
import ReassignSheet from './ReassignSheet';
import WeekView from './WeekView';
import { dayLabel, shiftBlocks, weekShifts } from './shifts';
import type { PersonShift } from './shifts';
import { useLoad } from './useLoad';

interface WhosOnProps {
  groupId: number;
  userId: number;
  canManage: boolean;
  today: string;
  // The day shown on phones. Desktop shows its week.
  date: string;
  onDate: (date: string) => void;
  version: number;
  onChanged: () => void;
}

type Sheet =
  | { type: 'people'; date: string; hour?: number; shifts: PersonShift[][] }
  | { type: ShiftAction; hours: PersonShift[] };

const WhosOn: React.FC<WhosOnProps> = ({ groupId, userId, canManage, today, date, onDate, version, onChanged }) => {
  const weekStart = weekStartOfIso(date);
  const fetchWeek = useCallback(
    (signal: AbortSignal) =>
      scheduleApi.getOverview(groupId, { weekStart, signal }).then(({ data }) => weekShifts(data.slots)),
    [groupId, weekStart],
  );
  const { data: shifts, failed } = useLoad(fetchWeek, version);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const close = () => setSheet(null);
  const done = () => {
    close();
    onChanged();
  };

  // Someone's whole day, or everyone at an hour with the block that hour is in.
  const openPerson = (own: PersonShift[]) => setSheet({ type: 'people', date, shifts: shiftBlocks(own) });
  const openHour = (day: string, hour: number) =>
    setSheet({
      type: 'people',
      date: day,
      hour,
      shifts: shiftBlocks((shifts ?? []).filter((shift) => shift.date === day)).filter((block) =>
        block.some((shift) => shift.hour === hour),
      ),
    });

  return (
    <>
      <div className="nl-days" role="group" aria-label="Day">
        {Array.from({ length: 7 }, (_, day) => addDays(weekStart, day)).map((day) => {
          const [weekday, monthDay] = dayLabel(day).split(', ');
          return (
            <button
              key={day}
              type="button"
              className={`nl-days__day ${day === today ? 'nl-days__day--today' : ''}`}
              aria-pressed={day === date}
              aria-label={`${dayLabel(day, 'long')}${day === today ? ', today' : ''}`}
              onClick={() => onDate(day)}
            >
              {weekday}
              <strong>{monthDay.split(' ')[1]}</strong>
            </button>
          );
        })}
      </div>

      {shifts ? (
        <>
          <DayView date={date} shifts={shifts.filter((shift) => shift.date === date)} userId={userId} onOpen={openPerson} />
          <WeekView weekStart={weekStart} today={today} shifts={shifts} userId={userId} onOpen={openHour} />
        </>
      ) : failed ? (
        <div className="nl-card nl-schedule__message" role="alert">
          <p>Couldn't load who's on.</p>
          <button type="button" className="nl-button" onClick={onChanged}>Try again</button>
        </div>
      ) : (
        <div aria-busy="true"><SkeletonLoader variant="card" count={2} /></div>
      )}

      {sheet?.type === 'people' && (
        <PeopleSheet
          title={dayLabel(sheet.date, 'long')}
          subtitle={sheet.hour === undefined ? undefined : hoursTime([{ date: sheet.date, hour: sheet.hour }])}
          shifts={sheet.shifts}
          userId={userId}
          canManage={canManage}
          isPast={sheet.date < today}
          onAction={(type, hours) => setSheet({ type, hours })}
          onClose={close}
        />
      )}
      {sheet?.type === 'reassign' && <ReassignSheet groupId={groupId} hours={sheet.hours} onClose={close} onDone={done} />}
      {sheet && sheet.type !== 'people' && sheet.type !== 'reassign' && (
        <HourSheet groupId={groupId} action={sheet.type} hours={sheet.hours} onClose={close} onDone={done} />
      )}
    </>
  );
};

export default WhosOn;
