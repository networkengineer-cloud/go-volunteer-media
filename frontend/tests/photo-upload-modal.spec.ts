import { test, expect } from '@playwright/test';

/**
 * The photo upload modal must fit on a phone. It once grew past the screen as
 * soon as it showed a preview, and its Upload button could not be reached.
 *
 * The API is mocked: this is about layout, and needs a page with known content.
 */
test.describe('Photo upload modal', () => {
  // An iPhone's visible area in Safari with the toolbar showing, and a smaller one.
  for (const viewport of [{ width: 393, height: 660 }, { width: 375, height: 500 }]) {
    test(`Upload can be reached at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.addInitScript(() => localStorage.setItem('token', 'test-token'));

      let uploads = 0;
      await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
        const { pathname } = new URL(route.request().url());
        if (route.request().method() === 'POST' && pathname === '/api/groups/1/animals/2/images') {
          uploads++;
          return route.fulfill({ json: { id: 1 } });
        }
        if (pathname === '/api/me') return route.fulfill({ json: { id: 1, username: 'vol', is_admin: false, groups: [] } });
        if (pathname === '/api/groups/1/animals/2') return route.fulfill({ json: { id: 2, group_id: 1, name: 'Rex' } });
        if (pathname === '/api/groups/1/animals/2/media') return route.fulfill({ json: { images: [], videos: [] } });
        return route.fulfill({ json: {} });
      });

      await page.goto('/groups/1/animals/2/photos');
      await expect(page.getByRole('button', { name: '+ Upload Media' })).toBeVisible();
      const photo = await page.screenshot();
      await page.locator('input[type="file"]').setInputFiles({ name: 'rex.png', mimeType: 'image/png', buffer: photo });
      await page.getByRole('button', { name: 'Save & Upload' }).click();

      // toBeInViewport also fails for content cut off by an overflow: hidden parent.
      const upload = page.getByRole('button', { name: 'Upload', exact: true });
      await expect(page.locator('.image-preview')).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Upload Photo' })).toBeInViewport({ ratio: 1 });
      await expect(upload).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 });

      // The rest of the form scrolls between the title and the buttons.
      const caption = page.getByPlaceholder('Add a caption for this photo...');
      await caption.scrollIntoViewIfNeeded();
      await expect(caption).toBeInViewport({ ratio: 1 });

      await upload.click();
      await expect.poll(() => uploads).toBe(1);
    });
  }
});
