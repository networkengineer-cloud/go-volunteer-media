import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin, loginAsVolunteer, testUsers } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/** Someone's profile in the new look, against the real API. */

const SIZES = { phone: { width: 390, height: 500 }, desktop: { width: 1280, height: 500 } };

let profile: string;
let busiest: string;

test.beforeAll(async ({ request }) => {
  const login = await request.post('/api/login', { data: testUsers.groupAdmin });
  const { token, user } = await login.json();
  profile = `/users/${user.id}/profile`;
  const own = await (await request.get(`/api${profile}`, { headers: { Authorization: `Bearer ${token}` } })).json();
  busiest = own.animals_interacted_with[0].animal_name;
});

async function openNewLook(page: Page, login: (page: Page) => Promise<void>) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await login(page);
  await turnOnNewLook(page);
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: a profile on a ${device}`, () => {
    test.use({ viewport });

    test('a site admin sees all of it, and Back from an animal brings them to the same place', async ({ page }) => {
      await openNewLook(page, loginAsAdmin);
      // More animals than one row holds, whatever the seed has.
      await page.route(`**/api${profile}?animals=all`, async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        const more = Array.from({ length: 20 }, (_, i) => ({ ...json.animals_interacted_with[0], animal_id: 90000 + i, animal_name: `More ${i}` }));
        await route.fulfill({ response, json: { ...json, animals_interacted_with: [...more, ...json.animals_interacted_with] } });
      });
      await page.goto(profile);
      await expect(page.getByText(/^Most notes here: \d+$/)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Recent notes' })).toBeVisible();
      const animal = page.locator('section', { hasText: /has worked with/ }).getByRole('link', { name: busiest, exact: true });
      await expect(animal).toHaveCount(0);

      await page.getByRole('button', { name: /^See all \d+$/ }).click();
      await animal.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollBy(0, 100));
      const place = await page.evaluate(() => window.scrollY);
      expect(place).toBeGreaterThan(0);
      await animal.click();
      await expect(page).toHaveURL(/\/animals\/\d+\/view$/);
      await expect(page.getByRole('heading', { name: busiest }).first()).toBeVisible();
      await page.goBack();
      await expect(animal).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(place);
    });

    test('a fellow member sees the basics', async ({ page }) => {
      await openNewLook(page, loginAsVolunteer);
      await page.goto(profile);
      await expect(page.getByText(/You see part of this profile/)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Groups' })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Activity' })).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    });
  });
}

test('the page is today\'s without the new look', async ({ page }) => {
  await loginAsAdmin(page);
  await page.goto(profile);
  await expect(page.locator('.user-profile-page')).toBeVisible();
  await expect(page.locator('.nl-profile')).toHaveCount(0);
});
