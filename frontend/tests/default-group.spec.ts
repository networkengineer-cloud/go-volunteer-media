import { login } from './helpers/auth';
import { test, expect } from './helpers/data';

/** Which group somebody sees after signing in. */

test('signing in opens a group, and the one that was switched to last time', async ({ page, data }) => {
  const groups: { id: number; name: string }[] = await data.asAdmin('GET', '/groups');
  const other = groups.find(({ name }) => name === 'activity-sandbox')!.id;
  const volunteer = await data.person([data.modsquad, other]);

  await login(page, volunteer);
  await expect(page).toHaveURL(/\/groups\/\d+$/);
  const first = Number(page.url().split('/').pop());
  const second = first === other ? data.modsquad : other;

  const switcher = page.getByLabel('Switch to a different group');
  await expect(switcher.getByRole('option')).toHaveCount(2); // only the volunteer's own
  const remembered = page.waitForResponse((response) => response.url().endsWith('/api/default-group') && response.request().method() === 'PUT');
  await switcher.selectOption(String(second));
  await expect(page).toHaveURL(new RegExp(`/groups/${second}\\?`));
  expect((await remembered).ok()).toBe(true);

  await page.getByRole('button', { name: /^logout$/i }).click();
  await login(page, volunteer);
  await expect(page).toHaveURL(new RegExp(`/groups/${second}$`));
});

test('somebody in one group has nothing to switch to', async ({ page, data }) => {
  await login(page, await data.person());
  await expect(page).toHaveURL(new RegExp(`/groups/${data.modsquad}$`));
  await expect(page.locator('.activity-card').first()).toBeVisible();
  await expect(page.getByLabel('Switch to a different group')).toBeHidden();
});
