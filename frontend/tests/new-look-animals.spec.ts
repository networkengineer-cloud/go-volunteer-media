import { test, expect, type Page } from '@playwright/test';
import { loginAsGroupAdmin, loginAsVolunteer } from './helpers/auth';
import { busiestGroup } from './helpers/groups';

/**
 * The new look's list of animals, and writing, reading and deleting an
 * announcement, against the real API. The rest of the rules are in
 * AnimalsPage.test.tsx and announcements.test.tsx.
 */

const PHONE = { width: 390, height: 600 };
const DESKTOP = { width: 1280, height: 600 };

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// Signs in and goes to a group's page with the new look on.
async function open(page: Page, login: typeof loginAsVolunteer, view: string) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await login(page);
  await page.goto('/settings');
  const toggle = page.getByRole('checkbox', { name: 'Try the new look' });
  await page.locator('label.toggle', { has: toggle }).click();
  await expect(toggle).toBeChecked();
  const group = await busiestGroup(page);
  await page.goto(`/groups/${group}?view=${view}`);
  return group;
}

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

for (const [device, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
  test.describe(`new look: on a ${device}`, () => {
    test.use({ viewport });

    test('Back from an animal keeps the filter and the place in the list', async ({ page }) => {
      const group = await open(page, loginAsVolunteer, 'animals');
      const rows = page.locator('.nl-animals__row');
      await expect(rows.first()).toBeVisible();

      await page.getByRole('button', { name: /^Available \d+$/ }).click();
      const address = `/groups/${group}?view=animals&status=available`;
      await expect(page).toHaveURL(address);
      await expect(page.locator('.nl-pill--poor')).toHaveCount(0);

      const last = rows.last();
      const name = await last.locator('strong').innerText();
      await last.scrollIntoViewIfNeeded();
      const scrolled = await page.evaluate(() => window.scrollY);
      await last.click();
      await expect(page).toHaveURL(/\/animals\/\d+\/view$/);
      await page.goBack();
      await expect(page).toHaveURL(address);
      await expect(last).toBeInViewport();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(scrolled, -1);

      await page.getByRole('searchbox', { name: 'Search by name' }).fill(name);
      await expect(rows.first()).toContainText(name);
      await rows.first().click();
      await page.goBack();
      await expect(page.getByRole('searchbox', { name: 'Search by name' })).toHaveValue(name);
    });

    test('a group admin posts an announcement with a photo, reads it and deletes it', async ({ page }) => {
      const group = await open(page, loginAsGroupAdmin, 'activity');
      const title = `Test announcement ${device} ${Date.now()}`;
      await page.getByRole('link', { name: 'Announcement', exact: true }).click();
      await expect(page).toHaveURL(`/groups/${group}/announcements/new`);

      await page.getByRole('textbox', { name: 'Title' }).fill(title);
      await page.getByRole('textbox', { name: 'Message' }).fill('First line.\nSecond line.');
      await page.locator('input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: PIXEL });
      await expect(page.getByRole('img', { name: 'Your photo' })).toBeVisible();
      await page.getByRole('switch', { name: /Email/ }).click();

      // What was written is still there after a reload.
      await page.reload();
      await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue(title);
      await expect(page.getByRole('switch', { name: /Email/ })).not.toBeChecked();
      const posted = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/updates'));
      await page.getByRole('button', { name: /^Post to / }).click();
      expect((await posted).postDataJSON()).toMatchObject({ title, send_email: false, send_groupme: false });

      await page.getByRole('link', { name: `Read ${title}` }).click();
      await expect(page).toHaveURL(/\/announcements\/\d+$/);
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      await expect(page.locator('.nl-announcement__image')).toBeVisible();
      await expect(page.getByText(/^Also sent/)).toHaveCount(0);

      await page.getByRole('button', { name: 'Delete announcement' }).click();
      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/groups/${group}\\?view=activity$`));
      await expect(page.getByRole('region', { name: 'Feed' }).getByRole('article').first()).toBeVisible();
      await expect(page.getByRole('link', { name: `Read ${title}` })).toHaveCount(0);
    });
  });
}

test('new look: the announcement pages are for that look and for admins only', async ({ page }) => {
  const group = await open(page, loginAsVolunteer, 'activity');
  await page.goto(`/groups/${group}/announcements/new`);
  await expect(page).not.toHaveURL(/announcements/);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto(`/groups/${group}/announcements/1`);
  await expect(page).toHaveURL(`/groups/${group}?view=activity`);
});
