import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

/**
 * The groups in today's look, against the real API. Their scheduling and pictures are in
 * GroupsPage.test.tsx, and the new look's page in new-look-groups.
 */

// The page is wider than a phone.
test.use({ viewport: { width: 1280, height: 800 } });

test('a site admin makes a group, changes it and deletes it', async ({ page, data }) => {
  const [name, renamed] = [data.unique('Zz Rabbits '), data.unique('Zz Hares ')];
  data.afterwards(async () => {
    const groups: { id: number; name: string }[] = await data.asAdmin('GET', '/groups');
    for (const { id } of groups.filter((group) => [name, renamed].includes(group.name))) await data.asAdmin('DELETE', `/admin/groups/${id}`);
  });
  await openAs(page, testUsers.admin, '/dashboard');
  await page.getByRole('link', { name: 'Groups', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Manage Groups' })).toBeVisible();
  const row = (group: string) => page.getByRole('row', { name: group });
  const dialog = page.getByRole('dialog');

  // Nothing is sent while the name is too short.
  await page.getByRole('button', { name: 'Add Group' }).click();
  await dialog.getByLabel('Name').fill('Z');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog.locator('#name:invalid')).toBeVisible();
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Description').fill('Long ears');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden();
  await expect(row(name)).toContainText('Long ears');

  await row(name).getByRole('button', { name: 'Edit' }).click();
  await expect(dialog.getByLabel('Description')).toHaveValue('Long ears');
  await dialog.getByLabel('Name').fill(renamed);
  await dialog.getByRole('button', { name: 'Update' }).click();
  await expect(row(renamed)).toContainText('Long ears');
  await expect(row(name)).toBeHidden();

  await row(renamed).getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(renamed)).toBeVisible();
  await row(renamed).getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(row(renamed)).toBeHidden();
  await page.reload();
  await expect(row('modsquad')).toBeVisible();
  await expect(row(renamed)).toBeHidden();
});

test('a group that can\'t be saved keeps what was typed', async ({ page }) => {
  await page.route('**/api/admin/groups', (route) => route.fulfill({ status: 500, json: { error: 'Failed to create group' } }));
  await openAs(page, testUsers.admin, '/admin/groups');
  await page.getByRole('button', { name: 'Add Group' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Rabbits');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog.getByText('Failed to create group')).toBeVisible();
  await expect(dialog.getByLabel('Name')).toHaveValue('Rabbits');
});

for (const who of ['volunteer', 'groupAdmin'] as const) {
  test(`a ${who === 'volunteer' ? 'volunteer' : 'group admin'} can't get to the page`, async ({ page }) => {
    await openAs(page, testUsers[who], '/settings');
    await expect(page.getByRole('link', { name: 'My Settings' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Groups', exact: true })).toHaveCount(0);
    await page.goto('/admin/groups');
    await expect(page).not.toHaveURL(/admin/);
  });
}
