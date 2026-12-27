import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { loginAsGroupAdmin, loginAsVolunteer, testUsers } from './helpers/auth';
import { turnOnNewLook } from './helpers/new-look';

/**
 * A group's scripts and documents in the new look, against the real API. What
 * the pages say when something fails is in FilesPage.test.tsx.
 *
 * A test deletes what it adds, and what is left is deleted at the end.
 */

const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 860 } };
const PDF = readFileSync(new URL('./fixtures/protocol.pdf', import.meta.url));
// In every title made here, so that the cleanup finds them.
const RUN = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

const KINDS = {
  scripts: { view: 'protocols', add: 'Add a script', save: 'Add script', search: 'Search scripts' },
  documents: { view: 'documents', add: 'Upload a document', save: 'Upload document', search: 'Search documents' },
} as const;

let api: { headers: { Authorization: string } };
let group: number;

test.describe.configure({ mode: 'default' });

test.beforeAll(async ({ request }) => {
  const signIn = async (data: { username: string; password: string }) => {
    const response = await request.post('/api/login', { data });
    expect(response.ok()).toBe(true);
    return { headers: { Authorization: `Bearer ${(await response.json()).token}` } };
  };
  api = await signIn(testUsers.groupAdmin);
  const groups = await (await request.get('/api/groups', api)).json();
  const modsquad = groups.find(({ name }: { name: string }) => name === 'modsquad');
  group = modsquad.id;
  if (!modsquad.has_protocols) {
    const { name, description, image_url, hero_image_url, groupme_bot_id, groupme_enabled } = modsquad;
    const response = await request.put(`/api/admin/groups/${group}`, {
      ...(await signIn(testUsers.admin)),
      data: { name, description, image_url, hero_image_url, groupme_bot_id, groupme_enabled, has_protocols: true },
    });
    expect(response.ok()).toBe(true);
  }
});

test.afterAll(async ({ request }) => {
  for (const kind of ['scripts', 'documents']) {
    const files: { id: number; title: string }[] = await (await request.get(`/api/groups/${group}/${kind}`, api)).json();
    for (const { id } of files.filter(({ title }) => title.includes(RUN))) {
      expect((await request.delete(`/api/groups/${group}/${kind}/${id}`, api)).ok()).toBe(true);
    }
  }
});

async function openNewLook(page: Page, login: (page: Page) => Promise<void>) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await login(page);
  await turnOnNewLook(page);
}
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const [device, viewport] of Object.entries(SIZES)) {
  test.describe(`new look: files on a ${device}`, () => {
    test.use({ viewport });

    for (const [name, kind] of Object.entries(KINDS)) {
      test(`${name} are added, read, downloaded and deleted`, async ({ page }) => {
        await openNewLook(page, loginAsGroupAdmin);
        const title = `Zz ${device} ${name} ${RUN}`;
        await page.goto(`/groups/${group}?view=${kind.view}`);
        await page.getByRole('button', { name: kind.add }).click();
        await page.getByRole('textbox', { name: /^Title/ }).fill(title);
        await page.getByRole('textbox', { name: 'Description' }).fill('Made by a test.');
        await page.locator('input[type=file]').setInputFiles({ name: 'protocol.pdf', mimeType: 'application/pdf', buffer: PDF });
        await page.getByRole('button', { name: kind.save }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);

        await page.getByRole('searchbox', { name: kind.search }).fill(title);
        await expect(page.getByRole('listitem').filter({ hasText: title })).toHaveCount(1);
        await page.getByRole('link', { name: title }).click();
        await expect(page).toHaveURL(new RegExp(`\\?view=${kind.view}&file=\\d+$`));
        await page.reload();
        await expect(page.getByRole('heading', { level: 1, name: title })).toBeAttached();
        await expect(page.locator('.nl-pdf-page canvas')).toBeVisible();
        expect(await overflow(page)).toBeLessThanOrEqual(0);

        await page.getByRole('button', { name: 'Open full screen' }).click();
        const reader = page.getByRole('dialog', { name: title });
        await expect(reader.locator('canvas').first()).toBeVisible();
        // On top of the picture, to select and for screen readers.
        await expect(reader.getByText('Animal Protocol Test')).toBeAttached();
        const width = async () => (await reader.locator('.nl-pdf-page').first().boundingBox())!.width;
        const before = await width();
        await reader.getByRole('button', { name: 'Zoom in' }).click();
        expect(await width()).toBeCloseTo(before * 1.25, -1);
        await page.keyboard.press('Escape');
        await expect(reader).toHaveCount(0);

        const download = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Download' }).click();
        expect((await download).suggestedFilename()).toBe('protocol.pdf');

        await page.getByRole('button', { name: 'Delete' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
        await expect(page).toHaveURL(`/groups/${group}?view=${kind.view}`);
        await page.getByRole('searchbox', { name: kind.search }).fill(title);
        await expect(page.getByText('match “')).toBeVisible();
      });
    }

    test('a volunteer reads them, and Back returns to the same place', async ({ page, request }) => {
      for (const title of ['Zz one', 'Zz two', 'Zz three', 'Zz four', 'Zz five', 'Zz six', 'Zz seven', 'Zz eight', 'Zz nine', 'Zz ten']) {
        const response = await request.post(`/api/groups/${group}/scripts`, {
          ...api,
          multipart: { title: `${title} ${device} ${RUN}`, order_index: 9000, file: { name: 'protocol.pdf', mimeType: 'application/pdf', buffer: PDF } },
        });
        expect(response.ok()).toBe(true);
      }
      // Ten don't fill every screen, and there may be no others.
      await page.setViewportSize({ width: viewport.width, height: 500 });
      await openNewLook(page, loginAsVolunteer);
      await page.goto(`/groups/${group}?view=protocols`);
      await expect(page.getByText(/^\d+ scripts$/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Add a script' })).toHaveCount(0);
      const last = page.getByRole('link', { name: `Zz ten ${device} ${RUN}` });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      const place = await page.evaluate(() => window.scrollY);
      expect(place).toBeGreaterThan(0);
      await last.click();
      await expect(page.locator('.nl-pdf-page canvas')).toBeVisible();
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await expect(page.getByRole('button', { name: /^(Edit|Delete)$/ })).toHaveCount(0);
      await page.goBack();
      await expect(last).toBeInViewport();
      expect(Math.abs((await page.evaluate(() => window.scrollY)) - place)).toBeLessThan(5);
    });
  });
}

test('new look: a script can be as large as the page says', async ({ page }) => {
  await openNewLook(page, loginAsGroupAdmin);
  const title = `Zz large ${RUN}`;
  await page.goto(`/groups/${group}?view=protocols`);
  await page.getByRole('button', { name: 'Add a script' }).click();
  await page.getByRole('textbox', { name: /^Title/ }).fill(title);
  // More than the 10 MB other requests may have.
  const buffer = Buffer.concat([PDF, Buffer.alloc(12 * 1024 * 1024, '\n')]);
  await page.locator('input[type=file]').setInputFiles({ name: 'large.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Add script' }).click();
  await expect(page.getByRole('link', { name: title })).toBeVisible({ timeout: 20_000 });
});
