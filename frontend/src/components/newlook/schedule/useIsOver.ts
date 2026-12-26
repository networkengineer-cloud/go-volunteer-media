import { useShelterTimeZone } from '../../../hooks/useShelterTimeZone';
import { dayOfWeekFromIso, slotDurationMinutes } from '../../../pages/group/scheduleGrid';
import type { ShiftHour } from '../../../pages/group/shiftBlocks';
import { timeInZone, todayInZone } from '../../../utils/shelterTime';

// Whether an hour of the schedule has ended at the shelter, as of this render.
export function useIsOver() {
  const timeZone = useShelterTimeZone();
  const today = todayInZone(timeZone);
  const [hours, minutes] = timeInZone(timeZone).split(':').map(Number);
  return ({ date, hour }: ShiftHour) =>
    date < today || (date === today && hour * 60 + slotDurationMinutes(dayOfWeekFromIso(date), hour) <= hours * 60 + minutes);
}
