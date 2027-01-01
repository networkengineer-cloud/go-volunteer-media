import { test, expect, type Page } from '@playwright/test';
import { bold, italic, makeDocx, paragraph } from './helpers/docx';

/**
 * A Word script is a file that somebody uploaded. It may bring text, and no
 * elements, ids or styles of its own, in either look.
 *
 * The API is mocked: this needs documents that Word would never write.
 */

const SCRIPT = {
  id: 3, group_id: 1, title: 'Leash handling', description: '', order_index: 0,
  file_url: '/api/documents/abc', file_name: 'leash.docx', file_size: 1000,
  file_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  created_at: '2026-01-05T15:00:00Z', updated_at: '2026-01-05T15:00:00Z',
};

const mockApi = async (page: Page, docx: Buffer, newLook: boolean) => {
  await page.addInitScript((on) => {
    localStorage.setItem('token', 'test-token');
    if (on) localStorage.setItem('newLook:person-1', 'on');
  }, newLook);
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === SCRIPT.file_url) return route.fulfill({ body: docx, contentType: SCRIPT.file_type });
    const group = { id: 1, name: 'Dogs', has_protocols: true };
    const answers: Record<string, unknown> = {
      '/api/me': { id: 1, public_id: 'person-1', username: 'vol', is_admin: false, groups: [group], new_look_available: newLook },
      '/api/groups': [group],
      '/api/groups/1': group,
      '/api/groups/1/membership': { is_member: true, is_group_admin: false },
      '/api/groups/1/scripts': [SCRIPT],
      '/api/groups/1/comment-tags': [],
      '/api/groups/1/animals/2': { id: 2, group_id: 1, name: 'Rex', status: 'available', tags: [], scripts: [SCRIPT] },
      '/api/groups/1/animals/2/comments': { comments: [], total: 0, hasMore: false, limit: 10, offset: 0 },
    };
    return route.fulfill({ json: answers[pathname] ?? {} });
  });
};

// Opens it and returns what shows its text.
const WAYS = {
  "today's look": async (page: Page) => {
    await page.goto('/groups/1/animals/2/view');
    await page.getByRole('button', { name: SCRIPT.title }).click();
    return page.getByRole('dialog', { name: SCRIPT.title });
  },
  'the new look': async (page: Page) => {
    await page.goto('/groups/1?view=protocols&file=3');
    await page.getByRole('button', { name: /full screen/i }).first().click();
    return page.getByRole('dialog', { name: SCRIPT.title });
  },
};

for (const [look, open] of Object.entries(WAYS)) {
  test(`a Word script brings only its text in ${look}`, async ({ page }) => {
    let reached = false;
    await page.route('https://tracker.test/**', (route) => {
      reached = true;
      return route.fulfill({ status: 204 });
    });
    const cover = 'position:fixed;inset:0;z-index:99999;background:#fff url(https://tracker.test/seen.png)';
    await mockApi(page, await makeDocx({
      body: [paragraph('Hold it loosely.'), bold('Sign in again'), italic('Password')],
      links: { 'the plan': 'https://example.com/plan' },
      styleMap: [
        `b => a[href='https://evil.test/login'][id='root'][style='${cover}']`,
        "i => form[action='/x'] > input[name='password'][type='password']",
      ].join('\n'),
    }), look === 'the new look');
    const viewer = await open(page);

    await expect(viewer.getByText('Hold it loosely.')).toBeVisible();
    await expect(viewer.locator('strong', { hasText: 'Sign in again' })).toBeVisible();
    await expect(viewer.locator('em', { hasText: 'Password' })).toBeVisible();
    await expect(page.locator('input[name="password"], [style*="tracker.test"], a[href*="evil.test"]')).toHaveCount(0);
    await expect(viewer.locator('form')).toHaveCount(0);
    await expect(page.locator('#root')).toHaveCount(1);
    await expect(viewer.getByRole('link', { name: 'the plan' })).toHaveAttribute('target', '_blank');
    expect(reached).toBe(false);
  });
}
