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

const tooWide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('no page is wider than the screen', async ({ page, data }) => {
  const animal = await data.animal();
  await data.note(animal, 'Good walk.');
  for (const path of ['/', '/login']) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    expect.soft(await tooWide(page), path).toBeLessThanOrEqual(0);
  }
  await openAs(page, testUsers.volunteer, `/groups/${data.modsquad}/animals/${animal.id}/view`);
  await expect(page.getByText('Good walk.')).toBeVisible();
  expect.soft(await tooWide(page), 'an animal').toBeLessThanOrEqual(0);
  await page.goto('/settings');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect.soft(await tooWide(page), 'settings').toBeLessThanOrEqual(0);
});

test('a group\'s feed is not wider than the screen', async ({ page, data }) => {
  const note = data.unique('Good walk ');
  await data.note(await data.animal(), note);
  await openAs(page, await data.person([data.modsquad, (await data.group()).id]), `/groups/${data.modsquad}`);
  await expect(page.getByText(note)).toBeVisible();
  await expect(page.getByLabel('Switch to a different group')).toBeVisible();
  expect(await tooWide(page)).toBeLessThanOrEqual(0);
});

test('a group\'s animals are not wider than the screen', async ({ page, data }) => {
  const animal = await data.animal();
  await openAs(page, await data.person(), `/groups/${data.modsquad}?view=animals`);
  await expect(page.getByRole('heading', { name: animal.name })).toBeVisible();
  expect(await tooWide(page)).toBeLessThanOrEqual(0);
});

test('the page to manage groups is not wider than the screen', async ({ page }) => {
  await openAs(page, testUsers.admin, '/admin/groups');
  await expect(page.getByRole('row', { name: 'modsquad' })).toBeVisible();
  expect(await tooWide(page)).toBeLessThanOrEqual(0);
});
