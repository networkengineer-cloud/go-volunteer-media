import { type Page } from '@playwright/test';

/** A PNG of one color, to upload. */
export const picture = async (page: Page, color: string) =>
  Buffer.from(await page.evaluate((fill) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill;
    context.fillRect(0, 0, 320, 240);
    return canvas.toDataURL('image/png').split(',')[1];
  }, color), 'base64');
