import { test, expect, type Page } from '@playwright/test';
import { loginAsVolunteer } from './helpers/auth';
import { busiestGroup } from './helpers/groups';
import { turnOnNewLook } from './helpers/new-look';

/**
 * A group's numbers in the new look, against the real API. What the page makes
 * of them is in numbers.test.tsx, and how they are counted in
 * animal_numbers_postgres_test.go.
 */

// They all change the same person's setting.
test.describe.configure({ mode: 'serial' });

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };

const headers = async (page: Page) => ({ Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('token'))}` });

const setting = async (page: Page) =>
  (await (await page.request.get('/api/email-preferences', { headers: await headers(page) })).json()) as { show_length_of_stay: boolean };
const setSetting = async (page: Page, on: boolean) => {
  const response = await page.request.put('/api/email-preferences', {
    headers: await headers(page),
    data: { ...(await setting(page)), show_length_of_stay: on },
  });
  expect(response.ok()).toBe(true);
};

// The names of the sections, in the order they are read.
const sections = (page: Page) => page.locator('.nl-numbers h2');

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: Numbers on a ${device}`, () => {
    test.use({ viewport });
    let before = false;

    test.beforeEach(async ({ page }) => {
      await page.route('**/api/me', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
      });
      await loginAsVolunteer(page);
      before = (await setting(page)).show_length_of_stay;
    });
    // Other specs look at this person, so it is put back.
    test.afterEach(async ({ page }) => {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await setSetting(page, before);
    });

    test('opens from the animals, and Back returns there, also after a reload', async ({ page }) => {
      await setSetting(page, false);
      await turnOnNewLook(page);
      const group = await busiestGroup(page);
      const animals = `/groups/${group}?view=animals&status=available`;
      const numbers = `/groups/${group}/animals/numbers`;
      await page.goto(animals);

      const row = page.getByRole('link', { name: /^Numbers/ });
      await expect(row.locator('.nl-card__meta')).toBeVisible();
      await expect(row).not.toContainText('Average stay');
      const answer = page.waitForResponse((response) => response.url().endsWith(`/api${numbers}`));
      await row.click();
      expect(await (await answer).json()).not.toHaveProperty('length_of_stay');
      await expect(page).toHaveURL(numbers);
      await expect(sections(page)).toHaveText(['Right now', 'Sessions']);
      if (device === 'phone') await expect(page.locator('.nl-bar__title')).toHaveText('Numbers');
      else await expect(page.getByRole('heading', { level: 1, name: 'Numbers' })).toBeInViewport();
      const active = page.getByRole('navigation', { name: 'Main navigation' }).locator('[aria-current=page]:visible');
      await expect(active).toHaveText('Animals');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

      await page.reload();
      await expect(sections(page)).toHaveText(['Right now', 'Sessions']);
      const back = device === 'phone' ? page.getByRole('button', { name: 'Back' }) : page.getByRole('button', { name: 'Animals' });
      await back.click();
      await expect(page).toHaveURL(animals);
      await page.goForward();
      await expect(page).toHaveURL(numbers);
      await page.goBack();
      await expect(page).toHaveURL(animals);

      // Opened directly, there is nothing to go back to.
      const direct = await page.context().newPage();
      await direct.setViewportSize(viewport);
      await direct.route('**/api/me', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
      });
      await direct.goto(numbers);
      await expect(sections(direct)).toHaveText(['Right now', 'Sessions']);
      await direct.getByRole('button', { name: device === 'phone' ? 'Back' : 'Animals' }).click();
      await expect(direct).toHaveURL(`/groups/${group}?view=animals`);
      await direct.close();
    });

    test('shows the length of stay once it is turned on in My settings', async ({ page }) => {
      await setSetting(page, false);
      await turnOnNewLook(page);
      const group = await busiestGroup(page);
      await page.goto(`/groups/${group}/animals/numbers`);
      await page.getByRole('link', { name: 'Show days at the shelter' }).click();
      await expect(page).toHaveURL('/settings');

      const choice = page.getByRole('switch', { name: /^Show days at the shelter/ });
      await expect(choice).not.toBeChecked();
      await page.locator('label', { has: choice }).click();
      await expect(page.locator('label', { has: choice })).toContainText('On animal cards and in Numbers');
      const saved = page.waitForResponse((response) => response.request().method() === 'PUT' && response.url().endsWith('/api/email-preferences'));
      await page.getByRole('button', { name: 'Save changes' }).click();
      expect((await saved).ok()).toBe(true);

      await page.goBack();
      await expect(sections(page)).toHaveText(['Length of stay', 'Right now', 'Sessions']);
      await expect(page.getByRole('list', { name: 'Longest stays' }).getByRole('listitem').first()).toContainText(/\d+ days?$/);
      await expect(page.getByRole('link', { name: 'Show days at the shelter' })).toHaveCount(0);
      await page.reload();
      await expect(sections(page).first()).toHaveText('Length of stay');

      await page.goto(`/groups/${group}?view=animals`);
      await expect(page.getByRole('link', { name: /^Numbers/ })).toContainText(/Average stay \d+ days?/);
    });

    test('is not there with the new look off', async ({ page }) => {
      const group = await busiestGroup(page);
      let asked = false;
      page.on('request', (request) => {
        if (request.url().includes('/animals/numbers') && request.url().includes('/api/')) asked = true;
      });
      await page.goto(`/groups/${group}/animals/numbers`);
      await expect(page).toHaveURL(`/groups/${group}?view=animals`);
      await expect(page.getByRole('link', { name: /^Numbers/ })).toHaveCount(0);
      await expect(page.locator('.nl-page')).toHaveCount(0);
      await page.goto('/settings');
      await expect(page.getByText('Show days at the shelter')).toHaveCount(0);
      expect(asked).toBe(false);
    });
  });
}
