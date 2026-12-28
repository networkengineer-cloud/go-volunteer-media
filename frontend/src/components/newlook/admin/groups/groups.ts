import { groupsApi, statisticsApi } from '../../../../api/client';
import type { Group, GroupStatistics } from '../../../../api/client';
import { todayInZone } from '../../../../utils/shelterTime';
import { dayWritten } from '../../noteTime';
import { orNull } from '../../orNull';

export interface GroupRow extends Group {
  // Undefined when the numbers couldn't be loaded.
  stats?: GroupStatistics;
}

const compareNames = (a: Group, b: Group) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });

// Every group, by name, with how many are in it.
export async function loadGroups(): Promise<GroupRow[]> {
  const [{ data: groups }, stats] = await Promise.all([groupsApi.getAll(), orNull(statisticsApi.getGroupStatistics())]);
  const byGroup = new Map((stats?.data ?? []).map((one) => [one.group_id, one]));
  return (groups ?? []).map((group) => ({ ...group, stats: byGroup.get(group.id) })).sort(compareNames);
}

const count = (n: number, one: string) => `${n === 0 ? 'no' : n} ${one}${n === 1 ? '' : 's'}`;

export const membersOf = ({ user_count }: GroupStatistics) => count(user_count, 'member');
export const animalsOf = ({ animal_count }: GroupStatistics) => count(animal_count, 'animal');

// "today", "Dec 26", or undefined when nobody wrote a note yet.
export function lastActive({ last_activity }: GroupStatistics, timeZone: string): string | undefined {
  if (!last_activity) return undefined;
  const isToday = todayInZone(timeZone, new Date(last_activity)) === todayInZone(timeZone);
  return isToday ? 'today' : dayWritten(last_activity, timeZone);
}

// What is turned on, as the form calls it.
export const extrasOf = (group: Group): string =>
  [group.has_protocols && 'Scripts', group.scheduling_enabled && 'Scheduling', group.groupme_enabled && 'GroupMe']
    .filter(Boolean)
    .join(' · ') || 'No extras turned on';
