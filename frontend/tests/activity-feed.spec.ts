import { testUsers } from './helpers/auth';
import { test, expect, openAs, type Data } from './helpers/data';

/** A group's feed in today's look, against the real API. The new look's is in new-look-home. */

// Deletes the announcement with this title when the test is over, if it is still there.
const removeAfterwards = (data: Data, title: string) => data.afterwards(async () => {
  const updates: { id: number; title: string }[] = await data.asAdmin('GET', `/groups/${data.modsquad}/updates`);
  for (const { id } of updates.filter((update) => update.title === title)) {
    await data.asAdmin('DELETE', `/groups/${data.modsquad}/updates/${id}`);
  }
});

test('a volunteer goes from a note in the feed to the animal it is about', async ({ page, data }) => {
  const volunteer = await data.person();
  const animal = await data.animal();
  const note = data.unique('Good walk ');
  await data.note(animal, note);

  for (const link of [animal.name, `View ${animal.name}'s Profile →`]) {
    await openAs(page, volunteer, `/groups/${data.modsquad}`);
    await page.getByRole('link', { name: link, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/groups/${data.modsquad}/animals/${animal.id}/view$`));
    await expect(page.getByRole('heading', { name: animal.name, exact: true })).toBeVisible();
    await expect(page.getByText(note)).toBeVisible();
  }
});

test('the feed can show more than its first page', async ({ page, data }) => {
  await openAs(page, await data.person(), `/groups/${data.modsquad}`);
  // The seeded animals alone have more notes than fit on two pages.
  const cards = page.locator('.activity-card');
  await expect(cards).toHaveCount(20);
  await expect(page.getByText(/^Showing 20 of \d+$/)).toBeVisible();
  await page.getByRole('button', { name: 'Load More Activity' }).click();
  await expect(cards).toHaveCount(40);
  await expect(page.getByText(/^Showing 40 of \d+$/)).toBeVisible();
});

test('a group admin announces something, finds it with the filter and deletes it', async ({ page, data }) => {
  const title = data.unique('Yard closed ');
  removeAfterwards(data, title);
  const note = data.unique('Good walk ');
  await data.note(await data.animal(), note);

  await openAs(page, testUsers.groupAdmin, `/groups/${data.modsquad}`);
  await page.getByRole('button', { name: 'Announcement', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Post Announcement' });
  const post = form.getByRole('button', { name: /^post/i });
  await form.getByLabel(/^title/i).fill(title);
  await expect(post).toBeDisabled();
  await form.getByLabel(/^(content|message)/i).fill('Use the side gate.');
  await post.click();
  await expect(form).toBeHidden();

  const announcement = page.getByRole('heading', { name: title });
  await expect(announcement).toBeVisible();
  await expect(page.getByText(note)).toBeVisible();

  const filter = page.getByLabel('Filter activity by type');
  await filter.selectOption('comments');
  await expect(page.getByText(note)).toBeVisible();
  await expect(announcement).toBeHidden();
  await filter.selectOption('announcements');
  await expect(announcement).toBeVisible();
  await expect(page.getByText(note)).toBeHidden();

  await page.getByRole('button', { name: `Delete announcement: ${title}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^delete/i }).click();
  await expect(announcement).toBeHidden();
  await page.reload();
  await expect(page.locator('.activity-card').first()).toBeVisible();
  await expect(announcement).toBeHidden();
});

test('a volunteer cannot post or delete announcements', async ({ page, data }) => {
  const title = data.unique('Yard closed ');
  removeAfterwards(data, title);
  await data.asAdmin('POST', `/groups/${data.modsquad}/updates`, { data: { title, content: 'Use the side gate.' } });
  await openAs(page, await data.person(), `/groups/${data.modsquad}`);
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Announcement', exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: `Delete announcement: ${title}` })).toBeHidden();
});
