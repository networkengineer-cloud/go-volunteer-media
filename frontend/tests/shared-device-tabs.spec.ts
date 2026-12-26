import { test, expect, type Page } from '@playwright/test';
import { login, testUsers } from './helpers/auth';

/**
 * Two tabs on a shared device. They share one login, so a tab left open by one
 * person must not keep their details once someone else has logged in.
 *
 * All of it holds in both looks. In the second round Ann has turned on the new
 * look and Ben hasn't: the choice is hers, not the device's.
 */
for (const newLook of [false, true]) {
  test.describe(newLook ? 'Ann has the new look' : "today's look", () => {
    // The flag, on the real response as in new-look-toggle.spec.ts. Tests that
    // answer /api/me themselves do so on a page, which comes before this.
    test.beforeEach(({ context }) =>
      context.route('**/api/me', async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, json: { ...(await response.json()), new_look_available: newLook } });
      })
    );
    test.afterEach(({ context }) => context.unrouteAll({ behavior: 'ignoreErrors' }));

    async function loginAsAnn(page: Page) {
      await login(page, testUsers.volunteer);
      if (!newLook) return;
      await page.goto('/settings');
      await page.locator('label.toggle', { has: page.getByRole('checkbox', { name: 'Try the new look' }) }).click();
      await expect(page.locator('.nl-bar')).toBeVisible();
    }

    async function logOut(page: Page) {
      if (newLook) await page.getByRole('button', { name: 'My settings' }).click();
      await page.getByRole('button', { name: newLook ? 'Log out' : /^logout$/i }).click();
    }

    test('a tab left open follows the logout and the next login', async ({ page: annsTab, context }) => {
      await loginAsAnn(annsTab);
      await annsTab.goto('/settings');
      const email = annsTab.locator('#email');
      await expect(email).toHaveValue(/@/);
      const annsEmail = await email.inputValue();
      await email.fill('half-typed');

      const bensTab = await context.newPage();
      await bensTab.goto('/dashboard');
      await logOut(bensTab);
      await expect(annsTab).toHaveURL(/\/login/);
      await expect(email).toHaveCount(0);

      await login(bensTab, testUsers.groupAdmin);
      // Today's navigation, whichever look Ann had.
      await expect(annsTab.getByRole('button', { name: /^logout$/i })).toBeVisible();
      await annsTab.goto('/settings');
      await expect(email).toHaveValue(/@/);
      expect(await email.inputValue()).not.toBe(annsEmail);
    });

    test('a tab that missed the logout reloads as the new person', async ({ page: annsTab, context, request }) => {
      await loginAsAnn(annsTab);
      await annsTab.goto('/settings');
      const email = annsTab.locator('#email');
      await expect(email).toHaveValue(/@/);
      const annsEmail = await email.inputValue();

      const response = await request.post('/api/login', { data: testUsers.groupAdmin });
      const { token } = await response.json();
      const bensTab = await context.newPage();
      await bensTab.goto('/');
      await bensTab.evaluate((t) => localStorage.setItem('token', t), token);

      await expect(email).not.toHaveValue(annsEmail);
      await expect(email).toHaveValue(/@/);
      await expect(annsTab).toHaveURL(/\/settings/);
    });

    test("the previous person's page is gone while the tab reloads", async ({ page: annsTab, context, request }) => {
      await loginAsAnn(annsTab);
      await annsTab.goto('/settings');
      const email = annsTab.locator('#email');
      await expect(email).toHaveValue(/@/);

      const response = await request.post('/api/login', { data: testUsers.groupAdmin });
      const { token } = await response.json();
      const bensTab = await context.newPage();
      await bensTab.goto('/');

      // Hold the reload, as a slow connection would.
      let finishReload = () => {};
      const held = new Promise<void>((resolve) => { finishReload = resolve; });
      await annsTab.route('**/settings', async (route) => {
        if (route.request().isNavigationRequest()) await held;
        await route.continue();
      });
      // Playwright can't look inside a page that is navigating, so Ann's tab tells Ben's what it shows.
      await bensTab.evaluate(() => {
        new BroadcastChannel('shown').onmessage = (e) => { document.title = e.data; };
      });
      await annsTab.evaluate(() => {
        const channel = new BroadcastChannel('shown');
        setInterval(() => channel.postMessage(
          document.querySelector('#email') ? 'form' : document.querySelector('.loading-spinner') ? 'loading' : 'other'
        ), 50);
      });
      await expect(bensTab).toHaveTitle('form');

      const reloading = annsTab.waitForRequest((r) => r.isNavigationRequest());
      await bensTab.evaluate((t) => localStorage.setItem('token', t), token);
      await reloading;
      await expect(bensTab).toHaveTitle('loading');

      finishReload();
      await expect(email).toHaveValue(/@/);
      expect(await annsTab.evaluate(() => localStorage.getItem('token'))).toBe(token);
    });

    test('a reload that cancels /me leaves the new person signed in', async ({ page: annsTab, context, request }) => {
      await loginAsAnn(annsTab);
      const response = await request.post('/api/login', { data: testUsers.groupAdmin });
      const { token } = await response.json();
      const bensTab = await context.newPage();
      await bensTab.goto('/');

      // Ann's tab is still waiting to hear who it is signed in as.
      let release = () => {};
      const held = new Promise<void>((resolve) => { release = resolve; });
      await annsTab.route('**/api/me', async (route) => {
        await held;
        await route.fallback().catch(() => {}); // cancelled by the reload
      });
      const pending = annsTab.waitForRequest('**/api/me');
      await annsTab.goto('/settings');
      await pending;

      const reloaded = annsTab.waitForEvent('domcontentloaded');
      await bensTab.evaluate((t) => localStorage.setItem('token', t), token);
      await reloaded;
      release();
      await expect(annsTab.locator('#email')).toHaveValue(/@/);
      await expect(annsTab).toHaveURL(/\/settings/);
      expect(await annsTab.evaluate(() => localStorage.getItem('token'))).toBe(token);
    });

    test('a mistyped current password signs nobody out', async ({ page, context }) => {
      await loginAsAnn(page);
      await page.goto('/settings');
      const otherTab = await context.newPage();
      await otherTab.goto('/settings');
      await otherTab.locator('#email').fill('half-typed');

      await page.locator('#current-password').fill('not-my-password');
      await page.locator('#new-password').fill('newpassword456');
      await page.locator('#confirm-password').fill('newpassword456');
      await page.getByRole('button', { name: /^change password$/i }).click();

      await expect(page.getByText('Current password is incorrect')).toBeVisible();
      await expect(page).toHaveURL(/\/settings/);
      await expect(page.locator('#new-password')).toHaveValue('newpassword456');
      await expect(otherTab).toHaveURL(/\/settings/);
      await expect(otherTab.locator('#email')).toHaveValue('half-typed');
    });

    test("a tab that can't load the account signs nobody out", async ({ page, context }) => {
      await loginAsAnn(page);
      await page.goto('/settings');
      await expect(page.locator('#email')).toHaveValue(/@/);
      await page.locator('#email').fill('half-typed');

      const otherTab = await context.newPage();
      await otherTab.route('**/api/me', (route) => route.fulfill({ status: 503, json: { error: 'unavailable' } }));
      await otherTab.goto('/settings');
      const retry = otherTab.getByRole('button', { name: 'Try Again' });
      await expect(retry).toBeVisible();

      await expect(page).toHaveURL(/\/settings/);
      await expect(page.locator('#email')).toHaveValue('half-typed');

      await otherTab.unroute('**/api/me');
      await retry.click();
      await expect(otherTab.locator('#email')).toHaveValue(/@/);
      await expect(otherTab).toHaveURL(/\/settings/);
    });

    test('when the session expires, every tab says so and comes back to its page', async ({ page, context }) => {
      await loginAsAnn(page);
      const otherTab = await context.newPage();
      await otherTab.goto('/settings');
      await expect(otherTab.locator('#email')).toHaveValue(/@/);

      await page.route('**/api/me', (route) => route.fulfill({ status: 401, json: { error: 'expired' } }));
      await page.goto('/dashboard');
      for (const tab of [page, otherTab]) {
        await expect(tab).toHaveURL(/\/login\?expired=true/);
        await expect(tab.locator('.session-expired-notice')).toBeVisible();
      }

      await page.unroute('**/api/me');
      await page.locator('#username').fill(testUsers.volunteer.username);
      await page.locator('#password').fill(testUsers.volunteer.password);
      await page.getByRole('button', { name: /^login$/i }).click();
      await expect(otherTab).toHaveURL(/\/settings/);
      await expect(otherTab.locator('#email')).toHaveValue(/@/);
    });

    test('after a logout, the other tab does not come back to its page', async ({ page, context }) => {
      await loginAsAnn(page);
      const otherTab = await context.newPage();
      await otherTab.goto('/settings');
      await expect(otherTab.locator('#email')).toHaveValue(/@/);

      await logOut(page);
      await expect(otherTab).toHaveURL(/\/login$/);
      await expect(otherTab.locator('.session-expired-notice')).toHaveCount(0);
      expect(await otherTab.evaluate(() => sessionStorage.getItem('redirectAfterLogin'))).toBeNull();
    });
  });
}
