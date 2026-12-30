import type { Group } from '../api/client';

// The tabs of a group page, as they stand in its address: /groups/:id?view=.
const GROUP_VIEWS = ['activity', 'animals', 'protocols', 'members', 'documents', 'schedule', 'more'] as const;
export type GroupView = (typeof GROUP_VIEWS)[number];

export const groupViewPath = (groupId: number | string, view: GroupView) => `/groups/${groupId}?view=${view}`;

// Pages of the new look only. Today's look goes to the group's feed instead.
export const announcementPath = (groupId: number | string, id: number | 'new') => `/groups/${groupId}/announcements/${id}`;

export const numbersPath = (groupId: number | string) => `/groups/${groupId}/animals/numbers`;

// The new look's tabs within the schedule: ?view=schedule&tab=. Without one it is Who's on.
const SCHEDULE_TABS = ['mine', 'cover', 'hours'] as const;
export type ScheduleTabName = 'on' | (typeof SCHEDULE_TABS)[number];

export const resolveScheduleTab = (param: string | null): ScheduleTabName =>
  SCHEDULE_TABS.find((tab) => tab === param) ?? 'on';

export const scheduleTabPath = (groupId: number | string, tab: ScheduleTabName) =>
  `${groupViewPath(groupId, 'schedule')}${tab === 'on' ? '' : `&tab=${tab}`}`;

// One script or document, open: ?view=protocols&file=. The new look only.
export const groupFilePath = (groupId: number | string, view: 'protocols' | 'documents', fileId: number) =>
  `${groupViewPath(groupId, view)}&file=${fileId}`;

// The Tags page, open at this group's animal tags.
export const animalTagsPath = (groupId: number | string) => `/admin/animal-tags?group=${groupId}`;

// The same, open at its member tags.
export const memberTagsPath = (groupId: number | string) => `${animalTagsPath(groupId)}&tab=member`;

interface Viewer {
  // Null while the group is loading: the tab then gets the benefit of the doubt.
  group: Pick<Group, 'has_protocols' | 'scheduling_enabled'> | null;
  // Members, and site admins, who see every group.
  isMember: boolean;
  newLook: boolean;
}

// The tab to show for a ?view= value. Without one, or when this person or group
// doesn't have that tab, it is Home (activity) rather than an empty page.
export function resolveGroupView(param: string | null, { group, isMember, newLook }: Viewer): GroupView {
  const view = GROUP_VIEWS.find((v) => v === param) ?? 'activity';
  const available =
    view === 'more' ? newLook
    : view === 'members' || view === 'documents' ? isMember
    : view === 'schedule' ? isMember && group?.scheduling_enabled !== false
    : view === 'protocols' ? group?.has_protocols !== false
    : true;
  return available ? view : 'activity';
}
