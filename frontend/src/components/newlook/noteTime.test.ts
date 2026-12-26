import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { noteTime } from './noteTime';

const ZONE = 'America/Chicago';
const session = { session_date: '2026-12-27' };

describe('noteTime', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-28T18:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('shows the session date, times and length', () => {
    const at = (start: string, end: string) =>
      noteTime('2026-12-28T12:00:00Z', { ...session, session_start_time: start, session_end_time: end }, ZONE);
    expect(at('09:15', '10:00')).toBe('Dec 27 · 9:15 – 10:00 AM (45 min)');
    expect(at('11:30', '13:00')).toBe('Dec 27 · 11:30 AM – 1:00 PM (1 hr 30 min)');
    expect(at('23:30', '00:30')).toBe('Dec 27 · 11:30 PM – 12:30 AM (1 hr)');
    expect(at('09:00', '09:00')).toBe('Dec 27 · 9:00 – 9:00 AM');
  });

  it('copes with a session that is missing its times', () => {
    expect(noteTime('2026-12-28T12:00:00Z', { ...session, session_start_time: '09:15' }, ZONE)).toBe('Dec 27 · from 9:15 AM');
    expect(noteTime('2026-12-28T12:00:00Z', { ...session, session_end_time: '14:05' }, ZONE)).toBe('Dec 27 · until 2:05 PM');
    expect(noteTime('2026-12-28T12:00:00Z', session, ZONE)).toBe('Dec 27');
  });

  it('shows when a comment was written, on the shelter clock', () => {
    // Already Dec 28 in UTC.
    expect(noteTime('2026-12-28T03:30:00Z', null, ZONE)).toMatch(/^Dec 27 · 9:30\sPM$/);
  });

  it('adds the year to older notes', () => {
    expect(noteTime('2026-01-01T12:00:00Z', { session_date: '2025-12-27' }, ZONE)).toBe('Dec 27, 2025');
  });
});
