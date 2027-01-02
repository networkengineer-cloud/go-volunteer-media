import { testUsers } from './helpers/auth';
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

  // Only their own can be deleted.
  const remove = lightbox.getByRole('button', { name: 'Delete Photo' });
  await cards.filter({ hasText: 'The tan one' }).click();
  await expect(lightbox).toBeVisible();
  await expect(remove).toBeHidden();
  await page.keyboard.press('Escape');
  await cards.filter({ hasText: 'My own' }).click();
  await expect(remove).toBeVisible();
});

test('an admin deletes a photo', async ({ page, data }) => {
  const animal = await data.animal();
  const path = `/groups/${data.modsquad}/animals/${animal.id}`;
  await data.asAdmin('POST', `${path}/images`, {
    multipart: { image: { name: 'tan.png', mimeType: 'image/png', buffer: await picture(page, 'tan') }, caption: 'The tan one' },
  });
  await openAs(page, testUsers.admin, `${path}/photos`);
  await page.locator('.photo-card', { hasText: 'The tan one' }).click();
  await page.getByRole('button', { name: 'Delete Photo' }).click();
  await page.getByRole('dialog', { name: 'Delete Photo' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No media has been shared')).toBeVisible();
  expect(await data.asAdmin('GET', `${path}/images`)).toEqual([]);
});

test('a file that is no photo or video is refused', async ({ page, data }) => {
  const animal = await data.animal();
  await openAs(page, await data.person(), `/groups/${data.modsquad}/animals/${animal.id}/photos`);
  await expect(page.getByText('0 photos, 0 videos')).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(page.getByText('Please select a photo or a video')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save & Upload' })).toBeHidden();
});
