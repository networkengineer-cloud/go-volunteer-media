import type { SessionMetadata } from '../../api/client';
import { todayInZone } from '../../utils/shelterTime';

// "Dec 27", with the year when it isn't this one.
export function shortDate(isoDate: string, thisYear: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: isoDate.startsWith(thisYear) ? undefined : 'numeric',
  });
}

const minutesOf = (time: string) => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};

const clock = (time: string) => {
  const minutes = minutesOf(time);
  const hour = Math.floor(minutes / 60);
  return {
    text: `${hour % 12 || 12}:${String(minutes % 60).padStart(2, '0')}`,
    period: hour >= 12 ? 'PM' : 'AM',
  };
};

const DAY = 24 * 60;

// The time so many minutes later, or earlier.
export function shiftTime(time: string, minutes: number): string {
  const total = (minutesOf(time) + minutes + DAY) % DAY;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

// How many minutes a session took. An end before the start is past midnight.
export const minutesBetween = (start: string, end: string) => (minutesOf(end) - minutesOf(start) + DAY) % DAY;

// "45 min", "1 hr", "1 hr 30 min".
export function length(start: string, end: string): string {
  const total = minutesBetween(start, end);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [hours && `${hours} hr`, minutes && `${minutes} min`].filter(Boolean).join(' ');
}

// "9:15 – 10:00 AM (45 min)", or "11:30 AM – 12:15 PM (45 min)" across noon.
function timeRange(start: string, end: string): string {
  const from = clock(start);
  const to = clock(end);
  const first = from.period === to.period ? from.text : `${from.text} ${from.period}`;
  const duration = length(start, end);
  return `${first} – ${to.text} ${to.period}${duration && ` (${duration})`}`;
}

// The day something was written, on the shelter's calendar.
export const dayWritten = (createdAt: string, timeZone: string): string =>
  shortDate(todayInZone(timeZone, new Date(createdAt)), todayInZone(timeZone).slice(0, 4));

// When a note is from: the session's own date and times if it has them, else
// when it was written, on the shelter's clock.
export function noteTime(createdAt: string, session: SessionMetadata | null, timeZone: string): string {
  const written = new Date(createdAt);
  const thisYear = todayInZone(timeZone).slice(0, 4);
  const date = shortDate(session?.session_date || todayInZone(timeZone, written), thisYear);

  const { session_start_time: start, session_end_time: end } = session ?? {};
  if (start && end) return `${date} · ${timeRange(start, end)}`;
  if (start || end) {
    const { text, period } = clock((start || end)!);
    return `${date} · ${start ? 'from' : 'until'} ${text} ${period}`;
  }
  // The day of a session logged later says nothing about its time.
  if (session?.session_date) return date;
  return `${date} · ${written.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' })}`;
}
