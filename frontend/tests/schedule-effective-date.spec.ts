import { test, expect, type Page } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';

/**
 * Schedule effective date E2E
 *
 * A schedule save with a future "Effective from" date is stored as an
 * upcoming change (the grid keeps the current schedule), listed under
 * "Upcoming changes", and can be cancelled.
 *
 * Seed data doesn't enable scheduling, so the test turns it on for the
 * admin's first group through the API and restores the flag afterwards.
 */

type GroupSummary = { id: number; scheduling_enabled?: boolean };

async function authHeaders(page: Page) {
  const token = await page.evaluate(() => localStorage.getItem('token'));
  return { Authorization: `Bearer ${token}` };
}

function localIsoDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

test.describe('Schedule effective date', () => {
  let groupId: number;
  let wasEnabled = false;

  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    const headers = await authHeaders(page);
    const res = await page.request.get('/api/groups', { headers });
    expect(res.ok()).toBeTruthy();
    const groups = (await res.json()) as GroupSummary[];
    expect(groups.length).toBeGreaterThan(0);
    groupId = groups[0].id;
    wasEnabled = !!groups[0].scheduling_enabled;
    const patch = await page.request.patch(`/api/groups/${groupId}/scheduling`, { headers, data: { enabled: true } });
    expect(patch.ok()).toBeTruthy();
    // Start from an empty schedule with no upcoming changes.
    await page.request.put(`/api/groups/${groupId}/schedule/me`, { headers, data: { slots: [] } });
    const pending = await page.request.get(`/api/groups/${groupId}/schedule/me/pending`, { headers });
    for (const change of ((await pending.json()).changes ?? []) as { id: number }[]) {
      await page.request.delete(`/api/groups/${groupId}/schedule/me/pending/${change.id}`, { headers });
    }
  });

  test.afterEach(async ({ page }) => {
    const headers = await authHeaders(page);
    await page.request.patch(`/api/groups/${groupId}/scheduling`, { headers, data: { enabled: wasEnabled } });
  });

  test('plans a future change, lists it, and cancels it', async ({ page }) => {
    await page.goto(`/groups/${groupId}`);
    await page.getByRole('tab', { name: /schedule/i }).click();

    // Picking the date first loads the schedule in force then; the edit is
    // made on top of it.
    await page.getByLabel(/effective from/i).fill(localIsoDaysFromNow(7));
    const save = page.getByRole('button', { name: /save schedule/i });
    await expect(save).toBeEnabled();
    const cell = page.getByRole('cell', { name: 'Wed 10:00 AM' });
    await cell.click();
    await expect(cell).toHaveAttribute('aria-pressed', 'true');
    // On narrow viewports the grid scrolls the page sideways to reach Wed,
    // and its sticky row header then sits over Save; press it from the
    // keyboard (focusing scrolls it into view).
    await save.press('Enter');

    // The current schedule is unchanged until the date arrives.
    await expect(cell).toHaveAttribute('aria-pressed', 'false');
    const upcoming = page.getByRole('region', { name: /upcoming changes/i });
    await expect(upcoming).toBeVisible();
    await expect(upcoming).toContainText(/adds wed 10:00 am/i);

    await upcoming.getByRole('button', { name: /cancel change/i }).press('Enter');
    await expect(upcoming).toBeHidden();
  });
});
