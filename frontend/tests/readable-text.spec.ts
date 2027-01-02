import { testUsers } from './helpers/auth';
import { contrast, hardToRead, READABLE } from './helpers/contrast';
import { test, expect, openAs } from './helpers/data';

/** All text on today's pages can be read, in both themes. Dialogs and forms are in dark-mode. */

for (const theme of ['light', 'dark']) {
  test.describe(`in the ${theme} theme`, () => {
    test.beforeEach(({ page }) => page.addInitScript((value) => localStorage.setItem('theme', value), theme));

    test('a group\'s pages and an animal\'s can be read', async ({ page, data }) => {
      const group = `/groups/${data.modsquad}`;
      const tags: { id: number }[] = await data.asAdmin('GET', `${group}/animal-tags`);
      const [noteTag] = await data.asAdmin('GET', `${group}/comment-tags`);
      for (const status of ['available', 'foster', 'under_vet_care', 'under_behavior_mod']) await data.animal({ status });
      const animal = await data.animal({ status: 'bite_quarantine', quarantine_approval_status: 'requested' });
      await data.asAdmin('POST', `${group}/animals/${animal.id}/tags`, { data: { tag_ids: tags.map((tag) => tag.id) } });
      await data.note(animal, 'Good walk.', [noteTag.id]);

      await openAs(page, testUsers.admin, group);
      for (const [path, loaded] of [
        ['', page.getByText('Good walk.').first()],
        ['?view=animals', page.getByRole('heading', { name: animal.name })],
        ['?view=members', page.getByText('Group Admin', { exact: true }).first()],
        ['?view=documents', page.getByRole('button', { name: 'Upload Document' })],
        [`/animals/${animal.id}/view`, page.getByText('Good walk.')],
        [`/animals/${animal.id}/photos`, page.getByText('0 photos, 0 videos')],
        [`/animals/${animal.id}`, page.getByText('Walker Status')],
      ] as const) {
        await page.goto(group + path);
        await expect(loaded).toBeVisible();
        await expect.poll(() => hardToRead(page), `${group}${path}`).toEqual([]);
      }
    });

    test('the admin pages and settings can be read', async ({ page }) => {
      await openAs(page, testUsers.admin, '/admin/dashboard');
      for (const [path, heading] of [
        ['/admin/dashboard', 'Admin Dashboard'],
        ['/admin/groups', 'Manage Groups'],
        ['/admin/animals', 'Bulk Animal Management'],
        ['/admin/animal-tags', 'Tag Management'],
        ['/admin/site-settings', 'Admin Settings'],
        ['/admin/site-settings?tab=announcements', 'Admin Settings'],
        ['/admin/api-tokens', 'API Tokens'],
        ['/users', 'Manage Users'],
        ['/settings', 'Settings'],
      ]) {
        await page.goto(path);
        await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
        await expect(page.locator('[class*="skeleton"]')).toHaveCount(0);
        await expect.poll(() => hardToRead(page), path).toEqual([]);
      }
    });

    // Made up in the answer, because real ones would lock the accounts that other tests use.
    test('accounts that are deleted, locked or in no group can be read', async ({ page }) => {
      await page.route(/\/api\/(admin\/)?users(\?|$)/, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        const users: Record<string, unknown>[] = Array.isArray(json) ? json : json.data;
        const [yesterday, tomorrow] = [-1, 1].map((days) => new Date(Date.now() + days * 86_400_000).toISOString());
        Object.assign(users[1], { groups: [] });
        Object.assign(users[2], { deleted_at: yesterday });
        Object.assign(users[3], { deleted_at: null, locked_until: tomorrow });
        Object.assign(users[4], { deleted_at: null, locked_until: null, failed_login_attempts: 3 });
        await route.fulfill({ response, json });
      });
      await openAs(page, testUsers.admin, '/users');
      for (const text of ['No groups assigned', 'Deleted', /^Locked until/, '3 failed login attempts']) {
        await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
      }
      await expect.poll(() => hardToRead(page)).toEqual([]);
    });

    // A hovered link gets a color of its own, which once was that of the button behind it.
    test('a link that looks like a button can be read while the mouse is on it', async ({ page, data }) => {
      const animal = await data.animal();
      await data.note(animal, 'Good walk.');
      await openAs(page, testUsers.admin, `/groups/${data.modsquad}`);
      for (const link of [
        page.getByRole('link', { name: `View ${animal.name}'s Profile` }),
        page.getByRole('link', { name: 'Add Animal', exact: true }),
        page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Users' }),
      ]) {
        await link.hover();
        expect.soft(await contrast(link), String(link)).toBeGreaterThan(READABLE);
      }
      await page.goto('/admin/site-settings');
      const tags = page.getByRole('link', { name: 'Go to Tags' });
      await tags.hover();
      expect(await contrast(tags)).toBeGreaterThan(READABLE);
    });
  });
}
