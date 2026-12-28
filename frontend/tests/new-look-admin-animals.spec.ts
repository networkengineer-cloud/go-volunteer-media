import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/** The admins' list of animals in the new look, against the real API. Each test uses animals that it imports. */

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: many animals at once on a ${device}`, () => {
    test.use({ viewport });

    test('an admin imports two animals, changes them and archives them', async ({ page }) => {
      const name = `Bulk ${device} ${Date.now()}`;
      await page.route('**/api/me', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
      });
      await loginAsAdmin(page);
      await turnOnNewLook(page);
      await page.goto('/admin/animals');
      const dialog = page.getByRole('dialog');

      if (device === 'phone') await page.getByRole('button', { name: 'Export or import' }).click();
      const downloading = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export animals' }).click();
      expect((await downloading).suggestedFilename()).toBe('animals.csv');

      if (device === 'phone') await page.getByRole('button', { name: 'Export or import' }).click();
      await page.getByRole('button', { name: 'Import CSV' }).click();
      await dialog.getByLabel('CSV file').setInputFiles({
        name: 'animals.csv', mimeType: 'text/csv', buffer: Buffer.from(`group_id,name\n1,${name} A\n1,${name} B\nx,${name} C\n`),
      });
      await dialog.getByRole('button', { name: 'Import' }).click();
      await expect(dialog.getByText('2 animals added.')).toBeVisible();
      await expect(dialog.getByText(/Line 4/)).toBeVisible();
      await dialog.getByRole('button', { name: 'Done' }).click();

      await page.getByRole('searchbox', { name: 'Search by name' }).fill(name);
      await page.getByRole('checkbox', { name: `Select ${name} A` }).check();
      await page.getByRole('checkbox', { name: `Select ${name} B` }).check();
      await expect(page.getByText('2 selected')).toBeVisible();
      await noSidewaysScroll(page);
      await page.getByRole('button', { name: 'Change status' }).click();
      await dialog.getByRole('radio', { name: 'Vet care' }).check();
      await dialog.getByRole('button', { name: 'Change 2 animals' }).click();
      await expect(page.getByText('Vet care', { exact: true })).toHaveCount(2);

      await page.getByRole('checkbox', { name: `Select ${name} A` }).check();
      await page.getByRole('checkbox', { name: `Select ${name} B` }).check();
      await page.getByRole('button', { name: 'Archive' }).click();
      await dialog.getByRole('button', { name: 'Archive' }).click();
      await expect(page.getByText('No animal matches.')).toBeVisible();
    });
  });
}
