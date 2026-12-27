import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ComponentProps } from 'react';
import type { SessionMetadata } from '../../api/client';
import NoteCard from './NoteCard';

const metadata: SessionMetadata = {
  session_goal: 'Yard time',
  session_outcome: 'Settled quickly',
  other_notes: 'Nail looks long',
  session_rating: 4,
  session_date: '2020-12-27',
  session_start_time: '09:15',
  session_end_time: '10:00',
};
const note = {
  content: 'the text of the comment',
  created_at: '2020-12-27T18:00:00Z',
  user: { id: 2, username: 'morgan', first_name: 'Morgan', last_name: 'Tate' },
  metadata,
};
const animal = { name: 'Juniper', href: '/groups/1/animals/7/view' };

const renderCard = (props: Partial<ComponentProps<typeof NoteCard>> = {}) =>
  render(
    <MemoryRouter>
      <NoteCard note={note} {...props} />
    </MemoryRouter>,
  );

// jsdom has no layout, so say how tall the text is in lines of 20px. Only the
// cut paragraph is asked for its clientHeight.
const layOut = (lines: number) => {
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(lines * 20);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(Math.min(lines, 4) * 20);
};

describe('NoteCard', () => {
  afterEach(() => vi.restoreAllMocks());

  it('is headed by the animal in the feed', () => {
    renderCard({ animal });
    expect(screen.getByRole('heading', { name: 'Juniper' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Juniper' })).toHaveAttribute('href', animal.href);
    expect(screen.getByText('Morgan T. · Dec 27, 2020 · 9:15 – 10:00 AM (45 min)')).toBeInTheDocument();
  });

  it("is headed by the author on the animal's page", () => {
    renderCard();
    expect(screen.getByRole('heading', { name: 'Morgan T.' })).toBeInTheDocument();
    expect(screen.getByText('Dec 27, 2020 · 9:15 – 10:00 AM (45 min)')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('labels the parts of a session', () => {
    renderCard();
    expect(screen.getByText('Goal').parentElement).toHaveTextContent('GoalYard time');
    expect(screen.getByText('How it went').parentElement).toHaveTextContent('How it wentSettled quickly');
    expect(screen.getByText('Other notes').parentElement).toHaveTextContent('Other notesNail looks long');
    expect(screen.queryByText('the text of the comment')).not.toBeInTheDocument();
  });

  it.each([
    [1, 'Poor', 'poor'],
    [2, 'Fair', 'okay'],
    [3, 'Okay', 'okay'],
    [4, 'Good', 'good'],
    [5, 'Great', 'good'],
  ])('shows a rating of %i as %s', (rating, label, tone) => {
    renderCard({ note: { ...note, metadata: { ...metadata, session_rating: rating } } });
    expect(screen.getByText(label)).toHaveClass(`nl-note__rating--${tone}`);
  });

  it.each([undefined, {}, { session_date: '2020-12-27' }])('shows a comment without session fields (%o) as text', (none) => {
    renderCard({ note: { ...note, metadata: none } });
    expect(screen.getByText('the text of the comment')).toBeInTheDocument();
    expect(screen.queryByText('How it went')).not.toBeInTheDocument();
  });

  it('shows escalations in full, in a footer', () => {
    const { container } = renderCard({
      note: { ...note, metadata: { ...metadata, behavior_notes: 'Growled at the gate', medical_notes: 'Limping' } },
    });
    const footer = container.querySelector('.nl-note__footer');
    expect(footer).toHaveTextContent('Behavior escalationGrowled at the gate');
    expect(footer).toHaveTextContent('Medical escalationLimping');
  });

  it('has a footer only for an escalation or for Edit on your own note', async () => {
    const onEdit = vi.fn();
    const { container, unmount } = renderCard({ onEdit });
    expect(container.querySelector('.nl-note__footer')).toBeNull();
    unmount();

    renderCard({ isOwn: true, onEdit });
    expect(screen.getByRole('heading', { name: 'You' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it('cuts "How it went" in the feed once that hides three lines, and shows it in place', async () => {
    layOut(7);
    renderCard({ animal });
    const text = screen.getByText('How it went').parentElement;
    expect(text).toHaveClass('nl-note__text--cut');

    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(text).not.toHaveClass('nl-note__text--cut');

    await userEvent.click(screen.getByRole('button', { name: 'Show less' }));
    expect(text).toHaveClass('nl-note__text--cut');
    expect(screen.getByText('Other notes').parentElement).not.toHaveClass('nl-note__text--cut');
  });

  it("keeps six lines whole, and everything on the animal's page", () => {
    layOut(6);
    const { unmount } = renderCard({ animal });
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
    expect(screen.getByText('How it went').parentElement).not.toHaveClass('nl-note__text--cut');
    unmount();

    layOut(20);
    renderCard();
    expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument();
  });

  it('copes with a deleted author', () => {
    renderCard({ note: { ...note, user: undefined } });
    expect(screen.getByRole('heading', { name: 'Unknown' })).toBeInTheDocument();
  });

  it('shows the photo, and the tags it does not say already', () => {
    const { container } = renderCard({
      note: {
        ...note,
        image_url: '/api/images/abc',
        metadata: { ...metadata, medical_notes: 'Limping' },
        tags: [
          { id: 1, name: 'medical', color: '#f00' },
          { id: 2, name: 'behavior', color: '#00f' },
        ] as never,
      },
    });
    expect(container.querySelector('img')).toHaveAttribute('src', '/api/images/abc');
    expect(screen.getByRole('list', { name: 'Tags' })).toHaveTextContent(/^behavior$/);
  });

  const several = { ...note, image_url: '/api/images/a', image_urls: ['/api/images/a', '/api/images/b'] };

  it('shows one photo, or each of several', () => {
    const { unmount } = renderCard({ note: { ...note, image_url: '/api/images/a' } });
    expect(screen.getByRole('img', { name: 'Photo of this note' })).toHaveAttribute('src', '/api/images/a');
    unmount();

    renderCard({ note: several });
    expect(screen.getByRole('img', { name: 'Photo 1 of this note' })).toHaveAttribute('src', '/api/images/a');
    expect(screen.getByRole('img', { name: 'Photo 2 of this note' })).toHaveAttribute('src', '/api/images/b');
  });

  it('drops a photo that does not load', () => {
    renderCard({ note: several });
    fireEvent.error(screen.getByRole('img', { name: 'Photo 1 of this note' }));
    expect(screen.getByRole('img', { name: 'Photo of this note' })).toHaveAttribute('src', '/api/images/b');
    fireEvent.error(screen.getByRole('img', { name: 'Photo of this note' }));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('opens a photo in full on a click', async () => {
    renderCard({ note: several });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Photo 2 of this note' }));
    const viewer = within(screen.getByRole('dialog'));
    expect(viewer.getByRole('img', { name: 'Photo 2 of this note' })).toHaveAttribute('src', '/api/images/b');
    await userEvent.click(viewer.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
