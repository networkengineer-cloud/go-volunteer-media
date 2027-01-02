import { test, expect } from '@playwright/test';
import { loginAsAdmin, loginAsVolunteer } from './helpers/auth';

/**
 * Authentication E2E Tests
 *
 * Uses the seeded demo accounts in helpers/auth.ts.
 */

test.describe('Authentication', () => {
  test('admin can login and receives a JWT token', async ({ page }) => {
    await loginAsAdmin(page, { waitForUrl: /\/(dashboard|groups)/i });

    const token = await page.evaluate(() => localStorage.getItem('token'));
    expect(token).toBeTruthy();
    expect(token).toContain('eyJ');
    expect(page.url()).not.toContain('/login');
  });

  test('regular user can login', async ({ page }) => {
    await loginAsVolunteer(page, { waitForUrl: /\/(dashboard|groups)/i });

    const token = await page.evaluate(() => localStorage.getItem('token'));
    expect(token).toBeTruthy();
    expect(page.url()).not.toContain('/login');
  });

  test('invalid credentials do not create a token', async ({ page }) => {
    await page.goto('/login');
    await page.evaluate(() => localStorage.clear());

    await page.getByLabel('Username').fill('nonexistent');
    await page.getByRole('textbox', { name: /^password/i }).fill('wrongpassword');
    await page.getByRole('button', { name: /^login$/i }).click();

    await expect(page).toHaveURL(/\/login/i);
    const token = await page.evaluate(() => localStorage.getItem('token'));
    expect(token).toBeNull();

    await expect(page.locator('#main-content .error[role="alert"]')).toBeVisible();
  });

  test('session token persists after reload', async ({ page }) => {
    await loginAsAdmin(page, { waitForUrl: /\/(dashboard|groups)/i });

    const tokenBefore = await page.evaluate(() => localStorage.getItem('token'));
    expect(tokenBefore).toBeTruthy();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Logout' })).toBeVisible();

    const tokenAfter = await page.evaluate(() => localStorage.getItem('token'));
    expect(tokenAfter).toBe(tokenBefore);
    expect(page.url()).not.toContain('/login');
  });

  test('logout clears the token', async ({ page }) => {
    await loginAsVolunteer(page, { waitForUrl: /\/(dashboard|groups)/i });
    await page.getByRole('button', { name: 'Logout' }).click();

    await expect(page).toHaveURL(/\/(login|$)/);
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
    await page.goto('/settings');
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('Authorization routing', () => {
  test('non-admin does not see Users navigation', async ({ page }) => {
    await loginAsVolunteer(page, { waitForUrl: /\/(dashboard|groups)/i });
    await expect(page.getByRole('link', { name: /^users$/i })).toHaveCount(0);
  });

  test('admin sees Users navigation', async ({ page }) => {
    await loginAsAdmin(page, { waitForUrl: /\/(dashboard|groups)/i });
    await expect(page.getByRole('link', { name: /^users$/i })).toBeVisible();
  });
});
