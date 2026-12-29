import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { ComponentProps } from 'react';
import {
  animalCommentsApi, animalsApi, commentTagsApi, groupsApi, scheduleApi,
} from '../../../api/client';
import type { ActivityItem, Animal, CoverageRequestListItem, Group } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import { sessionDraftPrefix } from '../../../utils/sessionDraft';
import HomePage from './HomePage';

vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => ({ user: { id: 1, public_id: 'me', username: 'me' } }) }));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    groupsApi: { ...actual.groupsApi, getActivityFeed: vi.fn() },
    scheduleApi: {
      ...actual.scheduleApi,
      getOverview: vi.fn(),
      listCoverageRequests: vi.fn(),
      claimCoverageRequestsBatch: vi.fn(),
    },
    animalsApi: { ...actual.animalsApi, getAll: vi.fn() },
    animalCommentsApi: { ...actual.animalCommentsApi, create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    commentTagsApi: { ...actual.commentTagsApi, getAll: vi.fn() },
  };
});

// 1 PM on Wednesday, December 30, at the shelter.
const NOW = new Date('2026-12-30T19:00:00Z');
const WED = '2026-12-30';

const group = { id: 7, name: 'Dogs', scheduling_enabled: true } as Group;
const sam = { id: 2, username: 'sam', first_name: 'Sam', last_name: 'Reed' };
const me = { id: 1, username: 'me', first_name: 'Max', last_name: 'Ek' };

const note = (id: number, more: Partial<ActivityItem> = {}): ActivityItem => ({
  id, type: 'comment', created_at: '2026-12-29T18:00:00Z', user_id: 2, user: sam, content: `Note ${id}`, animal_id: 5,
  animal: { id: 5, name: 'Bella' } as Animal, ...more,
} as ActivityItem);
const news = { id: 50, type: 'announcement', created_at: '2026-12-20T18:00:00Z', user_id: 2, user: sam, title: 'New muzzles', content: 'In the closet.' } as ActivityItem;
const request = (id: number, hour: number, more: Partial<CoverageRequestListItem> = {}) =>
  ({ id, hour, date: WED, requested_by_user_id: 2, requested_by_name: 'Sam Reed', priority: 'normal', claimable: true, ...more }) as CoverageRequestListItem;
const animal = (id: number, name: string, more: Partial<Animal> = {}) => ({ id, name, status: 'available', ...more }) as Animal;

const feed = vi.mocked(groupsApi.getActivityFeed);
let items: ActivityItem[];

function answer<T>(data: T) {
  return Promise.resolve({ data }) as never;
}

const Address = () => <output data-testid="address">{useLocation().search}</output>;

const renderHome = (props: Partial<ComponentProps<typeof HomePage>> = {}, address = '/groups/7') =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <ToastProvider>
        <HomePage group={group} canManage={false} isMember {...props} />
        <Address />
      </ToastProvider>
    </MemoryRouter>,
  );

// The feed's own requests, without those for the latest news and for a count.
const feedQueries = () => feed.mock.calls.map(([, query]) => query).filter((query) => query?.limit !== 1);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  localStorage.clear();
  items = [note(1)];
  feed.mockImplementation((_, query) =>
    query?.type === 'announcements' && query.limit === 1
      ? answer({ items: [news], total: 1, hasMore: false })
      : answer({ items, total: items.length, hasMore: false, includes_coverage_requests: true }),
  );
  vi.mocked(scheduleApi.getOverview).mockImplementation(() => answer({ week_start: '2026-12-28', slots: [] }));
  vi.mocked(scheduleApi.listCoverageRequests).mockImplementation(() => answer([]));
  vi.mocked(commentTagsApi.getAll).mockImplementation(() => answer([]));
  vi.mocked(animalsApi.getAll).mockImplementation(() =>
    answer([
      animal(5, 'Bella'),
      animal(6, 'Rex', { status: 'bite_quarantine', quarantine_start_date: '2020-03-04T00:00:00Z' }),
      animal(8, 'Zeus', { status: 'bite_quarantine', quarantine_approval_status: 'granted' }),
      animal(9, 'Olde', { status: 'archived' }),
    ]),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('HomePage: feed', () => {
  it('shows notes, announcements and cover requests', async () => {
    items = [
      note(1),
      news,
      {
        id: 60, type: 'coverage_request', created_at: '2026-12-28T18:00:00Z', user_id: 2, user: sam, content: '',
        coverage_shifts: [
          { id: 1, date: WED, hour: 9, status: 'open', priority: 'normal' },
          { id: 2, date: WED, hour: 10, status: 'open', priority: 'normal' },
          { id: 3, date: WED, hour: 11, status: 'claimed', priority: 'normal', claimed_by_user: me },
          // Whoever took it no longer has an account.
          { id: 4, date: WED, hour: 13, status: 'claimed', priority: 'normal' },
        ],
      } as ActivityItem,
    ];
    renderHome();
    expect(await screen.findByRole('heading', { name: 'Bella' })).toBeInTheDocument();
    expect(screen.getByText('In the closet.')).toBeInTheDocument();
    const rows = within(screen.getByRole('heading', { name: 'Needs cover', level: 3 }).closest('article')!).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'Wed, Dec 30 · 9 – 11 AMOpen',
      'Wed, Dec 30 · 11 AM – 12 PMCovered by Max E.',
      'Wed, Dec 30 · 1 – 2 PMOpen',
    ]);
  });

  it('takes the filter from the address, and clears it', async () => {
    items = [];
    renderHome({}, '/groups/7?view=activity&show=sessions&rating=1&from=2026-12-01');
    expect(await screen.findByText('Nothing matches your filter.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Filter · 3' })).toBeInTheDocument();
    expect(screen.getByText('0 sessions, newest first')).toBeInTheDocument();
    expect(feedQueries()).toEqual([expect.objectContaining({ type: 'sessions', rating: '1', from: '2026-12-01' })]);

    await userEvent.click(screen.getByRole('button', { name: 'Show everything' }));
    expect(screen.getByTestId('address')).toHaveTextContent('?view=activity');
    expect(await screen.findByText('Showing everything, newest first')).toBeInTheDocument();
  });

  it('puts what is chosen in the sheet in the address', async () => {
    renderHome();
    await screen.findByRole('heading', { name: 'Bella' });
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Filter the feed' }));
    expect(sheet.getByRole('button', { name: 'Show everything' })).toBeInTheDocument();

    await userEvent.click(sheet.getByRole('radio', { name: 'Poor' }));
    await userEvent.click(sheet.getByRole('radio', { name: 'Quick notes' }));
    expect(sheet.queryByRole('radio', { name: 'Poor' })).not.toBeInTheDocument();
    await userEvent.click(sheet.getByRole('checkbox', { name: 'Medical' }));
    await userEvent.type(sheet.getByRole('textbox', { name: 'Animal' }), 'be');
    await userEvent.click(sheet.getByRole('button', { name: 'Bella' }));
    await userEvent.click(await sheet.findByRole('button', { name: 'Show 1 quick note' }));

    expect(screen.getByTestId('address')).toHaveTextContent('?view=activity&show=quick_notes&tags=medical&animal=5');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('offers cover requests only where the server has them in the feed', async () => {
    feed.mockImplementation(() => answer({ items, total: 1, hasMore: false }));
    renderHome();
    await screen.findByRole('heading', { name: 'Bella' });
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    expect(screen.getByRole('radio', { name: 'Announcements' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: 'Cover requests' })).not.toBeInTheDocument();
  });

  it('loads more without repeating a note that moved to the next page', async () => {
    feed.mockImplementation((_, query) =>
      query?.offset
        ? answer({ items: [note(2), note(3)], total: 3, hasMore: false })
        : answer({ items: [note(1), note(2)], total: 3, hasMore: true }),
    );
    renderHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Note 3')).toBeInTheDocument();
    expect(screen.getAllByText('Note 2')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('drops a page that a reload overtook, rather than leave a gap', async () => {
    const page = (from: number, count: number) => Array.from({ length: count }, (_, i) => note(from + i));
    let release = () => {};
    feed.mockImplementation((_, query) => {
      if (query?.limit === 1) return answer({ items: [], total: 0, hasMore: false });
      if (!query?.offset) return answer({ items: page(1, 20), total: 60, hasMore: true });
      return new Promise((resolve) => {
        release = () => resolve({ data: { items: page(21, 20), total: 60, hasMore: true } } as never);
      });
    });
    vi.mocked(animalCommentsApi.create).mockImplementation(() => answer(note(99)));
    renderHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));

    // Two notes are gone by the time of the reload.
    feed.mockImplementation(() => answer({ items: page(1, 18), total: 58, hasMore: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Quick note' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Zeus' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Quick note' }));
    await userEvent.type(await sheet.findByRole('textbox', { name: 'Note' }), 'x');
    await userEvent.click(sheet.getByRole('button', { name: /post|share|submit|save/i }));
    await waitFor(() => expect(screen.queryByText('Note 20')).not.toBeInTheDocument());
    await act(async () => release());
    expect(screen.queryByText('Note 21')).not.toBeInTheDocument();
  });

  it('goes back to where someone was, but a new note is shown at the top', async () => {
    const Elsewhere = () => {
      const navigate = useNavigate();
      return <button onClick={() => navigate(-1)}>Back</button>;
    };
    render(
      <MemoryRouter initialEntries={['/groups/7']}>
        <ToastProvider>
          <Routes>
            <Route path="/groups/7" element={<HomePage group={group} canManage={false} isMember />} />
            <Route path="*" element={<Elsewhere />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>,
    );
    await screen.findByText('Note 1');
    vi.stubGlobal('scrollY', 900);
    fireEvent.click(screen.getByRole('link', { name: 'Bella' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    await screen.findByText('Note 1');
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 900);

    vi.mocked(animalCommentsApi.create).mockImplementation(() => answer(note(2)));
    await userEvent.click(screen.getByRole('button', { name: 'Quick note' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Zeus' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Quick note' }));
    await userEvent.type(await sheet.findByRole('textbox', { name: 'Note' }), 'x');
    items = [note(2), note(1)];
    await userEvent.click(sheet.getByRole('button', { name: /post|share|submit|save/i }));
    await screen.findByText('Note 2');
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
    vi.unstubAllGlobals();
  });

  it('says when it failed, and tries again', async () => {
    feed.mockImplementation(() => Promise.reject(new Error('offline')));
    renderHome();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    feed.mockImplementation(() => answer({ items, total: 1, hasMore: false }));
    await userEvent.click(retry);
    expect(await screen.findByText('Note 1')).toBeInTheDocument();
  });
});

describe('HomePage: today', () => {
  const member = (user_id: number, status: string, covering_for?: object) => ({ user_id, username: 'x', status, covering_for });

  it('leaves out hours that are over', async () => {
    // It is 1 PM.
    vi.mocked(scheduleApi.listCoverageRequests).mockImplementation(() =>
      answer([request(1, 11), request(2, 12), request(3, 13), request(4, 14, { claimable: false }), request(5, 9, { requested_by_user_id: 3, requested_by_name: 'Kai Moss' })]),
    );
    renderHome();
    expect(await screen.findByText("You're on 2 – 3 PM, so Cover 1 takes 1 – 2 PM.")).toBeInTheDocument();
    expect(screen.queryByText('For Kai Moss')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /1 shift needs cover/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Cover 1/ }));
    expect(screen.getByRole('button', { name: 'Cover 1 – 2 PM' })).toBeInTheDocument();
  });

  it('stops offering an hour that ends while the page is open', async () => {
    vi.mocked(scheduleApi.listCoverageRequests).mockImplementation(() => answer([request(1, 13)]));
    renderHome();
    expect(await screen.findByRole('button', { name: /^Cover:/ })).toBeInTheDocument();
    vi.setSystemTime(new Date('2026-12-30T20:00:00Z'));
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(screen.queryByRole('button', { name: /^Cover:/ })).not.toBeInTheDocument();
    expect(screen.getByText('Nothing needs cover now')).toBeInTheDocument();
  });

  it('shows my shift, whose it was, and what I can cover', async () => {
    vi.mocked(scheduleApi.getOverview).mockImplementation(() =>
      answer({
        week_start: '2026-12-28',
        slots: [
          { date: WED, day_of_week: 3, hour: 13, members: [member(1, 'normal'), member(2, 'normal')] },
          { date: WED, day_of_week: 3, hour: 14, members: [member(1, 'covering', sam)] },
          { date: WED, day_of_week: 3, hour: 16, members: [member(2, 'normal')] },
          { date: '2026-12-31', day_of_week: 4, hour: 9, members: [member(1, 'normal')] },
        ],
      }),
    );
    vi.mocked(scheduleApi.listCoverageRequests).mockImplementation(() =>
      answer([request(1, 14, { claimable: false }), request(2, 15), request(3, 16), request(4, 17, { requested_by_user_id: 1, claimable: false }), request(5, 17, { requested_by_user_id: 9, requested_by_name: '' })]),
    );
    vi.mocked(scheduleApi.claimCoverageRequestsBatch).mockImplementation(() =>
      answer({ claimed: [request(2, 15)], skipped: [{ id: 3, reason: 'taken' }] }),
    );
    renderHome();

    expect(await screen.findByText('1 – 3 PM')).toBeInTheDocument();
    expect(screen.getByText('Covering for Sam R.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Your shift 1 – 3 PM · 2 need cover/ })).toHaveAttribute('href', '/groups/7?view=schedule');
    expect(await screen.findByText("You're on 2 – 3 PM, so Cover 2 takes 3 – 5 PM.")).toBeInTheDocument();
    expect(screen.getByText('Your request')).toBeInTheDocument();

    // Mine has no button.
    await userEvent.click(screen.getByRole('button', { name: /^Cover/ }));
    const sheet = within(screen.getByRole('dialog', { name: 'Cover this shift?' }));
    expect(scheduleApi.claimCoverageRequestsBatch).not.toHaveBeenCalled();
    await userEvent.click(sheet.getByRole('button', { name: 'Cover 3 – 5 PM' }));
    expect(scheduleApi.claimCoverageRequestsBatch).toHaveBeenCalledWith(7, [2, 3]);
    expect(await screen.findByText("You're covering Wed, Dec 30, 3 – 4 PM for Sam Reed. 2 – 3 PM is still open. 4 – 5 PM wasn't saved: taken.")).toBeInTheDocument();
    await waitFor(() => expect(scheduleApi.listCoverageRequests).toHaveBeenCalledTimes(2));
  });

  it("does not show yesterday's shift on a page left open overnight", async () => {
    vi.mocked(scheduleApi.getOverview).mockImplementation(() =>
      answer({ week_start: '2026-12-28', slots: [{ date: WED, day_of_week: 3, hour: 13, members: [member(1, 'normal')] }] }),
    );
    renderHome();
    expect(await screen.findByText('1 – 2 PM')).toBeInTheDocument();
    vi.setSystemTime(new Date('2026-12-31T15:00:00Z'));

    // The phone wakes up before its network does.
    const online = vi.mocked(scheduleApi.getOverview).getMockImplementation()!;
    vi.mocked(scheduleApi.getOverview).mockImplementation(() => Promise.reject(new Error('offline')));
    await act(async () => fireEvent(document, new Event('visibilitychange')));
    expect(screen.queryByText('1 – 2 PM')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New muzzles' })).toBeInTheDocument();

    vi.mocked(scheduleApi.getOverview).mockImplementation(online);
    fireEvent(document, new Event('visibilitychange'));
    expect(await screen.findByText('No shift today')).toBeInTheDocument();
    expect(screen.queryByText('1 – 2 PM')).not.toBeInTheDocument();
  });

  it('starts a second load only once the first must have failed', async () => {
    vi.mocked(scheduleApi.getOverview).mockImplementation(() => new Promise(() => {}));
    renderHome();
    await screen.findByText('Nothing needs cover now');
    fireEvent(document, new Event('visibilitychange'));
    expect(scheduleApi.getOverview).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW.getTime() + 121_000);
    fireEvent(document, new Event('visibilitychange'));
    expect(scheduleApi.getOverview).toHaveBeenCalledTimes(2);
  });

  it('does not claim there is no shift when the schedule failed to load', async () => {
    vi.mocked(scheduleApi.getOverview).mockImplementation(() => Promise.reject(new Error('offline')));
    renderHome();
    expect(await screen.findByText('Nothing needs cover now')).toBeInTheDocument();
    expect(screen.queryByText('No shift today')).not.toBeInTheDocument();
  });

  it.each([
    ['the group has no schedule', { group: { ...group, scheduling_enabled: false } }],
    ['they are not a member', { isMember: false }],
  ])('asks for no schedule when %s', async (_, props) => {
    renderHome(props);
    expect(await screen.findByRole('link', { name: 'New muzzles' })).toBeInTheDocument();
    expect(scheduleApi.getOverview).not.toHaveBeenCalled();
    expect(scheduleApi.listCoverageRequests).not.toHaveBeenCalled();
  });
});

describe('HomePage: writing', () => {
  const open = async (button: string) => {
    renderHome();
    await screen.findByText('Note 1');
    await userEvent.click(screen.getByRole('button', { name: button }));
    await screen.findByRole('button', { name: 'Bella' });
    return within(screen.getByRole('dialog', { name: button }));
  };

  it('offers a session with an animal in bite quarantine for the time before', async () => {
    const sheet = await open('Log a session');
    expect(sheet.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Bella', 'Rex', 'Zeus']);
    await userEvent.click(sheet.getByRole('button', { name: 'Rex' }));
    expect(await sheet.findByLabelText('Date')).toHaveValue('2020-03-04');
    expect(sheet.getByText(/^Rex has been in bite quarantine since Mar 4, 2020/)).toBeInTheDocument();
    // It was another animal after all.
    await userEvent.type(sheet.getByLabelText('Goal'), 'Yard time');
    await userEvent.click(sheet.getByRole('button', { name: 'Change' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Bella' }));
    expect(sheet.getByLabelText('Date')).toHaveDisplayValue('Today');
    expect(sheet.getByLabelText('Goal')).toHaveValue('Yard time');
  });

  it('takes a quick note about it, and shows the feed from the top', async () => {
    vi.mocked(animalCommentsApi.create).mockImplementation(() => answer(note(2)));
    const sheet = await open('Quick note');
    await userEvent.click(sheet.getByRole('button', { name: 'Rex' }));
    await userEvent.type(await sheet.findByRole('textbox', { name: 'Note' }), 'Ate well');
    items = [note(2), note(1)];
    await userEvent.click(sheet.getByRole('button', { name: /post|share|submit|save/i }));

    expect(await screen.findByText('Note 2')).toBeInTheDocument();
    expect(vi.mocked(animalCommentsApi.create).mock.calls[0].slice(0, 3)).toEqual([7, 6, 'Ate well']);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks before throwing away what was typed', async () => {
    const sheet = await open('Quick note');
    await userEvent.click(sheet.getByRole('button', { name: 'Bella' }));
    const text = await sheet.findByRole('textbox', { name: 'Note' });
    await userEvent.type(text, 'Ate well');

    await userEvent.keyboard('{Escape}');
    await userEvent.click(sheet.getByRole('button', { name: 'Keep writing' }));
    expect(text).toHaveValue('Ate well');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(sheet.getByRole('button', { name: 'Discard' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks as well when only a button was tapped', async () => {
    const sheet = await open('Log a session');
    await userEvent.click(sheet.getByRole('button', { name: 'Bella' }));
    await userEvent.click((await sheet.findAllByRole('button', { name: 'End Set time' }))[0]);
    await userEvent.keyboard('{Escape}');
    expect(sheet.getByText('Close without saving?')).toBeInTheDocument();
  });

  it('keeps what was typed when the animal is changed, and the draft of the first', async () => {
    const draft = JSON.stringify({ sessionGoal: 'An earlier report' });
    const key = `${sessionDraftPrefix('me', 5)}1000000000000`;
    localStorage.setItem(key, draft);
    const sheet = await open('Quick note');
    await userEvent.click(sheet.getByRole('button', { name: 'Bella' }));
    await userEvent.type(await sheet.findByRole('textbox', { name: 'Note' }), 'Ate well');
    await userEvent.click(sheet.getByRole('button', { name: 'Change' }));
    await userEvent.click(sheet.getByRole('button', { name: 'Zeus' }));
    expect(sheet.getByRole('textbox', { name: 'Note' })).toHaveValue('Ate well');
    expect(localStorage.getItem(key)).toBe(draft);
  });

  it('keeps the animal while the note is being saved', async () => {
    vi.mocked(animalCommentsApi.create).mockImplementation(() => new Promise(() => {}));
    const sheet = await open('Quick note');
    await userEvent.click(sheet.getByRole('button', { name: 'Bella' }));
    await userEvent.type(await sheet.findByRole('textbox', { name: 'Note' }), 'Ate well');
    expect(sheet.getByRole('button', { name: 'Change' })).toBeEnabled();
    await userEvent.click(sheet.getByRole('button', { name: /post|share|submit|save/i }));
    expect(sheet.getByRole('button', { name: 'Change' })).toBeDisabled();
  });

  it("does not carry an animal's restored draft over to another", async () => {
    localStorage.setItem(`${sessionDraftPrefix('me', 8)}1000000000000`, JSON.stringify({ sessionGoal: "Zeus's report" }));
    const sheet = await open('Log a session');
    const change = async (to: string) => {
      await userEvent.click(sheet.getByRole('button', { name: 'Change' }));
      await userEvent.click(sheet.getByRole('button', { name: to }));
    };
    const goal = () => sheet.getByLabelText('Goal');
    await userEvent.click(sheet.getByRole('button', { name: 'Bella' }));
    await userEvent.type(await sheet.findByLabelText('Goal'), 'x');
    await change('Zeus');
    await userEvent.click(sheet.getByRole('button', { name: 'Restore' }));
    expect(goal()).toHaveValue("Zeus's report");
    await change('Bella');
    expect(goal()).toHaveValue('');
  });

  it('lets people edit only their own notes', async () => {
    items = [note(1), note(2, { user_id: 1, user: me, content: 'Mine' })];
    vi.mocked(animalCommentsApi.update).mockImplementation(() => answer({ ...note(2), content: 'Mine, better' }));
    renderHome();
    await screen.findByText('Mine');
    await userEvent.click(screen.getByRole('button', { name: /edit/i }));
    const sheet = within(screen.getByRole('dialog', { name: 'Edit note' }));
    const text = await sheet.findByRole('textbox', { name: 'Note' });
    await waitFor(() => expect(text).toHaveValue('Mine'));
    await userEvent.type(text, ', better');
    await userEvent.click(sheet.getByRole('button', { name: /save|update/i }));
    expect(await screen.findByText('Mine, better')).toBeInTheDocument();
    expect(vi.mocked(animalCommentsApi.update).mock.calls[0].slice(0, 4)).toEqual([7, 5, 2, 'Mine, better']);
  });

  it('lets people delete only their own notes, from the card', async () => {
    items = [note(1), note(2, { user_id: 1, user: me, content: 'Mine' })];
    vi.mocked(animalCommentsApi.delete).mockImplementation(() => answer({}));
    renderHome();
    await screen.findByText('Mine');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' })); // the only one
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Mine')).not.toBeInTheDocument());
    expect(animalCommentsApi.delete).toHaveBeenCalledWith(7, 5, 2);
    expect(screen.getByText('Note 1')).toBeInTheDocument();
  });

  it('leads to announcements, and lets only admins write one', async () => {
    items = [news];
    const { unmount } = renderHome();
    expect(await screen.findByRole('link', { name: 'Read New muzzles' })).toHaveAttribute('href', '/groups/7/announcements/50');
    expect(screen.queryByRole('link', { name: 'Announcement' })).not.toBeInTheDocument();
    unmount();

    renderHome({ canManage: true });
    expect(await screen.findByRole('link', { name: 'Announcement' })).toHaveAttribute('href', '/groups/7/announcements/new');
  });
});
