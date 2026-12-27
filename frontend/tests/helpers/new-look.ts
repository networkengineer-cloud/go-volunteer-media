import { expect, type Page } from '@playwright/test';

// Turns the new look on in Settings the way people do. It must be offered to
// the signed-in person: the specs set that flag on the real /api/me response.
export async function turnOnNewLook(page: Page) {
  await page.goto('/settings');
  // The checkbox itself has no size; people click the slider drawn over it.
  await page.locator('label.toggle', { has: page.getByRole('checkbox', { name: 'Try the new look' }) }).click();
  await expect(page.getByRole('switch', { name: 'Try the new look' })).toBeChecked();
}
