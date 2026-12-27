import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { animalCommentsApi, animalsApi, commentTagsApi, groupsApi } from '../../../api/client';
import type { Animal, AnimalComment, Group, GroupMembership } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import { sessionDraftPrefix } from '../../../utils/sessionDraft';
import AnimalPage from './AnimalPage';

const account = vi.hoisted(() => ({ user: { id: 1, public_id: 'me', username: 'me' }, isAdmin: false }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => account }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    animalsApi: { ...actual.animalsApi, getById: vi.fn(), getAll: vi.fn() },
    groupsApi: { ...actual.groupsApi, getById: vi.fn(), getMembership: vi.fn() },
    animalCommentsApi: {
      getAll: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), getDeleted: vi.fn(), getHistory: vi.fn(), getPosition: vi.fn(),
    },
    commentTagsApi: { ...actual.commentTagsApi, getAll: vi.fn() },
  };
});

// 1 AM on December 27 in UTC, still the evening of the 26th at the shelter.
const NOW = new Date('2026-12-27T01:00:00Z');

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const sam = { id: 2, username: 'sam', first_name: 'Sam', last_name: 'Reed' };
const animal = (id: number, name: string, more: Partial<Animal> = {}) =>
  ({ id, group_id: 7, name, breed: 'Shepherd mix', status: 'available', description: '', image_url: '', ...more }) as Animal;
const note = (id: number, more: Partial<AnimalComment> = {}) =>
  ({ id, animal_id: 5, user_id: 2, user: sam, content: `Note ${id}`, image_url: '', is_edited: false, created_at: '2026-12-20T18:00:00Z', ...more }) as AnimalComment;

let animals: Animal[];
let notes: AnimalComment[];
let membership: Partial<GroupMembership>;

const Address = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="address">{pathname + search}</output>
      <button onClick={() => navigate(-1)}>Browser back</button>
    </>
  );
};
const Page = () => {
  const { id } = useParams();
  return <AnimalPage key={id} groupId={7} animalId={Number(id)} />;
};
const address = () => screen.getByTestId('address').textContent;
const renderPage = (search = '', id = 5) =>
  render(
    <MemoryRouter initialEntries={['/before', `/groups/7/animals/${id}/view${search}`]}>
      <ToastProvider>
        <Routes>
          <Route path="/groups/7/animals/:id/view" element={<Page />} />
          <Route path="*" element={null} />
        </Routes>
        <Address />
      </ToastProvider>
    </MemoryRouter>,
  );
const queries = () => vi.mocked(animalCommentsApi.getAll).mock.calls.map(([, id, options]) => {
  const { limit, offset, order, tagFilter } = options!;
  return { id, limit, offset, order, tagFilter };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
  localStorage.clear();
  account.user = { id: 1, public_id: `me-${Math.random()}`, username: 'me' }; // nobody has saved anything yet
  account.isAdmin = false;
  membership = { is_group_admin: false };
  animals = [animal(6, 'Pepper'), animal(5, 'Juniper'), animal(8, 'Biscuit', { status: 'bite_quarantine', quarantine_start_date: '2026-12-25T00:00:00Z' }), animal(9, 'Olde', { status: 'archived' })];
  notes = [note(1), note(2, { user_id: 1, user: { ...sam, id: 1 }, content: 'Mine' })];
  vi.mocked(animalsApi.getById).mockImplementation((_, id) => answer(animals.find((a) => a.id === id)));
  vi.mocked(animalsApi.getAll).mockImplementation(() => answer(animals));
  vi.mocked(groupsApi.getById).mockImplementation(() => answer({ id: 7, name: 'Dogs', has_protocols: true } as Group));
  vi.mocked(groupsApi.getMembership).mockImplementation(() => answer(membership));
  vi.mocked(commentTagsApi.getAll).mockImplementation(() =>
    answer([{ id: 1, name: 'friendly' }, { id: 2, name: 'medical', is_system: true }, { id: 3, name: 'behavior', is_system: true }]));
  vi.mocked(animalCommentsApi.getAll).mockImplementation((_, id) => {
    const comments = notes.filter((n) => n.animal_id === id);
    return answer({ comments, total: comments.length, hasMore: false });
  });
  vi.mocked(animalCommentsApi.getDeleted).mockImplementation(() => answer([note(40, { deleted_at: '2026-12-21T18:00:00Z' }), note(41, { animal_id: 6 })]));
  vi.mocked(animalCommentsApi.create).mockImplementation((_, id, content, __, ___, metadata) => {
    const created = note(100 + notes.length, { animal_id: id, user_id: 1, content, metadata, created_at: NOW.toISOString() });
    notes = [created, ...notes];
    return answer(created);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('AnimalPage: profile', () => {
  it('counts the days at the shelter on its own calendar', async () => {
    animals[1] = animal(5, 'Juniper', { arrival_date: '2026-10-26T00:00:00Z', age: 2, tags: [{ id: 1, name: 'Reactive', color: '#b45309' }] as Animal['tags'] });
    renderPage();
    expect(await screen.findByText(/Shepherd mix · 2 yrs · 61 days/)).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Status and tags' })).getAllByRole('listitem').map((li) => li.textContent))
      .toEqual(['Available', 'Reactive']);
  });

  it('counts no days for an animal that is not at the shelter', async () => {
    animals[1] = animal(5, 'Juniper', { arrival_date: '2026-10-26T00:00:00Z', status: 'foster' });
    renderPage();
    expect(await screen.findByText('Shepherd mix')).toBeInTheDocument();
    expect(screen.getByText('Foster')).toBeInTheDocument();
  });

  it('keeps everything else about the animal under About', async () => {
    animals[1] = animal(5, 'Juniper', {
      description: 'Loves water.', trainer_notes: 'Use a long leash.',
      bq_incidents: [
        { id: 1, animal_id: 5, start_date: '2025-01-02T00:00:00Z', end_date: null, incident_details: 'Nipped a hand.', created_at: '' },
        { id: 2, animal_id: 5, start_date: '2025-03-04T00:00:00Z', end_date: '2025-03-14T00:00:00Z', incident_details: '', created_at: '' },
      ],
      name_history: [{ id: 1, animal_id: 5, old_name: 'June', new_name: 'Juniper', changed_by: 2, created_at: '2025-05-06T18:00:00Z' }],
    });
    renderPage('?tab=about');
    expect(await screen.findByText('Loves water.')).toBeInTheDocument();
    expect(screen.getByText('Use a long leash.')).toBeInTheDocument();
    expect(screen.getByText('Mar 4, 2025 – Mar 14, 2025')).toBeInTheDocument();
    expect(screen.getByText('Jan 2, 2025 – end date unknown')).toBeInTheDocument();
    expect(screen.getByText('Nipped a hand.')).toBeInTheDocument();
    expect(screen.getByText('June → Juniper · May 6, 2025')).toBeInTheDocument();
    expect(screen.queryByText(/Deleted notes/)).not.toBeInTheDocument();
    expect(animalCommentsApi.getDeleted).not.toHaveBeenCalled();
  });

  it('gives each tab an address, which Back does not step through', async () => {
    renderPage();
    const tabs = within(await screen.findByRole('navigation', { name: 'Juniper' }));
    await waitFor(() => expect(tabs.getByRole('link', { name: 'Notes 2' })).toHaveAttribute('aria-current', 'page'));
    await userEvent.click(tabs.getByRole('link', { name: 'About' }));
    expect(address()).toBe('/groups/7/animals/5/view?tab=about');
    expect(tabs.getByRole('link', { name: 'About' })).toHaveAttribute('aria-current', 'page');
    expect(tabs.getByRole('link', { name: 'Photos' })).toHaveAttribute('href', '/groups/7/animals/5/photos');
    await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(address()).toBe('/before');
  });

  it('has no Scripts tab in a group without them', async () => {
    vi.mocked(groupsApi.getById).mockImplementation(() => answer({ id: 7, name: 'Cats', has_protocols: false } as Group));
    renderPage('?tab=scripts');
    const tabs = within(await screen.findByRole('navigation', { name: 'Juniper' }));
    expect(tabs.queryByRole('link', { name: /Scripts/ })).not.toBeInTheDocument();
    expect(tabs.getByRole('link', { name: /Notes/ })).toHaveAttribute('aria-current', 'page');
  });

  it('can be tried again when it does not load', async () => {
    vi.mocked(animalsApi.getById).mockRejectedValueOnce(new Error('offline'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Note 1')).toBeInTheDocument();
  });

  it('still shows the notes when the group does not load', async () => {
    vi.mocked(groupsApi.getMembership).mockRejectedValue(new Error('offline'));
    renderPage();
    expect(await screen.findByText('Note 1')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit details' })).not.toBeInTheDocument();
  });
});

describe('AnimalPage: bite quarantine', () => {
  const quarantined = (more: Partial<Animal> = {}) =>
    animal(5, 'Juniper', { status: 'bite_quarantine', quarantine_start_date: '2026-12-18T00:00:00Z', quarantine_end_date: '2026-12-28T00:00:00Z', ...more });

  it('says until when, and takes only sessions from before', async () => {
    animals[1] = quarantined({
      quarantine_approval_status: 'requested', quarantine_approval_date: '2026-12-19T18:00:00Z', quarantine_incident_details: 'Bit a sleeve.',
    });
    renderPage();
    const card = within(await screen.findByRole('region', { name: 'Bite quarantine until Mon Dec 28' }));
    expect(card.getByText('requested Dec 19, waiting to hear back')).toBeInTheDocument();
    expect(card.getByText('Day 8 of 10')).toBeInTheDocument();
    expect(card.getByText('Bit a sleeve.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Log a session' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Log an earlier session' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Log a session' }));
    expect(await sheet.findByLabelText('Date')).toHaveValue('2026-12-18');
    expect(sheet.getByText(/^Juniper has been in bite quarantine since Dec 18/)).toBeInTheDocument();
  });

  it('takes sessions again once permission is granted', async () => {
    animals[1] = quarantined({ quarantine_approval_status: 'granted' });
    renderPage();
    expect(await screen.findByText('granted')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Log a session' })).toBeInTheDocument();
  });

  it('counts no days past the end', async () => {
    animals[1] = quarantined({ quarantine_end_date: '2026-12-22T00:00:00Z' });
    renderPage();
    expect(await screen.findByText('Bite quarantine until Tue Dec 22')).toBeInTheDocument();
    expect(screen.queryByText(/^Day/)).not.toBeInTheDocument();
  });
});

describe('AnimalPage: past quarantines', () => {
  const incident = (id: number, start: string, end: string | null, details = '') => ({
    id, animal_id: 5, start_date: `${start}T00:00:00Z`, end_date: end && `${end}T00:00:00Z`, incident_details: details, created_at: '',
  });
  const withPast = (...bq_incidents: ReturnType<typeof incident>[]) => {
    animals[1] = animal(5, 'Juniper', { arrival_date: '2026-10-26T00:00:00Z', bq_incidents });
  };
  const desktop = () => vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);

  it('has no line for an animal without any', async () => {
    withPast();
    renderPage();
    await screen.findByText('Note 1');
    expect(screen.queryByText(/past quarantine/)).not.toBeInTheDocument();
  });

  it('counts them and names the month of the latest', async () => {
    withPast(incident(1, '2025-03-04', '2025-03-14'), incident(2, '2026-11-03', '2026-11-13'), incident(3, '2024-01-02', null));
    renderPage();
    expect(await screen.findByRole('button', { name: '3 past quarantines · Nov 2026' })).toBeInTheDocument();
  });

  it('opens them in a sheet on phones, newest first', async () => {
    withPast(incident(1, '2025-12-28', '2026-01-07'), incident(2, '2026-11-03', '2026-11-13', 'Nipped a hand.'));
    renderPage();
    const line = await screen.findByRole('button', { name: '2 past quarantines · Nov 2026' });
    await userEvent.click(line);
    const sheet = within(screen.getByRole('dialog', { name: 'Past bite quarantines' }));
    expect(sheet.getByText('These quarantines are over. They stay here as background for handling Juniper.')).toBeInTheDocument();
    expect(sheet.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Nov 3 – Nov 13, 202610 daysNipped a hand.',
      'Dec 28, 2025 – Jan 7, 202610 days, during an earlier stay',
    ]);
    expect(sheet.getByText('The same history is under About.')).toBeInTheDocument();
    await userEvent.click(sheet.getByText('Close'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(line).toHaveFocus();
  });

  it('counts one that was still going on at arrival with this stay', async () => {
    withPast(incident(1, '2026-10-20', '2026-10-30'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /past quarantine/ }));
    expect(within(screen.getByRole('dialog')).getByRole('listitem')).toHaveTextContent(/10 days$/);
  });

  it('says when the end is not known, and when it was an earlier stay', async () => {
    withPast(incident(1, '2026-11-03', null), incident(2, '2025-05-06', null), incident(3, '2026-11-01', '2026-11-01'), incident(4, '2026-10-30', '2026-10-31'));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /past quarantines/ }));
    expect(within(screen.getByRole('dialog')).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Nov 3, 2026 – end date unknown',
      'Nov 1 – Nov 1, 2026Same day',
      'Oct 30 – Oct 31, 20261 day',
      'May 6, 2025 – end date unknownDuring an earlier stay',
    ]);
  });

  it('opens in place on desktop, closed at first', async () => {
    desktop();
    withPast(incident(1, '2026-11-03', '2026-11-13'));
    renderPage();
    const line = await screen.findByText('1 past quarantine · Nov 2026');
    const fold = line.closest('details')!;
    expect(fold).not.toHaveAttribute('open');
    await userEvent.click(line);
    expect(fold).toHaveAttribute('open');
    expect(within(fold).getByText('Nov 3 – Nov 13, 2026')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/This quarantine is over/)).not.toBeInTheDocument();
  });
});

describe('AnimalPage: notes', () => {
  it('filters and sorts, and keeps both in the address', async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Medical' }));
    await userEvent.click(screen.getByRole('button', { name: 'Newest first' }));
    expect(address()).toBe('/groups/7/animals/5/view?tags=medical&sort=oldest');
    await waitFor(() => expect(queries()[queries().length - 1]).toEqual({ id: 5, limit: 20, offset: 0, order: 'asc', tagFilter: 'medical' }));
    expect(screen.getByRole('button', { name: 'Medical' })).toHaveAttribute('aria-pressed', 'true');
    // As the design orders them, whatever the server does.
    expect(within(screen.getByRole('region', { name: 'Notes' })).getAllByRole('button', { pressed: false }).map((b) => b.textContent))
      .toEqual(['All', 'Behavior', 'Friendly']);
    await userEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(address()).toBe('/groups/7/animals/5/view?sort=oldest');
  });

  it('loads as far as the note that was searched for', async () => {
    vi.mocked(animalCommentsApi.getPosition).mockImplementation(() => answer({ found: true, offset: 47 }));
    renderPage('?comment=2');
    expect((await screen.findByText('Mine')).closest('article')).toHaveClass('nl-note--found');
    expect(queries()).toEqual([expect.objectContaining({ limit: 60, offset: 0 })]);
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('opens in the middle for one that is far down, with a way to the top', async () => {
    vi.mocked(animalCommentsApi.getPosition).mockImplementation(() => answer({ found: true, offset: 131 }));
    renderPage('?comment=2');
    await screen.findByText('Mine');
    expect(queries()).toEqual([expect.objectContaining({ limit: 20, offset: 120 })]);
    await userEvent.click(screen.getByRole('button', { name: 'Show from the newest' }));
    await waitFor(() => expect(queries()[1]).toMatchObject({ limit: 20, offset: 0 }));
  });

  it.each([
    ['is gone', () => Promise.reject(Object.assign(new Error(), { isAxiosError: true, response: { status: 404 } }))],
    ['has none of the tags', () => answer({ found: false })],
  ])('says so when that note %s, and shows the others', async (_, position) => {
    vi.mocked(animalCommentsApi.getPosition).mockImplementation(position);
    renderPage('?comment=999');
    expect(await screen.findByText(/That note couldn't be found/)).toBeInTheDocument();
    expect(await screen.findByText('Note 1')).toBeInTheDocument();
  });

  it('does not call a note deleted when the connection fails', async () => {
    vi.mocked(animalCommentsApi.getPosition).mockRejectedValue(new Error('offline'));
    renderPage('?comment=2');
    expect(await screen.findByText(/Couldn't look for that note/)).toBeInTheDocument();
    expect(await screen.findByText('Note 1')).toBeInTheDocument();
    expect(screen.queryByText(/may have been deleted/)).not.toBeInTheDocument();
  });

  it('still looks for that note when the first try fails', async () => {
    vi.mocked(animalCommentsApi.getPosition).mockImplementation(() => answer({ found: true, offset: 47 }));
    vi.mocked(animalCommentsApi.getAll).mockRejectedValueOnce(new Error('offline'));
    renderPage('?comment=2');
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect((await screen.findByText('Mine')).closest('article')).toHaveClass('nl-note--found');
    expect(queries()[1]).toMatchObject({ limit: 60, offset: 0 });
  });

  it('leaves the other notes as they are when that note is deleted', async () => {
    vi.mocked(animalCommentsApi.getPosition).mockImplementation(() => answer({ found: true, offset: 1 }));
    vi.mocked(animalCommentsApi.delete).mockImplementation(() => answer({}));
    renderPage('?comment=2');
    await userEvent.click(within((await screen.findByText('Mine')).closest('article')!).getByRole('button', { name: /Edit/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete note' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Mine')).not.toBeInTheDocument());
    expect(screen.getByText('Note 1')).toBeInTheDocument();
    expect(animalCommentsApi.getAll).toHaveBeenCalledTimes(1);
  });

  it('keeps the filter while someone looks at another tab', async () => {
    renderPage('?tags=medical&sort=oldest');
    const tabs = within(await screen.findByRole('navigation', { name: 'Juniper' }));
    await userEvent.click(tabs.getByRole('link', { name: 'About' }));
    await userEvent.click(tabs.getByRole('link', { name: /Notes/ }));
    expect(address()).toBe('/groups/7/animals/5/view?tags=medical&sort=oldest');
  });

  it('gives a volunteer only their own notes to change', async () => {
    notes = [note(1, { is_edited: true }), notes[1]];
    renderPage();
    await screen.findByText('Mine');
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
    for (const name of ['Delete', 'History', 'Export', 'Choose scripts']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    vi.mocked(animalCommentsApi.update).mockImplementation(() => answer({ ...notes[1], content: 'Mine, better' }));
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Edit note' }));
    await userEvent.type(await sheet.findByRole('textbox', { name: 'Note' }), ', better');
    await userEvent.click(sheet.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Mine, better')).toBeInTheDocument();
    expect(screen.queryByText(/It's at the top/)).not.toBeInTheDocument();
  });

  it('gives a group admin earlier versions, scripts and details', async () => {
    membership = { is_group_admin: true };
    notes = [note(1, { is_edited: true })];
    vi.mocked(animalCommentsApi.getHistory).mockImplementation(() => answer([]));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'History' }));
    expect(animalCommentsApi.getHistory).toHaveBeenCalledWith(7, 5, 1);
    expect(screen.getByRole('button', { name: 'Choose scripts' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit details' })).toHaveAttribute('href', '/groups/7/animals/5');
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it("lets a site admin delete anyone's note, and see the deleted ones", async () => {
    account.isAdmin = true;
    vi.mocked(animalCommentsApi.delete).mockImplementation(() => answer({}));
    renderPage();
    expect(await screen.findByText('Note 40')).toBeInTheDocument();
    expect(screen.queryByText('Note 41')).not.toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(animalCommentsApi.delete).not.toHaveBeenCalled();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Note 1')).not.toBeInTheDocument());
    expect(animalCommentsApi.delete).toHaveBeenCalledWith(7, 5, 1);
  });
});

describe('AnimalPage: logging sessions', () => {
  const openSheet = async (button = 'Log a session') => {
    await userEvent.click(await screen.findByRole('button', { name: button }));
    const sheet = within(screen.getByRole('dialog', { name: button }));
    await sheet.findByRole('button', { name: /^Save/ });
    await waitFor(() => expect(sheet.getByRole('button', { name: /^Save/ })).toBeEnabled());
    return sheet;
  };
  type Sheet = Awaited<ReturnType<typeof openSheet>>;
  const time = (sheet: Sheet, label: string, value: string) => fireEvent.change(sheet.getByLabelText(label), { target: { value } });
  const sent = () => vi.mocked(animalCommentsApi.create).mock.calls.map(([, id, , , tags, metadata]) => ({ id, tags, metadata }));

  it('saves a session with its times, rating and escalation', async () => {
    renderPage();
    const sheet = await openSheet();
    expect(sheet.getByText('Juniper · Dec 26')).toBeInTheDocument();
    time(sheet, 'Start', '13:10');
    await userEvent.click(sheet.getByRole('button', { name: '45 min' }));
    expect(sheet.getByLabelText('End')).toHaveValue('13:55');
    await userEvent.selectOptions(sheet.getByLabelText('Date'), 'Yesterday');
    expect(sheet.getByText('Juniper · Dec 25')).toBeInTheDocument();
    await userEvent.type(sheet.getByLabelText('Goal'), 'Lobby walk');
    await userEvent.click(sheet.getByRole('radio', { name: 'Fair' }));
    await userEvent.click(sheet.getByRole('tab', { name: 'Escalations' }));
    await userEvent.type(sheet.getByLabelText('Medical'), 'Limping');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));

    expect(await screen.findByText("Session saved for Juniper. It's at the top of the notes.")).toBeInTheDocument();
    expect(sent()).toEqual([{
      id: 5,
      tags: [2],
      metadata: expect.objectContaining({
        session_goal: 'Lobby walk', session_rating: 2, medical_notes: 'Limping',
        session_date: '2026-12-25', session_start_time: '13:10', session_end_time: '13:55',
      }),
    }]);
    const card = (await screen.findByText('Lobby walk')).closest('article')!;
    expect(card).toHaveClass('nl-note--new');
    expect(within(card).getByText(/just now/)).toBeInTheDocument();
  });

  it('counts back from the end when there is no start', async () => {
    renderPage();
    const sheet = await openSheet();
    await userEvent.click(sheet.getByRole('button', { name: '30 min' }));
    expect(sheet.getByLabelText('Start')).toHaveValue('18:30');
    expect(sheet.getByLabelText('End')).toHaveValue('19:00');
  });

  it('says what is missing rather than save an empty session', async () => {
    renderPage();
    const sheet = await openSheet();
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
    expect(sheet.getByRole('alert')).toHaveTextContent('Write a goal, how it went or a note first.');
    expect(animalCommentsApi.create).not.toHaveBeenCalled();
  });

  it('offers every animal next, and starts where the last ended', async () => {
    renderPage();
    let sheet = await openSheet();
    time(sheet, 'Start', '13:10');
    time(sheet, 'End', '13:50');
    await userEvent.type(sheet.getByLabelText('Goal'), 'Lobby walk');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));

    const list = await screen.findByRole('list', { name: 'Animals' });
    expect(within(list).getAllByRole('button').map((b) => b.querySelector('.nl-another__name')!.textContent)).toEqual(['BiscuitIn quarantine', 'JuniperLogged by you', 'Pepper']);

    await userEvent.click(within(list).getByRole('button', { name: /Pepper/ }));
    sheet = within(screen.getByRole('dialog', { name: 'Log a session' }));
    expect(await sheet.findByText('Picked after Juniper')).toBeInTheDocument();
    expect(sheet.getByText('Pepper · your 2nd animal today')).toBeInTheDocument();
    expect(sheet.getByLabelText('Start')).toHaveValue('13:50');
    expect(sheet.getByText("When Juniper's ended")).toBeInTheDocument();
    await userEvent.type(sheet.getByLabelText('Goal'), 'Yard time');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));

    expect(await screen.findByText("Session saved for Pepper. It's at the top of the notes.")).toBeInTheDocument();
    expect(address()).toBe('/groups/7/animals/6/view');
    expect(sent()[1]).toMatchObject({ id: 6, metadata: { session_start_time: '13:50', session_date: '2026-12-26' } });
    expect(await screen.findAllByText('Logged by you')).toHaveLength(2);
    // Juniper's page is still there to go back to, without the message.
    await userEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(await screen.findByText('Lobby walk')).toBeInTheDocument();
    expect(screen.queryByText(/session saved/i)).not.toBeInTheDocument();
  });

  it('does not ask to discard, or keep a draft of, a start time it filled in itself', async () => {
    renderPage();
    let sheet = await openSheet();
    time(sheet, 'End', '13:50');
    await userEvent.type(sheet.getByLabelText('Goal'), 'x');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
    await userEvent.click(await screen.findByRole('button', { name: /Pepper/ }));
    sheet = within(screen.getByRole('dialog', { name: 'Log a session' }));
    expect(await sheet.findByLabelText('Start')).toHaveValue('13:50');
    act(() => window.dispatchEvent(new Event('pagehide')));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(localStorage).toHaveLength(0);
  });

  it('shows the next person on this device nothing of it', async () => {
    const { unmount } = renderPage();
    const sheet = await openSheet();
    await userEvent.type(sheet.getByLabelText('Goal'), 'Lobby walk');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
    await screen.findByText('Logged by you');
    unmount();
    account.user = { id: 3, public_id: 'someone-else', username: 'other' };
    render(
      <MemoryRouter initialEntries={[{ pathname: '/groups/7/animals/5/view', state: { saved: { noteId: notes[0].id, mode: 'structured' } } }]}>
        <ToastProvider>
          <Routes><Route path="/groups/7/animals/:id/view" element={<Page />} /></Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Lobby walk')).toBeInTheDocument();
    expect(screen.queryByText(/saved for Juniper/)).not.toBeInTheDocument();
    expect(screen.queryByText(/just now/)).not.toBeInTheDocument();
  });

  it('offers scripts that were not saved only to who picked them', async () => {
    const open = () => render(
      <MemoryRouter initialEntries={[{ pathname: '/groups/7/animals/5/view', state: { unsavedScripts: { by: 'someone-else', ids: [1] } } }]}>
        <ToastProvider>
          <Routes><Route path="/groups/7/animals/:id/view" element={<Page />} /></Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
    account.isAdmin = true;
    const { unmount } = open();
    await screen.findByText('Note 1');
    expect(screen.queryByText(/scripts you chose weren't saved/)).not.toBeInTheDocument();
    unmount();
    account.user = { id: 3, public_id: 'someone-else', username: 'other' };
    open();
    expect(await screen.findByText(/scripts you chose weren't saved/)).toBeInTheDocument();
  });

  it('brings a new note to the top from a filtered page, and closes the message', async () => {
    renderPage('?tags=medical&sort=oldest');
    const sheet = await openSheet('Quick note');
    await userEvent.type(sheet.getByRole('textbox', { name: 'Note' }), 'Ate well');
    await userEvent.click(sheet.getByRole('button', { name: 'Save note' }));
    expect(await screen.findByText("Note saved for Juniper. It's at the top of the notes.")).toBeInTheDocument();
    expect(address()).toBe('/groups/7/animals/5/view');
    expect(await screen.findByText('Ate well')).toBeInTheDocument();
    expect(queries()[queries().length - 1]).toMatchObject({ order: 'desc', tagFilter: undefined });
    expect(screen.queryByText('Log another animal?')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(/Note saved for/)).not.toBeInTheDocument();
  });

  const logSession = async (end: string) => {
    const sheet = await openSheet();
    time(sheet, 'End', end);
    await userEvent.type(sheet.getByLabelText('Goal'), 'Lobby walk');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
    await screen.findByText('Log another animal?');
  };
  const startOfNext = async () => {
    await userEvent.click(screen.getByRole('button', { name: /^Pepper/ }));
    const sheet = within(screen.getByRole('dialog', { name: 'Log a session' }));
    return (await sheet.findByLabelText<HTMLInputElement>('Start')).value;
  };

  it('follows on only as far as the day a quarantine began', async () => {
    renderPage();
    await logSession('13:50');
    await userEvent.click(screen.getByRole('button', { name: /^Biscuit/ }));
    const sheet = within(screen.getByRole('dialog', { name: 'Log a session' }));
    expect(await sheet.findByText('Biscuit · Dec 25')).toBeInTheDocument();
    expect(sheet.getByLabelText('Start')).toHaveValue('');
    expect(sheet.queryByText(/When Juniper's ended/)).not.toBeInTheDocument();
    await userEvent.type(sheet.getByLabelText('Goal'), 'Before the bite');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
    await screen.findByText(/Session saved for Biscuit/);
    // The next one is not from that day.
    await userEvent.click(await screen.findByRole('button', { name: /^Pepper/ }));
    const next = within(screen.getByRole('dialog', { name: 'Log a session' }));
    expect(await next.findByText('Picked after Biscuit')).toBeInTheDocument();
    expect(next.getByLabelText('Date')).toHaveDisplayValue('Today');
    expect(next.getByLabelText('Start')).toHaveValue('13:50');
    expect(next.getByText("When Juniper's ended")).toBeInTheDocument();
  });

  it('follows on within the day a quarantine began', async () => {
    renderPage();
    let sheet = await openSheet();
    await userEvent.selectOptions(sheet.getByLabelText('Date'), 'Yesterday');
    time(sheet, 'End', '10:00');
    for (const [name, end] of [['Biscuit', '10:45'], ['Pepper', '']]) {
      await userEvent.type(sheet.getByLabelText('Goal'), 'Walk');
      await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${name}`) }));
      sheet = within(screen.getByRole('dialog', { name: 'Log a session' }));
      expect(await sheet.findByLabelText('Date')).toHaveDisplayValue('Yesterday');
      time(sheet, 'End', end);
    }
    expect(sheet.getByLabelText('Start')).toHaveValue('10:45');
  });

  it('goes by the corrected end of the last session', async () => {
    vi.mocked(animalCommentsApi.update).mockImplementation((_, id, noteId, content, __, ___, metadata) =>
      answer({ ...notes.find((n) => n.id === noteId)!, animal_id: id, content, metadata }));
    renderPage();
    await logSession('13:50');
    await userEvent.click(within(screen.getByText('Lobby walk').closest('article')!).getByRole('button', { name: /Edit/ }));
    const sheet = within(screen.getByRole('dialog', { name: 'Edit note' }));
    fireEvent.change(await sheet.findByLabelText('End'), { target: { value: '14:05' } });
    await userEvent.click(sheet.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await startOfNext()).toBe('14:05');
  });

  it('counts a deleted session no longer', async () => {
    vi.mocked(animalCommentsApi.delete).mockImplementation(() => answer({}));
    renderPage();
    await logSession('13:50');
    await userEvent.click(within(screen.getByText('Lobby walk').closest('article')!).getByRole('button', { name: /Edit/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete note' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Lobby walk')).not.toBeInTheDocument());
    expect(screen.queryByText('Log another animal?')).not.toBeInTheDocument();
    expect(screen.queryByText(/saved for Juniper/)).not.toBeInTheDocument();
  });

  it('carries nothing over to the next day', async () => {
    renderPage();
    await logSession('13:50');
    vi.setSystemTime(new Date('2026-12-27T15:00:00Z'));
    expect(await startOfNext()).toBe('');
    expect(screen.getByText('Pepper · Dec 27')).toBeInTheDocument();
  });

  it('still offers the next animal after a look at another tab', async () => {
    renderPage();
    await logSession('13:50');
    const tabs = within(screen.getByRole('navigation', { name: 'Juniper' }));
    await userEvent.click(tabs.getByRole('link', { name: 'About' }));
    await userEvent.click(tabs.getByRole('link', { name: /Notes/ }));
    expect(screen.getByText('Log another animal?')).toBeInTheDocument();
  });

  it('leaves someone where they went while it was saving', async () => {
    let finish = () => {};
    const create = vi.mocked(animalCommentsApi.create).getMockImplementation()!;
    vi.mocked(animalCommentsApi.create).mockImplementation((...args) =>
      new Promise((resolve) => (finish = () => resolve(create(...args)))));
    renderPage();
    const sheet = await openSheet();
    await userEvent.type(sheet.getByLabelText('Goal'), 'Lobby walk');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
    fireEvent.click(screen.getByText('Browser back'));
    expect(address()).toBe('/before');
    await act(async () => finish());
    expect(await screen.findByText('Session saved')).toBeInTheDocument();
    expect(address()).toBe('/before');
  });

  it('restores a draft from this device', async () => {
    localStorage.setItem(`${sessionDraftPrefix(account.user.public_id, 5)}1000000000000`, JSON.stringify({ sessionGoal: 'An earlier report', sessionStartTime: '09:00' }));
    renderPage();
    const sheet = await openSheet();
    await userEvent.click(sheet.getByRole('button', { name: 'Restore' }));
    expect(sheet.getByLabelText('Goal')).toHaveValue('An earlier report');
    expect(sheet.getByLabelText('Start')).toHaveValue('09:00');
  });

  it('keeps what was typed when saving fails', async () => {
    vi.mocked(animalCommentsApi.create).mockRejectedValue(new Error('offline'));
    renderPage();
    const sheet = await openSheet();
    await userEvent.type(sheet.getByLabelText('Goal'), 'Lobby walk');
    await userEvent.click(sheet.getByRole('button', { name: 'Save session' }));
    expect(await screen.findByText("Couldn't save the note. Please try again.")).toBeInTheDocument();
    expect(sheet.getByLabelText('Goal')).toHaveValue('Lobby walk');
  });
});

describe('AnimalPage: photos', () => {
  it("opens the animal's photo in full, with the way to all of them", async () => {
    animals[1] = animal(5, 'Juniper', { image_url: '/api/images/main' });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: "See Juniper's photo" }));
    const viewer = within(screen.getByRole('dialog'));
    expect(viewer.getByRole('img', { name: 'Juniper' })).toHaveAttribute('src', '/api/images/main');
    expect(viewer.getByRole('link', { name: 'All photos' })).toHaveAttribute('href', '/groups/7/animals/5/photos');
    await userEvent.click(viewer.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('counts photos and videos on the Photos tab', async () => {
    animals[1] = animal(5, 'Juniper', { image_count: 3, video_count: 2 });
    renderPage();
    const tabs = within(await screen.findByRole('navigation', { name: 'Juniper' }));
    expect(tabs.getByRole('link', { name: 'Photos 5' })).toBeInTheDocument();
  });
});
