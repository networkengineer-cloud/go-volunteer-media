import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { groupsApi } from '../../../api/client';
import type { Group, GroupMember } from '../../../api/client';
import { ToastProvider } from '../../../contexts/ToastContext';
import MembersPage from './MembersPage';

const desktop = vi.hoisted(() => ({ is: false }));
const viewer = vi.hoisted(() => ({ isAdmin: false }));
vi.mock('../../../hooks/useAuth', () => ({ useAuth: () => viewer }));
vi.mock('../useIsDesktop', () => ({ useIsDesktop: () => desktop.is }));
vi.mock('../../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api/client')>();
  return { ...actual, groupsApi: { ...actual.groupsApi, getMembers: vi.fn(), getUserSkillTags: vi.fn(), assignUserSkillTags: vi.fn() } };
});

const getMembers = vi.mocked(groupsApi.getMembers);
const getTags = vi.mocked(groupsApi.getUserSkillTags);
const assign = vi.mocked(groupsApi.assignUserSkillTags);
const answer = <T,>(data: T) => Promise.resolve({ data }) as never;

const tags = ['Beginner', 'Walker', 'Rides'].map((name, i) => ({ id: i + 1, group_id: 7, name, color: '#ff0000' })) as GroupMember['skill_tags'];
const [beginner, walker, rides] = tags;
const member = (user_id: number, first_name: string, more: Partial<GroupMember> = {}) =>
  ({ user_id, username: `user${user_id}`, first_name, last_name: 'West', skill_tags: [], is_group_admin: false, is_site_admin: false, ...more }) as GroupMember;
const members = [
  member(4, 'Lee', { skill_tags: [beginner, walker] }),
  member(2, 'Casey', { email: 'casey@example.org', skill_tags: [walker] }),
  member(3, 'Morgan', { is_group_admin: true }),
  member(1, 'Alex'),
];

const Address = () => <output data-testid="address">{useLocation().search}</output>;
const address = () => screen.getByTestId('address').textContent;
const renderPage = ({ search = '', canManage = true } = {}) =>
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[`/groups/7?view=members${search}`]}>
        <MembersPage group={{ id: 7, name: 'Dogs' } as Group} userId={1} canManage={canManage} />
        <Address />
      </MemoryRouter>
    </ToastProvider>,
  );
const names = () => screen.queryAllByRole('listitem').map((row) => within(row).getAllByRole('link')[0].textContent);
const shows = (...expected: string[]) => waitFor(() => expect(names()).toEqual(expected));

beforeEach(() => {
  desktop.is = false;
  viewer.isAdmin = false;
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getMembers.mockReset().mockImplementation(() => answer(members));
  getTags.mockReset().mockImplementation(() => answer(tags));
  assign.mockReset().mockImplementation(() => answer({}));
});

describe('MembersPage', () => {
  it('lists the admins first, with roles, tags and what people share', async () => {
    renderPage({ canManage: false });
    await shows('Morgan W.', 'Alex W. (you)', 'Casey W.', 'Lee W.');
    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Group admin');
    expect(rows[2]).toHaveTextContent('Walkercasey@example.org');
    expect(within(rows[2]).getByRole('link')).toHaveAttribute('href', '/users/2/profile');
    expect(screen.getByText('4 members')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Tags/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^(Manage|Add)/ })).not.toBeInTheDocument();
  });

  it.each([[false, false], [false, true], [true, false], [true, true]])(
    'links admins to the accounts they can manage (site admin: %s, desktop: %s)',
    async (isAdmin, isDesktop) => {
      viewer.isAdmin = isAdmin;
      desktop.is = isDesktop;
      getMembers.mockImplementation(() => answer([...members, member(5, 'Sage', { is_site_admin: true })]));
      renderPage();
      expect(await screen.findByRole('link', { name: 'Manage Casey W.' })).toHaveAttribute('href', '/users?person=2');
      expect(screen.getByRole('link', { name: 'Manage Morgan W.' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Add user' })).toHaveAttribute('href', '/users/new');
      // Your own is in My settings.
      expect(screen.queryByRole('link', { name: /^Manage Alex/ })).not.toBeInTheDocument();
      expect(screen.queryAllByRole('link', { name: 'Manage Sage W.' })).toHaveLength(isAdmin ? 1 : 0);
    },
  );

  it('leaves out deleted accounts, which the API gives without a name', async () => {
    getMembers.mockImplementation(() => answer([...members, member(6, '', { username: '', last_name: '' })]));
    renderPage();
    await shows('Morgan W.', 'Alex W. (you)', 'Casey W.', 'Lee W.');
    expect(screen.getByText('4 members')).toBeInTheDocument();
  });

  it('finds people by name, tag and role, and keeps that in the address', async () => {
    const user = userEvent.setup();
    renderPage();
    const search = await screen.findByRole('searchbox', { name: 'Search members' });
    await shows('Morgan W.', 'Alex W. (you)', 'Casey W.', 'Lee W.');
    await user.type(search, 'walk{Enter}');
    await shows('Casey W.', 'Lee W.');
    expect(screen.getByText('2 of 4 members')).toBeInTheDocument();
    expect(address()).toBe('?view=members&search=walk');
    await user.clear(search);
    await user.type(search, 'admin');
    await shows('Morgan W.');
    await user.clear(search);
    await user.type(search, 'nobody');
    await user.click(screen.getByRole('button', { name: 'Show everyone' }));
    expect(names()).toHaveLength(4);
    expect(address()).toBe('?view=members');
  });

  it('finds people by their last name, and tells two with the same short name apart', async () => {
    getMembers.mockImplementation(() => answer([
      member(1, 'Sam', { last_name: 'Kowalski' }), member(2, 'Sam', { last_name: 'King' }), member(3, 'Lee'),
    ]));
    const user = userEvent.setup();
    renderPage();
    await shows('Lee W.', 'Sam K. (@user1) (you)', 'Sam K. (@user2)');
    await user.type(screen.getByRole('searchbox'), 'sam kowal');
    await shows('Sam K. (@user1) (you)');
    expect(screen.getByRole('button', { name: 'Tags for Sam K. (@user1)' })).toBeInTheDocument();
  });

  it('is a table with a filter on desktop', async () => {
    desktop.is = true;
    const user = userEvent.setup();
    renderPage();
    const row = await screen.findByRole('row', { name: /Alex W\. \(you\)/ });
    expect(row).toHaveTextContent('@user1');
    expect(row).toHaveTextContent('Not shared');
    expect(screen.getByText(/4 people in Dogs/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Filter' }));
    await user.click(screen.getByRole('checkbox', { name: 'Beginner' }));
    await user.click(screen.getByRole('button', { name: 'Show 1 member' }));
    expect(address()).toBe('?view=members&tags=1');
    expect(screen.getAllByRole('row')).toHaveLength(2); // with the header
    await user.click(screen.getByRole('button', { name: 'Filter · 1' }));
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    await user.click(screen.getByRole('radio', { name: 'Admins' }));
    await user.click(screen.getByRole('button', { name: 'Show 1 member' }));
    expect(address()).toBe('?view=members&role=admin');
  });

  it('shows on a phone that the address has a filter', async () => {
    renderPage({ search: '&tags=1,x&role=none' });
    await shows('Lee W.');
    expect(screen.getByRole('button', { name: 'Filter · 1' })).toBeInTheDocument();
  });

  it('offers another try when they could not be loaded', async () => {
    const user = userEvent.setup();
    getMembers.mockImplementationOnce(() => Promise.reject(new Error('down')) as never);
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the members.");
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await shows('Morgan W.', 'Alex W. (you)', 'Casey W.', 'Lee W.');
  });
});

describe('the tags of a member', () => {
  const openSheet = async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Tags for Lee W.' }));
    return user;
  };

  it('keeps what someone else changed meanwhile', async () => {
    const user = await openSheet();
    expect(screen.getByRole('checkbox', { name: 'Beginner' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Rides' })).not.toBeChecked();
    // Someone gave Lee Rides, and took Walker away.
    getMembers.mockImplementation(() => answer([member(4, 'Lee', { skill_tags: [beginner, rides] })]));
    await user.click(screen.getByRole('checkbox', { name: 'Beginner' }));
    // Ticked by mistake, and back.
    await user.click(screen.getByRole('checkbox', { name: 'Rides' }));
    await user.click(screen.getByRole('checkbox', { name: 'Rides' }));
    await user.click(screen.getByRole('button', { name: 'Save tags' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(assign).toHaveBeenCalledWith(7, 4, [rides.id]);
  });

  it('keeps the choice when it could not be saved', async () => {
    const user = await openSheet();
    assign.mockImplementation(() => Promise.reject(new Error('down')) as never);
    await user.click(screen.getByRole('checkbox', { name: 'Rides' }));
    await user.click(screen.getByRole('button', { name: 'Save tags' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("The tags weren't saved.");
    expect(screen.getByRole('checkbox', { name: 'Rides' })).toBeChecked();
  });

  it('takes back a change whose answer got lost', async () => {
    const user = await openSheet();
    const press = async (name: string) => user.click(screen.getByRole('checkbox', { name }));
    assign.mockImplementationOnce(() => {
      getMembers.mockImplementation(() => answer([member(4, 'Lee', { skill_tags: [walker, rides] })]));
      return Promise.reject(Object.assign(new Error('Network Error'), { isAxiosError: true })) as never;
    });
    await press('Beginner');
    await press('Rides');
    await user.click(screen.getByRole('button', { name: 'Save tags' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The tags may not be saved.');
    await press('Beginner');
    await press('Rides');
    // They look like before, but the server has the others.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await user.click(screen.getByRole('button', { name: 'Save tags' }));
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
    expect([...assign.mock.lastCall![2]].sort()).toEqual([beginner.id, walker.id]);
  });

  it('leaves out a tag that was deleted meanwhile', async () => {
    const user = await openSheet();
    getTags.mockImplementation(() => answer([beginner, walker]));
    await user.click(screen.getByRole('checkbox', { name: 'Rides' }));
    await user.click(screen.getByRole('button', { name: 'Save tags' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(7, 4, [beginner.id, walker.id]));
  });

  it('asks before it drops a change', async () => {
    const user = await openSheet();
    await user.click(screen.getByRole('checkbox', { name: 'Rides' }));
    await user.keyboard('{Escape}');
    expect(screen.getByText('Close without saving the tags?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await user.click(screen.getByRole('checkbox', { name: 'Rides' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('leads to the Tags page', async () => {
    getTags.mockImplementation(() => answer([]));
    await openSheet();
    const sheet = screen.getByRole('dialog', { name: 'Tags for Lee W.' });
    expect(sheet).toHaveTextContent('This group has no member tags yet.');
    expect(within(sheet).queryByRole('button', { name: 'Save tags' })).not.toBeInTheDocument();
    expect(within(sheet).getByRole('link', { name: 'Manage member tags' })).toHaveAttribute('href', '/admin/animal-tags?group=7&tab=member');
  });
});
