import { test, expect } from '@playwright/test';
import { login, testUsers } from './helpers/auth';

/**
 * Two tabs on a shared device. They share one login, so a tab left open by one
 * person must not keep their details once someone else has logged in.
 */
test('a tab left open follows the logout and the next login', async ({ page: annsTab, context }) => {
  await login(annsTab, testUsers.volunteer);
  await annsTab.goto('/settings');
  const email = annsTab.locator('#email');
  await expect(email).toHaveValue(/@/);
  const annsEmail = await email.inputValue();

  const bensTab = await context.newPage();
  await bensTab.goto('/dashboard');
  await bensTab.getByRole('button', { name: /^logout$/i }).click();
  await expect(annsTab).toHaveURL(/\/login/);
  await expect(email).toHaveCount(0);

  await login(bensTab, testUsers.groupAdmin);
  await expect(annsTab.getByRole('button', { name: /^logout$/i })).toBeVisible();
  await annsTab.goto('/settings');
  await expect(email).toHaveValue(/@/);
  expect(await email.inputValue()).not.toBe(annsEmail);
});

test('a tab that missed the logout reloads as the new person', async ({ page: annsTab, context, request }) => {
  await login(annsTab, testUsers.volunteer);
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
