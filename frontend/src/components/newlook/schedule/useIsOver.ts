import { useEffect, useReducer } from 'react';
import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { dayOfWeekFromIso, slotDurationMinutes } from '../../../pages/group/scheduleGrid';
import type { ShiftHour } from '../../../pages/group/shiftBlocks';
import { timeInZone, todayInZone } from '../../../utils/shelterTime';

// Whether an hour of the schedule has ended at the shelter. Renders again as
// time passes, since phones keep a page open for hours.
export function useIsOver() {
  const timeZone = useShelterTimeZone();
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const timer = setInterval(renderAgain, 60_000);
    document.addEventListener('visibilitychange', renderAgain);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', renderAgain);
    };
  }, []);
  const today = todayInZone(timeZone);
  const [hours, minutes] = timeInZone(timeZone).split(':').map(Number);
  return ({ date, hour }: ShiftHour) =>
    date < today || (date === today && hour * 60 + slotDurationMinutes(dayOfWeekFromIso(date), hour) <= hours * 60 + minutes);
}
