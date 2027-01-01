import { test, expect, openAs } from './helpers/data';
import { picture } from './helpers/picture';

/**
 * An animal's photos in today's look, against the real API. Choosing the main one is in
 * volunteer-profile-picture, and the new look's photos are in new-look-photos.
 */

test('a volunteer adds a photo, and looks through them with the keyboard', async ({ page, data }) => {
  const animal = await data.animal();
  const path = `/groups/${data.modsquad}/animals/${animal.id}`;
  for (const color of ['tan', 'teal']) {
    await data.asAdmin('POST', `${path}/images`, {
      multipart: { image: { name: `${color}.png`, mimeType: 'image/png', buffer: await picture(page, color) }, caption: `The ${color} one` },
    });
  }
  await openAs(page, await data.person(), `${path}/view`);
  await page.getByRole('link', { name: 'Photo Gallery' }).click();
  await expect(page).toHaveURL(new RegExp(`${path}/photos$`));
  await expect(page.getByText('2 photos, 0 videos')).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({ name: 'mine.png', mimeType: 'image/png', buffer: await picture(page, 'plum') });
  await page.getByRole('button', { name: 'Save & Upload' }).click();
  await expect(page.locator('.image-preview img')).toBeVisible();
  await page.getByPlaceholder('Add a caption for this photo...').fill('My own');
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText('3 photos, 0 videos')).toBeVisible();

  const cards = page.locator('.photo-card');
  const captions = await cards.locator('.photo-caption').allTextContents();
  expect([...captions].sort()).toEqual(['My own', 'The tan one', 'The teal one']);
  for (const photo of await cards.getByRole('img').all()) {
    await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  }

  const lightbox = page.locator('.lightbox');
  const expectPhoto = async (index: number) => {
    await expect(lightbox.locator('.lightbox-caption')).toHaveText(captions[index]);
    await expect(lightbox.getByText(`${index + 1} / 3`)).toBeVisible();
  };
  await cards.first().click();
  await expectPhoto(0);
  for (const [key, index] of [['ArrowRight', 1], ['ArrowRight', 2], ['ArrowRight', 0], ['ArrowLeft', 2]] as const) {
    await page.keyboard.press(key);
    await expectPhoto(index);
  }
  await page.keyboard.press('Escape');
  await expect(lightbox).toBeHidden();

  // Only their own can be deleted. The question that follows isn't answered here: it opens behind the photo.
  const remove = lightbox.getByRole('button', { name: 'Delete Photo' });
  await cards.filter({ hasText: 'The tan one' }).click();
  await expect(lightbox).toBeVisible();
  await expect(remove).toBeHidden();
  await page.keyboard.press('Escape');
  await cards.filter({ hasText: 'My own' }).click();
  await expect(remove).toBeVisible();
});
