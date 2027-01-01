import { readFileSync } from 'node:fs';
import { type Locator, type Page } from '@playwright/test';
import { test, expect, openAs, type Data } from './helpers/data';

/**
 * An animal's protocol that is a PDF, against the real API. Word files are in
 * protocol-docx-isolation, and a viewer that can't be loaded in protocol-viewer-stale-tab.
 */

// A PDF with this many pages the size of a letter, each with its number on it.
function makePdf(pages: number): Buffer {
  const streams = Array.from({ length: pages }, (_, i) => `BT /F1 36 Tf 72 700 Td (Page ${i + 1}) Tj ET`);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages} /Kids [${streams.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...streams.flatMap((stream, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + 2 * i} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ]),
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  const size = objects.length + 1;
  return Buffer.from(`${pdf}xref\n0 ${size}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`, 'latin1');
}

const PROTOCOL = makePdf(3);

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

// Turns the wheel over the document until its last page is on screen.
async function expectToScroll(page: Page, viewer: Locator) {
  const last = viewer.locator('.pdf-page-canvas').nth(2);
  await expect(last).toBeAttached();
  await expect(last).not.toBeInViewport();
  await viewer.getByRole('region', { name: 'Pages' }).hover();
  await expect(async () => {
    await page.mouse.wheel(0, 1000);
    await expect(last).toBeInViewport({ timeout: 300 });
  }).toPass({ timeout: 10_000 });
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
    await expectToScroll(page, viewer);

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

  test('a PDF protocol fills the screen and scrolls', async ({ page, data }) => {
    const viewer = await openProtocol(page, data);
    const box = (await viewer.locator('.protocol-viewer-modal').boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(374);
    expect(box.height).toBeGreaterThanOrEqual(660);
    expect(await viewer.locator('.protocol-viewer-body').evaluate((body) => body.scrollWidth - body.clientWidth)).toBeLessThanOrEqual(1);
    await expectToScroll(page, viewer);

    await expect(viewer.getByRole('button', { name: 'Download protocol document' })).toBeInViewport({ ratio: 1 });
    await viewer.getByRole('button', { name: 'Close protocol document' }).click();
    await expect(viewer).toBeHidden();
  });
});
