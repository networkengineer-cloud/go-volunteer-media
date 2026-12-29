import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { AnimalComment } from '../../../api/client';
import { sessionDraftPrefix } from '../../../utils/sessionDraft';
import { readUnsentNote, storeUnsentNote, unsentNoteKey } from '../../../utils/unsentNote';
import SessionForm from './SessionForm';
import type { SessionFormHandle } from './SessionForm';

vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { public_id: 'me' } }) }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));

const PREFIX = sessionDraftPrefix('me', 5);
const drafts = () =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
    .filter((key) => key.startsWith(PREFIX))
    .sort()
    .map((key) => JSON.parse(localStorage.getItem(key)!).sessionGoal);
const saveEarlierDraft = (sessionGoal: string) => localStorage.setItem(`${PREFIX}1000000000000`, JSON.stringify({ sessionGoal }));

const ref = createRef<SessionFormHandle>();
const TAGS = [{ id: 3, name: 'friendly' }, { id: 4, name: 'behavior', is_system: true }] as never;
const onSubmit = vi.fn();
const form = (props: Partial<ComponentProps<typeof SessionForm>> = {}) => (
  <SessionForm
    ref={ref} id="form" animalId={5} availableTags={TAGS} onSubmit={onSubmit} submitting={false}
    animalField={null} onShown={() => {}} {...props}
  />
);
const type = (label: string, text: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const submit = () => act(async () => fireEvent.submit(document.querySelector('form')!));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T18:00:00Z') });
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  onSubmit.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('SessionForm: what counts as entered', () => {
  it('is not a draft that was only looked at', () => {
    saveEarlierDraft('Muzzle training');
    render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    expect(ref.current!.isDirty()).toBe(false);
    type('Goal', 'Muzzle training, day 2');
    expect(ref.current!.isDirty()).toBe(true);
  });

  it('is a tap as well as typing', () => {
    render(form());
    expect(ref.current!.isDirty()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Start Set time' }));
    expect(ref.current!.isDirty()).toBe(true);
  });

  it('is not a tag that the form adds to a note by itself', () => {
    const note = {
      id: 1, content: 'Hello', image_url: '', tags: [{ id: 3, name: 'friendly' }],
      metadata: { session_goal: 'Yard time', behavior_notes: 'Barked', session_date: '2026-12-01' },
    } as unknown as AnimalComment;
    render(form({ editingComment: note }));
    expect(ref.current!.isDirty()).toBe(false);
  });
});

describe('SessionForm: start and end', () => {
  // Safari shows "12:30 PM" in an empty time field, as if that were filled in.
  it('say that they are not set, rather than show a time that is none', async () => {
    render(form());
    expect(document.querySelector('input[type="time"]')).toBeNull();
    type('Goal', 'Yard time');
    await submit();
    const session = onSubmit.mock.calls[0][3];
    expect([session.session_start_time, session.session_end_time]).toEqual([undefined, undefined]);
  });

  it('start with a real time when tapped, ready to change', () => {
    vi.setSystemTime(new Date('2026-12-26T18:03:00Z')); // 12:03 PM at the shelter
    render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Start Set time' }));
    expect(screen.getByLabelText('Start')).toHaveValue('11:30');
    expect(screen.getByLabelText('Start')).toHaveFocus();
    type('Start', '09:10');
    fireEvent.click(screen.getByRole('button', { name: 'End Set time' }));
    expect(screen.getByLabelText('End')).toHaveValue('09:40');
  });

  it('say how long that was, and when it is unlikely', () => {
    render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Start Set time' }));
    type('Start', '09:10');
    expect(screen.queryByText(/ min$/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'End Set time' }));
    type('End', '09:55');
    expect(screen.getByText('45 min')).toBeInTheDocument();
    type('End', '21:55');
    expect(screen.getByText("That's 12 hr 45 min. Check the times.")).toBeInTheDocument();
  });

  it('go by the end when that is set first', () => {
    vi.setSystemTime(new Date('2026-12-26T18:03:00Z'));
    render(form());
    fireEvent.click(screen.getByRole('button', { name: 'End Set time' }));
    expect(screen.getByLabelText('End')).toHaveValue('12:00');
    type('End', '10:00');
    fireEvent.click(screen.getByRole('button', { name: 'Start Set time' }));
    expect(screen.getByLabelText('Start')).toHaveValue('09:30');
  });

  it('stay in place while a time is being retyped, and can be emptied', () => {
    render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Start Set time' }));
    const field = screen.getByLabelText('Start');
    type('Start', ''); // what the browser reports between two parts
    expect(screen.getByLabelText('Start')).toBe(field);
    fireEvent.blur(field);
    expect(screen.getByRole('button', { name: 'Start Set time' })).toBeInTheDocument();
  });
});

describe('SessionForm: a session that was not sent', () => {
  it('is kept when the form goes away without a word', () => {
    const { unmount } = render(form());
    type('Goal', 'Yard time');
    unmount();
    expect(drafts()).toEqual(['Yard time']);
  });

  it('is forgotten when discarded, but not a draft that was only on offer', () => {
    saveEarlierDraft('Muzzle training');
    const { unmount } = render(form());
    type('Goal', 'Yard time');
    ref.current!.discard();
    unmount();
    expect(drafts()).toEqual(['Muzzle training']);
  });

  it('is forgotten once sent, also when the form is gone by then', async () => {
    let finish = () => {};
    onSubmit.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { unmount } = render(form());
    type('Goal', 'Yard time');
    await submit();
    unmount();
    await act(async () => finish());
    expect(drafts()).toEqual([]);
  });

  it('is kept when sending fails after the form is gone', async () => {
    let fail: (error: Error) => void = () => {};
    onSubmit.mockReturnValue(new Promise<void>((_, reject) => (fail = reject)));
    const { unmount } = render(form());
    type('Goal', 'Yard time');
    await submit();
    unmount();
    await act(async () => fail(new Error('offline')));
    expect(drafts()).toEqual(['Yard time']);
  });

  it('is kept when sending fails or the tab closes with the form open, and forgotten once sent', async () => {
    onSubmit.mockRejectedValueOnce(new Error('expired'));
    render(form());
    type('Goal', 'Yard time');
    await submit();
    expect(drafts()).toEqual(['Yard time']);
    type('Goal', 'Yard time, twice');
    act(() => window.dispatchEvent(new Event('pagehide')));
    expect(drafts()).toEqual(['Yard time, twice']);
    type('Goal', 'Yard time, thrice');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    visibility.mockRestore();
    expect(drafts()).toEqual(['Yard time, thrice']);
    await submit();
    expect(drafts()).toEqual([]);
  });

  it('is kept when a quick note is sent instead, without its tags', async () => {
    const { unmount } = render(form());
    type('Goal', 'Yard time');
    fireEvent.click(screen.getByRole('tab', { name: 'Escalations' }));
    type('Behavior', 'Barked');
    act(() => ref.current!.toggleMode());
    type('Note', 'Ate well');
    await submit();
    expect(onSubmit).toHaveBeenCalledWith('Ate well', '', [], undefined);
    unmount();
    expect(drafts()).toEqual(['Yard time']);
  });

});

describe('SessionForm: a quick note that was not sent', () => {
  const key = unsentNoteKey('me', 5);
  const keep = (text: string) => storeUnsentNote(key, { text, animalName: 'Rex', told: true, keptAt: Date.now() });
  const onFailed = (keepText: (animalName: string, told: boolean) => void) => keepText('Rex', true);

  it('is kept when sending fails, and forgotten once sent', async () => {
    onSubmit.mockRejectedValueOnce(new Error('offline'));
    render(form({ initialMode: 'quick', onFailed }));
    type('Note', 'Ate well');
    await submit();
    expect(readUnsentNote(key)?.text).toBe('Ate well');
    await submit();
    expect(readUnsentNote(key)).toBeNull();
  });

  it('comes back in a quick note, but stays out of a session', () => {
    keep('Ate well');
    render(form());
    expect(ref.current!.isDirty()).toBe(false);
    act(() => ref.current!.toggleMode());
    expect(screen.getByLabelText('Note')).toHaveValue('Ate well');
    ref.current!.discard();
    expect(readUnsentNote(key)).toBeNull();
  });

  it('is forgotten when erased', () => {
    keep('Ate well');
    render(form({ initialMode: 'quick' }));
    type('Note', '');
    expect(readUnsentNote(key)).toBeNull();
  });

  it('does not replace another one, and moves along to another animal', async () => {
    onSubmit.mockRejectedValue(new Error('offline'));
    const { rerender } = render(form({ initialMode: 'quick', onFailed, animalId: 6 }));
    type('Note', 'Slept');
    await submit();
    keep('Ate well');
    rerender(form({ initialMode: 'quick', onFailed }));
    expect(screen.getByLabelText('Note')).toHaveValue('Slept');
    await submit();
    expect(readUnsentNote(unsentNoteKey('me', 6))).toBeNull();
    expect(readUnsentNote(key)?.text).toBe('Ate well\n\nSlept');
  });

  it("stays with its animal when another one is picked, unless it was changed", () => {
    keep('Ate well');
    const { rerender } = render(form({ initialMode: 'quick' }));
    rerender(form({ initialMode: 'quick', animalId: 6 }));
    expect(screen.getByLabelText('Note')).toHaveValue('');
    expect(readUnsentNote(key)?.text).toBe('Ate well');
    rerender(form({ initialMode: 'quick' }));
    expect(screen.getByLabelText('Note')).toHaveValue('Ate well');
    type('Note', 'Ate very well');
    rerender(form({ initialMode: 'quick', animalId: 6 }));
    expect(screen.getByLabelText('Note')).toHaveValue('Ate very well');
  });

  it('is not mixed up when its text was typed anew', async () => {
    const other = (animalId: number, text: string) =>
      storeUnsentNote(unsentNoteKey('me', animalId), { text, animalName: 'Rex', told: true, keptAt: Date.now() });
    keep('Ate well');
    other(6, 'Slept');
    other(7, 'Barked');
    onSubmit.mockRejectedValueOnce(new Error('offline'));
    const { rerender } = render(form({ initialMode: 'quick', onFailed }));
    type('Note', '');
    type('Note', 'Ate well');
    rerender(form({ initialMode: 'quick', onFailed, animalId: 6 }));
    await submit();
    rerender(form({ initialMode: 'quick', onFailed, animalId: 7 }));
    expect(screen.getByLabelText('Note')).toHaveValue('Ate well');
    await submit();
    expect(readUnsentNote(unsentNoteKey('me', 6))?.text).toBe('Slept');
    expect(readUnsentNote(unsentNoteKey('me', 7))?.text).toBe('Barked');
  });

  it('leaves an earlier one that was not in the form', async () => {
    onSubmit.mockRejectedValueOnce(new Error('offline'));
    const { rerender } = render(form({ initialMode: 'quick', onFailed, animalId: 6 }));
    type('Note', 'Slept');
    keep('Ate well');
    rerender(form({ initialMode: 'quick', onFailed }));
    await submit();
    expect(readUnsentNote(key)?.text).toBe('Ate well\n\nSlept');
    await submit();
    expect(readUnsentNote(key)?.text).toBe('Ate well');
  });

  it("doesn't come back in a note being edited", () => {
    keep('Ate well');
    render(form({ editingComment: { id: 1, content: 'Hello', image_url: '' } as unknown as AnimalComment }));
    expect(screen.getByLabelText('Note')).toHaveValue('Hello');
  });
});

describe('SessionForm: an animal in bite quarantine', () => {
  const quarantined = { name: 'Rex', since: '2026-12-20' };

  it('takes sessions up to the day it began, and none without a date', async () => {
    render(form({ quarantined, opening: { date: '2026-12-21' } }));
    expect(screen.getByText(/^Rex has been in bite quarantine since Dec 20/)).toBeInTheDocument();
    type('Goal', 'Yard time');
    for (const date of ['2026-12-21', '']) {
      type('Date', date);
      await submit();
      expect(screen.getByRole('alert')).toHaveTextContent(/since Dec 20\. Pick a date up to that day/);
      expect(screen.getByLabelText('Date')).toHaveFocus();
      expect(screen.getByLabelText('Date')).toHaveAccessibleDescription(/Pick a date up to that day/);
    }
    expect(onSubmit).not.toHaveBeenCalled();
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual(
      [1, 2].flatMap(() => [screen.getByRole('alert'), screen.getByLabelText('Date')]));
    type('Date', '2026-12-20');
    await submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.any(String), '', [], expect.objectContaining({ session_date: '2026-12-20' }));
  });

  it('gives its date to nobody else, unless someone chose it', () => {
    const { rerender } = render(form({ quarantined, opening: { date: '2026-12-20' } }));
    type('Goal', 'Yard time');
    rerender(form({ opening: { date: '2026-12-26' } }));
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-26');
    type('Date', '2026-12-25');
    rerender(form({ quarantined, opening: { date: '2026-12-20' } }));
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-25');
  });

  it('leaves the date of a restored draft as it was', () => {
    localStorage.setItem(`${PREFIX}1000000000000`, JSON.stringify({ sessionGoal: 'Walk', sessionDate: '2026-12-20' }));
    const { rerender } = render(form({ quarantined, opening: { date: '2026-12-20' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
    rerender(form({ opening: { date: '2026-12-26' } }));
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-20');
  });

  it('takes a quick note on any day', async () => {
    render(form({ quarantined, initialMode: 'quick', opening: { date: '2026-12-26' } }));
    type('Note', 'Ate well');
    await submit();
    expect(onSubmit).toHaveBeenCalled();
  });
});
