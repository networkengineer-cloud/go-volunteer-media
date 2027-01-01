import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

/** The site's name in today's look. The new look's settings are in new-look-site. */

test('an admin renames the site, in the menu at once and on the sign-in page', async ({ page, data }) => {
  // The real name is everyone's, other tests' too: this keeps the change to these pages.
  const settings: Record<string, string> = await data.asAdmin('GET', '/settings');
  const context = page.context();
  await context.route('**/api/settings', (route) => route.fulfill({ json: settings }));
  await context.route('**/api/admin/settings/*', (route) => {
    settings[new URL(route.request().url()).pathname.split('/').pop()!] = route.request().postDataJSON().value;
    return route.fulfill({ json: {} });
  });

  await openAs(page, testUsers.admin, '/admin/site-settings');
  const name = page.getByLabel(/^Site Name/);
  await expect(name).toHaveValue(settings.site_name);
  await name.fill('Happy Tails');
  await page.getByRole('button', { name: 'Save Branding Settings' }).click();
  await expect(page.getByText('Site settings updated successfully!')).toBeVisible();
  await expect(page.locator('.nav-brand-text')).toContainText('Happy Tails');

  await page.getByRole('button', { name: /^logout$/i }).click();
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Happy Tails' })).toBeVisible();
});
