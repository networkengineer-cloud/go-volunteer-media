import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin, loginAsGroupAdmin } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/** People's accounts and the Admin page in the new look, against the real API. Each test deletes who it adds. */

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

async function open(page: Page, login: (page: Page) => Promise<void>, path: string) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await login(page);
  await turnOnNewLook(page);
  await page.goto(path);
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test("today's look has no page of its own for adding someone", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto('/users/new');
  await expect(page).toHaveURL('/users');
  await expect(page.getByRole('heading', { name: 'Manage Users' })).toBeVisible();
});

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: people on a ${device}`, () => {
    test.use({ viewport });
    const row = device === 'phone' ? 'listitem' : 'row';

    test('a site admin adds, changes, deletes and restores someone', async ({ page }) => {
      const username = `nl_${device}_${Date.now()}`;
      await open(page, loginAsAdmin, '/admin/dashboard');
      await noSidewaysScroll(page);
      await page.getByRole('navigation', { name: 'People and groups' }).getByRole('link', { name: /^Users/ }).click();
      await expect(page).toHaveURL('/users');
      await noSidewaysScroll(page);

      await page.getByRole('link', { name: 'Add user' }).click();
      await page.getByRole('textbox', { name: /^Username/ }).fill(username);
      await page.getByRole('textbox', { name: 'First name' }).fill('Zoe');
      await page.getByRole('textbox', { name: 'Last name' }).fill('Quill');
      await page.getByRole('textbox', { name: /^Email/ }).fill(`${username}@example.org`);
      await page.getByRole('switch', { name: /Email a link/ }).click();
      await page.getByLabel(/^Password/).fill('a long password');
      await noSidewaysScroll(page);
      await page.getByRole('button', { name: 'Add user' }).click();

      await expect(page).toHaveURL(/\/users\?person=\d+$/);
      await expect(page.getByRole('heading', { name: 'Zoe Q.' })).toBeVisible();
      await expect(page.getByText('Zoe is in no groups.')).toBeVisible();
      await noSidewaysScroll(page);

      await page.getByRole('button', { name: 'Change groups' }).click();
      await page.getByRole('dialog').getByRole('checkbox', { name: 'modsquad' }).check();
      await page.getByRole('button', { name: 'Save groups' }).click();
      await expect(page.getByRole('button', { name: /^modsquad/ })).toContainText('Member');

      await page.getByRole('button', { name: /^Edit details/ }).click();
      await page.getByRole('textbox', { name: 'First name' }).fill('Zadie');
      await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
      await expect(page.getByRole('heading', { name: 'Zadie Q.' })).toBeVisible();

      const remove = async () => {
        await page.getByRole('button', { name: 'Delete Zadie Q.' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
        await expect(page.getByRole('button', { name: 'Restore account' })).toBeVisible();
      };
      await remove();
      await page.getByRole('button', { name: 'Restore account' }).click();
      await expect(page.getByRole('button', { name: 'Restore account' })).toHaveCount(0);
      await remove();

      if (device === 'phone') await page.getByRole('button', { name: 'Back' }).click();
      const search = page.getByRole('searchbox');
      await search.fill(username);
      await expect(page.getByText('Nobody matches.')).toBeVisible();
      await page.getByRole('button', { name: /^Filter/ }).click();
      await page.getByRole('dialog').getByRole('checkbox', { name: 'Deleted too' }).check();
      await page.getByRole('button', { name: 'Show 1 person' }).click();
      await expect(page.getByRole(row).filter({ hasText: 'Zadie Q.' })).toContainText('Deleted');
    });

    test('a group admin sees who is in their groups', async ({ page }) => {
      await open(page, loginAsGroupAdmin, '/users');
      await expect(page.getByRole('heading', { name: 'Manage members' })).toBeAttached();
      await page.getByRole('link', { name: 'Alex R.' }).click();
      await expect(page).toHaveURL(/\/users\?person=\d+$/);
      await expect(page.getByRole('heading', { name: 'Alex R.' })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Edit details/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /^Make admin/ })).toHaveCount(0);
      await noSidewaysScroll(page);
      if (device === 'desktop') return expect(page.getByRole('link', { name: 'Merry J. (you)' })).toBeVisible();
      await page.getByRole('button', { name: 'Back' }).click();
      await expect(page).toHaveURL('/users');
      await expect(page.getByRole('link', { name: 'Merry J. (you)' })).toBeVisible();
    });
  });
}
