import { groupsApi } from '../../../api/client';
import type { Group } from '../../../api/client';

// The groups the viewer is an admin of, by name: all of them for a site admin.
export async function loadManagedGroups(isSiteAdmin: boolean): Promise<Group[]> {
  const { data } = await groupsApi.getAll();
  const groups = [...(data ?? [])].sort((a, b) => a.name.localeCompare(b.name));
  if (isSiteAdmin) return groups;
  const memberships = await Promise.all(groups.map(({ id }) => groupsApi.getMembership(id)));
  return groups.filter((_, i) => memberships[i].data.is_group_admin);
}
