import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';
import { picture } from './helpers/picture';

/**
 * Editing an animal in today's look, against the real API. More of the form is in
 * AnimalForm.test.tsx, and the new look's in new-look-animal-form.
 */

test('Cancel leaves the animal as it was', async ({ page, data }) => {
  const animal = await data.animal();
  await openAs(page, testUsers.groupAdmin, `/groups/${data.modsquad}/animals/${animal.id}`);
  const name = page.getByLabel(/^name/i);
  await expect(name).toHaveValue(animal.name);
  await name.fill('Somebody else');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${data.modsquad}$`));
  expect((await data.asAdmin('GET', `/groups/${data.modsquad}/animals/${animal.id}`)).name).toBe(animal.name);
});

test('a bite quarantine is saved with what happened', async ({ page, data }) => {
  const animal = await data.animal();
  await openAs(page, testUsers.groupAdmin, `/groups/${data.modsquad}/animals/${animal.id}`);
  await expect(page.getByLabel(/^name/i)).toHaveValue(animal.name);
  await page.locator('#status').selectOption('bite_quarantine');
  const update = page.getByRole('button', { name: 'Update Animal' });
  await update.click();

  // Nothing is saved until the dialog is filled in, and Escape goes back to the form.
  const dialog = page.getByRole('dialog', { name: /Bite Quarantine/ });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect((await data.asAdmin('GET', `/groups/${data.modsquad}/animals/${animal.id}`)).status).toBe('available');

  await update.click();
  const save = dialog.getByRole('button', { name: /^Save/ });
  await expect(save).toBeDisabled();
  const context = dialog.locator('#quarantine-context');
  await context.click();
  await page.keyboard.type('Nipped a hand at the gate.'); // key by key: the field must keep the focus
  await expect(context).toHaveValue('Nipped a hand at the gate.');
  await expect(context).toBeFocused();
  await save.click();
  await expect(dialog).toBeHidden();

  await expect.poll(async () => (await data.asAdmin('GET', `/groups/${data.modsquad}/animals/${animal.id}`)).status).toBe('bite_quarantine');
  await page.goto(`/groups/${data.modsquad}/animals/${animal.id}/view`);
  await expect(page.getByText('Nipped a hand at the gate.').first()).toBeVisible();
});

test('an animal that came back from Archived is on the list again, marked as returned', async ({ page, data }) => {
  const animal = await data.animal({ status: 'archived' });
  const namesake = await data.animal({ name: animal.name.toUpperCase() });
  await openAs(page, testUsers.groupAdmin, `/groups/${data.modsquad}/animals/${animal.id}`);
  await expect(page.getByLabel(/^name/i)).toHaveValue(animal.name);
  await expect(page.getByRole('alert').filter({ hasText: 'Name Collision Detected' })).toContainText(`(ID: ${namesake.id})`);

  await page.getByLabel('Previously adopted & returned to shelter').check();
  await page.locator('#status').selectOption('available');
  await page.getByRole('dialog', { name: 'Confirm Status Change' }).getByRole('button', { name: 'Confirm Change' }).click();
  await page.getByRole('button', { name: 'Update Animal' }).click();
  await expect.poll(async () => (await data.asAdmin('GET', `/groups/${data.modsquad}/animals/${animal.id}`)).status).toBe('available');

  await page.goto(`/groups/${data.modsquad}?view=animals`);
  const card = page.getByRole('link', { name: `View ${animal.name}`, exact: true });
  await expect(card.getByText('Returned', { exact: true })).toBeVisible();
  await expect(card.getByText('1 of 2')).toBeVisible();
  await expect(page.getByRole('link', { name: `View ${namesake.name}`, exact: true }).getByText('2 of 2')).toBeVisible();
});

test('a photo is added, and another kind of file is refused', async ({ page, data }) => {
  const animal = await data.animal();
  const path = `/groups/${data.modsquad}/animals/${animal.id}`;
  await openAs(page, testUsers.groupAdmin, path);
  await expect(page.getByLabel(/^name/i)).toHaveValue(animal.name);
  const file = page.getByLabel('Upload animal image');
  const editor = page.getByRole('button', { name: 'Save & Upload' });

  await file.setInputFiles({ name: 'rex.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  await expect(page.getByText('Please select an image file (JPG, PNG, or GIF)')).toBeVisible();
  await expect(editor).toBeHidden();

  await file.setInputFiles({ name: 'rex.png', mimeType: 'image/png', buffer: await picture(page, 'tan') });
  await editor.click();
  const preview = page.getByRole('img', { name: 'Current profile picture' });
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  const url = await preview.getAttribute('src');
  await page.getByRole('button', { name: 'Update Animal' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${data.modsquad}$`));
  expect((await data.asAdmin('GET', path)).image_url).toBe(url);
});

test('a new status that couldn\'t be saved stays in the form, to save it again', async ({ page, data }) => {
  const animal = await data.animal({ status: 'archived' });
  const path = `/groups/${data.modsquad}/animals/${animal.id}`;
  await openAs(page, testUsers.groupAdmin, path);
  await expect(page.getByLabel(/^name/i)).toHaveValue(animal.name);
  await page.locator('#status').selectOption('available');
  await page.getByRole('dialog', { name: 'Confirm Status Change' }).getByRole('button', { name: 'Confirm Change' }).click();

  let refused = 0;
  await page.route(`**/api${path}`, (route) => {
    if (route.request().method() !== 'PUT' || refused) return route.fallback();
    refused += 1;
    return route.fulfill({ status: 500, json: { error: 'The server is busy' } });
  });
  const update = page.getByRole('button', { name: 'Update Animal' });
  await update.click();
  await expect(page.getByText('The server is busy')).toBeVisible();
  await expect(page.locator('#status')).toHaveValue('available');
  expect((await data.asAdmin('GET', path)).status).toBe('archived');

  await update.click();
  await expect(page).toHaveURL(new RegExp(`/groups/${data.modsquad}$`));
  expect((await data.asAdmin('GET', path)).status).toBe('available');
});
