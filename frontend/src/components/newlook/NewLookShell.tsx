import React, { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigationType } from 'react-router-dom';
import { groupsApi } from '../../api/client';
import type { Group } from '../../api/client';
import { ShellHeaderContext } from '../../contexts/ShellHeaderContext';
import { useAuth } from '../../hooks/useAuth';
import { groupViewPath, resolveGroupView, resolveScheduleTab, scheduleTabPath } from '../../utils/groupView';
import type { GroupView } from '../../utils/groupView';
import AccountMenu from './AccountMenu';
import { AnimalsIcon, BackIcon, HomeIcon, MoreIcon, ScheduleIcon } from './icons';
import UploadNotices from './photos/UploadNotices';
import { useGoBack } from './useGoBack';
import './NewLookShell.css';

const VIEW_TITLES: Partial<Record<GroupView, string>> = {
  animals: 'Animals',
  protocols: 'Scripts',
  members: 'Members',
  documents: 'Documents',
  schedule: 'Schedule',
  more: 'More',
};

const PAGE_TITLES: Record<string, string> = {
  '/settings': 'My settings',
  '/users': 'Users',
  '/users/new': 'Add user',
  '/admin/dashboard': 'Admin',
  '/admin/groups': 'Groups',
  '/admin/groups/new': 'Add group',
  '/admin/site-settings': 'Site settings',
  '/admin/api-tokens': 'API tokens',
  '/admin/animal-tags': 'Tags',
  '/admin/animals': 'Admin · Animals',
  '/oauth/authorize': 'Connect Claude',
};

// Group admins have no Admin page. They get to these from their group's pages.
const groupAdminView = (path: string, params: URLSearchParams): GroupView | undefined => {
  if (path === '/users' || path === '/users/new') return 'members';
  if (path === '/admin/animal-tags') return params.get('tab') === 'member' ? 'members' : 'animals';
  return path === '/admin/animals' ? 'animals' : undefined;
};

const isAdminPage = (path: string) => path === '/users' || path === '/users/new' || path.startsWith('/admin/');

// The new look's frame around every signed-in page: a header with the title and
// a bottom nav on phones, one bar on desktop. CSS shows one or the other.
const NewLookShell: React.FC = () => {
  const { user, isAdmin } = useAuth();
  const { title: pageTitle, setActionSlot, groupsVersion } = useContext(ShellHeaderContext);
  const { pathname, search, key } = useLocation();
  const navigationType = useNavigationType();
  const goBack = useGoBack();
  const [loadedGroups, setLoadedGroups] = useState<Group[] | null>(null);

  // Again on every page, so a new group or a changed setting shows up, and when a page changed one.
  useEffect(() => {
    let current = true;
    groupsApi
      .getAll()
      .then(({ data }) => current && setLoadedGroups(data))
      .catch((error) => console.error('Failed to load groups:', error));
    return () => {
      current = false;
    };
  }, [pathname, groupsVersion]);

  // The shell sits above the routes, so it can't use their params.
  const [, addressGroup, animalPage, announcementPage] =
    pathname.match(/^\/groups\/(\d+)(?:(\/animals\/.+)|(\/announcements\/.+))?/) ?? [];
  const addressId = addressGroup ? Number(addressGroup) : undefined;

  // The person's own groups come with their account. A site admin's list has the rest.
  const groups = loadedGroups ?? user?.groups ?? [];
  const fallback = groups.find((g) => g.id === user?.default_group_id) ?? groups[0];
  const group = groups.find((g) => g.id === addressId) ?? (addressId && !loadedGroups ? undefined : fallback);
  const groupId = group?.id ?? addressId ?? user?.default_group_id;

  const onGroupPage = addressId !== undefined && !animalPage && !announcementPage;
  const onDashboard = pathname === '/dashboard';
  const view =
    onGroupPage || onDashboard
      ? resolveGroupView(new URLSearchParams(search).get('view'), { group: group ?? null, isMember: true, newLook: true })
      : undefined;

  const onRegularHours = view === 'schedule' && resolveScheduleTab(new URLSearchParams(search).get('tab')) === 'hours';
  // A script or document that is open is a page below its tab.
  const openFile = view === 'protocols' || view === 'documents' ? new URLSearchParams(search).get('file') : null;

  // A new page or tab opens at its top. Back is left to the browser.
  const place = `${pathname} ${view} ${new URLSearchParams(search).get('tab')} ${openFile}`;
  const lastPlace = useRef(place);
  useLayoutEffect(() => {
    if (lastPlace.current === place) return;
    lastPlace.current = place;
    if (navigationType !== 'POP') window.scrollTo(0, 0);
  }, [place, navigationType]);

  if (!user) return null;

  // Without a group, the dashboard stands in for its page.
  const to = (target: GroupView) => {
    if (groupId) return groupViewPath(groupId, target);
    return target === 'more' ? '/dashboard?view=more' : '/dashboard';
  };
  const pageView = animalPage ? 'animals'
    : announcementPage ? 'activity'
    : isAdmin ? undefined : groupAdminView(pathname, new URLSearchParams(search));
  const activeView = view ?? pageView;
  const inMore = activeView !== undefined && !['activity', 'animals', 'schedule'].includes(activeView);
  const onAdminPage = isAdminPage(pathname);
  const onAccountPage = pathname === '/settings' || (pathname.startsWith('/users/') && !onAdminPage);

  let title = pageTitle ?? PAGE_TITLES[pathname] ?? '';
  if (onRegularHours) title = 'Regular hours';
  else if (view) title = (openFile ? pageTitle : null) ?? VIEW_TITLES[view] ?? group?.name ?? '';
  else if (!title && animalPage) title = animalPage.endsWith('/new') ? 'Add animal' : animalPage.endsWith('/numbers') ? 'Numbers' : 'Animal';
  else if (!title && announcementPage) title = announcementPage.endsWith('/new') ? 'New announcement' : 'Announcement';
  else if (!title && onAccountPage) title = 'Profile';

  // The pages in the bottom nav have no Back. The others go back to wherever the
  // person came from, or up a level if they opened the page directly.
  const hasBack = !view || onRegularHours || ['protocols', 'members', 'documents'].includes(view);

  const up = () => {
    if (onRegularHours && groupId) return scheduleTabPath(groupId, 'mine');
    if (pathname === '/users/new' || (pathname === '/users' && new URLSearchParams(search).has('person'))) return '/users';
    if (pathname === '/admin/groups/new' || (pathname === '/admin/groups' && new URLSearchParams(search).has('group'))) return '/admin/groups';
    if (onAdminPage && isAdmin && pathname !== '/admin/dashboard') return '/admin/dashboard';
    return to(pageView ?? (openFile && view ? view : 'more'));
  };

  const tab = (target: GroupView, active: boolean, className: string, children: React.ReactNode) => (
    // Replacing the address we are already on keeps Back useful.
    <Link
      to={to(target)}
      replace={view === target}
      className={`${className} ${active ? `${className}--active` : ''}`}
      aria-current={active ? 'page' : undefined}
    >
      {children}
    </Link>
  );
  const barTab = (target: GroupView, label: string) => tab(target, activeView === target, 'nl-bar__item', label);

  const showSchedule = group?.scheduling_enabled;

  return (
    <>
      <a href="#main-content" className="nl-skip-link">
        Skip to main content
      </a>
      <UploadNotices publicId={user.public_id} />

      <header className={`nl-bar ${view === 'activity' || view === 'more' ? 'nl-bar--tall' : ''}`}>
        {hasBack && (
          <button type="button" className="nl-bar__back" aria-label="Back" onClick={() => goBack(up())}>
            <BackIcon />
          </button>
        )}
        <span className="nl-bar__title">{title}</span>
        {/* Filled by the page, with HeaderAction. */}
        <div ref={setActionSlot} className="nl-bar__action-slot" />

        <div className="nl-bar__desktop">
          <Link to={to('activity')} className="nl-bar__group">
            {group?.name}
          </Link>
          <nav className="nl-bar__items" aria-label="Main navigation">
            {barTab('activity', 'Home')}
            {groupId && barTab('animals', 'Animals')}
            {showSchedule && barTab('schedule', 'Schedule')}
            {group?.has_protocols && barTab('protocols', 'Scripts')}
            {groupId && barTab('documents', 'Docs')}
            {groupId && barTab('members', 'Members')}
          </nav>
          <div className="nl-bar__items nl-bar__items--end">
            {isAdmin && (
              <Link
                to="/admin/dashboard"
                className={`nl-bar__item ${onAdminPage ? 'nl-bar__item--active' : ''}`}
                aria-current={onAdminPage ? 'page' : undefined}
              >
                Admin
              </Link>
            )}
            {/* The key closes the menu on every move to another page. */}
            <AccountMenu
              key={key}
              user={user}
              groupId={groupId}
              groups={groups}
              view={view === 'more' ? undefined : view}
              active={onAccountPage}
            />
          </div>
        </div>
      </header>

      <nav className="nl-bottom" aria-label="Main navigation">
        {tab('activity', activeView === 'activity', 'nl-bottom__item', <><HomeIcon />Home</>)}
        {groupId && tab('animals', activeView === 'animals', 'nl-bottom__item', <><AnimalsIcon />Animals</>)}
        {showSchedule && tab('schedule', activeView === 'schedule', 'nl-bottom__item', <><ScheduleIcon />Schedule</>)}
        {tab('more', inMore || (onAdminPage && !pageView) || onAccountPage, 'nl-bottom__item', <><MoreIcon />More</>)}
      </nav>
    </>
  );
};

export default NewLookShell;
