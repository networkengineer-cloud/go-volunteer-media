import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/** The tags page in the new look, against the real API. Each test deletes the tag it adds. */

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: tags on a ${device}`, () => {
    test.use({ viewport });

    test('an admin adds, changes, deletes and adds again a tag', async ({ page }) => {
      const name = `muddy ${device} ${Date.now()}`;
      const label = `M${name.slice(1)}`;
      await page.route('**/api/me', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
      });
      await loginAsAdmin(page);
      await turnOnNewLook(page);
      await page.goto('/admin/animal-tags');
      const walkers = page.getByRole('region', { name: 'Walker level' });
      const behavior = page.getByRole('region', { name: 'Behavior' });
      const dialog = page.getByRole('dialog');
      const add = async () => {
        await behavior.getByRole('button', { name: 'Add to Behavior' }).click();
        await dialog.getByRole('textbox', { name: /^Name/ }).fill(name);
        await dialog.getByRole('button', { name: 'Add tag' }).click();
        await expect(behavior.getByText(label)).toBeVisible();
      };
      const remove = async () => {
        await page.getByRole('button', { name: `Edit ${name}` }).click();
        await dialog.getByRole('button', { name: 'Delete this tag' }).click();
        await dialog.getByRole('button', { name: 'Delete tag' }).click();
        await expect(page.getByRole('button', { name: `Edit ${name}` })).toHaveCount(0);
      };

      await add();
      await noSidewaysScroll(page);
      await page.getByRole('button', { name: `Edit ${name}` }).click();
      await dialog.getByRole('radio', { name: 'Walker level' }).check();
      await dialog.getByRole('radio', { name: 'Pink' }).check();
      await dialog.getByRole('button', { name: 'Save tag' }).click();
      await expect(walkers.getByText(label)).toBeVisible();

      await remove();
      await add();
      await remove();
    });
  });
}
