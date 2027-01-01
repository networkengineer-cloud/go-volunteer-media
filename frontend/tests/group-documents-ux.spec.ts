import { readFileSync } from 'node:fs';
import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

/** A group's documents in today's look, against the real API. The new look's are in new-look-files. */

// The page is wider than a phone.
test.use({ viewport: { width: 1280, height: 800 } });

const PDF = Buffer.from('%PDF-1.4 test');

test('an admin uploads a group\'s first document, downloads it and deletes it', async ({ page, data }) => {
  const group = await data.group();
  await openAs(page, testUsers.admin, `/groups/${group.id}?view=documents`);
  const panel = page.getByRole('tabpanel');
  const dialog = page.getByRole('dialog');
  await expect(panel.getByText('No documents yet')).toBeVisible();

  await panel.getByRole('button', { name: 'Upload Document' }).click();
  await dialog.getByLabel(/^Title/).fill('Kennel rules');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await panel.getByRole('button', { name: 'Upload Document' }).click();
  const upload = dialog.getByRole('button', { name: /^Upload/ });
  await dialog.getByLabel(/^Title/).fill('Kennel rules');
  await expect(upload).toBeDisabled(); // without a file
  await dialog.getByLabel(/^File/).setInputFiles({ name: 'rules.pdf', mimeType: 'application/pdf', buffer: PDF });
  await upload.click();
  await expect(dialog).toBeHidden();

  const card = panel.locator('.document-card', { hasText: 'Kennel rules' });
  await expect(card.getByText('PDF', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Open Kennel rules' })).toBeVisible();
  const downloading = page.waitForEvent('download');
  await card.getByRole('button', { name: 'Download Kennel rules' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('rules.pdf');
  expect(readFileSync(await download.path()).equals(PDF)).toBe(true);

  await card.getByRole('button', { name: 'Delete Kennel rules' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(panel.getByText('No documents yet')).toBeVisible();
});

test('a volunteer can read the documents but not change them', async ({ page, data }) => {
  const group = await data.group();
  await data.asAdmin('POST', `/groups/${group.id}/documents`, {
    multipart: { title: 'Kennel rules', description: 'For everyone', file: { name: 'rules.pdf', mimeType: 'application/pdf', buffer: PDF } },
  });
  await openAs(page, await data.person([group.id]), `/groups/${group.id}`);
  await page.getByRole('tab', { name: /^Documents/ }).click();
  const panel = page.getByRole('tabpanel');
  await expect(panel.getByText('For everyone')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Open Kennel rules' })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Delete|Upload/ })).toHaveCount(0);
});
