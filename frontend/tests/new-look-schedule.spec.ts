import { test, expect, type Page } from '@playwright/test';
import { loginAsVolunteer } from './helpers/auth';
import { busiestGroup } from './helpers/groups';

/**
 * The new look's schedule: the day on a phone, the week on desktop, and my own
 * shifts. The rest of the rules are in SchedulePage.test.tsx.
 *
 * Shifts are stubbed, as they depend on the day.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };

const DATE = '2030-01-02'; // a Wednesday
const priya = { id: 999999, username: 'priya', first_name: 'Priya', last_name: 'Nair' };

const json = (page: Page, url: string | RegExp, body: unknown) => page.route(url, (route) => route.fulfill({ json: body }));

async function openSchedule(page: Page) {
  let me = 0;
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    const user = await response.json();
    me = user.id;
    await route.fulfill({ response, json: { ...user, new_look_available: true } });
  });
  // The page has the group, and the header the list of them.
  await page.route(/\/api\/groups(\/\d+)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const on = (group: object) => ({ ...group, scheduling_enabled: true });
    await route.fulfill({ response, json: Array.isArray(body) ? body.map(on) : on(body) });
  });
  await page.route('**/schedule/overview*', (route) => {
    const mine = { user_id: me, username: 'me', status: 'normal' };
    const theirs = (hour: number, claimable: boolean) =>
      ({ ...priya, user_id: priya.id, status: 'needs_coverage', coverage_request_id: hour, claimable, conflict: !claimable });
    const slot = (hour: number, ...members: object[]) => ({ date: DATE, day_of_week: 3, hour, members });
    return route.fulfill({
      json: { week_start: '2029-12-30', slots: [slot(14, mine), slot(15, mine, theirs(15, false)), slot(16, theirs(16, true)), slot(17, theirs(17, true))] },
    });
  });
  await json(page, /\/schedule\/coverage-requests$/, []);
  await json(page, '**/schedule/me', { slots: [{ day_of_week: 3, hour: 14, cadence: 'weekly' }] });
  await json(page, '**/schedule/me/pending', { changes: [] });
  await json(page, '**/schedule/me/upcoming*', {
    through: '2030-01-30',
    shifts: [
      { date: DATE, hour: 14, status: 'normal' },
      ...[9, 10, 11].map((hour) => ({ date: '2030-01-03', hour, status: 'covering', covering_for: priya, coverage_request_id: hour })),
    ],
  });
  await json(page, '**/schedule/coverage-requests/claim-batch', { claimed: [16, 17].map((hour) => ({ id: hour, date: DATE, hour })), skipped: [] });

  await loginAsVolunteer(page);
  await page.goto('/settings');
  const toggle = page.getByRole('checkbox', { name: 'Try the new look' });
  await page.locator('label.toggle', { has: toggle }).click();
  await expect(toggle).toBeChecked();
  const group = await busiestGroup(page);
  await page.goto(`/groups/${group}?view=schedule&date=${DATE}`);
  await expect(page.getByRole('link', { name: "Who's on" })).toHaveAttribute('aria-current', 'page');
  return group;
}

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.describe('new look: schedule on a phone', () => {
  test.use({ viewport: PHONE });

  test('covers the free hours of a shift from the day', async ({ page }) => {
    await openSchedule(page);
    await expect(page.getByRole('table')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Wednesday, Jan 2' })).toHaveAttribute('aria-pressed', 'true');
    // As wide as the hours it stands for: 3.5 of 10.5.
    const bar = page.getByRole('button', { name: /^Priya N\./ }).locator('.nl-day__bar');
    const share = await bar.evaluate((el) => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width);
    expect(share).toBeCloseTo(1 / 3, 2);

    await page.getByRole('button', { name: /^Priya N\./ }).click();
    await page.getByRole('button', { name: /^Cover 2/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Cover this shift?' });
    await expect(sheet.getByRole('checkbox', { name: /^3 – 4 PM/ })).toBeDisabled();
    const claim = page.waitForRequest('**/claim-batch');
    await sheet.getByRole('button', { name: 'Cover 4 – 6:30 PM' }).click();
    expect((await claim).postDataJSON()).toEqual({ request_ids: [16, 17] });
    await expect(page.getByText("You're covering Wed, Jan 2, 4 – 6:30 PM for Priya N.")).toBeVisible();
    await expect(sheet).toBeHidden();
  });

  test('days replace each other, tabs are pages of their own', async ({ page }) => {
    const group = await openSchedule(page);
    await page.getByRole('button', { name: 'Next week' }).click();
    await expect(page).toHaveURL(`/groups/${group}?view=schedule&date=2030-01-09`);
    await page.getByRole('link', { name: 'My shifts' }).click();
    await expect(page).toHaveURL(`/groups/${group}?view=schedule&tab=mine`);
    await page.goBack();
    await expect(page).toHaveURL(`/groups/${group}?view=schedule&date=2030-01-09`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  test('gives back some hours of a covered shift', async ({ page }) => {
    await openSchedule(page);
    await page.getByRole('link', { name: 'My shifts' }).click();
    await page.getByRole('button', { name: /^Give back:/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Give back hours?' });
    await expect(sheet.getByRole('button', { name: 'Tick at least one hour' })).toBeDisabled();
    await sheet.getByRole('checkbox', { name: '10 – 11 AM' }).click();
    await json(page, '**/coverage-requests/10/reopen', {});
    const reopened = page.waitForRequest('**/coverage-requests/10/reopen');
    await sheet.getByRole('button', { name: 'Give back 10 – 11 AM' }).click();
    await reopened;
    await expect(page.getByText('Thu, Jan 3, 10 – 11 AM needs cover again')).toBeVisible();
  });

  test('covers hours from Needs cover', async ({ page }) => {
    const group = await openSchedule(page);
    const open = [15, 16, 17].map((hour) => ({
      id: hour, group_id: group, requested_by_user_id: priya.id, requested_by_name: 'Priya N.', date: DATE, hour,
      priority: hour === 17 ? 'optional' : 'normal', claimable: hour !== 15,
    }));
    await json(page, /\/schedule\/coverage-requests$/, open);
    await page.getByRole('link', { name: 'Needs cover' }).click();
    await page.reload();
    await expect(page).toHaveURL(`/groups/${group}?view=schedule&tab=cover`);
    await expect(page.getByRole('link', { name: 'Needs cover 1' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByText("You're on 3 – 4 PM already, so you can cover 2")).toBeVisible();

    await page.getByRole('button', { name: /^Cover 2:/ }).click();
    await json(page, /\/schedule\/coverage-requests$/, open.slice(0, 1));
    await page.getByRole('button', { name: 'Cover 4 – 6:30 PM' }).click();
    await expect(page.getByText("You're covering Wed, Jan 2, 4 – 6:30 PM for Priya N. 3 – 4 PM is still open.")).toBeVisible();
    await expect(page.getByRole('heading', { name: "Shifts you're covering" })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Cover/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });

  test('changes regular hours a day at a time', async ({ page }) => {
    const group = await openSchedule(page);
    await page.getByRole('link', { name: 'My shifts' }).click();
    await page.getByRole('link', { name: 'Change regular hours' }).click();
    await expect(page).toHaveURL(`/groups/${group}?view=schedule&tab=hours`);
    const header = page.getByRole('banner');
    await expect(header).toContainText('Regular hours');

    await page.getByRole('button', { name: /^Monday/ }).click();
    const ten = page.getByRole('button', { name: '10 to 11 AM' });
    const before = await ten.boundingBox();
    await ten.click();
    // A second tap in the same place has to be on the same hour.
    expect(await ten.boundingBox()).toEqual(before);
    await page.getByRole('button', { name: '12 to 1 PM' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Monday 10 AM to 1 PM added.' })).toHaveCount(1);
    expect(await ten.boundingBox()).toEqual(before);
    await page.getByText('Week B', { exact: true }).last().click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

    const saved = page.waitForRequest((request) => request.method() === 'PUT' && request.url().endsWith('/schedule/me'));
    await page.getByRole('button', { name: 'Save regular hours' }).click();
    expect((await saved).postDataJSON().slots).toEqual([
      ...[10, 11, 12].map((hour) => ({ day_of_week: 1, hour, cadence: 'biweekly_b' })),
      { day_of_week: 3, hour: 14, cadence: 'weekly' },
    ]);
    await expect(page.getByText('Your regular hours are saved')).toBeVisible();

    await header.getByRole('button', { name: 'Back' }).click();
    await expect(page).toHaveURL(`/groups/${group}?view=schedule&tab=mine`);
  });

  test('goes from regular hours opened directly up to My shifts', async ({ page }) => {
    const group = await openSchedule(page);
    await page.goto(`/groups/${group}?view=schedule&tab=hours`);
    await page.getByRole('banner').getByRole('button', { name: 'Back' }).click();
    await expect(page).toHaveURL(`/groups/${group}?view=schedule&tab=mine`);
  });
});

test.describe('new look: schedule on desktop', () => {
  test.use({ viewport: DESKTOP });

  test('shows the week, and an hour opens the whole shifts in it', async ({ page }) => {
    await openSchedule(page);
    await expect(page.getByRole('heading', { name: "Who's on · Dec 30 – Jan 5" })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Wednesday, Jan 2' })).toBeHidden();
    await page.getByRole('table').getByRole('button', { name: 'Wed, Jan 2, 3 – 4 PM: You, Needs cover' }).click();
    const sheet = page.getByRole('dialog', { name: 'Wednesday, Jan 2' });
    await expect(sheet.getByRole('button', { name: 'Ask for cover: You, 2 – 4 PM' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Cover 2: Priya N., 3 – 6:30 PM' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });

  test('changes regular hours for the whole week with the keyboard', async ({ page }) => {
    const group = await openSchedule(page);
    await page.goto(`/groups/${group}?view=schedule&tab=hours`);
    await page.getByRole('button', { name: 'Thursday 4 to 5 PM' }).click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Thursday 5 to 6:30 PM, every week' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('combobox', { name: 'Thursday repeats' }).selectOption('Week A');
    await expect(page.getByRole('button', { name: 'Thursday 4 to 5 PM, week a' })).toBeVisible();
    await page.getByRole('button', { name: 'Friday 9 to 10 AM' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Friday 9 to 10 AM', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByText('Friday from 9 AM.')).toHaveCount(0);
  });
});
