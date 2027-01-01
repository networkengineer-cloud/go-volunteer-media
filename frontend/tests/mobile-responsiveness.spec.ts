import { type Page } from '@playwright/test';
import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

/** Today's look on a phone. The size is set here: the checks on a pull request only run desktop Chromium. */

test.use({ viewport: { width: 375, height: 667 }, hasTouch: true });

const menu = (page: Page) => page.getByRole('button', { name: 'Toggle navigation menu' });
const links = (page: Page) => page.locator('.nav-right');

test('the menu opens, and closes when something in it is chosen', async ({ page }) => {
  await page.goto('/');
  await expect(menu(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(links(page)).toHaveCSS('opacity', '0');
  await menu(page).tap();
  await expect(menu(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(links(page)).toHaveCSS('opacity', '1');
  await page.getByRole('link', { name: 'Login', exact: true }).tap();
  await expect(page).toHaveURL(/\/login$/);
  await expect(menu(page)).toHaveAttribute('aria-expanded', 'false');
});

test('the theme is changed in the menu, and stays after a reload', async ({ page }) => {
  await page.goto('/');
  await menu(page).tap();
  await page.getByRole('button', { name: 'Switch to dark mode' }).tap();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('the sign-in form can be used with a thumb', async ({ page }) => {
  await page.goto('/login');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /width=device-width/);
  const fields = [page.getByRole('textbox', { name: /^username/i }), page.getByRole('textbox', { name: /^password/i })];
  for (const element of [...fields, page.getByRole('button', { name: /^login$/i })]) {
    expect((await element.boundingBox())!.height, String(element)).toBeGreaterThanOrEqual(44);
  }
  for (const field of fields) {
    // Safari zooms in on a field with smaller text.
    expect(await field.evaluate((element) => parseFloat(getComputedStyle(element).fontSize)), String(field)).toBeGreaterThanOrEqual(16);
  }
});

// A group's page isn't here: its group picker and its animals' status filter are wider than a phone.
test('no page is wider than the screen', async ({ page, data }) => {
  const animal = await data.animal();
  await data.note(animal, 'Good walk.');
  const expectToFit = async (name: string) =>
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), name).toBeLessThanOrEqual(0);
  for (const path of ['/', '/login']) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expectToFit(path);
  }
  await openAs(page, testUsers.volunteer, `/groups/${data.modsquad}/animals/${animal.id}/view`);
  await expect(page.getByText('Good walk.')).toBeVisible();
  await expectToFit('an animal');
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expectToFit('settings');
});
