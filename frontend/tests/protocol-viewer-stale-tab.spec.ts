import { test, expect } from '@playwright/test';

/**
 * A tab left open during a deploy can't fetch the protocol viewer any more. The
 * error must be on screen, wherever on the page the volunteer is, and closable.
 *
 * The API is mocked: this needs a long page and a viewer that fails to load.
 */
test('a protocol viewer that cannot be fetched offers a reload on screen', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('token', 'test-token'));
  const comments = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1, animal_id: 2, user_id: 1, content: `Session report ${i + 1}`, created_at: '2026-01-05T12:00:00Z', tags: [],
    user: { id: 1, username: 'vol' },
  }));
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url());
    const answers: Record<string, unknown> = {
      '/api/me': { id: 1, username: 'vol', is_admin: false, groups: [] },
      '/api/groups/1': { id: 1, name: 'Dogs', has_protocols: true },
      '/api/groups/1/membership': { is_member: true, is_group_admin: false },
      '/api/groups/1/comment-tags': [],
      '/api/groups/1/animals/2': {
        id: 2, group_id: 1, name: 'Rex', status: 'available', tags: [], scripts: [],
        protocol_document_url: '/api/documents/abc', protocol_document_name: 'rex.pdf',
      },
      '/api/groups/1/animals/2/comments': { comments, total: 10, hasMore: false, limit: 10, offset: 0 },
    };
    return route.fulfill({ json: answers[pathname] ?? {} });
  });
  await page.route('**/src/components/ProtocolViewer.tsx*', (route) => route.fulfill({ status: 404 }));

  await page.goto('/groups/1/animals/2/view');
  await expect(page.getByText('Session report 10')).toBeAttached();
  const view = page.getByRole('button', { name: /view.*protocol/i });
  await view.click();

  const reload = page.getByRole('button', { name: 'Reload page' });
  await expect(reload).toBeInViewport({ ratio: 1 });

  // Closing it leaves the page usable, and View answers again.
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(reload).toBeHidden();
  await view.click();
  await expect(reload).toBeInViewport({ ratio: 1 });

  await Promise.all([page.waitForEvent('load'), reload.click()]);
  await expect(view).toBeVisible();
});
