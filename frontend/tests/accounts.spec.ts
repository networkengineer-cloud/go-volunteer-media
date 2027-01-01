import { login, testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

/**
 * Accounts in today's look, against the real API: an admin gives somebody one, and passwords.
 *
 * What the form checks is in UsersPage.test.tsx, and invitations, from making one to using its link, in
 * setup_password_test.go (this stack sends no email). The new look's is in new-look-users.
 */

test('an admin adds somebody with a password, who signs in with it', async ({ page, data }) => {
  const username = data.unique('e2e');
  const password = data.unique('Walks-');
  await openAs(page, testUsers.admin, '/admin/users');
  await page.getByRole('button', { name: 'Add User' }).click();
  const form = page.locator('.users-create-form');
  await form.getByLabel(/^username/i).fill(username);
  await form.getByLabel(/^email/i).fill(`${username}@example.com`);
  const invite = form.getByRole('checkbox', { name: /setup email/i });
  await expect(invite).toBeChecked();
  await expect(form.getByPlaceholder('Minimum 8 characters')).toBeHidden(); // the invited choose their own
  await invite.uncheck();
  await form.getByPlaceholder('Minimum 8 characters').fill(password);
  await form.getByRole('checkbox', { name: /modsquad/i }).check();
  const [answer] = await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/admin/users') && response.request().method() === 'POST'),
    form.getByRole('button', { name: /^(create|add) user/i }).click(),
  ]);
  const body = await answer.json();
  data.afterwards(() => data.asAdmin('DELETE', `/admin/users/${(body.user ?? body).id}`));
  await expect(page.locator('.alert-success')).toContainText(/success/i);
  await expect(page.locator('.user-card-new', { hasText: username })).toBeVisible();

  await page.getByRole('button', { name: /^logout$/i }).click();
  await login(page, { username, password });
  await expect(page).toHaveURL(new RegExp(`/groups/${data.modsquad}$`));
});

test('an admin gives somebody a new password, and the old one ends', async ({ page, data, request }) => {
  const volunteer = await data.person();
  const password = data.unique('Walks-');
  await openAs(page, testUsers.admin, '/admin/users');
  await page.getByLabel('Search users').fill(volunteer.username);
  await page.locator('.user-card-new', { hasText: volunteer.username }).getByRole('button', { name: 'Reset Password' }).click();
  const form = page.locator('.group-modal');
  await expect(form.getByRole('heading', { name: `Reset Password for ${volunteer.username}` })).toBeVisible();
  await form.getByLabel('New Password').fill(password);
  await form.getByRole('button', { name: 'Reset Password' }).click();
  await expect(form.locator('.users-success')).toBeVisible();

  expect((await request.post('/api/login', { data: { username: volunteer.username, password: volunteer.password } })).status()).toBe(401);
  await login(page, { username: volunteer.username, password });
});

test('the page to set a first password says what is wrong', async ({ page }) => {
  await page.goto('/setup-password');
  await expect(page.getByText(/^Invalid setup link/)).toBeVisible();
  await expect(page.getByLabel('Password', { exact: true })).toBeHidden();

  await page.goto(`/setup-password?token=${'0'.repeat(64)}`);
  const save = page.getByRole('button', { name: 'Set Password & Sign In' });
  await page.getByLabel('Password', { exact: true }).fill('Walks-the-dogs-1');
  await page.getByLabel('Confirm Password').fill('Walks-the-dogs-2');
  await save.click();
  await expect(page.getByText('Passwords do not match')).toBeVisible();
  await page.getByLabel('Confirm Password').fill('Walks-the-dogs-1');
  await save.click();
  await expect(page.getByText(/^Invalid or expired setup token/)).toBeVisible();
  await expect(page).toHaveURL(/\/setup-password/);
});
