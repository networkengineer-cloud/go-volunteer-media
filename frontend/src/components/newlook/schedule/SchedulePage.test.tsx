import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { groupsApi, scheduleApi } from '../../../api/client';
import type { CoverageRequestListItem, UpcomingShift } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import SchedulePage from './SchedulePage';

vi.mock('../../../hooks/useAuth', () => ({
  useAuth: () => ({ user: { id: 1, public_id: 'me', username: 'me', first_name: 'Max', last_name: 'Ek' } }),
}));
vi.mock('../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return {
    ...actual,
    groupsApi: { ...actual.groupsApi, getMembers: vi.fn() },
    scheduleApi: Object.fromEntries(Object.keys(actual.scheduleApi).map((name) => [name, vi.fn()])),
  };
});

// 1:30 PM on Wednesday, December 30, at the shelter.
const NOW = new Date('2026-12-30T19:30:00Z');
const WED = '2026-12-30';

const api = vi.mocked(scheduleApi);
const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const sam = { id: 2, username: 'sam', first_name: 'Sam', last_name: 'Reed' };
const kai = { user_id: 3, username: 'kai', first_name: 'Kai', last_name: 'Moss' };
const member = (person: { id?: number; user_id?: number }, status = 'normal', more: object = {}) =>
  ({ ...person, user_id: person.user_id ?? person.id, status, ...more });
const me = { id: 1, username: 'me' };
const slot = (date: string, hour: number, ...members: object[]) => ({ date, day_of_week: 3, hour, members });
const upcoming = (date: string, hour: number, status = 'normal', more: object = {}) => ({ date, hour, status, ...more }) as UpcomingShift;

let week: object[];
let mine: UpcomingShift[];
let open: CoverageRequestListItem[];

const Address = () => <output data-testid="address">{useLocation().search}</output>;

const renderPage = (query = '', canManage = false) =>
  render(
    <MemoryRouter initialEntries={[`/groups/7?view=schedule${query}`]}>
      <ToastProvider>
        <SchedulePage groupId={7} userId={1} canManage={canManage} />
        <Address />
      </ToastProvider>
    </MemoryRouter>,
  );

// CSS, which these tests don't load, shows either the day or the week.
const personRow = (name: RegExp) => screen.findByRole('button', { name });
const cell = (name: RegExp) => within(screen.getByRole('table')).getByRole('button', { name });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  week = [
    slot(WED, 13, member(me), member(kai)),
    slot(WED, 14, member(me), member(sam, 'needs_coverage', { coverage_request_id: 14, conflict: true })),
    slot(WED, 15, member(sam, 'needs_coverage', { coverage_request_id: 15, claimable: true })),
    slot(WED, 16, member(sam, 'needs_coverage', { coverage_request_id: 16, claimable: true, priority: 'optional' })),
    slot(WED, 17, member(sam, 'needs_coverage', { coverage_request_id: 17, claimable: true })),
  ];
  mine = [upcoming(WED, 13), upcoming(WED, 14)];
  open = [];
  api.getOverview.mockImplementation(() => answer({ week_start: '2026-12-27', slots: week }));
  api.getMyUpcoming.mockImplementation(() => answer({ through: '2027-01-26', shifts: mine }));
  api.listCoverageRequests.mockImplementation(() => answer(open));
  api.getMine.mockImplementation(() => answer({ slots: [{ day_of_week: 3, hour: 13 }, { day_of_week: 3, hour: 14 }] }));
  api.getMyPending.mockImplementation(() => answer({ changes: [] }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('the schedule', () => {
  it("opens on today's week in Who's on, and counts open shifts in blocks", async () => {
    const request = (id: number, hour: number, by: number) =>
      ({ id, hour, date: WED, requested_by_user_id: by, requested_by_name: 'x', priority: 'normal', claimable: true }) as CoverageRequestListItem;
    open = [request(1, 9, 2), request(2, 10, 2), request(3, 10, 3)];
    renderPage();
    expect(screen.getByRole('heading', { name: "Who's on · Dec 27 – Jan 2" })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Needs cover 2' })).toHaveAttribute('href', '/groups/7?view=schedule&tab=cover');
    expect(screen.getByRole('link', { name: "Who's on" })).toHaveAttribute('aria-current', 'page');
    expect(api.getOverview).toHaveBeenCalledWith(7, expect.objectContaining({ weekStart: '2026-12-27' }));
  });

  it('keeps the chosen day in the address, and today out of it', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Next week' }));
    expect(screen.getByTestId('address')).toHaveTextContent('?view=schedule&date=2027-01-06');
    expect(screen.getByRole('heading', { name: "Who's on · Jan 3 – Jan 9" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Previous week' }));
    expect(screen.getByTestId('address')).toHaveTextContent(/^\?view=schedule$/);
    await userEvent.click(screen.getByRole('button', { name: 'Sunday, Dec 27' }));
    expect(screen.getByTestId('address')).toHaveTextContent('&date=2026-12-27');
  });

  it('says when it could not load', async () => {
    api.getOverview.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    renderPage();
    expect(await screen.findByText("Couldn't load who's on.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await personRow(/^Kai M\./)).toBeInTheDocument();
  });

  it('loads again when someone comes back to it', async () => {
    renderPage();
    await personRow(/^Kai M\./);
    week = [];
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByText('No one is on this day.')).toBeInTheDocument();
  });
});

describe("who's on", () => {
  it('lists you first, and does not count who asked for cover', async () => {
    renderPage();
    await personRow(/^Kai M\./);
    const rows = document.querySelectorAll('.nl-day__person');
    expect([...rows].map((row) => row.getAttribute('aria-label'))).toEqual([
      'You, 1 – 3 PM', 'Kai M., 1 – 2 PM', 'Sam R., 2 – 6:30 PM, Needs cover (partly optional)',
    ]);
    const counts = [...document.querySelectorAll('.nl-day__count')].map((count) => count.lastChild?.textContent);
    expect(counts).toEqual(['0', '0', '0', '0', '0', '2', '1', '0', '0', '0']);
  });

  it('covers the free hours of a block, and warns about a gap', async () => {
    api.claimCoverageRequestsBatch.mockImplementation(() =>
      answer({ claimed: [{ id: 15, date: WED, hour: 15 }], skipped: [{ id: 17, reason: 'coverage request is no longer open' }] }),
    );
    renderPage();
    await userEvent.click(await personRow(/^Sam R\./));
    await userEvent.click(screen.getByRole('button', { name: 'Cover 3: Sam R., 2 – 6:30 PM' }));

    const sheet = within(screen.getByRole('dialog', { name: 'Cover this shift?' }));
    expect(sheet.getByText('You, Max E.')).toBeInTheDocument();
    expect(sheet.getByText('Wednesday, Dec 30')).toBeInTheDocument();
    expect(sheet.getByText('3 – 6:30 PM (3.5 hours)')).toBeInTheDocument();
    expect(sheet.getByRole('checkbox', { name: /^2 – 3 PM/ })).toBeDisabled();
    expect(sheet.queryByRole('status')).not.toBeInTheDocument();

    await userEvent.click(sheet.getByRole('checkbox', { name: /^4 – 5 PM/ }));
    expect(sheet.getByRole('status')).toHaveTextContent('That leaves 4 – 5 PM open in the middle. Sam may still need someone for it.');
    await userEvent.click(sheet.getByRole('button', { name: 'Cover 2.5 hours' }));
    expect(api.claimCoverageRequestsBatch).toHaveBeenCalledWith(7, [15, 17]);
    expect(
      await screen.findByText("You're covering Wed, Dec 30, 3 – 4 PM for Sam R. 5 – 6:30 PM wasn't saved: coverage request is no longer open"),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(api.getOverview).toHaveBeenCalledTimes(2));
    expect(api.listCoverageRequests).toHaveBeenCalledTimes(2);
  });

  it('opens an hour of the week with whole shifts', async () => {
    renderPage();
    await personRow(/^Kai M\./);
    await userEvent.click(cell(/^Wed, Dec 30, 2 – 3 PM: You, Needs cover$/));
    const sheet = within(screen.getByRole('dialog', { name: 'Wednesday, Dec 30' }));
    expect(sheet.getAllByRole('listitem')).toHaveLength(2);
    expect(sheet.getByText('1 – 3 PM')).toBeInTheDocument();
    expect(sheet.getByRole('button', { name: 'Ask for cover: You, 1 – 3 PM' })).toBeInTheDocument();
  });

  it('offers nothing on a day that is over', async () => {
    week = week.map((s) => ({ ...s, date: '2026-12-29' }));
    renderPage('&date=2026-12-29');
    await userEvent.click(await personRow(/^Sam R\./));
    expect(within(screen.getByRole('dialog')).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Close']);
  });

  it('leaves out hours that are over', async () => {
    week = [11, 12, 13].map((hour) => slot(WED, hour, member(me))).concat(slot(WED, 9, member(sam, 'needs_coverage', { coverage_request_id: 9, claimable: true })));
    renderPage();
    await userEvent.click(await personRow(/^Sam R\./));
    expect(screen.queryByRole('button', { name: /^Cover/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await userEvent.click(await personRow(/^You, 11 AM – 2 PM/));
    await userEvent.click(screen.getByRole('button', { name: /^Ask for cover:/ }));
    // It is 1:30 PM.
    expect(screen.getByRole('button', { name: 'Ask for 1 – 2 PM' })).toBeInTheDocument();
  });

  it('lets admins reassign their own shift too', async () => {
    renderPage('', true);
    await userEvent.click(await personRow(/^You/));
    const actions = within(within(screen.getByRole('dialog')).getByRole('listitem')).getAllByRole('button').map((button) => button.textContent);
    expect(actions).toEqual(['Ask for cover', 'Reassign']);
  });

  it('lets only admins reassign a shift', async () => {
    const { unmount } = renderPage();
    await userEvent.click(await personRow(/^Kai M\./));
    expect(screen.queryByRole('button', { name: /^Reassign/ })).not.toBeInTheDocument();
    unmount();

    vi.mocked(groupsApi.getMembers).mockImplementation(() => answer([kai, { ...sam, user_id: 2 }]));
    api.reassignShiftsBatch.mockImplementation(() => answer({ created: [{ date: WED, hour: 13 }], skipped: [] }));
    renderPage('', true);
    await userEvent.click(await personRow(/^Kai M\./));
    await userEvent.click(screen.getByRole('button', { name: 'Reassign: Kai M., 1 – 2 PM' }));
    const sheet = within(screen.getByRole('dialog', { name: 'Give this shift to someone else' }));
    await userEvent.selectOptions(sheet.getByRole('combobox'), await sheet.findByRole('option', { name: 'Sam Reed' }));
    await userEvent.click(sheet.getByRole('radio', { name: "Don't send one" }));
    await userEvent.click(sheet.getByRole('button', { name: 'Reassign 1 – 2 PM' }));
    expect(api.reassignShiftsBatch).toHaveBeenCalledWith(7, { fromUserId: 3, toUserId: 2, date: WED, hours: [13], notify: false });
    expect(await screen.findByText('Sam Reed now has Wed, Dec 30, 1 – 2 PM')).toBeInTheDocument();
  });
});

describe('my shifts', () => {
  const list = async () => (await screen.findAllByRole('listitem')).map((item) => item.textContent);

  it('lists what is coming up, with what can be done', async () => {
    mine = [
      upcoming(WED, 11), // over
      upcoming(WED, 13), upcoming(WED, 14),
      upcoming('2026-12-31', 9, 'covering', { covering_for: sam, coverage_request_id: 5 }),
      upcoming('2027-01-06', 13, 'needs_coverage', { coverage_request_id: 6, priority: 'optional' }),
      upcoming('2027-01-13', 13, 'covered', { covered_by: sam, coverage_request_id: 7 }),
      upcoming('2027-01-20', 13, 'covered', { coverage_request_id: 8 }),
    ];
    renderPage('&tab=mine');
    expect(await list()).toEqual([
      'Wed, Dec 30 · 1 – 3 PMYour regular shift · 2 hoursAsk for cover',
      'Thu, Dec 31 · 9 – 10 AMCoveringFor Sam R. · 1 hourGive back',
      'Wed, Jan 6 · 1 – 2 PMCover askedYour regular shift · optional · 1 hourCancel ask',
      'Wed, Jan 13 · 1 – 2 PMCoveredBy Sam R. · 1 hour',
      "Wed, Jan 20 · 1 – 2 PMNo one coversThat volunteer's account was deleted. Tell a group admin · 1 hour",
    ]);
    expect(screen.getByText('Wednesdays').parentElement).toHaveTextContent('Wednesdays 1 – 3 PM, every week');
    expect(screen.getByRole('link', { name: 'Change regular hours' })).toHaveAttribute('href', '/groups/7?view=schedule&tab=hours');
  });

  it('asks for cover for the ticked hours', async () => {
    api.createCoverageRequestsBatch.mockImplementation(() => answer({ created: [{ date: WED, hour: 14 }], skipped: [] }));
    renderPage('&tab=mine');
    await userEvent.click(await screen.findByRole('button', { name: /^Ask for cover:/ }));
    const sheet = within(screen.getByRole('dialog', { name: 'Ask for cover?' }));
    await userEvent.click(sheet.getByRole('checkbox', { name: '1 – 2 PM' }));
    await userEvent.click(sheet.getByRole('checkbox', { name: /Mark it optional/ }));
    await userEvent.click(sheet.getByRole('button', { name: 'Ask for 2 – 3 PM' }));
    expect(api.createCoverageRequestsBatch).toHaveBeenCalledWith(7, [{ date: WED, hour: 14 }], 'optional');
    expect(await screen.findByText('You asked for cover for Wed, Dec 30, 2 – 3 PM')).toBeInTheDocument();
  });

  it('keeps what is ticked for several days when someone comes back to the page', async () => {
    renderPage('&tab=mine');
    await userEvent.click(await screen.findByRole('button', { name: /^Away for longer/ }));
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: /date range/i }));
    const days = () => document.querySelectorAll<HTMLElement>('.date-range-picker__day:not(:disabled)');
    await userEvent.click(days()[0]);
    await userEvent.click(days()[days().length - 1]);
    const boxes = () => document.querySelectorAll<HTMLInputElement>('.request-coverage-range-form__list input');
    await userEvent.click(boxes()[0]);
    expect(boxes()[0]).not.toBeChecked();
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(api.getMine).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(boxes()[0]).not.toBeChecked();
  });

  it('cancels an ask', async () => {
    mine = [upcoming(WED, 14, 'needs_coverage', { coverage_request_id: 6 })];
    api.cancelCoverageRequestsBatch.mockImplementation(() => answer({ cancelled: [{ date: WED, hour: 14 }], skipped: [] }));
    renderPage('&tab=mine');
    await userEvent.click(await screen.findByRole('button', { name: /^Cancel ask:/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel ask for 2 – 3 PM' }));
    expect(api.cancelCoverageRequestsBatch).toHaveBeenCalledWith(7, [6]);
  });

  describe('giving back', () => {
    const start = async () => {
      mine = [14, 15, 16].map((hour) => upcoming(WED, hour, 'covering', { covering_for: sam, coverage_request_id: hour }));
      renderPage('&tab=mine');
      await userEvent.click(await screen.findByRole('button', { name: /^Give back:/ }));
      return within(screen.getByRole('dialog', { name: 'Give back hours?' }));
    };

    it('starts with no hours, and puts the ticked ones back on Needs cover', async () => {
      api.reopenCoverageRequest.mockImplementation((_, id) =>
        id === 15 ? answer({}) : Promise.reject(Object.assign(new Error('429'), { isAxiosError: true, response: { data: { error: 'Too often today.' } } })),
      );
      const sheet = await start();
      expect(sheet.getByRole('button', { name: 'Tick at least one hour' })).toBeDisabled();
      expect(sheet.getByRole('button', { name: 'Keep all 3 hours' })).toBeInTheDocument();
      await userEvent.click(sheet.getByRole('checkbox', { name: '3 – 4 PM' }));
      await userEvent.click(sheet.getByRole('checkbox', { name: '4 – 5 PM' }));
      await userEvent.click(sheet.getByRole('button', { name: 'Give back 3 – 5 PM' }));
      expect(await screen.findByText("Wed, Dec 30, 3 – 4 PM needs cover again. 4 – 5 PM wasn't saved: Too often today.")).toBeInTheDocument();
      expect(api.reopenCoverageRequest.mock.calls).toEqual([[7, 15], [7, 16]]);
      expect(api.cancelCoverageRequest).not.toHaveBeenCalled();
    });

    it('returns them to whoever had the shift', async () => {
      api.cancelCoverageRequest.mockImplementation(() => answer({}));
      const sheet = await start();
      await userEvent.click(sheet.getByRole('checkbox', { name: '2 – 3 PM' }));
      await userEvent.click(sheet.getByRole('radio', { name: 'Sam R. again' }));
      await userEvent.click(sheet.getByRole('button', { name: 'Give back 2 – 3 PM' }));
      expect(await screen.findByText('Sam R. is back on Wed, Dec 30, 2 – 3 PM')).toBeInTheDocument();
      expect(api.cancelCoverageRequest).toHaveBeenCalledWith(7, 14);
      expect(api.reopenCoverageRequest).not.toHaveBeenCalled();
    });
  });

  it('keeps the list while later shifts load, and when that fails', async () => {
    renderPage('&tab=mine');
    await screen.findByRole('button', { name: /^Ask for cover:/ });
    api.getMyUpcoming.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    await userEvent.click(screen.getByRole('button', { name: 'Show later shifts' }));
    expect(api.getMyUpcoming).toHaveBeenLastCalledWith(7, expect.objectContaining({ weeks: 8 }));
    expect(screen.getByRole('button', { name: /^Ask for cover:/ })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: "Couldn't load more. Try again" }));
    expect(await screen.findByRole('button', { name: 'Show later shifts' })).toBeEnabled();
  });
});

it("changes regular hours in today's grid, without its other views", async () => {
  vi.mocked(groupsApi.getMembers).mockImplementation(() => answer([]));
  renderPage('&tab=hours');
  expect(await screen.findByRole('button', { name: 'Save Schedule' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Overview' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'My shifts' })).toHaveAttribute('aria-current', 'page');
});
