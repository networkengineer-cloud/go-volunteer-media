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
