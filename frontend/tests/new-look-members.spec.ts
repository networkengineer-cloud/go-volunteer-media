import { test, expect, type Page } from '@playwright/test';
import { loginAsGroupAdmin, loginAsVolunteer, testUsers } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/** A group's members in the new look, against the real API, with two tags made for this file. */

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };
const RUN = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

let api: { headers: { Authorization: string } };
let group: number;
let tags: { id: number; name: string }[];

// Both devices change the tags of the same person.
test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  const login = await request.post('/api/login', { data: testUsers.groupAdmin });
  api = { headers: { Authorization: `Bearer ${(await login.json()).token}` } };
  const groups = await (await request.get('/api/groups', api)).json();
  group = groups.find(({ name }: { name: string }) => name === 'modsquad').id;
  tags = [];
  for (const name of [`A ${RUN}`, `B ${RUN}`]) {
    const response = await request.post(`/api/groups/${group}/user-skill-tags`, { ...api, data: { name, color: '#22c55e' } });
    expect(response.ok()).toBe(true);
    tags.push(await response.json());
  }
});

test.afterAll(async ({ request }) => {
  for (const { id } of tags ?? []) {
    expect((await request.delete(`/api/groups/${group}/user-skill-tags/${id}`, api)).ok()).toBe(true);
  }
});

async function openMembers(page: Page, login: (page: Page) => Promise<void>) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await login(page);
  await turnOnNewLook(page);
  await page.goto(`/groups/${group}?view=members`);
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: members on a ${device}`, () => {
    test.use({ viewport });

    test('an admin gives someone tags, and finds them by one', async ({ page }) => {
      await openMembers(page, loginAsGroupAdmin);
      const row = page.getByRole(device === 'phone' ? 'listitem' : 'row').filter({ has: page.getByRole('button', { name: 'Tags for Alex R.' }) });
      const [first, second] = device === 'phone' ? tags : [...tags].reverse();

      await row.getByRole('button', { name: 'Tags for Alex R.' }).click();
      const sheet = page.getByRole('dialog', { name: 'Tags for Alex R.' });
      await sheet.getByRole('checkbox', { name: first.name }).check();
      await sheet.getByRole('checkbox', { name: second.name }).uncheck();
      await sheet.getByRole('button', { name: 'Save tags' }).click();
      await expect(sheet).toHaveCount(0);
      await expect(row).toContainText(first.name);
      await expect(row).not.toContainText(second.name);

      const search = page.getByRole('searchbox', { name: 'Search members' });
      await search.fill(first.name);
      await search.press('Enter');
      await expect(page.getByText(/^1 of \d+ /)).toBeVisible();
      await page.getByRole('link', { name: device === 'phone' ? 'Alex R.' : 'Profile of Alex R.', exact: true }).click();
      await expect(page).toHaveURL(/\/users\/\d+\/profile$/);
      await page.goBack();
      await expect(search).toHaveValue(first.name);
      await expect(page.getByText(/^1 of \d+ /)).toBeVisible();
    });

    test('Manage member tags opens this group\'s member tags', async ({ page }) => {
      await openMembers(page, loginAsGroupAdmin);
      await page.getByRole('link', { name: 'Manage member tags' }).click();
      const kinds = page.getByRole('navigation', { name: 'Kinds of tags' });
      await expect(kinds.locator('[aria-current="page"]')).toHaveText(/member/i);
      await expect(page.getByRole('button', { name: `Edit ${tags[0].name}` })).toBeVisible();
      await expect(page.getByRole('combobox', { name: 'Group' })).toHaveValue(String(group));
    });

    test('a volunteer sees who is there, but changes nothing', async ({ page }) => {
      await openMembers(page, loginAsVolunteer);
      await expect(page.getByText('Terry W. (you)')).toBeVisible();
      await expect(page.getByText('Group admin').first()).toBeVisible();
      await expect(page.getByRole('button', { name: /^Tags for/ })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Manage member tags' })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}
