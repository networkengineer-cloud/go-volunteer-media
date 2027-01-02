import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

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
