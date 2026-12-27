import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/** The groups page in the new look, against the real API. Each test deletes the group it adds. */

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test("today's look has no page of its own for adding a group", async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto('/admin/groups/new');
  await expect(page).toHaveURL('/admin/groups');
  await expect(page.getByRole('heading', { name: 'Manage Groups' })).toBeVisible();
});

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: groups on a ${device}`, () => {
    test.use({ viewport });

    test('a site admin adds, changes and deletes a group', async ({ page }) => {
      const name = `Birds ${device} ${Date.now()}`;
      await page.route('**/api/me', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
      });
      await loginAsAdmin(page);
      await turnOnNewLook(page);
      await page.goto('/admin/groups');
      await expect(page.getByRole('link', { name: 'modsquad', exact: true }).last()).toBeVisible();
      await noSidewaysScroll(page);

      await page.getByRole('link', { name: 'Add group' }).click();
      await page.getByRole('textbox', { name: /^Name/ }).fill(name);
      await page.getByRole('switch', { name: /^Scheduling/ }).click();
      await page.getByRole('switch', { name: /^Weekly cover email/ }).click();
      await noSidewaysScroll(page);
      await page.getByRole('button', { name: 'Add group' }).click();
      await expect(page).toHaveURL(/\/admin\/groups\?group=\d+$/);
      await expect(page.getByRole('switch', { name: /^Weekly cover email/ })).toBeChecked();
      await noSidewaysScroll(page);

      await page.getByRole('textbox', { name: 'Description' }).fill('Parrots and finches');
      await page.getByRole('switch', { name: /Post announcements/ }).click();
      await page.getByRole('textbox', { name: /GroupMe bot ID/ }).fill('a1b2c3d4e5f6a7b8c9d0e13f9a');
      await page.getByRole('button', { name: 'Save group' }).click();
      await expect(page.getByText(`${name} is saved`)).toBeVisible();

      const url = page.url();
      await page.goto(device === 'phone' ? '/admin/groups' : url);
      await page.getByRole('searchbox', { name: 'Search groups' }).fill('finches');
      await page.getByRole('link', { name }).click();
      await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('Parrots and finches');
      await expect(page.getByRole('textbox', { name: /GroupMe bot ID/ })).toHaveValue('••••••••3f9a');
      await expect(page.getByRole('switch', { name: /^Scheduling/ })).toBeChecked();

      await page.getByRole('button', { name: `Delete ${name}` }).click();
      await page.getByRole('dialog').getByRole('button', { name: `Delete ${name}` }).click();
      await expect(page.getByText(`${name} is deleted`)).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/groups(\?search=finches)?$/);
      await expect(page.getByRole('link', { name })).toHaveCount(0);
    });
  });
}
