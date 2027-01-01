import { type Page } from '@playwright/test';
import { test, expect, openAs } from './helpers/data';

/** An animal's main photo in today's look, against the real API. The new look's is in new-look-photos. */

const picture = async (page: Page, color: string) =>
  Buffer.from(await page.evaluate((fill) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 240 });
    const context = canvas.getContext('2d')!;
    context.fillStyle = fill;
    context.fillRect(0, 0, 320, 240);
    return canvas.toDataURL('image/png').split(',')[1];
  }, color), 'base64');

test('a volunteer chooses which photo is the animal\'s main one', async ({ page, data }) => {
  const animal = await data.animal();
  const path = `/groups/${data.modsquad}/animals/${animal.id}`;
  for (const color of ['tan', 'teal']) {
    await data.asAdmin('POST', `${path}/images`, {
      multipart: { image: { name: `${color}.png`, mimeType: 'image/png', buffer: await picture(page, color) }, caption: `The ${color} one` },
    });
  }

  await openAs(page, await data.person(), `${path}/photos`);
  const photo = (color: string) => page.locator('.photo-card', { hasText: `The ${color} one` });
  for (const [color, other] of [['tan', 'teal'], ['teal', 'tan']]) {
    await photo(color).click();
    await page.getByRole('button', { name: "Set this image as the animal's main profile picture" }).click();
    await expect(photo(color).getByText('Profile Picture')).toBeVisible();
    await expect(photo(other).getByText('Profile Picture')).toBeHidden();

    const images: { caption: string; image_url: string; is_profile_picture: boolean }[] = await data.asAdmin('GET', `${path}/images`);
    expect(images.filter((image) => image.is_profile_picture).map(({ caption }) => caption)).toEqual([`The ${color} one`]);
    expect((await data.asAdmin('GET', path)).image_url).toBe(images.find((image) => image.is_profile_picture)!.image_url);
    await page.reload();
    await expect(photo(color).getByText('Profile Picture')).toBeVisible();
  }
});
