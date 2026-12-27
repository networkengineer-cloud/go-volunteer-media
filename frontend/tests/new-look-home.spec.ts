import { test, expect, type Page } from '@playwright/test';
import { loginAsGroupAdmin, loginAsVolunteer } from './helpers/auth';
import { busiestGroup } from './helpers/groups';

/**
 * The new look's Home: the feed with its filter, today's shifts, and writing a
 * note without leaving it. The rest of the rules are in HomePage.test.tsx.
 *
 * Notes are read from and saved to the real API; a test removes what it saved.
 * Shifts are stubbed, as they depend on the day.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };

const json = (page: Page, url: string | RegExp, body: unknown) => page.route(url, (route) => route.fulfill({ json: body }));

async function useNewLook(page: Page, more: object = {}) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await page.route(/\/api\/groups\/\d+$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), scheduling_enabled: false, ...more } });
  });
}

async function openHome(page: Page) {
  await page.goto('/settings');
  const toggle = page.getByRole('checkbox', { name: 'Try the new look' });
  await page.locator('label.toggle', { has: toggle }).click();
  await expect(toggle).toBeChecked();
  const group = await busiestGroup(page);
  await page.goto(`/groups/${group}`);
  await expect(notes(page).first()).toBeVisible();
  return group;
}

const notes = (page: Page) => page.getByRole('region', { name: 'Feed' }).getByRole('article');

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

for (const [device, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
  test.describe(`new look: Home on a ${device}`, () => {
    test.use({ viewport });

    test('the filter survives a reload, and Back undoes it', async ({ page }) => {
      await useNewLook(page);
      await loginAsVolunteer(page);
      const group = await openHome(page);

      await page.getByRole('button', { name: 'Filter' }).click();
      const sheet = page.getByRole('dialog', { name: 'Filter the feed' });
      await sheet.getByText('Quick notes', { exact: true }).click();
      await sheet.getByRole('button', { name: /^Show \d+ quick notes?$/ }).click();
      const filtered = `/groups/${group}?view=activity&show=quick_notes`;
      await expect(page).toHaveURL(filtered);

      await page.reload();
      await expect(page.getByRole('button', { name: 'Filter · 1' })).toBeVisible();
      await expect(page.getByText(/^\d+ quick notes?, newest first$/)).toBeVisible();

      await page.goBack();
      await expect(page.getByText('Showing everything, newest first')).toBeVisible();
      await page.goForward();
      await expect(page).toHaveURL(filtered);

      await page.getByRole('button', { name: 'Filter · 1' }).click();
      await sheet.getByRole('button', { name: 'Clear all' }).click();
      await sheet.getByRole('button', { name: 'Show everything' }).click();
      await expect(page).toHaveURL(`/groups/${group}?view=activity`);
      await expect(page.getByText('Showing everything, newest first')).toBeVisible();
    });

    test('a note is written and edited without leaving Home', async ({ page }) => {
      await useNewLook(page);
      await loginAsVolunteer(page);
      const group = await openHome(page);
      const text = `Ate well ${device} ${Date.now()}`;

      const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/comments$/.test(r.url()));
      await page.getByRole('button', { name: 'Quick note' }).click();
      const sheet = page.getByRole('dialog', { name: 'Quick note' });
      await sheet.getByRole('list', { name: 'Animal matches' }).getByRole('button').first().click();
      await sheet.getByRole('textbox', { name: 'Note' }).fill(text);
      await sheet.getByRole('button', { name: /post|share|submit|save/i }).click();
      const response = await created;
      const { id } = await response.json();

      try {
        await expect(sheet).toBeHidden();
        await expect(notes(page).first()).toContainText(text);
        await expect(page).toHaveURL(new RegExp(`/groups/${group}$`));

        await notes(page).first().getByRole('button', { name: /edit/i }).click();
        const edit = page.getByRole('dialog', { name: 'Edit note' });
        await edit.getByRole('textbox', { name: 'Note' }).fill(`${text} again`);
        await edit.getByRole('button', { name: /save|update/i }).click();
        await expect(notes(page).first()).toContainText(`${text} again`);
      } finally {
        const token = await page.evaluate(() => localStorage.getItem('token'));
        const removed = await page.request.delete(`${response.url()}/${id}`, { headers: { Authorization: `Bearer ${token}` } });
        expect(removed.ok()).toBe(true);
      }
    });

    test('Back from an animal returns to the same place in the feed', async ({ page }) => {
      await useNewLook(page);
      await loginAsVolunteer(page);
      await openHome(page);
      await page.getByRole('button', { name: 'Load more' }).click();
      await expect.poll(() => notes(page).count()).toBeGreaterThan(20);
      const count = await notes(page).count();

      const link = notes(page).nth(24).getByRole('link').first();
      await link.scrollIntoViewIfNeeded();
      const before = await link.boundingBox();
      await link.click();
      await expect(page).toHaveURL(/\/animals\/\d+\/view/);
      await page.goBack();
      await expect(notes(page)).toHaveCount(count);
      await expect.poll(async () => Math.abs(((await link.boundingBox())?.y ?? -9999) - before!.y)).toBeLessThan(60);
    });
  });
}

test('new look: search opens from the header of a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await useNewLook(page);
  await loginAsVolunteer(page);
  await openHome(page);
  const field = page.getByPlaceholder('Search notes and animals');
  await expect(field).toBeHidden();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(field).toBeFocused();
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(field).toBeHidden();
});

test('new look: a shift is covered from Home on desktop, and shown in one line on a phone', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await useNewLook(page, { scheduling_enabled: true });
  const request = { date: '2030-01-02', requested_by_user_id: 999999, requested_by_name: 'Priya N', priority: 'normal' };
  const requests = [
    { ...request, id: 1, hour: 15, claimable: false },
    { ...request, id: 2, hour: 16, claimable: true },
  ];
  await json(page, '**/schedule/overview*', { week_start: '2029-12-31', slots: [] });
  await json(page, /\/schedule\/coverage-requests$/, requests);
  await json(page, '**/schedule/coverage-requests/claim-batch', { claimed: [requests[1]], skipped: [] });
  await loginAsGroupAdmin(page);
  await openHome(page);

  const today = page.getByRole('complementary', { name: 'Today' });
  await expect(today.getByText('No shift today')).toBeVisible();
  await expect(today.getByText("You're on 3 – 4 PM, so Cover 1 takes 4 – 5 PM.")).toBeVisible();
  await expect(today.getByRole('link', { name: /shift needs cover/ })).toBeHidden();
  await today.getByRole('button', { name: /^Cover 1/ }).click();
  const claim = page.waitForRequest('**/claim-batch');
  await page.getByRole('dialog', { name: 'Cover this shift?' }).getByRole('button', { name: 'Cover 4 – 5 PM' }).click();
  expect((await claim).postDataJSON()).toEqual({ request_ids: [2] });
  await expect(page.getByText("You're covering Wed, Jan 2, 4 – 5 PM for Priya N")).toBeVisible();

  await page.setViewportSize(PHONE);
  await expect(today.getByText('No shift today')).toBeHidden();
  await expect(today.getByRole('link', { name: /1 shift needs cover/ })).toHaveAttribute('href', /view=schedule&tab=cover$/);
});
