import { readFile } from 'node:fs/promises';
import { type Locator, type Page } from '@playwright/test';
import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

/**
 * Changing many animals at once in today's look, against the real API. More is in
 * BulkEditAnimalsPage.test.tsx, and the new look's in new-look-admin-animals.
 */

test('a group admin changes the status of two animals at once', async ({ page, data }) => {
  const name = data.unique('Zz Bulk ');
  const [first, second, other] = [await data.animal({ name: `${name} A` }), await data.animal({ name: `${name} B` }), await data.animal({ name: `${name} C` })];
  await openAs(page, testUsers.groupAdmin, '/admin/animals');
  await page.getByLabel('Search Name').fill(name);
  await page.getByRole('button', { name: 'Table view' }).click();
  const row = (animal: { name: string }) => page.getByRole('row', { name: animal.name });
  await expect(page.getByRole('row')).toHaveCount(4); // with the header
  await row(first).getByRole('checkbox').check();
  await row(second).getByRole('checkbox').check();
  await expect(page.getByText('2 animals selected')).toBeVisible();

  const bar = page.locator('.bulk-actions-bar');
  await bar.getByRole('combobox').selectOption('Change Status');
  await bar.getByRole('combobox').last().selectOption('Under Vet Care');
  await bar.getByRole('button', { name: 'Apply Changes' }).click();
  await expect(bar).toBeHidden();

  const status = async ({ id }: { id: number }) => (await data.asAdmin('GET', `/groups/${data.modsquad}/animals/${id}`)).status;
  expect([await status(first), await status(second), await status(other)]).toEqual(['under_vet_care', 'under_vet_care', 'available']);
});

test('a volunteer can\'t open the page', async ({ page, data }) => {
  await openAs(page, await data.person(), '/admin/animals');
  await expect(page).not.toHaveURL(/admin/);
  await expect(page.getByRole('heading', { name: 'Bulk Animal Management' })).toHaveCount(0);
});

/** Downloads a file with a button, and gives its name and text. */
async function download(page: Page, button: Locator) {
  const downloading = page.waitForEvent('download');
  await button.click();
  const file = await downloading;
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), 'utf8') };
}

test('a site admin exports the animals and the notes of one group', async ({ page, data }) => {
  const here = await data.animal();
  const note = data.unique('Good walk ');
  await data.note(here, note);
  const { id: otherGroup } = await data.group();
  const elsewhere = { name: data.unique('Zz Elsewhere '), note: data.unique('Good nap ') };
  const other = await data.asAdmin('POST', `/groups/${otherGroup}/animals`, { data: { name: elsewhere.name, species: 'Dog', status: 'available' } });
  data.afterwards(() => data.asAdmin('DELETE', `/groups/${otherGroup}/animals/${other.id}`));
  await data.asAdmin('POST', `/groups/${otherGroup}/animals/${other.id}/comments`, { data: { content: elsewhere.note } });

  await openAs(page, testUsers.admin, '/admin/animals');
  const animals = page.getByRole('button', { name: 'Export Animals' });
  const notes = page.getByRole('button', { name: 'Export Comments' });
  const everything = await download(page, animals);
  expect(everything.name).toBe('animals.csv');
  expect(everything.text).toContain(here.name);
  expect(everything.text).toContain(elsewhere.name);

  await page.getByLabel('Group', { exact: true }).selectOption(String(data.modsquad));
  await expect(page.getByText(elsewhere.name)).toHaveCount(0);
  const ofGroup = await download(page, animals);
  expect(ofGroup.text).toContain(here.name);
  expect(ofGroup.text).not.toContain(elsewhere.name);
  const notesOfGroup = await download(page, notes);
  expect(notesOfGroup.name).toBe('animal-comments.csv');
  expect(notesOfGroup.text).toContain(note);
  expect(notesOfGroup.text).not.toContain(elsewhere.note);
});

test('a site admin exports the notes of one animal, only those with a tag', async ({ page, data }) => {
  const [tag]: { id: number; name: string }[] = await data.asAdmin('GET', `/groups/${data.modsquad}/comment-tags`);
  const animal = await data.animal();
  await data.note(animal, 'Good walk.', [tag.id]);
  await data.note(animal, 'Good nap.');
  await openAs(page, testUsers.admin, `/groups/${data.modsquad}/animals/${animal.id}/view`);
  const button = page.getByRole('button', { name: 'Export Comments' });
  const all = await download(page, button);
  expect(all.name).toBe(`${animal.name}-comments.csv`);
  expect(all.text).toContain('Good walk.');
  expect(all.text).toContain('Good nap.');

  await page.getByRole('button', { name: `Filter by ${tag.name}` }).click();
  await expect(page.getByText('Good nap.')).toHaveCount(0);
  const tagged = await download(page, button);
  expect(tagged.name).toBe(`${animal.name}-comments-filtered-${tag.name}.csv`);
  expect(tagged.text).toContain('Good walk.');
  expect(tagged.text).not.toContain('Good nap.');
});

// The API refuses them, so the buttons only led to an error.
test('a group admin gets no buttons to export or import', async ({ page }) => {
  await openAs(page, testUsers.groupAdmin, '/admin/animals');
  await expect(page.getByRole('button', { name: 'Table view' })).toBeVisible();
  await expect(page.getByRole('button', { name: /export|import/i })).toHaveCount(0);
});
