import { useContext } from 'react';
import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { animalsApi, groupsApi, statisticsApi } from '../../../../api/client';
import type { Group, GroupStatistics } from '../../../../api/client';
import { ShellHeaderContext, ShellHeaderProvider } from '../../../../contexts/ShellHeaderContext';
import { ToastProvider } from '../../../../contexts/ToastContext';
import AddGroupPage from './AddGroupPage';
import GroupsPage from './GroupsPage';

const state = vi.hoisted(() => ({ isDesktop: false }));
vi.mock('../../useIsDesktop', () => ({ useIsDesktop: () => state.isDesktop }));
vi.mock('../../../../hooks/useShelterTimeZone', () => ({ useShelterTimeZone: () => 'America/Chicago' }));
vi.mock('../../photos/picture', () => ({ makePicture: () => Promise.resolve({ blob: new Blob(['x']) }) }));
vi.mock('../../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../api/client')>();
  const mocked = <T extends object>(api: T) => Object.fromEntries(Object.keys(api).map((name) => [name, vi.fn()])) as T;
  return { ...actual, animalsApi: mocked(actual.animalsApi), groupsApi: mocked(actual.groupsApi), statisticsApi: mocked(actual.statisticsApi) };
});

const answer = <T,>(data: T) => Promise.resolve({ data }) as never;
// With what was sent in it, as the real one.
const refuse = (status?: number, error?: string, sent?: unknown) =>
  Promise.reject(new AxiosError('no', undefined, { data: JSON.stringify(sent) } as never, undefined, status ? ({ status, data: { error } } as never) : undefined)) as never;

const BOT = 'a1b2c3d4e5f6a7b8c9d0e13f9a';
let groups: Group[];
let stats: GroupStatistics[];
const group = (id: number, name: string, more: Partial<Group> = {}): Group => ({
  id, name, description: `${name} volunteers`, image_url: '', hero_image_url: '', has_protocols: false,
  scheduling_enabled: false, weekly_coverage_reminder_enabled: false, groupme_enabled: false, groupme_bot_id: '', ...more,
});

const Around = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { title, groupsVersion } = useContext(ShellHeaderContext);
  return (
    <>
      <output data-testid="address">{pathname}{search}</output>
      <output data-testid="title">{title}</output>
      <output data-testid="refreshed">{groupsVersion}</output>
      <button type="button" onClick={() => navigate(-1)}>Browser Back</button>
    </>
  );
};
const read = (what: 'address' | 'title' | 'refreshed') => screen.getByTestId(what).textContent;
const renderPage = (path = '/admin/groups') =>
  render(
    <MemoryRouter initialEntries={['/admin/dashboard', path]}>
      <ToastProvider>
        <ShellHeaderProvider>
          <Routes>
            <Route path="/admin/groups" element={<GroupsPage />} />
            <Route path="/admin/groups/new" element={<AddGroupPage />} />
            <Route path="*" element={null} />
          </Routes>
          <Around />
        </ShellHeaderProvider>
      </ToastProvider>
    </MemoryRouter>,
  );
const nameField = () => screen.findByRole('textbox', { name: /^Name/ });
const click = (name: string | RegExp, role = 'button') => userEvent.click(screen.getByRole(role, { name }));
const names = () => screen.getAllByRole('listitem').map((row) => within(row).getByRole('link').textContent);
const retype = async (field: HTMLElement, text: string) => {
  await userEvent.clear(field);
  await userEvent.type(field, text);
};

beforeEach(() => {
  state.isDesktop = false;
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockReset().mockImplementation(() => {});
  [animalsApi, groupsApi, statisticsApi].forEach((api) =>
    Object.values(api).forEach((call) => vi.mocked(call as () => void).mockReset().mockImplementation(() => answer({}))));
  groups = [
    group(1, 'modsquad', { has_protocols: true, scheduling_enabled: true, groupme_enabled: true, groupme_bot_id: BOT }),
    group(2, 'Cats'),
    group(3, 'Front desk', { scheduling_enabled: true }),
  ];
  stats = [
    { group_id: 1, user_count: 12, animal_count: 6, last_activity: new Date().toISOString() },
    { group_id: 2, user_count: 1, animal_count: 9, last_activity: '2026-01-06T03:00:00Z' },
    { group_id: 3, user_count: 5, animal_count: 0 },
  ] as GroupStatistics[];
  vi.mocked(groupsApi.getAll).mockImplementation(() => answer(groups));
  vi.mocked(groupsApi.getById).mockImplementation((id) => answer(groups.find((one) => one.id === id)));
  vi.mocked(statisticsApi.getGroupStatistics).mockImplementation(() => answer({ data: stats }));
  const change = (id: number, changes: Partial<Group>) => {
    groups = groups.map((one) => (one.id === id ? { ...one, ...changes } : one));
    return answer({});
  };
  vi.mocked(groupsApi.update).mockImplementation((id, name, description, image_url, hero_image_url, has_protocols, groupme_bot_id, groupme_enabled) =>
    change(id, { name, description, image_url, hero_image_url, has_protocols, groupme_bot_id, groupme_enabled }));
  vi.mocked(groupsApi.updateScheduling).mockImplementation((id, scheduling_enabled) => change(id, { scheduling_enabled }));
  vi.mocked(groupsApi.updateWeeklyCoverageReminder).mockImplementation((id, weekly_coverage_reminder_enabled) =>
    change(id, { weekly_coverage_reminder_enabled }));
});

describe('the list', () => {
  it('shows every group by name, with its numbers and what it uses', async () => {
    renderPage();
    expect(await screen.findByText('3 groups, sorted by name')).toBeInTheDocument();
    expect(names()).toEqual(['Cats', 'Front desk', 'modsquad']);
    const rows = screen.getAllByRole('listitem');
    // On the shelter's calendar, where it was still the 5th.
    expect(rows[0]).toHaveTextContent(/1 member · 9 animals · active Jan 5/);
    expect(rows[0]).toHaveTextContent('No extras turned on');
    expect(rows[1]).toHaveTextContent('5 members · no animals · no notes yet');
    expect(rows[2]).toHaveTextContent('active today');
    expect(rows[2]).toHaveTextContent('Scripts · Scheduling · GroupMe');
    expect(read('title')).toBe('Groups');
  });

  it('is there without the numbers', async () => {
    vi.mocked(statisticsApi.getGroupStatistics).mockImplementationOnce(() => refuse(500));
    renderPage('/admin/groups?activity=active');
    expect(await screen.findByText(/Couldn't load how many/)).toBeInTheDocument();
    expect(names()).toHaveLength(3);
    expect(screen.queryByText(/\d members?/)).not.toBeInTheDocument();
    await click('Try again');
    await waitFor(() => expect(screen.queryByText(/Couldn't load how many/)).not.toBeInTheDocument());
    expect(names()).toEqual(['modsquad']);
  });

  it('searches, filters and sorts, and keeps that in the address', async () => {
    renderPage();
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Search groups' }), 'desk vol');
    expect(names()).toEqual(['Front desk']);
    await userEvent.tab();
    expect(read('address')).toBe('/admin/groups?search=desk+vol');
    await userEvent.clear(screen.getByRole('searchbox'));
    await click('Filter');
    await click('None in 24 hours', 'radio');
    await click('Most animals', 'radio');
    await click('Show 2 groups');
    expect(names()).toEqual(['Cats', 'Front desk']);
    expect(read('address')).toBe('/admin/groups?activity=quiet&sort=animals');
    expect(screen.getByText('Showing 2 of 3 groups, sorted by most animals')).toBeInTheDocument();
    await click('Filter · 1');
    await click('Reversed', 'checkbox');
    await click('Show 2 groups');
    expect(names()).toEqual(['Front desk', 'Cats']);
    expect(read('address')).toBe('/admin/groups?activity=quiet&sort=animals&reversed=yes');
  });

  it('offers to try again', async () => {
    vi.mocked(groupsApi.getAll).mockImplementationOnce(() => refuse());
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('3 groups, sorted by name')).toBeInTheDocument();
  });
});

describe('one group', () => {
  it('opens as a page on phones and goes back to the list', async () => {
    renderPage('/admin/groups?sort=animals');
    await userEvent.click(await screen.findByRole('link', { name: 'Cats' }));
    expect(read('address')).toBe('/admin/groups?sort=animals&group=2');
    expect(read('title')).toBe('Cats');
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0);
    expect(screen.getByRole('heading', { name: 'Cats' })).toHaveFocus();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
    await click('Cancel');
    expect(read('address')).toBe('/admin/groups?sort=animals');
  });

  it('saves what changed on top of what the server has now', async () => {
    renderPage('/admin/groups?group=2');
    await retype(await nameField(), ' Cat Crew ');
    // Someone else changed this since the page loaded.
    vi.mocked(groupsApi.getById).mockImplementation(() => answer({ ...groups[1], description: 'Newer', has_protocols: true }));
    await click('Save group');
    await waitFor(() => expect(groupsApi.update).toHaveBeenCalledExactlyOnceWith(2, 'Cat Crew', 'Newer', '', '', true, '', false));
    expect(groupsApi.updateScheduling).not.toHaveBeenCalled();
    expect(await screen.findByText('Cat Crew is saved')).toBeInTheDocument();
    expect(read('refreshed')).toBe('1');
  });

  it("doesn't overwrite what someone else changed before asking", async () => {
    renderPage('/admin/groups?group=2');
    await nameField();
    await retype(screen.getByRole('textbox', { name: 'Description' }), 'Mine');
    await click(/^Scripts/, 'switch');
    groups[1] = { ...groups[1], description: 'Theirs' };
    await click('Save group');
    expect(await screen.findByText('Someone else changed the description.')).toBeInTheDocument();
    expect(screen.getByText(/It says “Theirs” now/)).toBeInTheDocument();
    expect(groupsApi.update).toHaveBeenCalledExactlyOnceWith(2, 'Cats', 'Theirs', '', '', true, '', false);
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Mine');
    await click('Save group');
    await waitFor(() => expect(groupsApi.update).toHaveBeenLastCalledWith(2, 'Cats', 'Mine', '', '', true, '', false));
  });

  it("doesn't overwrite someone else's change after an answer that got lost, either", async () => {
    renderPage('/admin/groups?group=2');
    await nameField();
    await retype(screen.getByRole('textbox', { name: 'Description' }), 'Mine');
    vi.mocked(groupsApi.update).mockImplementationOnce(() => {
      vi.mocked(groupsApi.getAll).mockImplementationOnce(() => refuse());
      return refuse();
    });
    await click('Save group');
    expect(await screen.findByText('The group may not be saved.')).toBeInTheDocument();
    groups[1] = { ...groups[1], description: 'Theirs' };
    await click('Save group');
    expect(await screen.findByText('Someone else changed the description.')).toBeInTheDocument();
    expect(groupsApi.update).toHaveBeenCalledTimes(1);
  });

  it('sends the old text again after an answer that got lost', async () => {
    renderPage('/admin/groups?group=2');
    await nameField();
    const description = () => screen.getByRole('textbox', { name: 'Description' });
    await retype(description(), 'New');
    vi.mocked(groupsApi.update).mockImplementationOnce(() => {
      groups[1] = { ...groups[1], description: 'New' };
      vi.mocked(groupsApi.getAll).mockImplementationOnce(() => refuse());
      return refuse();
    });
    await click('Save group');
    expect(await screen.findByText('The group may not be saved.')).toBeInTheDocument();
    await retype(description(), 'Cats volunteers');
    await click('Save group');
    expect(await screen.findByText('Cats is saved')).toBeInTheDocument();
    expect(groups[1].description).toBe('Cats volunteers');
  });

  it('sends a change back after an answer that got lost', async () => {
    // Nothing can be loaded after it, either.
    vi.mocked(groupsApi.updateScheduling).mockImplementationOnce(() => {
      groups[1] = { ...groups[1], scheduling_enabled: true };
      vi.mocked(groupsApi.getAll).mockImplementationOnce(() => refuse());
      return refuse();
    });
    renderPage('/admin/groups?group=2');
    await nameField();
    await click(/^Scheduling/, 'switch');
    await click('Save group');
    expect(await screen.findByText('Scheduling may not be saved.')).toBeInTheDocument();
    await click(/^Scheduling/, 'switch');
    await click('Save group');
    await waitFor(() => expect(groupsApi.updateScheduling).toHaveBeenLastCalledWith(2, false));
    expect(await screen.findByText('Cats is saved')).toBeInTheDocument();
  });

  it('takes over what someone else changed, and keeps what was typed', async () => {
    state.isDesktop = true;
    renderPage('/admin/groups?group=2');
    await nameField();
    await click(/^Scripts/, 'switch');
    // It comes with the list, after the save.
    vi.mocked(groupsApi.getById).mockImplementationOnce(() => answer(group(2, 'Cats')));
    vi.mocked(groupsApi.update).mockImplementationOnce(() => refuse(500, 'Failed to update group'));
    groups = groups.map((one) => (one.id === 2 ? { ...one, scheduling_enabled: true } : one));
    await click('Save group');
    expect(await screen.findByText("The group wasn't saved.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('switch', { name: /^Scheduling/ })).toBeChecked());
    expect(screen.getByRole('switch', { name: /^Scripts/ })).toBeChecked();
  });

  it("doesn't send the weekly email's switch when scheduling hides it", async () => {
    renderPage('/admin/groups?group=2');
    await nameField();
    await click(/^Scheduling/, 'switch');
    await click(/^Weekly cover email/, 'switch');
    await click(/^Scheduling/, 'switch');
    await click('Save group');
    expect(await screen.findByText('Cats is saved')).toBeInTheDocument();
    expect(groupsApi.updateWeeklyCoverageReminder).not.toHaveBeenCalled();
  });

  it('sends nothing when nothing changed', async () => {
    renderPage('/admin/groups?group=2');
    await nameField();
    await click('Save group');
    expect(await screen.findByText('Cats is saved')).toBeInTheDocument();
    expect(groupsApi.update).not.toHaveBeenCalled();
  });

  it('tries again only what failed', async () => {
    state.isDesktop = true;
    vi.mocked(groupsApi.updateWeeklyCoverageReminder).mockImplementationOnce(() => refuse(500, 'Failed to update group'));
    renderPage('/admin/groups?group=2');
    await nameField();
    expect(screen.queryByRole('switch', { name: /Weekly cover email/ })).not.toBeInTheDocument();
    await click(/^Scripts/, 'switch');
    await click(/^Scheduling/, 'switch');
    await click(/^Weekly cover email/, 'switch');
    await click('Save group');
    expect(await screen.findByText("The weekly cover email wasn't saved.")).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /Weekly cover email/ })).toBeChecked();
    await click('Save group');
    expect(await screen.findByText('Cats is saved')).toBeInTheDocument();
    expect(groupsApi.update).toHaveBeenCalledTimes(1);
    expect(groupsApi.updateScheduling).toHaveBeenCalledExactlyOnceWith(2, true);
    expect(groupsApi.updateWeeklyCoverageReminder).toHaveBeenCalledTimes(2);
  });

  it('refuses a name that is missing, too short or taken', async () => {
    renderPage('/admin/groups?group=2');
    const field = await nameField();
    for (const [typed, problem] of [[' ', 'Enter a name.'], ['C', 'Use at least 2 characters.'], ['MODSQUAD', 'There is already a group with this name.']]) {
      await retype(field, typed);
      await click('Save group');
      expect(screen.getByText(problem)).toBeInTheDocument();
      expect(field).toHaveFocus();
    }
    expect(groupsApi.update).not.toHaveBeenCalled();
  });

  it('says that a deleted group can have the name', async () => {
    vi.mocked(groupsApi.update).mockImplementation(() => refuse(500, 'Failed to update group'));
    renderPage('/admin/groups?group=2');
    await retype(await nameField(), 'Birds');
    await click('Save group');
    expect(await screen.findByText(/A deleted group keeps its name/)).toBeInTheDocument();
    expect(await nameField()).toHaveValue('Birds');
  });

  it("isn't there", async () => {
    renderPage('/admin/groups?group=77');
    await userEvent.click(await screen.findByRole('link', { name: 'See all groups' }));
    expect(names()).toHaveLength(3);
  });
});

describe('the GroupMe bot ID', () => {
  const field = () => screen.getByRole('textbox', { name: /GroupMe bot ID/ });

  it('shows only its end until someone is in the field', async () => {
    renderPage('/admin/groups?group=1');
    await nameField();
    expect(field()).toHaveValue('••••••••3f9a');
    await userEvent.click(field());
    expect(field()).toHaveValue(BOT);
    await userEvent.tab();
    expect(field()).toHaveValue('••••••••3f9a');
    await click('Save group');
    expect(groupsApi.update).not.toHaveBeenCalled();
  });

  it('has to be one, and is never logged', async () => {
    vi.mocked(groupsApi.update).mockImplementation((...sent) => refuse(500, 'Failed to update group', sent));
    renderPage('/admin/groups?group=2');
    await nameField();
    await click(/Post announcements/, 'switch');
    await click('Save group');
    expect(screen.getByText('Enter the bot ID, or turn GroupMe off.')).toBeInTheDocument();
    await userEvent.type(field(), 'nope');
    await click('Save group');
    expect(screen.getByText(/This isn't a bot ID/)).toBeInTheDocument();
    await retype(field(), ` ${BOT} `);
    await click('Save group');
    await waitFor(() => expect(groupsApi.update).toHaveBeenCalledWith(2, 'Cats', 'Cats volunteers', '', '', false, BOT, true));
    expect(await screen.findByText("The group wasn't saved.")).toBeInTheDocument();
    const logged = vi.mocked(console.error).mock.calls.flat();
    expect(logged).toContain(500);
    expect(logged.filter((one) => typeof one === 'object')).toEqual([]);
    expect(logged.join()).not.toContain(BOT);
  });

  it("doesn't turn GroupMe on with someone else's bot", async () => {
    renderPage('/admin/groups?group=2');
    await nameField();
    await click(/Post announcements/, 'switch');
    await userEvent.type(field(), BOT);
    groups[1] = { ...groups[1], groupme_bot_id: 'f'.repeat(26) };
    await click('Save group');
    expect(await screen.findByText('Someone else changed the GroupMe bot ID.')).toBeInTheDocument();
    expect(groupsApi.update).not.toHaveBeenCalled();
    await click('Save group');
    await waitFor(() => expect(vi.mocked(groupsApi.update).mock.lastCall?.slice(-2)).toEqual([BOT, true]));
  });

  it("doesn't turn GroupMe on after someone else took the bot ID out", async () => {
    groups[1] = { ...groups[1], groupme_bot_id: BOT };
    renderPage('/admin/groups?group=2');
    await nameField();
    await click(/Post announcements/, 'switch');
    groups[1] = { ...groups[1], groupme_bot_id: '' };
    await click('Save group');
    expect(await screen.findByText('Someone else changed the GroupMe bot ID.')).toBeInTheDocument();
    expect(groupsApi.update).not.toHaveBeenCalled();
    await click('Save group');
    await waitFor(() => expect(vi.mocked(groupsApi.update).mock.lastCall?.slice(-2)).toEqual([BOT, true]));
  });

  it('stays when GroupMe is turned off, unless it was taken out', async () => {
    renderPage('/admin/groups?group=1');
    await nameField();
    await click(/Post announcements/, 'switch');
    await click('Save group');
    await waitFor(() => expect(vi.mocked(groupsApi.update).mock.lastCall?.slice(-2)).toEqual([BOT, false]));
    await act(async () => {});
    groups[0] = { ...groups[0], groupme_enabled: true };
    renderPage('/admin/groups?group=1');
    await nameField();
    await userEvent.clear(field());
    await click(/Post announcements/, 'switch');
    await click('Save group');
    await waitFor(() => expect(vi.mocked(groupsApi.update).mock.lastCall?.slice(-2)).toEqual(['', false]));
  });
});

describe('the pictures', () => {
  it('uploads one, and saves it with the group', async () => {
    vi.mocked(groupsApi.uploadImage).mockImplementation(() => answer({ url: '/api/images/new' }));
    renderPage('/admin/groups?group=2');
    await nameField();
    await userEvent.upload(screen.getByLabelText('Card picture', { selector: 'input' }), new File(['x'], 'a.png', { type: 'image/png' }));
    expect(await screen.findByRole('img', { name: 'The card picture' })).toHaveAttribute('src', '/api/images/new');
    expect(groupsApi.update).not.toHaveBeenCalled();
    await click('Save group');
    await waitFor(() => expect(groupsApi.update).toHaveBeenCalledWith(2, 'Cats', 'Cats volunteers', '/api/images/new', '', false, '', false));
  });

  it("takes an animal's photo for the banner", async () => {
    vi.mocked(animalsApi.getAll).mockImplementation(() =>
      answer([{ id: 5, name: 'Milo', image_url: '/api/images/milo' }, { id: 6, name: 'Bea', image_url: '' }]));
    renderPage('/admin/groups?group=2');
    await nameField();
    await click("Use an animal's photo");
    const dialog = await screen.findByRole('dialog', { name: "The animals' photos" });
    expect(await within(dialog).findAllByRole('img')).toHaveLength(1);
    await click('Milo');
    expect(screen.getByRole('img', { name: 'The banner' })).toHaveAttribute('src', '/api/images/milo');
  });
});

describe('beside the list on desktop', () => {
  beforeEach(() => {
    state.isDesktop = true;
  });

  it("doesn't open another group while something isn't saved", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('link', { name: 'Cats' }));
    await retype(await nameField(), 'Cat Crew');
    await userEvent.click(screen.getByRole('link', { name: 'modsquad' }));
    await userEvent.click(screen.getByText('5')); // elsewhere in a row
    expect(read('address')).toBe('/admin/groups?group=2');
    // A new tab is the browser's business.
    const inNewTab = createEvent.click(screen.getByRole('link', { name: 'modsquad' }), { ctrlKey: true });
    fireEvent(screen.getByRole('link', { name: 'modsquad' }), inNewTab);
    expect(inNewTab.defaultPrevented).toBe(false);
    expect(read('address')).toBe('/admin/groups?group=2');
    expect(screen.getByRole('alert')).toHaveTextContent('Save your changes first');
    await click('Cancel');
    await userEvent.click(screen.getByRole('link', { name: 'modsquad' }));
    expect(await nameField()).toHaveValue('modsquad');
    // Nobody tried to leave this one.
    await userEvent.type(await nameField(), 's');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('lets a saved name with a space at the end be', async () => {
    groups[1] = { ...groups[1], name: 'Cats ' };
    renderPage('/admin/groups?group=2');
    await nameField();
    await userEvent.click(screen.getByRole('link', { name: 'modsquad' }));
    expect(await nameField()).toHaveValue('modsquad');
  });

  it('deletes after asking', async () => {
    renderPage('/admin/groups?group=1');
    await nameField();
    await click('Delete modsquad');
    const dialog = screen.getByRole('dialog', { name: 'Delete modsquad?' });
    expect(dialog).toHaveTextContent('modsquad has 12 members and 6 animals.');
    expect(groupsApi.delete).not.toHaveBeenCalled();
    groups = groups.slice(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete modsquad' }));
    await waitFor(() => expect(read('address')).toBe('/admin/groups'));
    expect(groupsApi.delete).toHaveBeenCalledExactlyOnceWith(1);
    await waitFor(() => expect(screen.queryByRole('link', { name: 'modsquad' })).not.toBeInTheDocument());
  });
});

describe('adding a group', () => {
  it('adds it, then turns on what has a request of its own', async () => {
    vi.mocked(groupsApi.create).mockImplementation((name) => {
      groups = [...groups, group(9, name, { hero_image_url: '/default-hero.svg' })];
      return answer(groups[3]);
    });
    renderPage('/admin/groups/new');
    await userEvent.type(await nameField(), 'Birds');
    await click(/^Scheduling/, 'switch');
    await click('Add group');
    expect(groupsApi.create).toHaveBeenCalledExactlyOnceWith('Birds', '', '', '', false, '', false);
    await waitFor(() => expect(read('address')).toBe('/admin/groups?group=9'));
    expect(groupsApi.updateScheduling).toHaveBeenCalledExactlyOnceWith(9, true);
    expect(groupsApi.update).not.toHaveBeenCalled();
    expect(await nameField()).toHaveValue('Birds');
    // The server's name for no banner.
    expect(screen.queryByRole('img', { name: 'The banner' })).not.toBeInTheDocument();
  });

  it('opens it when only part of it worked', async () => {
    vi.mocked(groupsApi.create).mockImplementation(() => answer(group(2, 'Cats')));
    vi.mocked(groupsApi.updateScheduling).mockImplementation(() => refuse(500));
    // The answer to adding it has all that is needed.
    vi.mocked(groupsApi.getById).mockImplementation(() => refuse());
    renderPage('/admin/groups/new');
    await userEvent.type(await nameField(), 'Birds');
    await click(/^Scheduling/, 'switch');
    await click('Add group');
    expect(await screen.findByText(/Birds is added, but not everything is\. Scheduling wasn't saved\./)).toBeInTheDocument();
    expect(read('address')).toBe('/admin/groups?group=2');
  });

  it("doesn't say that it failed when nobody knows", async () => {
    vi.mocked(groupsApi.create).mockImplementation(() => refuse());
    renderPage('/admin/groups/new');
    await userEvent.type(await nameField(), 'Birds');
    await click('Add group');
    expect(await screen.findByText('The group may not be added.')).toBeInTheDocument();
    expect(await nameField()).toHaveValue('Birds');
  });
});
