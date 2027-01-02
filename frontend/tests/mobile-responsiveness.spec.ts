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

// A small phone, a phone, and the narrowest tablet with the whole menu in the bar.
async function expectToFit(page: Page, what: string) {
  for (const width of [320, 375, 769]) {
    await page.setViewportSize({ width, height: 800 });
    // Not innerWidth: a phone's browser makes that as wide as the page.
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${what} at ${width}px`)
      .toBeLessThanOrEqual(0);
  }
}

test('the pages before signing in are not wider than the screen', async ({ page }) => {
  for (const path of ['/', '/login']) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expectToFit(page, path);
  }
});

test('a group\'s feed is not wider than the screen', async ({ page, data }) => {
  const note = data.unique('Good walk ');
  await data.note(await data.animal(), note);
  await openAs(page, await data.person([data.modsquad, (await data.group()).id]), `/groups/${data.modsquad}`);
  await expect(page.getByText(note)).toBeVisible();
  await expect(page.getByLabel('Switch to a different group')).toBeVisible();
  await expectToFit(page, 'feed');
});

test('a group\'s pages are not wider than the screen', async ({ page, data }) => {
  const animal = await data.animal();
  await data.note(animal, 'Good walk.');
  const group = `/groups/${data.modsquad}`;
  // An admin gets everything a volunteer does, and more buttons.
  await openAs(page, testUsers.admin, `${group}?view=animals`);
  await expect(page.getByRole('heading', { name: animal.name })).toBeVisible();
  await expectToFit(page, 'animals');
  await page.goto(`${group}?view=documents`);
  await expect(page.getByRole('button', { name: 'Upload Document' })).toBeVisible();
  await expectToFit(page, 'documents');
  await page.goto(`${group}/animals/${animal.id}/view`);
  await expect(page.getByText('Good walk.')).toBeVisible();
  await expectToFit(page, 'an animal');
});

for (const [path, heading] of Object.entries({
  '/settings': 'Settings',
  '/admin/dashboard': 'Admin Dashboard',
  '/admin/groups': 'Manage Groups',
  '/admin/animals': 'Bulk Animal Management',
  '/admin/animal-tags': 'Tag Management',
  '/users': 'Manage Users',
})) {
  test(`${path} is not wider than the screen`, async ({ page, data }) => {
    await data.person([(await data.group()).id]); // a group with a long name, and someone in it
    await openAs(page, testUsers.admin, path);
    await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
    await expect(page.locator('[class*="skeleton"]')).toHaveCount(0);
    await expectToFit(page, path);
  });
}
