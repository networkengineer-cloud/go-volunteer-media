import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { AnimalComment } from '../api/client';
import { sessionDraftPrefix } from '../utils/sessionDraft';
import SessionReportForm from './SessionReportForm';
import type { SessionReportFormHandle } from './SessionReportForm';

let user: { public_id: string } | null;
vi.mock('../hooks/useAuth', () => ({ useAuth: () => ({ user }) }));

const BELLA = 5;
const ZEUS = 8;
const AUTOSAVE_MS = 30_000;

// The goals of the drafts that are kept for an animal, oldest first.
const saved = (animalId: number) =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
    .filter((key) => key.startsWith(sessionDraftPrefix('me', animalId)))
    .sort()
    .map((key) => JSON.parse(localStorage.getItem(key)!).sessionGoal);
const saveEarlierDraft = (animalId: number, sessionGoal: string) =>
  localStorage.setItem(`${sessionDraftPrefix('me', animalId)}1000000000000`, JSON.stringify({ sessionGoal }));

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
    expect(saved(BELLA)).toEqual(['Yard time']);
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
    expect(saved(BELLA)).toEqual([]);
    expect(saved(ZEUS)).toEqual(['Yard time']);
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
    expect(saved(BELLA)).toEqual(['Muzzle training']);
    unmount();

    const again = render(form());
    fireEvent.click(screen.getByRole('button', { name: 'Restore Draft' }));
    await act(async () => fireEvent.submit(again.container.querySelector('form')!));
    expect(saved(BELLA)).toEqual([]);
  });
});

describe('SessionReportForm with an earlier draft still on offer', () => {
  it('keeps both, and says what restoring does', () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    render(form());
    expect(screen.queryByText(/replaces what you entered/)).not.toBeInTheDocument();
    type('Yard time');
    autosave();
    autosave();
    expect(saved(BELLA)).toEqual(['Muzzle training', 'Yard time']);
    expect(screen.getByText(/replaces what you entered/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Restore Draft' }));
    expect(goal()).toHaveValue('Muzzle training');
    expect(saved(BELLA)).toEqual(['Muzzle training']);
  });

  it('dismisses only that one', () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    render(form());
    type('Yard time');
    autosave();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(saved(BELLA)).toEqual(['Yard time']);
  });

  it('keeps both when a note is moved to its animal', () => {
    saveEarlierDraft(ZEUS, 'Muzzle training');
    const { rerender } = render(form());
    type('Yard time');
    autosave();
    rerender(form({ animalId: ZEUS }));
    // At once, not only with the next autosave.
    expect(saved(BELLA)).toEqual([]);
    expect(saved(ZEUS)).toEqual(['Muzzle training', 'Yard time']);
  });

  it('two tabs each keep their own', () => {
    render(form());
    type('Yard time');
    autosave();
    localStorage.setItem(`${sessionDraftPrefix('me', BELLA)}${Date.now() + 5}`, '{"sessionGoal":"Other tab"}');
    type('Yard time, longer');
    autosave();
    expect(saved(BELLA)).toEqual(['Yard time, longer', 'Other tab']);
  });

  it('follows the note also when another tab dismissed it before', () => {
    const { rerender } = render(form());
    type('Yard time');
    autosave();
    localStorage.clear();
    rerender(form({ animalId: ZEUS }));
    autosave();
    expect(saved(BELLA)).toEqual([]);
    expect(saved(ZEUS)).toEqual(['Yard time']);
  });

  it('keeps the form when there is no room to move it', () => {
    const { rerender } = render(form());
    type('Yard time');
    autosave();
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    rerender(form({ animalId: ZEUS }));
    type('Yard time, longer');
    autosave();
    full.mockRestore();
    expect(goal()).toHaveValue('Yard time, longer');
    expect(screen.queryByText(/draft saved/i)).not.toBeInTheDocument();
    autosave();
    expect(saved(BELLA)).toEqual([]);
    expect(saved(ZEUS)).toEqual(['Yard time, longer']);
  });

  it('keeps the only copy when it does not fit at the other animal', () => {
    const { rerender } = render(form());
    type('Yard time');
    autosave();
    const store = localStorage.setItem.bind(localStorage);
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.startsWith(sessionDraftPrefix('me', ZEUS))) throw new DOMException('full', 'QuotaExceededError');
      store(key, value);
    });
    rerender(form({ animalId: ZEUS }));
    type("Zeus's yard time");
    autosave();
    expect(saved(BELLA)).toEqual(['Yard time']);
    // Back at Bella it is still this form's own, not one from earlier.
    rerender(form());
    expect(offer()).not.toBeInTheDocument();
    rerender(form({ animalId: ZEUS }));
    full.mockRestore();
    autosave();
    expect(saved(BELLA)).toEqual([]);
    expect(saved(ZEUS)).toEqual(["Zeus's yard time"]);
  });

  it('never passes to another person', () => {
    const { rerender } = render(form());
    type('Yard time');
    autosave();
    user = { public_id: 'someone-else' };
    rerender(form());
    expect(goal()).toHaveValue('');
    expect(offer()).not.toBeInTheDocument();
    autosave();
    // Still the first person's, and only theirs.
    expect(saved(BELLA)).toEqual(['Yard time']);
    expect(localStorage.length).toBe(1);
  });

  it('restores what is stored now, not what was when the form opened', () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    const { unmount } = render(form());
    saveEarlierDraft(BELLA, 'Muzzle training, longer');
    fireEvent.click(screen.getByRole('button', { name: 'Restore Draft' }));
    expect(goal()).toHaveValue('Muzzle training, longer');
    unmount();

    render(form());
    localStorage.clear(); // the other tab posted it
    fireEvent.click(screen.getByRole('button', { name: 'Restore Draft' }));
    expect(goal()).toHaveValue('');
    expect(offer()).not.toBeInTheDocument();
  });

  it('is not offered when nobody can read it', () => {
    localStorage.setItem(`${sessionDraftPrefix('me', BELLA)}1000000000000`, '{oops');
    render(form());
    expect(offer()).not.toBeInTheDocument();
    expect(saved(BELLA)).toEqual([]);
  });
});

it('SessionReportForm forgets a draft that was erased again', () => {
  render(form());
  type('Yard time');
  autosave();
  expect(saved(BELLA)).toHaveLength(1);
  type('');
  expect(saved(BELLA)).toEqual([]);
});

describe('SessionReportForm handle', () => {
  const ref = createRef<SessionReportFormHandle>();

  it('discards only the draft of what is in the form', () => {
    saveEarlierDraft(BELLA, 'Muzzle training');
    render(form({ ref }));
    act(() => ref.current!.discardDraft());
    expect(saved(BELLA)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    type('Yard time');
    autosave();
    act(() => ref.current!.discardDraft());
    expect(saved(BELLA)).toEqual([]);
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
