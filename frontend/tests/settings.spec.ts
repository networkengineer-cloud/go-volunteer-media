import { type Page } from '@playwright/test';
import { test, expect, openAs } from './helpers/data';

/**
 * Somebody's own settings in today's look, against the real API. More of the page is in
 * Settings.test.tsx, and the new look's in new-look-settings.
 */

// The checkboxes have no size; people click the slider drawn over them.
const flip = (page: Page, id: string) => page.locator('label.toggle', { has: page.locator(`#${id}`) }).click();

test('changes to the profile, privacy and email are still there after a reload', async ({ page, data }) => {
  const volunteer = await data.person();
  const email = `${volunteer.username}-new@example.com`;
  await openAs(page, volunteer, '/settings');
  const address = page.getByLabel('Email', { exact: false }).and(page.locator('#email'));
  await expect(address).toHaveValue(`${volunteer.username}@example.com`);
  await address.fill(email);
  await page.locator('#phone').fill('555-010-1234');
  await page.getByRole('button', { name: 'Save Profile' }).click();
  await expect(page.getByText('Profile updated successfully!').first()).toBeVisible();

  const hidden = page.locator('#hide-email');
  const emails = page.locator('#email-notifications');
  const wasHidden = await hidden.isChecked();
  const gotEmails = await emails.isChecked();
  await flip(page, 'hide-email');
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/api/me/profile') && response.ok()),
    page.getByRole('button', { name: 'Update Privacy Settings' }).click(),
  ]);
  await flip(page, 'email-notifications');
  await page.getByRole('button', { name: 'Save Email Preferences' }).click();
  await expect(page.getByText('Email preferences saved successfully!')).toBeVisible();

  await page.reload();
  await expect(address).toHaveValue(email);
  await expect(page.locator('#phone')).toHaveValue(/555.*010.*1234/);
  await expect(hidden).toBeChecked({ checked: !wasHidden });
  await expect(emails).toBeChecked({ checked: !gotEmails });
});
