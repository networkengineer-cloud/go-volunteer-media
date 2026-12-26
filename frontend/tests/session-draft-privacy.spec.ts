import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { login, testUsers } from './helpers/auth';

/**
 * Two people on one device. Unfinished session reports are kept in the browser,
 * and one person's must never be offered to the next.
 */

const restore = (page: Page) => page.getByRole('button', { name: 'Restore Draft' });

async function firstAnimal(request: APIRequestContext) {
  const { token } = await (await request.post('/api/login', { data: testUsers.volunteer })).json();
  const headers = { Authorization: `Bearer ${token}` };
  const animals = await (await request.get('/api/groups/1/animals', { headers })).json();
  return `/groups/1/animals/${(animals.data ?? animals)[0].id}/view`;
}

async function openAnimal(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByRole('button', { name: 'Post Session Report' })).toBeVisible();
}

async function logout(page: Page) {
  await page.getByRole('button', { name: /^logout$/i }).click();
  await expect(page).toHaveURL(/\/login/);
}

test('a draft is only offered to the person who wrote it', async ({ page, request }) => {
  await page.clock.install(); // drafts are saved every 30 seconds
  const path = await firstAnimal(request);

  await login(page, testUsers.volunteer);
  // Left behind by an earlier version, which didn't record whose it was.
  await page.evaluate((id) => {
    localStorage.setItem(`session_draft_${id}`, JSON.stringify({ medicalNotes: 'whose?' }));
  }, path.split('/')[4]);
  await openAnimal(page, path);
  await expect(restore(page)).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('session_draft_')))).toEqual([]);

  await page.getByRole('tab', { name: /escalations/i }).click();
  await page.locator('#medical-notes').fill('limping on the left');
  await page.clock.fastForward(30_000);
  await expect(page.getByText('✓ Draft saved')).toBeVisible();
  await logout(page);

  await login(page, testUsers.groupAdmin);
  await openAnimal(page, path);
  await expect(restore(page)).toHaveCount(0);
  await logout(page);

  await login(page, testUsers.volunteer);
  await openAnimal(page, path);
  await restore(page).click();
  await page.getByRole('tab', { name: /escalations/i }).click();
  await expect(page.locator('#medical-notes')).toHaveValue('limping on the left');
});

test('a report left open in another tab is not offered to the next person', async ({ page: annsTab, context, request }) => {
  await annsTab.clock.install();
  const path = await firstAnimal(request);
  await login(annsTab, testUsers.volunteer);
  await openAnimal(annsTab, path);
  await annsTab.locator('#session-goal').fill('leash training');
  await annsTab.clock.fastForward(30_000);
  await expect(annsTab.getByText('✓ Draft saved')).toBeVisible();

  const { token } = await (await request.post('/api/login', { data: testUsers.groupAdmin })).json();
  const bensTab = await context.newPage();
  await bensTab.goto('/');
  const reloaded = annsTab.waitForEvent('domcontentloaded');
  await bensTab.evaluate((t) => localStorage.setItem('token', t), token);
  await reloaded;

  await expect(annsTab.getByRole('button', { name: 'Post Session Report' })).toBeVisible();
  await expect(annsTab.locator('#session-goal')).toHaveValue('');
  await expect(restore(annsTab)).toHaveCount(0);
});
