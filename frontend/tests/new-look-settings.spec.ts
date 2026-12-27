import { test, expect, type Page } from '@playwright/test';
import { loginAsVolunteer } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/**
 * My settings in the new look. What it sends and says is in
 * SettingsPage.test.tsx; here it is with the server and the shell around it.
 */

// Both save the same person's phone number.
test.describe.configure({ mode: 'serial' });

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

const headers = async (page: Page) => ({ Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('token'))}` });

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: My settings on a ${device}`, () => {
    test.use({ viewport });
    test.beforeEach(async ({ page }) => {
      await page.route('**/api/me', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
      });
      await loginAsVolunteer(page);
      await turnOnNewLook(page);
    });
    test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

    test('opens at the switch, and keeps what is saved', async ({ page }) => {
      await expect(page.getByRole('switch', { name: 'Try the new look' })).toBeFocused();

      const before = await (await page.request.get('/api/me', { headers: await headers(page) })).json();
      // Other specs look at this person, so it is put back.
      try {
        const phone = page.getByRole('textbox', { name: 'Phone' });
        const wanted = before.phone_number === '(555) 100-0177' ? '(555) 100-0178' : '(555) 100-0177';
        await phone.fill(wanted);
        const shown = device === 'phone' ? page.locator('.nl-bar') : page.locator('.nl-settings__save');
        await expect(shown).toContainText('Not saved yet');
        await page.getByRole('button', { name: 'Save changes' }).click();
        await expect(shown).toContainText('Saved');
        await expect(shown).not.toContainText('Not saved yet');
        await page.reload();
        await expect(phone).toHaveValue(wanted);
      } finally {
        const { first_name, last_name, email, phone_number, hide_email, hide_phone_number } = before;
        await page.request.put('/api/me/profile', {
          headers: await headers(page),
          data: { first_name, last_name, email, phone_number, hide_email, hide_phone_number },
        });
      }
    });

    test('says in view why nothing happened', async ({ page }) => {
      const alert = page.getByRole('alert');
      await page.route('**/api/me/profile', (route) => route.fulfill({ status: 500, json: { error: 'server is busy' } }));
      await page.getByRole('textbox', { name: 'First name' }).fill('Someone');
      await page.locator('label', { has: page.getByRole('switch', { name: 'Try the new look' }) }).click();
      await expect(alert).toContainText('Save your changes first');
      await expect(alert).toBeInViewport({ ratio: 1 });

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(alert).toContainText('Server is busy');
      await expect(alert).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('textbox', { name: 'First name' })).toHaveValue('Someone');
    });
  });
}
