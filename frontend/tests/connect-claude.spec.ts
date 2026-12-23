import { test, expect, type Page } from '@playwright/test';
import { testUsers } from './helpers/auth';

/**
 * Connecting Claude (the MCP pilot): the approval page behind the app's login.
 *
 * The feature is off without a LaunchDarkly key, so the approval API is mocked
 * here; internal/mcpserver's tests cover the server side with a real MCP
 * client. Logging in is real.
 */

const callback = 'https://claude.ai/api/mcp/auth_callback';
const query = new URLSearchParams({
  response_type: 'code',
  client_id: 'myhaws-claude',
  redirect_uri: callback,
  code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  code_challenge_method: 'S256',
  state: 'a b&c',
}).toString();

async function openAndLogIn(page: Page) {
  await page.goto(`/oauth/authorize?${query}`);
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('textbox', { name: /^username/i }).fill(testUsers.admin.username);
  await page.getByRole('textbox', { name: /^password/i }).fill(testUsers.admin.password);
  await page.getByRole('button', { name: /^login$/i }).click();
}

test.describe('Connect Claude', () => {
  for (const { button, approve, result } of [
    { button: 'Allow', approve: true, result: 'code=test-code' },
    { button: 'Cancel', approve: false, result: 'error=access_denied' },
  ]) {
    test(`${button} after logging in goes back to Claude`, async ({ page }) => {
      let decision: Record<string, unknown> | undefined;
      await page.route('**/api/oauth/authorize**', async (route) => {
        if (route.request().method() === 'POST') {
          decision = route.request().postDataJSON();
          await route.fulfill({ json: { redirect_url: `${callback}?${result}` } });
        } else {
          await route.fulfill({ json: { username: 'admin', redirect_host: 'claude.ai', is_local: false } });
        }
      });
      await page.route('https://claude.ai/**', (route) => route.fulfill({ body: 'Back in Claude' }));

      await openAndLogIn(page);

      // Logging in returns to the same request, not to the dashboard.
      await expect(page.getByRole('heading', { name: 'Connect Claude' })).toBeVisible({ timeout: 15000 });
      expect(new URL(page.url()).search).toBe(`?${query}`);
      await expect(page.getByText('claude.ai', { exact: true })).toBeVisible();

      await page.getByRole('button', { name: button }).click();
      await page.waitForURL(`${callback}?${result}`);
      expect(decision).toMatchObject({ approve, client_id: 'myhaws-claude', redirect_uri: callback, state: 'a b&c' });
    });
  }

  test('shows nothing to approve when the feature is not available', async ({ page }) => {
    await page.route('**/api/oauth/authorize**', (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }));
    await openAndLogIn(page);
    await expect(page.getByRole('alert').filter({ hasText: 'not available for your account' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0);
  });
});
