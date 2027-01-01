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

test('a volunteer writes a note with a tag of the group\'s own, after taking another off again', async ({ page, data }) => {
  const animal = await data.animal();
  const tags = [data.unique('leash'), data.unique('toys')];
  for (const name of tags) {
    const { id } = await data.asAdmin('POST', `/groups/${data.modsquad}/comment-tags`, { data: { name, color: '#006b54' } });
    data.afterwards(() => data.asAdmin('DELETE', `/groups/${data.modsquad}/comment-tags/${id}`));
  }
  await data.note(animal, 'Without a tag.');

  await openAs(page, await data.person(), `/groups/${data.modsquad}/animals/${animal.id}/view`);
  await page.getByRole('button', { name: 'Switch to quick note mode' }).click();
  await page.getByLabel('Comment text').fill('Pulls a little.');
  await page.getByText('Additional Tags').click();
  for (const name of tags) await page.getByRole('checkbox', { name }).check();
  await page.getByRole('button', { name: `Remove ${tags[1]} tag` }).click();
  await expect(page.getByRole('checkbox', { name: tags[1] })).not.toBeChecked();
  await page.getByRole('button', { name: /^Post/ }).click();
  await expect(page.getByText('Showing 2 of 2 comments')).toBeVisible();

  await page.getByRole('button', { name: `Filter by ${tags[0]}` }).click();
  await expect(page.getByText('Showing 1 of 1 comment', { exact: true })).toBeVisible();
  await expect(page.getByText('Pulls a little.')).toBeVisible();
  const { comments } = await data.asAdmin('GET', `/groups/${data.modsquad}/animals/${animal.id}/comments?limit=10`);
  expect(comments.find(({ content }: { content: string }) => content === 'Pulls a little.').tags.map(({ name }: { name: string }) => name)).toEqual([tags[0]]);
});
