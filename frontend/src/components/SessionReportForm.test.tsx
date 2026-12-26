import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { AnimalComment } from '../api/client';
import { sessionDraftKey } from '../utils/sessionDraft';
import SessionReportForm from './SessionReportForm';
import type { SessionReportFormHandle } from './SessionReportForm';

let user: { public_id: string } | null;
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user }) }));

const BELLA = 5;
const ZEUS = 8;
const AUTOSAVE_MS = 30_000;

const key = (animalId: number) => sessionDraftKey('me', animalId);
const saved = (animalId: number) => JSON.parse(localStorage.getItem(key(animalId)) ?? 'null');
const saveEarlierDraft = (animalId: number, sessionGoal: string) =>
  localStorage.setItem(key(animalId), JSON.stringify({ sessionGoal }));

const form = (props: Partial<ComponentProps<typeof SessionReportForm>> = {}) => (
  <SessionReportForm animalId={BELLA} availableTags={[]} onSubmit={vi.fn().mockResolvedValue(undefined)} submitting={false} {...props} />
);
// The desktop fields; the phone layout has its own with the same state.
const goal = () => screen.getByLabelText('Session goal', { selector: '#session-goal' });
const type = (text: string) => fireEvent.change(goal(), { target: { value: text } });
const autosave = () => act(() => vi.advanceTimersByTime(AUTOSAVE_MS));
const offer = () => screen.queryByText(/You have an unsaved draft/);

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  user = { public_id: 'me' };
});
afterEach(() => vi.useRealTimers());

describe('SessionReportForm drafts', () => {
  it("are offered to the person who wrote them, not to the device's next one", () => {
    const { unmount } = render(form());
    type('Yard time');
    autosave();
    expect(saved(BELLA)).toMatchObject({ sessionGoal: 'Yard time' });
    unmount();

    user = { public_id: 'someone-else' };
    const other = render(form());
    expect(offer()).not.toBeInTheDocument();
    other.unmount();

    user = { public_id: 'me' };
    render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Restore Draft' }));
    expect(goal()).toHaveValue('Yard time');
  });

  it('from before they had an owner are removed', () => {
    localStorage.setItem('session_draft_5', '{"medicalNotes":"Limping"}');
    localStorage.setItem('theme', 'dark');
    render(form());
    expect(offer()).not.toBeInTheDocument();
    expect(localStorage.getItem('session_draft_5')).toBeNull();
    expect(localStorage.getItem('theme')).toBe('dark');
  });

  it('follow the note to another animal', () => {
    const { rerender } = render(form());
    type('Yard time');
    rerender(form({ animalId: ZEUS }));
    autosave();
    expect(saved(BELLA)).toBeNull();
    expect(saved(ZEUS)).toMatchObject({ sessionGoal: 'Yard time' });
  });

  it('are offered for the animal the form is about now', () => {
    saveEarlierDraft(ZEUS, 'Muzzle training');
    const { rerender } = render(form());
    expect(offer()).not.toBeInTheDocument();
    rerender(form({ animalId: ZEUS }));
    expect(offer()).toBeInTheDocument();
    rerender(form());
    expect(offer()).not.toBeInTheDocument();
  });

  it('are gone once the report is posted, but not one that was only offered', async () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    const { container, unmount } = render(form({ initialMode: 'quick' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ate well' } });
    await act(async () => fireEvent.submit(container.querySelector('form')!));
    expect(saved(BELLA)).toMatchObject({ sessionGoal: 'Muzzle training' });
    unmount();

    const again = render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Restore Draft' }));
    await act(async () => fireEvent.submit(again.container.querySelector('form')!));
    expect(saved(BELLA)).toBeNull();
  });
});

describe('SessionReportForm with an earlier draft still on offer', () => {
  it('does not write over it, and says what restoring does', () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    render(form());
    expect(screen.queryByText(/replaces what you entered/)).not.toBeInTheDocument();
    type('Yard time');
    autosave();
    expect(saved(BELLA)).toEqual({ sessionGoal: 'Muzzle training' });
    expect(screen.getByText(/replaces what you entered/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    autosave();
    expect(saved(BELLA)).toMatchObject({ sessionGoal: 'Yard time' });
  });

  it('keeps it when a note is moved to its animal', () => {
    saveEarlierDraft(ZEUS, 'Muzzle training');
    const { rerender } = render(form());
    type('Yard time');
    rerender(form({ animalId: ZEUS }));
    autosave();
    expect(saved(ZEUS)).toEqual({ sessionGoal: 'Muzzle training' });
  });
});

it('SessionReportForm forgets a draft that was erased again', () => {
  render(form());
  type('Yard time');
  autosave();
  expect(saved(BELLA)).not.toBeNull();
  type('');
  expect(saved(BELLA)).toBeNull();
});

describe('SessionReportForm handle', () => {
  const ref = createRef<SessionReportFormHandle>();

  it('discards only the draft of what is in the form', () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    render(form({ ref }));
    act(() => ref.current!.discardDraft());
    expect(saved(BELLA)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    type('Yard time');
    autosave();
    act(() => ref.current!.discardDraft());
    expect(saved(BELLA)).toBeNull();
  });

  it('is not dirty when a draft was only looked at', () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    render(form({ ref }));
    fireEvent.click(screen.getByRole('button', { name: 'Restore Draft' }));
    expect(ref.current!.isDirty()).toBe(false);
    type('Muzzle training, day 2');
    expect(ref.current!.isDirty()).toBe(true);
  });

  it('is dirty after a tap as well as after typing', () => {
    render(form({ ref }));
    expect(ref.current!.isDirty()).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Now' })[0]);
    expect(ref.current!.isDirty()).toBe(true);
  });

  it('knows an edited note from an untouched one', () => {
    const note = {
      id: 1, content: 'Hello', image_url: '/api/images/a', tags: [{ id: 3, name: 'friendly' }],
      metadata: { session_goal: 'Yard time', behavior_notes: 'Barked', session_date: '2026-12-01' },
    } as unknown as AnimalComment;
    // The behavior tag is one that the form adds by itself.
    const availableTags = [{ id: 3, name: 'friendly' }, { id: 4, name: 'behavior', is_system: true }] as never;
    render(form({ ref, editingComment: note, availableTags }));
    expect(ref.current!.isDirty()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: /remove.*(image|photo)/i }));
    expect(ref.current!.isDirty()).toBe(true);
  });
});
