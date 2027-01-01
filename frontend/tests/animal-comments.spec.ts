import { test, expect, openAs } from './helpers/data';

/** An animal's page in today's look: finding the way back and reading its notes. */

test('the breadcrumb leads back to the group\'s animals', async ({ page, data }) => {
  const animal = await data.animal();
  await openAs(page, await data.person(), `/groups/${data.modsquad}/animals/${animal.id}/view`);
  const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(breadcrumb.getByText(animal.name)).toBeVisible();
  await breadcrumb.getByRole('link', { name: 'Animals' }).click();
  await expect(page).toHaveURL(new RegExp(`/groups/${data.modsquad}\\?view=animals$`));
  await expect(page.getByRole('tab', { name: /^Animals/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: animal.name })).toBeVisible();
});

test('notes come in pages, can be turned around and filtered by tag', async ({ page, data }) => {
  const animal = await data.animal();
  const tags: { id: number; name: string }[] = await data.asAdmin('GET', `/groups/${data.modsquad}/comment-tags`);
  const medical = tags.find(({ name }) => name === 'medical')!;
  for (let i = 1; i <= 12; i++) await data.note(animal, `Walk number ${i}.`, i === 3 ? [medical.id] : []);

  await openAs(page, await data.person(), `/groups/${data.modsquad}/animals/${animal.id}/view`);
  const notes = page.getByText(/^Walk number \d+\.$/);
  const numbers = async () => (await notes.allTextContents()).map((text) => Number(text.match(/\d+/)![0]));
  const from = (first: number, last: number) =>
    Array.from({ length: Math.abs(last - first) + 1 }, (_, i) => first + Math.sign(last - first) * i);

  await expect(page.getByText('Showing 10 of 12 comments')).toBeVisible();
  expect(await numbers()).toEqual(from(12, 3));
  const more = page.getByRole('button', { name: 'Load more comments' });
  await more.click();
  await expect(page.getByText('Showing 12 of 12 comments')).toBeVisible();
  expect(await numbers()).toEqual(from(12, 1));
  await expect(more).toBeHidden();

  await page.getByRole('button', { name: 'Sort comments oldest first' }).click();
  await expect(page.getByText('Showing 10 of 12 comments')).toBeVisible();
  await expect.poll(numbers).toEqual(from(1, 10));

  const filter = page.getByRole('button', { name: 'Filter by medical' });
  await filter.click();
  await expect(page.getByText('Showing 1 of 1 comment', { exact: true })).toBeVisible();
  expect(await numbers()).toEqual([3]);
  await filter.click();
  await expect(page.getByText('Showing 10 of 12 comments')).toBeVisible();
});
