import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { loginAsVolunteer } from './helpers/auth';
import { busiestGroup } from './helpers/groups';
import { turnOnNewLook } from './helpers/new-look';

/**
 * An animal's page in the new look, and logging sessions from it. The rest of
 * the rules are in AnimalPage.test.tsx.
 *
 * Notes are saved to the real API; a test removes what it saved.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };

interface Listed { id: number; name: string; status: string }

const token = (page: Page) => page.evaluate(() => localStorage.getItem('token'));

async function openGroup(page: Page) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await loginAsVolunteer(page);
  await turnOnNewLook(page);
  const group = await busiestGroup(page);
  const response = await page.request.get(`/api/groups/${group}/animals?status=all`, { headers: { Authorization: `Bearer ${await token(page)}` } });
  const animals = ((await response.json()) as Listed[]).filter((a) => a.status === 'available');
  return { group, animals };
}

// Two animals per test, as tests run at the same time.
const pick = (animals: Listed[], device: string) => (device === 'phone' ? animals.slice(0, 2) : animals.slice(2, 4));

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

for (const [device, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
  test.describe(`new look: an animal on a ${device}`, () => {
    test.use({ viewport });

    test('two sessions are logged one after the other', async ({ page }) => {
      const { group, animals } = await openGroup(page);
      const [first, second] = pick(animals, device);
      const created: string[] = [];
      page.on('response', async (r) => {
        if (r.request().method() === 'POST' && /\/comments$/.test(r.url()) && r.ok()) created.push(`${r.url()}/${(await r.json()).id}`);
      });
      const goal = `Lobby walk ${device} ${Date.now()}`;
      const notes = page.getByRole('region', { name: 'Notes' }).getByRole('article');
      const sheet = page.getByRole('dialog', { name: 'Log a session' });

      try {
        await page.goto(`/groups/${group}/animals/${first.id}/view`);
        await page.getByRole('button', { name: 'Log a session' }).click();
        await sheet.getByRole('button', { name: 'Start Set time' }).click();
        await sheet.getByLabel('Start').fill('09:10');
        await sheet.getByRole('button', { name: 'End Set time' }).click();
        await sheet.getByLabel('End').fill('09:55');
        await expect(sheet.getByText('45 min', { exact: true })).toBeVisible();
        await sheet.getByLabel('Goal').fill(goal);
        await sheet.getByText('Great', { exact: true }).click();
        await sheet.getByRole('button', { name: 'Save session' }).click();

        await expect(page.getByText(`Session saved for ${first.name}. It's at the top of the notes.`)).toBeVisible();
        await expect(notes.first()).toContainText(goal);
        await expect(notes.first()).toContainText('9:10 – 9:55 AM (45 min) · just now');
        await expect(page).toHaveURL(new RegExp(`/animals/${first.id}/view$`));

        await page.getByRole('searchbox', { name: 'Search notes' }).fill(goal.toUpperCase());
        await expect(notes).toHaveCount(1);
        await expect(notes.first()).toContainText(goal);
        await page.getByRole('searchbox', { name: 'Search notes' }).fill('');
        await expect(page).toHaveURL(new RegExp(`/animals/${first.id}/view$`));

        await page.getByRole('list', { name: 'Animals' }).getByRole('button', { name: second.name, exact: true }).click();
        await expect(sheet.getByText(`Picked after ${first.name}`)).toBeVisible();
        await expect(sheet.getByLabel('Start')).toHaveValue('09:55');
        await sheet.getByLabel('How did it go?').fill(`${goal} again`);
        await sheet.getByRole('button', { name: 'Save session' }).click();

        await expect(page).toHaveURL(new RegExp(`/animals/${second.id}/view$`));
        await expect(notes.first()).toContainText(`${goal} again`);
        await expect(page.getByText('Logged by you')).toHaveCount(2);

        // It is over after a reload.
        await page.reload();
        await expect(notes.first()).toContainText(`${goal} again`);
        await expect(page.getByText('Logged by you')).toHaveCount(0);
        await page.goBack();
        await expect(notes.first()).toContainText(goal);
        await expect(page).toHaveURL(new RegExp(`/animals/${first.id}/view$`));
      } finally {
        const headers = { Authorization: `Bearer ${await token(page)}` };
        for (const url of created) expect((await page.request.delete(url, { headers })).ok()).toBe(true);
      }
    });
  });
}

test('new look: tabs on a phone, everything at once on desktop', async ({ page }) => {
  await page.setViewportSize(PHONE);
  const { group, animals } = await openGroup(page);
  const address = `/groups/${group}/animals/${animals[0].id}/view`;
  await page.goto(address);
  const tabs = page.getByRole('navigation', { name: animals[0].name });
  const about = page.getByRole('region', { name: 'About' });
  const notes = page.getByRole('region', { name: 'Notes' });

  await expect(notes).toBeVisible();
  await expect(about).toBeHidden();
  await tabs.getByRole('link', { name: 'About' }).click();
  await expect(page).toHaveURL(`${address}?tab=about`);
  await expect(about).toBeVisible();
  await expect(notes).toBeHidden();
  await page.reload();
  await expect(about).toBeVisible();

  // Opened directly, so there is nothing of the app to go back to.
  const direct = await page.context().newPage();
  await direct.setViewportSize(PHONE);
  await direct.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await direct.goto(address);
  await direct.getByRole('navigation', { name: animals[0].name }).getByRole('link', { name: 'About' }).click();
  await direct.getByRole('banner').getByRole('button', { name: 'Back' }).click();
  await expect(direct).toHaveURL(new RegExp(`/groups/${group}\\?view=animals$`));
  await direct.close();

  await page.setViewportSize(DESKTOP);
  await expect(tabs).toBeHidden();
  await expect(about).toBeVisible();
  await expect(notes).toBeVisible();
});

test('new look: the profile stays while the notes scroll on desktop', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const { group, animals } = await openGroup(page);
  const { id, name } = animals[0];
  await page.route(`**/api/groups/${group}/animals/${id}`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), protocol_document_url: '/api/documents/none', protocol_document_name: 'Plan.pdf' },
    });
  });
  // Its page is made taller than the window, so that there is something to scroll.
  const pdf = readFileSync(new URL('./fixtures/protocol.pdf', import.meta.url), 'latin1').replace('[0 0 200 200]', '[0 0 200 900]');
  await page.route('**/api/documents/none', (route) => route.fulfill({ contentType: 'application/pdf', body: Buffer.from(pdf, 'latin1') }));
  await page.route(`**/api/groups/${group}/animals/${id}/comments?*`, (route) => {
    const comments = Array.from({ length: 20 }, (_, i) => ({
      id: 900000 + i, animal_id: id, user_id: 0, content: `Note ${i}\nA walk\nand a rest`, created_at: '2026-01-05T15:00:00Z', tags: [],
    }));
    return route.fulfill({ json: { comments, total: comments.length, limit: 20, offset: 0, hasMore: false } });
  });
  await page.goto(`/groups/${group}/animals/${id}/view`);
  const heading = page.getByRole('heading', { level: 1, name });
  await expect(page.getByRole('article')).toHaveCount(20);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.getByRole('article').first()).not.toBeInViewport();
  await expect(heading).toBeInViewport({ ratio: 1 });

  // The document opens over the whole page, the bar at the top included.
  const file = page.getByRole('button', { name: 'Plan.pdf' });
  await file.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await page.evaluate(() => Boolean(document.elementFromPoint(5, 5)?.closest('[role="banner"], header')))).toBe(false);
  // The keyboard gets to the pages and scrolls them.
  const pages = page.getByRole('region', { name: 'Pages' });
  await expect(pages.locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Zoom in' }).focus();
  await page.keyboard.press('Tab');
  await expect(pages).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => pages.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(file).toBeFocused();

  // In a low window the profile scrolls by itself, down to its last line.
  await page.setViewportSize({ width: DESKTOP.width, height: 420 });
  const before = await page.evaluate(() => window.scrollY);
  const last = page.getByRole('link', { name: 'Photos and videos' });
  await expect(last).not.toBeInViewport();
  await heading.hover();
  await page.mouse.wheel(0, 2000);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(before);

  // Nothing of it is cut off on paper.
  await page.emulateMedia({ media: 'print' });
  expect(await heading.evaluate((h1) => {
    const side = h1.closest('.nl-animal__side')!;
    return side.scrollHeight <= side.clientHeight;
  })).toBe(true);
});
