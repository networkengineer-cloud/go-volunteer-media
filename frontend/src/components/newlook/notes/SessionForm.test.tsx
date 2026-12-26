import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import type { AnimalComment } from '../../../api/client';
import { sessionDraftPrefix } from '../../../utils/sessionDraft';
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
    animalField={null} mayLogSession onShown={() => {}} {...props}
  />
);
const type = (label: string, text: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
const submit = () => act(async () => fireEvent.submit(document.querySelector('form')!));

beforeEach(() => {
  localStorage.clear();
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
    fireEvent.click(screen.getByRole('button', { name: '30 min' }));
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
    expect(drafts()).toEqual([]);
    await act(async () => fail(new Error('offline')));
    expect(drafts()).toEqual(['Yard time']);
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

  it('is not offered for an animal that may not have one, and stays', () => {
    saveEarlierDraft('Muzzle training');
    const { unmount } = render(form({ initialMode: 'quick', mayLogSession: false }));
    expect(screen.queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument();
    unmount();
    expect(drafts()).toEqual(['Muzzle training']);
  });
});
