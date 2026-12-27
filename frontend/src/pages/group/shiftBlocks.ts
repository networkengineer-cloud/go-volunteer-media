import { dayOfWeekFromIso, slotDurationMinutes } from './scheduleGrid';

export interface ShiftHour {
  date: string; // YYYY-MM-DD
  hour: number;
}

// Joins back-to-back hours of one date into blocks, soonest first. keyOf says
// which hours belong together, such as those of the same person.
export function toBlocks<T extends ShiftHour>(hours: T[], keyOf: (hour: T) => string | number = () => ''): T[][] {
  const blocks: T[][] = [];
  const lastBlock = new Map<string, T[]>();
  const sorted = [...hours].sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour);
  for (const hour of sorted) {
    const key = `${hour.date} ${keyOf(hour)}`;
    const block = lastBlock.get(key);
    if (block && block[block.length - 1].hour + 1 === hour.hour) {
      block.push(hour);
    } else {
      const started = [hour];
      blocks.push(started);
      lastBlock.set(key, started);
    }
  }
  return blocks;
}

function clock(minutes: number) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  return {
    text: `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, '0')}` : ''}`,
    period: hour >= 12 ? 'PM' : 'AM',
  };
}

// "1 – 4 PM", "11 AM – 1 PM", or "3 – 6:30 PM" with a weekday's long last hour.
export function blockTime(block: ShiftHour[]): string {
  const last = block[block.length - 1];
  const from = clock(block[0].hour * 60);
  const to = clock(last.hour * 60 + slotDurationMinutes(dayOfWeekFromIso(last.date), last.hour));
  return `${from.text}${from.period === to.period ? '' : ` ${from.period}`} – ${to.text} ${to.period}`;
}

// The same for hours with gaps in them: "9 – 11 AM, 1 – 4 PM".
export const hoursTime = (hours: ShiftHour[]) => toBlocks(hours).map(blockTime).join(', ');
