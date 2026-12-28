import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/** The site settings and API tokens in the new look, against the real API. Each test undoes what it does. */

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

const logIn = async (page: Page) => {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await loginAsAdmin(page);
  await turnOnNewLook(page);
};

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: the site on a ${device}`, () => {
    test.use({ viewport });

    test('an admin changes the description', async ({ page }) => {
      // Not really saved, as other tests read these settings meanwhile.
      await page.route('**/api/admin/settings/*', (route) => route.fulfill({ json: {} }));
      await logIn(page);
      await page.goto('/admin/site-settings');
      const description = page.getByLabel('Description');
      await expect(description).not.toHaveValue('');
      await description.fill('A new description');
      await expect(page.getByText('Not saved yet')).toBeVisible();
      await noSidewaysScroll(page);
      const saved = page.waitForRequest('**/api/admin/settings/site_description');
      await page.getByRole('button', { name: 'Save settings' }).click();
      expect((await saved).postDataJSON()).toEqual({ value: 'A new description' });
      await expect(page.getByText('Not saved yet')).toHaveCount(0);
    });

    test('an admin writes to everyone', async ({ page }) => {
      // Nothing is really sent.
      let sent: unknown;
      await page.route('**/api/admin/users?*', async (route) => {
        const response = await route.fetch();
        const body = await response.json();
        await route.fulfill({
          response, json: { ...body, data: body.data.map((user: object) => ({ ...user, email_notifications_enabled: true })) },
        });
      });
      await page.route('**/api/admin/announcements', (route) => {
        sent = route.request().postDataJSON();
        return route.fulfill({ status: 201, json: { send_email: true } });
      });
      await logIn(page);
      await page.goto('/admin/site-settings?tab=announcements');
      await page.getByLabel('Title').fill('Closed on Jan 1');
      await page.getByLabel('Message').fill('There are no shifts that day.');
      await page.getByRole('switch', { name: /^Email/ }).click();
      await noSidewaysScroll(page);
      await page.getByRole('button', { name: 'Send to every group' }).click();
      await page.getByRole('button', { name: 'Send now' }).click();
      await expect(page.getByLabel('Title')).toHaveValue('');
      expect(sent).toMatchObject({ title: 'Closed on Jan 1', content: 'There are no shifts that day.', send_email: true, send_groupme: false });
    });

    test('an admin makes a token for a year and revokes it', async ({ page }) => {
      const name = `e2e ${device} ${Date.now()}`;
      await logIn(page);
      await page.goto('/admin/api-tokens');
      await page.getByRole('button', { name: 'New token' }).filter({ visible: true }).click();
      await page.getByRole('textbox', { name: /^Name/ }).fill(name);
      await page.getByRole('radio', { name: '1 year' }).check();
      await page.getByRole('button', { name: 'Make token' }).click();
      await expect(page.getByLabel(`The token ${name}`)).toHaveValue(/^pat_/);
      await noSidewaysScroll(page);
      await page.getByRole('button', { name: `Revoke ${name}` }).click();
      await page.getByRole('button', { name: 'Revoke token' }).click();
      await expect(page.getByRole('button', { name: `Revoke ${name}` })).toHaveCount(0);
      await expect(page.getByLabel(`The token ${name}`)).toHaveCount(0);
    });
  });
}
