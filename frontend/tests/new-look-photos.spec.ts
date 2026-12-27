import { test, expect, type Page, type Response } from '@playwright/test';
import { loginAsVolunteer } from './helpers/auth';
import { busiestGroup } from './helpers/groups';

/**
 * Adding photos of an animal in the new look: on its photos page, and with a
 * session. The rest of the rules are in the components' unit tests.
 *
 * Photos and notes are saved to the real API; a test removes what it saved.
 * None is made a main photo, as those can't be deleted.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };
const UPLOADS = '**/api/groups/*/animals/*/images';

interface Listed { id: number; name: string; status: string }
interface Stored { id: number; image_url: string; caption: string; width: number; height: number }

const auth = async (page: Page) => ({ Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('token'))}` });

async function toggleNewLook(page: Page, on: boolean) {
  await page.goto('/settings');
  const toggle = page.getByRole('checkbox', { name: 'Try the new look' });
  await page.locator('label.toggle', { has: toggle }).click();
  await expect(toggle).toBeChecked({ checked: on });
}

// Signs in with the new look on. new-look-animal.spec.ts writes about the first
// four available animals, so these are others.
async function openGroup(page: Page) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await loginAsVolunteer(page);
  await toggleNewLook(page, true);
  const group = await busiestGroup(page);
  const response = await page.request.get(`/api/groups/${group}/animals?status=all`, { headers: await auth(page) });
  const animals = ((await response.json()) as Listed[]).filter((a) => a.status === 'available').slice(4);
  expect(animals.length).toBeGreaterThanOrEqual(3);
  return { group, animals };
}

const photosPage = (group: number, animal: Listed) => `/groups/${group}/animals/${animal.id}/photos`;

// Notes what the page saves. The returned function deletes it again.
function cleanUpAfter(page: Page) {
  const made: Promise<string>[] = [];
  const listen = (r: Response) => {
    if (r.request().method() === 'POST' && /\/(images|comments)$/.test(r.url()) && r.ok()) {
      made.push(r.json().then(({ id }) => `${r.url()}/${id}`));
    }
  };
  page.on('response', listen);
  return async () => {
    page.off('response', listen);
    const headers = await auth(page);
    // Notes first, as they were saved after their photos.
    for (const url of (await Promise.all(made)).reverse()) {
      expect((await page.request.delete(url, { headers })).ok()).toBe(true);
    }
  };
}

async function stored(page: Page, group: number, animal: Listed): Promise<Stored[]> {
  const response = await page.request.get(`/api/groups/${group}/animals/${animal.id}/media`, { headers: await auth(page) });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { images: Stored[] }).images;
}

// A JPEG with a red top left quarter, the rest blue.
async function jpeg(page: Page, width: number, height: number): Promise<Buffer> {
  const data = await page.evaluate(([width, height]) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'blue';
    context.fillRect(0, 0, width, height);
    context.fillStyle = 'red';
    context.fillRect(0, 0, width / 2, height / 2);
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
  }, [width, height]);
  return Buffer.from(data, 'base64');
}

const asFile = (buffer: Buffer, name = 'photo.jpg') => ({ name, mimeType: 'image/jpeg', buffer });

// Adds an EXIF segment that says to show the picture a quarter turn clockwise,
// as phones do when they are held upright.
function onItsSide(picture: Buffer): Buffer {
  const exif = Buffer.from([
    0xff, 0xe1, 0x00, 0x22, // APP1, 34 bytes long
    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, // "Exif"
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, // big-endian TIFF
    0x00, 0x01, // one entry
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, // orientation 6
    0x00, 0x00, 0x00, 0x00, // no more
  ]);
  return Buffer.concat([picture.subarray(0, 2), exif, picture.subarray(2)]);
}

const sizeOf = (page: Page, url: string) =>
  page.evaluate(async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { width: image.naturalWidth, height: image.naturalHeight };
  }, url);

async function choose(page: Page, button: string, files: ReturnType<typeof asFile>[]) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button }).click();
  await (await chooser).setFiles(files);
}

const viewer = (page: Page) => page.getByRole('dialog', { name: /^Photo( \d+ of \d+)?$/ });

test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.describe('new look: photos on a phone', () => {
  test.use({ viewport: PHONE });

  test('a photo is cut square, uploaded with a caption and seen whole', async ({ page }) => {
    const { group, animals: [animal] } = await openGroup(page);
    const cleanUp = cleanUpAfter(page);
    const caption = `Square in the yard ${Date.now()}`;
    try {
      await page.goto(photosPage(group, animal));
      await choose(page, 'Add photos', [asFile(await jpeg(page, 800, 600))]);

      const sheet = page.getByRole('dialog', { name: `New photo · ${animal.name}` });
      await expect(sheet.getByRole('img', { name: 'Your photo' })).toBeVisible();
      await expect(sheet.getByText('Whole photo, 4:3')).toBeVisible();
      await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
      const editor = page.getByRole('dialog', { name: 'Edit photo' });
      await editor.getByRole('button', { name: 'Square' }).click();
      await expect(editor.getByRole('button', { name: 'Square' })).toHaveAttribute('aria-pressed', 'true');
      await expect(editor.getByRole('group', { name: /^What stays of the photo/ })).toBeVisible();
      await editor.getByRole('button', { name: 'Done' }).click();
      await expect(sheet.getByText('Cropped, 1:1')).toBeVisible();
      await sheet.getByLabel('Caption').fill(caption);
      await sheet.getByRole('button', { name: 'Upload photo' }).click();

      await expect(page.getByRole('status').filter({ hasText: `Photo added to ${animal.name}.` })).toBeVisible();
      const tile = page.getByRole('list', { name: 'Photos and videos' }).getByRole('button', { name: caption });
      await expect(tile).toBeVisible();

      const image = (await stored(page, group, animal)).find((i) => i.caption === caption)!;
      expect(image.width).toBe(image.height);
      const size = await sizeOf(page, image.image_url);
      expect(size.width).toBe(size.height);

      await tile.click();
      await expect(page).toHaveURL(new RegExp(`/photos\\?photo=${image.id}$`));
      const open = viewer(page).getByRole('img', { name: caption });
      await expect(open).toBeVisible();
      await expect(open).toHaveCSS('object-fit', 'contain');
      await expect(open).toBeInViewport({ ratio: 1 });
      await expect(viewer(page).getByText(caption)).toBeVisible();

      await page.goBack();
      await expect(viewer(page)).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`${photosPage(group, animal)}$`));
      await expect(tile).toBeVisible();
    } finally {
      await cleanUp();
    }
  });

  test('a photo that the phone stored sideways is uploaded upright', async ({ page }) => {
    const { group, animals: [, animal] } = await openGroup(page);
    const cleanUp = cleanUpAfter(page);
    const caption = `Held upright ${Date.now()}`;
    try {
      await page.goto(photosPage(group, animal));
      await choose(page, 'Add photos', [asFile(onItsSide(await jpeg(page, 640, 480)))]);
      const sheet = page.getByRole('dialog', { name: `New photo · ${animal.name}` });
      await sheet.getByLabel('Caption').fill(caption);
      await sheet.getByRole('button', { name: 'Upload photo' }).click();
      await expect(page.getByRole('status').filter({ hasText: `Photo added to ${animal.name}.` })).toBeVisible();

      const image = (await stored(page, group, animal)).find((i) => i.caption === caption)!;
      expect(image.width).toBeLessThan(image.height);
      // The pixels are turned too: the red quarter went from the top left to
      // the top right.
      const colors = await page.evaluate(async (url) => {
        const picture = new Image();
        picture.src = url;
        await picture.decode();
        const canvas = document.createElement('canvas');
        canvas.width = picture.naturalWidth;
        canvas.height = picture.naturalHeight;
        const context = canvas.getContext('2d')!;
        context.drawImage(picture, 0, 0);
        return [0.25, 0.75].map((x) => {
          const [red, , blue] = context.getImageData(canvas.width * x, canvas.height * 0.25, 1, 1).data;
          return red > blue ? 'red' : 'blue';
        });
      }, image.image_url);
      expect(colors).toEqual(['blue', 'red']);
    } finally {
      await cleanUp();
    }
  });

  test('a photo that fails to upload is kept over a reload, and can be tried again', async ({ page }) => {
    const { group, animals: [, , animal] } = await openGroup(page);
    const cleanUp = cleanUpAfter(page);
    const caption = `No signal ${Date.now()}`;
    try {
      await page.route(UPLOADS, (route) => (route.request().method() === 'POST' ? route.abort() : route.fallback()));
      await page.goto(photosPage(group, animal));
      await choose(page, 'Add photos', [asFile(await jpeg(page, 600, 800))]);
      const sheet = page.getByRole('dialog', { name: `New photo · ${animal.name}` });
      await sheet.getByLabel('Caption').fill(caption);
      await sheet.getByRole('button', { name: 'Upload photo' }).click();

      const failed = page.getByRole('alert').filter({ hasText: 'kept on this phone' });
      const tile = page.getByRole('list', { name: 'Photos and videos' }).getByRole('listitem').filter({ has: page.getByRole('img', { name: caption }) });
      await expect(failed).toContainText('The connection dropped.');
      await expect(failed).toContainText('Your photo and caption are kept on this phone until it goes through.');
      await expect(tile).toContainText('Not uploaded');

      await page.reload();
      await expect(failed).toContainText('The app was closed before it went through.');
      await expect(failed).toContainText('are kept on this phone');
      await expect(tile).toContainText('Not uploaded');
      expect((await stored(page, group, animal)).filter((i) => i.caption === caption)).toHaveLength(0);

      await page.unroute(UPLOADS);
      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByRole('status').filter({ hasText: `Photo added to ${animal.name}.` })).toBeVisible();
      await expect(failed).toBeHidden();
      await expect(tile.getByRole('button', { name: caption })).toBeVisible();
      await expect(tile).not.toContainText('Not uploaded');
      expect((await stored(page, group, animal)).filter((i) => i.caption === caption)).toHaveLength(1);

      // It is no longer kept, so it doesn't come back.
      await page.reload();
      await expect(tile.getByRole('button', { name: caption })).toBeVisible();
      await expect(tile).toHaveCount(1);
      await expect(failed).toBeHidden();
    } finally {
      await cleanUp();
    }
  });

  test('a photo is there once when only the answer got lost', async ({ page }) => {
    const { group, animals: [, , animal] } = await openGroup(page);
    const cleanUp = cleanUpAfter(page);
    const caption = `Lost answer ${Date.now()}`;
    try {
      await page.route(UPLOADS, async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fetch();
        return route.abort();
      });
      await page.goto(photosPage(group, animal));
      await choose(page, 'Add photos', [asFile(await jpeg(page, 600, 800))]);
      const sheet = page.getByRole('dialog', { name: `New photo · ${animal.name}` });
      await sheet.getByLabel('Caption').fill(caption);
      await sheet.getByRole('button', { name: 'Upload photo' }).click();
      const failed = page.getByRole('alert').filter({ hasText: 'kept on this phone' });
      await expect(failed).toContainText('The connection dropped.');
      expect((await stored(page, group, animal)).filter((i) => i.caption === caption)).toHaveLength(1);

      await page.unroute(UPLOADS);
      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByRole('status').filter({ hasText: `Photo added to ${animal.name}.` })).toBeVisible();
      expect((await stored(page, group, animal)).filter((i) => i.caption === caption)).toHaveLength(1);
    } finally {
      await cleanUp();
    }
  });

  test("other people's photos don't stay on the device for more than 30 days", async ({ page }) => {
    const { group, animals: [animal] } = await openGroup(page);
    const inStore = (add: [string, string, number][]) => page.evaluate((add) => new Promise<string[]>((resolve, reject) => {
      const request = indexedDB.open('unsentPhotos', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'id' });
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const store = request.result.transaction('photos', 'readwrite').objectStore('photos');
        for (const [id, publicId, days] of add) store.put({ id, publicId, addedAt: Date.now() - days * 24 * 60 * 60 * 1000 });
        const ids = store.getAllKeys();
        ids.onsuccess = () => {
          request.result.close();
          resolve(ids.result as string[]);
        };
      };
    }), add);
    await inStore([['old', 'someone-else', 31], ['recent', 'someone-else', 29]]);
    await page.goto(photosPage(group, animal));
    await expect.poll(() => inStore([])).toEqual(['recent']);
  });

  test('a session is saved when one of its photos fails, which can be tried again', async ({ page }) => {
    const { group, animals: [animal] } = await openGroup(page);
    const cleanUp = cleanUpAfter(page);
    const outcome = `Two pictures ${Date.now()}`;
    let sent = 0;
    try {
      await page.route(UPLOADS, (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        sent += 1;
        return sent === 2 ? route.abort() : route.fallback();
      });
      await page.goto(`/groups/${group}/animals/${animal.id}/view`);
      await page.getByRole('button', { name: 'Log a session' }).click();
      const sheet = page.getByRole('dialog', { name: 'Log a session' });
      await sheet.getByLabel('How did it go?').fill(outcome);
      await choose(page, 'Add photos', [asFile(await jpeg(page, 800, 500), 'one.jpg'), asFile(await jpeg(page, 500, 800), 'two.jpg')]);
      await expect(sheet.getByRole('img', { name: /^Photo \d$/ })).toHaveCount(2);
      await expect(sheet.getByRole('checkbox', { name: `Also add to ${animal.name}'s photos` })).toBeChecked();
      await sheet.getByRole('button', { name: 'Save session' }).click();

      await expect(page.getByText(`Saved, but the photo didn't upload. Try again on ${animal.name}'s photos page.`)).toBeVisible();
      await expect(sheet).toBeHidden();
      const note = page.getByRole('region', { name: 'Notes' }).getByRole('article').filter({ hasText: outcome });
      const shown = note.getByRole('img', { name: 'Photo of this note' });
      await expect(shown).toBeVisible();
      const first = (await shown.getAttribute('src'))!;
      // The first one, which is wider than tall.
      const size = await sizeOf(page, first);
      expect(size.width).toBeGreaterThan(size.height);

      await page.getByRole('navigation', { name: animal.name }).getByRole('link', { name: /^Photos/ }).click();
      // The toast that says so after a session is an alert too.
      const failed = page.getByRole('alert').filter({ hasText: 'kept on this phone' });
      await expect(failed).toContainText('The connection dropped.');
      const tiles = page.getByRole('list', { name: 'Photos and videos' });
      await expect(tiles.locator(`img[src="${first}"]`)).toBeVisible();
      await expect(tiles.getByRole('listitem').filter({ hasText: 'Not uploaded' })).toHaveCount(1);

      await failed.getByRole('button', { name: 'Try again' }).click();
      await expect(page.getByRole('status').filter({ hasText: `Photo added to ${animal.name}.` })).toBeVisible();
      await expect(tiles.getByText('Not uploaded')).toHaveCount(0);
      expect(sent).toBe(3);
    } finally {
      await cleanUp();
    }
  });
});

test.describe('new look: photos on a desktop', () => {
  test.use({ viewport: DESKTOP });

  test('a dropped photo is uploaded and shown in its own shape', async ({ page }) => {
    const { group, animals: [, animal] } = await openGroup(page);
    const cleanUp = cleanUpAfter(page);
    const caption = `Dropped here ${Date.now()}`;
    try {
      await page.goto(photosPage(group, animal));
      await expect(page.getByText('Drop photos here')).toBeVisible();
      const data = (await jpeg(page, 400, 700)).toString('base64');
      const transfer = await page.evaluateHandle((data) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], 'tall.jpg', { type: 'image/jpeg' }));
        return transfer;
      }, data);
      const target = page.getByRole('heading', { level: 1, name: animal.name });
      await target.dispatchEvent('dragenter', { dataTransfer: transfer });
      await expect(page.getByText('Let go to add them')).toBeVisible();
      await target.dispatchEvent('dragover', { dataTransfer: transfer });
      await target.dispatchEvent('drop', { dataTransfer: transfer });

      const dialog = page.getByRole('dialog', { name: `New photo · ${animal.name}` });
      await expect(dialog.getByRole('img', { name: 'Your photo' })).toBeVisible();
      await dialog.getByLabel('Caption').fill(caption);
      await dialog.getByRole('button', { name: 'Upload photo' }).click();
      await expect(page.getByRole('status').filter({ hasText: `Photo added to ${animal.name}.` })).toBeVisible();

      const image = (await stored(page, group, animal)).find((i) => i.caption === caption)!;
      expect(image.width / image.height).toBeCloseTo(4 / 7, 2);
      const tile = page.getByRole('group', { name: 'Photos and videos' }).getByRole('img', { name: caption });
      await expect(tile).toBeVisible();
      const box = (await tile.boundingBox())!;
      expect(box.width / box.height).toBeCloseTo(4 / 7, 1);

      await tile.click();
      await expect(page).toHaveURL(new RegExp(`\\?photo=${image.id}$`));
      await expect(viewer(page).getByRole('img', { name: caption })).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
      await expect(viewer(page)).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`${photosPage(group, animal)}$`));
    } finally {
      await cleanUp();
    }
  });
});

test("new look: with the switch off, the photos address has today's gallery", async ({ page }) => {
  const { group, animals: [animal] } = await openGroup(page);
  const tabs = page.getByRole('navigation', { name: animal.name });
  await page.goto(photosPage(group, animal));
  await expect(tabs).toBeVisible();

  await toggleNewLook(page, false);
  await page.goto(photosPage(group, animal));
  await expect(page.getByRole('heading', { level: 1, name: `${animal.name}'s Photos` })).toBeVisible();
  await expect(page.getByRole('button', { name: '+ Upload Media' })).toBeVisible();
  await expect(tabs).toHaveCount(0);
});
