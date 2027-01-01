import { testUsers } from './helpers/auth';
import { test, expect, openAs } from './helpers/data';

/** Animal tags in today's look, against the real API. The new look's are in new-look-tags. */

test('an admin makes a tag, gives it to an animal, renames it and deletes it', async ({ page, data }) => {
  const animal = await data.animal();
  const [name, renamed] = [data.unique('shy'), data.unique('brave')];
  data.afterwards(async () => {
    const tags: { id: number; name: string }[] = await data.asAdmin('GET', `/groups/${data.modsquad}/animal-tags`);
    for (const { id } of tags.filter((tag) => [name, renamed].includes(tag.name))) {
      await data.asAdmin('DELETE', `/groups/${data.modsquad}/animal-tags/${id}`);
    }
  });
  const card = (tag: string) => page.locator('.tag-card', { hasText: tag });
  const openTags = async () => {
    await page.goto('/admin/animal-tags');
    await page.getByLabel('Select Group:').selectOption(String(data.modsquad));
    await expect(page.locator('.tag-card').first()).toBeVisible();
  };

  await openAs(page, testUsers.admin, '/admin/animal-tags');
  await openTags();
  await page.getByRole('button', { name: '+ Add Animal Tag' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Tag Name').fill(name);
  await dialog.getByLabel('Category').selectOption('behavior');
  await dialog.getByRole('button', { name: 'Create Tag' }).click();
  await expect(card(name)).toBeVisible();

  await page.goto(`/groups/${data.modsquad}/animals/${animal.id}`);
  await expect(page.getByLabel(/^name/i)).toHaveValue(animal.name);
  await page.getByText(name, { exact: true }).click(); // drawn over its checkbox
  await expect(page.getByRole('checkbox', { name })).toBeChecked();
  await page.getByRole('button', { name: 'Update Animal' }).click();
  await expect(page).not.toHaveURL(new RegExp(`/animals/${animal.id}$`));
  await page.goto(`/groups/${data.modsquad}/animals/${animal.id}/view`);
  await expect(page.getByText(name)).toBeVisible();

  await openTags();
  await card(name).getByRole('button', { name: 'Edit' }).click();
  await dialog.getByLabel('Tag Name').fill(renamed);
  await dialog.getByRole('button', { name: 'Update Tag' }).click();
  await expect(card(renamed)).toBeVisible();
  await expect(card(name)).toBeHidden();

  await card(renamed).getByRole('button', { name: 'Delete' }).click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(card(renamed)).toBeHidden();
  await openTags();
  await expect(card(renamed)).toBeHidden();
  await page.goto(`/groups/${data.modsquad}/animals/${animal.id}/view`);
  await expect(page.getByRole('heading', { name: animal.name, exact: true })).toBeVisible();
  await expect(page.getByText(renamed)).toBeHidden();
});
