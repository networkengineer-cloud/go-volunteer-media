import { type Page } from '@playwright/test';

// The id of the signed-in user's group with the most notes. Their default group
// may be an empty one: other specs switch groups, and the app remembers it.
export async function busiestGroup(page: Page): Promise<number> {
  const token = await page.evaluate(() => localStorage.getItem('token'));
  const get = async (path: string) =>
    (await page.request.get(`/api${path}`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const groups: { id: number }[] = await get('/groups');
  const counts = await Promise.all(
    groups.map(async ({ id }) => ({ id, total: (await get(`/groups/${id}/activity-feed?type=comments&limit=1`)).total ?? 0 })),
  );
  return counts.sort((a, b) => b.total - a.total)[0].id;
}
