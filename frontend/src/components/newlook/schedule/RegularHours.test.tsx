import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { groupsApi, scheduleApi } from '../../../api/client';
import type { PendingScheduleChange, ScheduleCadence, ScheduleSlot } from '../../../api/client';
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

const NOW = new Date('2026-12-30T19:30:00Z'); // Wednesday, December 30, at the shelter
const api = vi.mocked(scheduleApi);
const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
const slots = (day_of_week: number, cadence: ScheduleCadence, ...hours: number[]): ScheduleSlot[] =>
  hours.map((hour) => ({ day_of_week, hour, cadence }));
const refusal = (error: string) =>
  Promise.reject(Object.assign(new Error('400'), { isAxiosError: true, response: { status: 400, data: { error } } }));

let mine: ScheduleSlot[];
let later: ScheduleSlot[];
let changes: PendingScheduleChange[];

const show = async (canManage = false) => {
  render(
    <MemoryRouter initialEntries={['/groups/7?view=schedule&tab=hours']}>
      <ToastProvider><SchedulePage groupId={7} userId={1} canManage={canManage} /></ToastProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('button', { name: 'Save regular hours' });
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const click = (name: string | RegExp) => userEvent.click(button(name));
const said = () => screen.getByRole('status').textContent;
const had = () =>
  [...document.querySelectorAll('.nl-hours [aria-pressed="true"]')].map((hour) => hour.getAttribute('aria-label'));
const save = () => click('Save regular hours');
const onDesktop = (desktop: boolean) =>
  vi.spyOn(window, 'matchMedia').mockImplementation(
    () => ({ matches: desktop, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as never,
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  onDesktop(false);
  mine = [...slots(0, 'biweekly_a', 13, 14, 15), ...slots(3, 'weekly', 15)];
  later = mine;
  changes = [];
  api.listCoverageRequests.mockImplementation(() => answer([]));
  api.getMine.mockImplementation((_, options) => answer({ slots: options?.date ? later : mine }));
  api.getMyPending.mockImplementation(() => answer({ changes }));
  api.updateMine.mockImplementation((_, sent) => answer({ slots: sent }));
  api.getForMember.mockImplementation(() => answer({ slots: slots(2, 'weekly', 9) }));
  api.getMemberPending.mockImplementation(() => answer({ changes: [] }));
  vi.mocked(groupsApi.getMembers).mockImplementation(() =>
    answer([
      { user_id: 1, username: 'me', first_name: 'Max', last_name: 'Ek' },
      { user_id: 2, username: 'lee1', first_name: 'Lee', last_name: 'Wood' },
      { user_id: 3, username: 'lee2', first_name: 'Lee', last_name: 'West' },
    ]),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('regular hours, a day at a time', () => {
  it('opens the first day with hours, and lists the others', async () => {
    await show();
    expect(screen.getByRole('heading', { name: 'Sunday' })).toBeInTheDocument();
    expect(had()).toEqual(['1 to 2 PM', '2 to 3 PM', '3 to 4:30 PM']);
    expect(screen.getByRole('radio', { name: 'Week A' })).toBeChecked();
    expect([...document.querySelectorAll('.nl-hours__row')].map((row) => row.textContent)).toEqual([
      'Monday No hours', 'Tuesday No hours', 'Wednesday 3 – 4 PM · Every week', 'Thursday No hours', 'Friday No hours', 'Saturday No hours',
    ]);
    expect(document.querySelector('.nl-hours__weeks')).toHaveTextContent(
      'Week A is the weeks of Jan 3, Jan 17 and Jan 31. Week B is the weeks of Dec 27, Jan 10 and Jan 24.',
    );
    expect(groupsApi.getMembers).not.toHaveBeenCalled();
  });

  it('adds the hours from one tap to the next, and saves the whole week', async () => {
    await show();
    await click(/^Monday/);
    expect(screen.getByRole('heading', { name: 'Monday' })).toHaveFocus();
    await click('12 to 1 PM');
    expect(said()).toBe('From 12 PM. Now tap the last hour, or tap 12 to 1 PM again for just that hour.');
    expect(button('12 to 1 PM, start')).toHaveAttribute('aria-pressed', 'false');
    await click('10 to 11 AM');
    expect(said()).toBe('Monday 10 AM to 1 PM added.');
    expect(had()).toEqual(['10 to 11 AM', '11 AM to 12 PM', '12 to 1 PM']);
    await click('11 AM to 12 PM');
    expect(said()).toBe('Monday 11 AM to 12 PM taken off.');
    expect(screen.getByText('2 stretches')).toBeInTheDocument();

    await click('Done with Monday');
    expect(button(/^Monday 10 – 11 AM, 12 – 1 PM · Every week · Not saved yet/)).toHaveFocus();
    await save();
    expect(api.updateMine).toHaveBeenCalledWith(
      7, [...slots(0, 'biweekly_a', 13, 14, 15), ...slots(1, 'weekly', 10, 12), ...slots(3, 'weekly', 15)], undefined,
    );
    expect(await screen.findByText('Your regular hours are saved')).toBeInTheDocument();
    expect(screen.queryByText(/Not saved yet/)).not.toBeInTheDocument();
  });

  it('adds one hour when it is tapped twice, and nothing when the pick is cancelled', async () => {
    await show();
    await click(/^Monday/);
    await click('8 to 9 AM');
    await click('Cancel');
    expect(button('8 to 9 AM')).toHaveFocus();
    await click('9 to 10 AM');
    await userEvent.keyboard('{Escape}');
    expect(said()).toBe('Nothing was added.');
    expect(had()).toEqual([]);
    await click('9 to 10 AM');
    await click('9 to 10 AM, start');
    expect(had()).toEqual(['9 to 10 AM']);
  });

  it('gives all hours of a day one way to repeat, and new ones the same', async () => {
    await show();
    await userEvent.click(screen.getByRole('radio', { name: 'Week B' }));
    await click('9 to 10 AM');
    await click('9 to 10 AM, start');
    await save();
    const sent = api.updateMine.mock.calls[0][1].filter(({ day_of_week }) => day_of_week === 0);
    expect(sent.map(({ hour, cadence }) => `${hour} ${cadence}`).sort()).toEqual(['13 biweekly_b', '14 biweekly_b', '15 biweekly_b', '9 biweekly_b']);
  });

  it('clears a day', async () => {
    await show();
    await click('Clear Sunday');
    expect(said()).toBe('Sunday cleared.');
    expect(screen.getByText('None yet')).toBeInTheDocument();
    await save();
    expect(api.updateMine).toHaveBeenCalledWith(7, slots(3, 'weekly', 15), undefined);
  });

  it('leaves a day that repeats in two ways as it is until one is chosen', async () => {
    mine = [...slots(0, 'biweekly_a', 9), ...slots(0, 'weekly', 13)];
    await show();
    expect(screen.getByText(/Your Sunday hours repeat in two ways/)).toBeInTheDocument();
    for (const radio of ['Every week', 'Week A', 'Week B']) expect(screen.getByRole('radio', { name: radio })).not.toBeChecked();
    expect(had()).toEqual(['9 to 10 AM, week a', '1 to 2 PM, every week']);
    await userEvent.click(screen.getByRole('radio', { name: 'Week A' }));
    expect(screen.queryByText(/repeat in two ways/)).not.toBeInTheDocument();
    await save();
    expect(api.updateMine).toHaveBeenCalledWith(7, slots(0, 'biweekly_a', 9, 13), undefined);
  });

  it('says why it does not save', async () => {
    await show();
    await save();
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing to save yet');
    await click('8 to 9 AM');
    await save();
    expect(screen.getByRole('alert')).toHaveTextContent('You started on Sunday at 8 AM.');
    await click('8 to 9 AM, start');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'On a date' }));
    await save();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose the day it starts.');
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2026-12-29' } });
    await save();
    expect(screen.getByRole('alert')).toHaveTextContent('Choose today or a later day.');
    expect(api.updateMine).not.toHaveBeenCalled();
  });

  it('keeps the changes when saving fails', async () => {
    api.updateMine.mockImplementation(() => refusal('Too many hours.') as never);
    await show();
    await click('Clear Sunday');
    await save();
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many hours.');
    expect(screen.getByText('None yet')).toBeInTheDocument();
    expect(button('Save regular hours')).toBeEnabled();
  });

  it('plans a change on top of the hours in force that day', async () => {
    later = [...mine, ...slots(5, 'weekly', 9)];
    api.updateMine.mockImplementation(() => answer({ slots: mine, pending_change: { id: 4, effective_date: '2027-01-10' } }));
    await show();
    await click('Clear Sunday');
    await userEvent.click(screen.getByRole('radio', { name: 'On a date' }));
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2027-01-10' } });
    expect(await screen.findByRole('button', { name: /^Friday 9 – 10 AM/ })).toBeInTheDocument();
    expect(screen.getByText('None yet')).toBeInTheDocument();
    expect(screen.getByText('Until then your shifts stay as they are now.')).toBeInTheDocument();
    await save();
    expect(api.updateMine).toHaveBeenCalledWith(7, [...slots(3, 'weekly', 15), ...slots(5, 'weekly', 9)], '2027-01-10');
    expect(await screen.findByText('Your regular hours change on Sun, Jan 10')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Right away' })).toBeChecked();
  });

  it('does not save on hours that could not be loaded', async () => {
    await show();
    await click('Clear Sunday');
    api.getMine.mockImplementation(() => Promise.reject(new Error('offline')));
    await userEvent.click(screen.getByRole('radio', { name: 'On a date' }));
    fireEvent.change(screen.getByLabelText('Starts on'), { target: { value: '2027-01-10' } });
    expect(await screen.findByText("Couldn't load the hours for that day.")).toBeInTheDocument();
    expect(button('Save regular hours')).toBeDisabled();
    api.getMine.mockImplementation(() => answer({ slots: later }));
    await click('Try again');
    await waitFor(() => expect(button('Save regular hours')).toBeEnabled());
    expect(screen.getByText('None yet')).toBeInTheDocument();
  });

  it('cancels a coming change', async () => {
    changes = [{
      id: 4, effective_date: '2027-01-10', slots: slots(3, 'weekly', 15, 16), added: slots(3, 'weekly', 16), removed: [], created_by_user_id: 1,
    }];
    api.cancelMyPending.mockImplementation(() => answer({}));
    await show();
    expect((await screen.findByText('From Sun, Jan 10')).parentElement).toHaveTextContent('Wednesdays 3 – 5 PM, every week');
    changes = [];
    await click('Cancel change from Sun, Jan 10');
    expect(api.cancelMyPending).toHaveBeenCalledWith(7, 4);
    expect(await screen.findByText('The change from Sun, Jan 10 is cancelled')).toBeInTheDocument();
    expect(screen.queryByText('Coming changes')).not.toBeInTheDocument();
  });

  it('says when the hours could not load', async () => {
    api.getMine.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    render(
      <MemoryRouter initialEntries={['/groups/7?view=schedule&tab=hours']}>
        <ToastProvider><SchedulePage groupId={7} userId={1} canManage={false} /></ToastProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText("Couldn't load your regular hours.")).toBeInTheDocument();
    await click('Try again');
    expect(await screen.findByRole('heading', { name: 'Sunday' })).toBeInTheDocument();
  });
});

describe("a group admin and someone else's hours", () => {
  it('tells people with the same short name apart, and saves for the chosen one', async () => {
    api.updateForMember.mockImplementation((_, __, sent) => answer({ slots: sent }));
    await show(true);
    const select = screen.getByRole('combobox', { name: 'Whose hours' });
    await screen.findByRole('option', { name: 'Lee Wood (lee1)' });
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Max E. (you)', 'Lee Wood (lee1)', 'Lee West (lee2)',
    ]);
    await userEvent.selectOptions(select, '2');
    expect(await screen.findByText("Lee's Tuesday hours")).toBeInTheDocument();
    await click('Clear Tuesday');
    await save();
    expect(api.updateForMember).toHaveBeenCalledWith(7, 2, [], undefined);
    expect(api.updateMine).not.toHaveBeenCalled();
    expect(await screen.findByText("Lee's regular hours are saved")).toBeInTheDocument();
  });

  it('asks before it drops changes for another person', async () => {
    await show(true);
    const select = screen.getByRole('combobox', { name: 'Whose hours' });
    await screen.findByRole('option', { name: 'Lee Wood (lee1)' });
    await click('Clear Sunday');
    await userEvent.selectOptions(select, '2');
    expect(api.getForMember).not.toHaveBeenCalled();
    await click('Keep changing');
    expect(select).toHaveValue('');
    expect(screen.getByText('None yet')).toBeInTheDocument();
    await userEvent.selectOptions(select, '2');
    await click('Drop them');
    expect(await screen.findByText("Lee's Tuesday hours")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Whose hours' }), '');
    expect(await screen.findByText('Your Sunday hours')).toBeInTheDocument();
  });
});

describe('regular hours on desktop', () => {
  beforeEach(() => void onDesktop(true));

  it('has the week as one grid that arrow keys move through', async () => {
    await show();
    const grid = screen.getByRole('grid', { name: 'Your regular hours' });
    expect(within(grid).getAllByRole('button').filter((hour) => hour.tabIndex === 0)).toHaveLength(1);
    expect(screen.getByRole('combobox', { name: 'Sunday repeats' })).toHaveValue('biweekly_a');
    expect(screen.queryByRole('combobox', { name: 'Monday repeats' })).not.toBeInTheDocument();

    await click('Friday 3 to 4 PM');
    expect(said()).toBe('Friday from 3 PM. Now click the last hour, or click 3 PM again for just that hour. Escape cancels.');
    await userEvent.keyboard('{ArrowDown}{ArrowRight}');
    // Saturday is closed then.
    expect(button('Friday 4 to 5 PM')).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(said()).toBe('Friday 3 to 5 PM added.');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Friday repeats' }), 'Week B');
    expect(button('Friday 3 to 4 PM, week b')).toHaveAttribute('aria-pressed', 'true');
  });

  it('starts over when an hour of another day is clicked', async () => {
    await show();
    await click('Monday 9 to 10 AM');
    await click('Tuesday 9 to 10 AM');
    expect(button('Tuesday 9 to 10 AM, start')).toBeInTheDocument();
    expect(button('Monday 9 to 10 AM')).toHaveAttribute('aria-pressed', 'false');
    await click('Wednesday 3 to 4 PM, every week');
    expect(button('Wednesday 3 to 4 PM')).toHaveAttribute('aria-pressed', 'false');
    expect(button('Tuesday 9 to 10 AM')).toHaveAttribute('aria-pressed', 'false');
  });
});
