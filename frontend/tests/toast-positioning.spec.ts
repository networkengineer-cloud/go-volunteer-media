import { type Locator } from '@playwright/test';
import { loginAsVolunteer } from './helpers/auth';
import { test, expect } from './helpers/data';

/** The message after signing in must not cover the navigation, where Logout is. */

const box = async (element: Locator) => (await element.boundingBox())!;

for (const [device, viewport] of Object.entries({
  desktop: { width: 1280, height: 800 },
  tablet: { width: 768, height: 1024 },
  phone: { width: 375, height: 667 },
})) {
  test(`a message is below the navigation on a ${device}, and closing it doesn't sign out`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.clock.install();
    await loginAsVolunteer(page);
    const toast = page.getByRole('alert').filter({ hasText: 'Successfully logged in!' });
    await expect(toast).toBeVisible();
    // It goes away by itself after 5 seconds, which isn't what closes it here.
    await page.clock.pauseAt(Date.now() + 100);
    await toast.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished))); // it slides in

    const [message, navigation] = [await box(toast), await box(page.getByRole('navigation', { name: 'Main navigation' }))];
    expect(message.y - (navigation.y + navigation.height)).toBeGreaterThanOrEqual(8);
    expect(message.x).toBeGreaterThanOrEqual(0);
    expect(message.x + message.width).toBeLessThanOrEqual(viewport.width);

    await toast.getByRole('button', { name: 'Close notification' }).click();
    await expect(toast).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('token'))).not.toBeNull();
    await expect(page).toHaveURL(/\/groups\//);
  });
}
