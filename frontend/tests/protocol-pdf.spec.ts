import { readFileSync } from 'node:fs';
import { type Page } from '@playwright/test';
import { test, expect, openAs, type Data } from './helpers/data';

/**
 * An animal's protocol that is a PDF, against the real API. Word files are in
 * protocol-docx-isolation, and a viewer that can't be loaded in protocol-viewer-stale-tab.
 */

const PROTOCOL = readFileSync(new URL('./fixtures/protocol.pdf', import.meta.url));

async function openProtocol(page: Page, data: Data) {
  const animal = await data.animal();
  const path = `/groups/${data.modsquad}/animals/${animal.id}`;
  await data.asAdmin('POST', `${path}/protocol-document`, {
    multipart: { document: { name: 'protocol.pdf', mimeType: 'application/pdf', buffer: PROTOCOL } },
  });
  await openAs(page, await data.person(), `${path}/view`);
  await page.getByRole('button', { name: 'View protocol document' }).click();
  const viewer = page.getByRole('dialog', { name: /Protocol Document/ });
  await expect(viewer.locator('.pdf-page-canvas').first()).toBeVisible();
  return viewer;
}

test.describe('on a desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a volunteer reads a PDF protocol over the page and downloads it', async ({ page, data }) => {
    const viewer = await openProtocol(page, data);
    expect(page.context().pages()).toHaveLength(1);
    await expect(viewer.getByText('protocol.pdf')).toBeVisible();

    const canvas = viewer.locator('.pdf-page-canvas').first();
    const before = (await canvas.boundingBox())!.width;
    await viewer.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(async () => (await canvas.boundingBox())?.width ?? 0).toBeGreaterThan(before);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      viewer.getByRole('button', { name: 'Download protocol document' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe('protocol.pdf');
    expect(readFileSync(await download.path()).equals(PROTOCOL)).toBe(true);

    await page.mouse.click(5, 5); // beside the document
    await expect(viewer).toBeHidden();
    await expect(page.getByRole('button', { name: 'View protocol document' })).toBeVisible();
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test('a PDF protocol fills the screen', async ({ page, data }) => {
    const viewer = await openProtocol(page, data);
    const box = (await viewer.locator('.protocol-viewer-modal').boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(374);
    expect(box.height).toBeGreaterThanOrEqual(660);
    expect(await viewer.locator('.protocol-viewer-body').evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(1);

    await expect(viewer.getByRole('button', { name: 'Download protocol document' })).toBeInViewport({ ratio: 1 });
    await viewer.getByRole('button', { name: 'Close protocol document' }).click();
    await expect(viewer).toBeHidden();
  });
});
