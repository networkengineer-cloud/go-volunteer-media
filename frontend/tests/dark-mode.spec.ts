import { type Locator, type Page } from '@playwright/test';
import { testUsers } from './helpers/auth';
import { contrast, READABLE } from './helpers/contrast';
import { test, expect, openAs } from './helpers/data';

/**
 * Dialogs, forms and other single texts that can be read in today's look, in both themes:
 * whole pages are in readable-text. Every stylesheet is global, so a
 * rule for one page can spoil the colors of another.
 */

for (const theme of ['light', 'dark']) {
  test.describe(`in the ${theme} theme`, () => {
    const expectTheme = (page: Page) => expect(page.locator('html[data-theme="dark"]')).toHaveCount(theme === 'dark' ? 1 : 0);

    test.beforeEach(async ({ page }) => {
      await page.addInitScript((value) => localStorage.setItem('theme', value), theme);
    });

    test('the sign-in page can be read', async ({ page }) => {
      await page.goto('/login');
      await expectTheme(page);
      await page.getByRole('textbox', { name: /^username/i }).fill('someone');
      await page.getByRole('textbox', { name: /^password/i }).fill('a password');
      for (const text of [
        page.locator('label', { hasText: 'Username' }),
        page.getByRole('textbox', { name: /^username/i }),
        page.getByRole('textbox', { name: /^password/i }),
      ]) expect.soft(await contrast(text), String(text)).toBeGreaterThan(READABLE);
    });

    test('the page to set a first password can be read', async ({ page }) => {
      await page.goto(`/setup-password?token=${'0'.repeat(64)}`);
      await expectTheme(page);
      await page.getByLabel('Password', { exact: true }).fill('a password');
      await page.getByLabel('Confirm Password').fill('a password');
      for (const text of [
        page.getByText('Create a secure password to access your account'),
        page.getByLabel('Password', { exact: true }),
        page.getByText(/^At least 8 characters/),
        page.getByLabel('Confirm Password'),
      ]) expect.soft(await contrast(text), String(text)).toBeGreaterThan(READABLE);
      for (const [password, label] of [['short', 'Too short'], ['a password', 'Weak'], ['a passwor1', 'Medium'], ['A passwor1', 'Strong']]) {
        await page.getByLabel('Password', { exact: true }).fill(password);
        expect.soft(await contrast(page.getByText(label, { exact: true })), label).toBeGreaterThan(READABLE);
      }
    });

    test('a group\'s feed can be read', async ({ page, data }) => {
      const note = data.unique('Good walk ');
      await data.note(await data.animal(), note);
      const rated = await data.animal();
      const [tag] = await data.asAdmin('GET', `/groups/${data.modsquad}/comment-tags`);
      await data.asAdmin('POST', `/groups/${data.modsquad}/animals/${rated.id}/comments`, {
        data: { content: 'Sat.', tag_ids: [tag.id], metadata: { session_rating: 5 } },
      });
      await openAs(page, await data.person([data.modsquad, (await data.group()).id]), `/groups/${data.modsquad}`);
      await expect(page.getByText(note)).toBeVisible();
      await expectTheme(page);
      for (const text of [
        page.getByLabel('Switch to a different group'),
        page.getByLabel('Filter activity by type'),
        page.getByLabel('Search and filter by animal'),
        page.getByLabel('Filter by rating'),
        page.getByLabel('Filter from date'),
        page.getByText('Quick Filters:'),
        page.getByRole('button', { name: 'Medical' }),
        page.locator('.activity-card', { hasText: note }).locator('.activity-animal-name'),
        page.locator('.activity-card', { hasText: note }).locator('.activity-meta'),
        page.locator('.activity-card', { hasText: rated.name }).locator('.session-rating-badge'),
        page.getByRole('link', { name: `View ${rated.name}'s Profile` }),
        page.getByText(note),
      ]) expect.soft(await contrast(text), String(text)).toBeGreaterThan(READABLE);
    });

    test('the form for an announcement can be read', async ({ page, data }) => {
      await openAs(page, testUsers.groupAdmin, `/groups/${data.modsquad}`);
      await page.getByRole('button', { name: 'Announcement', exact: true }).click();
      const form = page.getByRole('dialog').locator('form');
      await form.getByLabel('Title').fill('Meeting');
      await form.getByLabel('Content').fill('On Saturday');
      await expectTheme(page);
      for (const text of [
        form.getByRole('heading', { name: 'Post Announcement' }),
        form.getByText('Share important updates with everyone in the group'),
        form.getByText('Title', { exact: false }).first(),
        form.getByLabel('Title'),
        form.getByText('7/200 characters'),
        form.getByLabel('Content'),
        form.getByText('Upload Image'),
        form.getByText('JPG, PNG or GIF. Max 10MB.'),
        form.getByRole('button', { name: 'Cancel' }),
        form.locator('button[type="submit"]'),
      ]) expect.soft(await contrast(text), String(text)).toBeGreaterThan(READABLE);
    });

    test('an animal\'s page can be read', async ({ page, data }) => {
      const animal = await data.animal();
      const note = data.unique('Good walk ');
      await data.note(animal, note);
      await openAs(page, await data.person(), `/groups/${data.modsquad}/animals/${animal.id}/view`);
      await expect(page.getByText(note)).toBeVisible();
      await expectTheme(page);
      await page.getByRole('button', { name: 'Switch to quick note mode' }).click();
      const field = page.getByLabel('Comment text');
      await field.fill('Walked well');
      for (const text of [
        page.getByRole('heading', { name: animal.name, exact: true }),
        page.getByText('Made by a test.'),
        page.getByRole('button', { name: 'Filter by medical' }),
        page.getByText(note),
        field,
      ]) expect.soft(await contrast(text), String(text)).toBeGreaterThan(READABLE);
    });

    test('what admins see can be read', async ({ page, data }) => {
      const animal = await data.animal();
      const expectReadable = async (...texts: Locator[]) => {
        for (const text of texts) expect.soft(await contrast(text), String(text)).toBeGreaterThan(READABLE);
      };
      await openAs(page, testUsers.admin, '/admin/dashboard');
      await expectTheme(page);
      await expectReadable(
        page.getByRole('heading', { name: 'Admin Dashboard' }),
        page.getByText('System overview and key metrics'),
        page.getByRole('navigation', { name: 'Main navigation' }).getByText('Admin', { exact: true }).last(),
      );
      await page.goto('/users');
      await expectReadable(page.locator('.badge-admin').first());
      await page.goto('/admin/animals');
      await page.getByLabel('Search Name').fill(animal.name);
      await page.getByRole('button', { name: 'Table view' }).click();
      await expect(page.getByRole('row')).toHaveCount(2); // the animal and the header: the list is filtered
      await page.getByRole('row', { name: animal.name }).getByRole('checkbox').check();
      await expectReadable(page.getByRole('button', { name: 'Apply Changes' }));
    });

    test('the button to download a protocol can be read', async ({ page, data }) => {
      const animal = await data.animal();
      const path = `/groups/${data.modsquad}/animals/${animal.id}`;
      await data.asAdmin('POST', `${path}/protocol-document`, {
        multipart: { document: { name: 'protocol.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') } },
      });
      await openAs(page, await data.person(), `${path}/view`);
      await expectTheme(page);
      await page.getByRole('button', { name: 'View protocol document' }).click();
      const download = page.getByRole('button', { name: 'Download protocol document' });
      await expect(download).toBeEnabled();
      expect(await contrast(download)).toBeGreaterThan(READABLE);
    });
  });
}
