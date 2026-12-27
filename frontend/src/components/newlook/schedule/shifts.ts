import type {
  Author, CoverageRequestListItem, ScheduleCadence, ScheduleOverviewSlot, ScheduleSlot, UpcomingShift,
} from '../../../api/client';
import { dayOfWeekFromIso, maxHourFor, slotDurationMinutes } from '../../../pages/group/scheduleGrid';
import { hoursTime, toBlocks } from '../../../pages/group/shiftBlocks';
import type { ShiftHour } from '../../../pages/group/shiftBlocks';
import { formatDisplayName } from '../../../utils/formatName';
import { addDays } from '../../../utils/shelterTime';

export interface Person {
  id: number;
  name: string;
}

// One hour of one person, on a date.
export interface PersonShift extends ShiftHour {
  person: Person;
  // 'away': their shift, which someone else has taken.
  status: 'regular' | 'needsCover' | 'covering' | 'away';
  cadence?: ScheduleCadence;
  // Whose shift it was when covering, and who has it when away. Missing if that
  // account is gone.
  other?: Person;
  optional: boolean;
  // The request behind any status but regular.
  requestId?: number;
  // Needs cover, but the viewer is on another shift then.
  viewerIsBusy: boolean;
}

const personOf = ({ id, username, first_name = '', last_name = '' }: Pick<Author, 'id' | 'username'> & Partial<Author>): Person => ({
  id,
  name: formatDisplayName({ username, first_name, last_name }),
});

const STATUS = { normal: 'regular', needs_coverage: 'needsCover', covering: 'covering', covered: 'away' } as const;

// Regular hours saved before weekends got shorter are still there, but the API
// takes nothing for them any more.
const exists = ({ date, hour }: ShiftHour) => hour <= maxHourFor(dayOfWeekFromIso(date));

// Everyone's hours in a week, with those away beside whoever covers for them.
export const weekShifts = (slots: ScheduleOverviewSlot[]): PersonShift[] =>
  slots.filter(exists).flatMap(({ date, hour, members }) =>
    // A deleted account keeps its regular hours, without a name.
    members.filter(({ username }) => username).flatMap((member) => {
      const person = personOf({ ...member, id: member.user_id });
      const other = member.covering_for && personOf(member.covering_for);
      const shift: PersonShift = {
        date,
        hour,
        person,
        status: STATUS[member.status],
        cadence: member.cadence || undefined,
        other,
        optional: member.priority === 'optional',
        requestId: member.coverage_request_id,
        viewerIsBusy: Boolean(member.conflict),
      };
      if (member.status !== 'covering' || !other) return [shift];
      return [shift, { ...shift, person: other, other: person, status: 'away' as const }];
    }),
  );

export const myShifts = (shifts: UpcomingShift[], me: Person): PersonShift[] =>
  shifts.filter(exists).map((shift) => {
    const other = shift.covering_for ?? shift.covered_by;
    return {
      date: shift.date,
      hour: shift.hour,
      person: me,
      status: STATUS[shift.status],
      cadence: shift.cadence || undefined,
      other: other && personOf(other),
      optional: shift.priority === 'optional',
      requestId: shift.coverage_request_id,
      viewerIsBusy: false,
    };
  });

// A deleted account's requests stay open, without a name.
export const requestedShifts = (requests: CoverageRequestListItem[]): PersonShift[] =>
  requests.filter((request) => request.requested_by_name).map((request) => ({
    date: request.date,
    hour: request.hour,
    person: { id: request.requested_by_user_id, name: request.requested_by_name },
    status: 'needsCover',
    optional: request.priority === 'optional',
    requestId: request.id,
    viewerIsBusy: !request.claimable,
  }));

// Back-to-back hours of the same person that are the same kind of shift.
export const shiftBlocks = (shifts: PersonShift[]): PersonShift[][] =>
  toBlocks(shifts, ({ person, status, other }) => `${person.id} ${status} ${other?.id}`);

// Someone who asked for cover isn't coming, so they don't count as on.
export const isOn = ({ status }: PersonShift) => status === 'regular' || status === 'covering';

export const minutesOf = (hours: ShiftHour[]) =>
  hours.reduce((sum, { date, hour }) => sum + slotDurationMinutes(dayOfWeekFromIso(date), hour), 0);

// "3 hours", or "2.5 hours" with a day's long last one.
export function hoursLong(hours: ShiftHour[]): string {
  const total = minutesOf(hours) / 60;
  return `${total} hour${total === 1 ? '' : 's'}`;
}

// "1 – 3 PM is", or "1 – 2 PM, 3 – 4 PM are".
export function hoursAre(hours: ShiftHour[]): string {
  const time = hoursTime(hours);
  return `${time} ${time.includes(',') ? 'are' : 'is'}`;
}

// One is shown as it is, as it may end in someone's initial.
export function sentences(...texts: (string | undefined)[]): string {
  const parts = texts.filter((text) => text !== undefined);
  return parts.length === 1 ? parts[0] : parts.map((part) => `${part.replace(/\.$/, '')}.`).join(' ');
}

// "Week B" for someone who only comes every other week.
export function weekLabel(shifts: PersonShift[]): string | undefined {
  const [first] = shifts;
  if (!first?.cadence || first.cadence === 'weekly' || shifts.some(({ cadence }) => cadence !== first.cadence)) return undefined;
  return first.cadence === 'biweekly_a' ? 'Week A' : 'Week B';
}

// Cover can be optional for some hours of a block and not for others.
export function optionalNote(block: PersonShift[]): string | undefined {
  if (!block.some(({ optional }) => optional)) return undefined;
  return block.every(({ optional }) => optional) ? 'optional' : 'partly optional';
}

// What stands under a person's name or a shift's time.
export function shiftNote(block: PersonShift[], isMine: boolean): string {
  const [shift] = block;
  const optional = optionalNote(block);
  switch (shift.status) {
    case 'covering':
      return shift.other ? `Covering for ${shift.other.name}` : 'Covering';
    case 'away':
      return shift.other ? `${shift.other.name} covers` : 'Away';
    case 'needsCover':
      return `${isMine ? 'You asked for cover' : 'Needs cover'}${optional ? ` (${optional})` : ''}`;
    default:
      return '';
  }
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const CADENCES = { weekly: 'every week', biweekly_a: 'week A only', biweekly_b: 'week B only' };
const A_SUNDAY = '2024-01-07';

// A date for hours that have only a weekday, as a block is about a date.
export const dateOn = (dayOfWeek: number) => addDays(A_SUNDAY, dayOfWeek);

// Regular hours in lines like "Tuesdays 4 – 6:30 PM, week B only".
export const regularHours = (slots: ScheduleSlot[]) =>
  toBlocks(
    slots
      .map(({ day_of_week, hour, cadence }) => ({ date: dateOn(day_of_week), hour, cadence: cadence || 'weekly' as const }))
      .filter(exists),
    ({ cadence }) => cadence,
  ).map((block) => ({
    day: `${DAY_NAMES[dayOfWeekFromIso(block[0].date)]}s`,
    time: hoursTime(block),
    weeks: CADENCES[block[0].cadence],
  }));

// "Sun, Dec 27", in English like the rest of the page.
export const dayLabel = (isoDate: string, style: 'short' | 'long' = 'short') =>
  new Date(`${isoDate}T00:00:00Z`).toLocaleDateString('en-US', { weekday: style, month: 'short', day: 'numeric', timeZone: 'UTC' });

export const monthDay = (isoDate: string) =>
  new Date(`${isoDate}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

// "Dec 27 – Jan 2"
export const weekRange = (weekStart: string) => `${monthDay(weekStart)} – ${monthDay(addDays(weekStart, 6))}`;

export function isIsoDate(text: string | null): text is string {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}
