import { test, expect, type Page } from '@playwright/test';
import { loginAsVolunteer } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/**
 * The "Try the new look" switch in Settings.
 *
 * It is off without a LaunchDarkly key, so the flag is set on the real /api/me
 * response here; the Go tests cover how the server decides it.
 */

async function offerNewLook(page: Page, available: boolean) {
  await page.unroute('**/api/me');
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: available } });
  });
}

test('the switch is hidden without the flag', async ({ page }) => {
  await loginAsVolunteer(page);
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Save Profile' })).toBeVisible();
  await expect(page.getByText('Try the new look')).toHaveCount(0);
});

test('the choice survives a reload, and the switch goes when the flag does', async ({ page }) => {
  await offerNewLook(page, true);
  await loginAsVolunteer(page);
  await turnOnNewLook(page);

  const toggle = page.getByRole('switch', { name: 'Try the new look' });
  await page.reload();
  await expect(toggle).toBeChecked();

  await offerNewLook(page, false);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Save Profile' })).toBeVisible();
  await expect(page.getByText('Try the new look')).toHaveCount(0);
});
