import { test, expect, openAs } from './helpers/data';

/**
 * Finding animals on a group's page in today's look, against the real API. That typing
 * doesn't send a request for every letter is in GroupPage.test.tsx.
 */

// The page is wider than a phone.
test.use({ viewport: { width: 1280, height: 800 } });

test('a volunteer filters a group\'s animals by status and name', async ({ page, data }) => {
  const name = data.unique('Zz Filter ');
  for (const status of ['available', 'bite_quarantine', 'foster', 'archived']) await data.animal({ name: `${name} ${status}`, status });
  await openAs(page, await data.person(), `/groups/${data.modsquad}?view=animals`);
  // The server lists them in no particular order.
  const shown = (statuses: string[]) =>
    expect.poll(async () => (await page.getByRole('link', { name: `View ${name}` }).getByRole('heading').allTextContents()).sort())
      .toEqual(statuses.map((status) => `${name} ${status}`));
  const status = page.getByLabel('Filter animals by status');

  // By default only the ones at the shelter.
  await shown(['available', 'bite_quarantine']);
  await status.selectOption('Foster');
  await shown(['foster']);
  await status.selectOption('Archived');
  await shown(['archived']);
  await status.selectOption('All Animals');
  await shown(['archived', 'available', 'bite_quarantine', 'foster']);

  // In any case, and together with the status.
  const search = page.getByLabel('Search animals by name');
  await search.fill(`${name} F`.toLowerCase());
  await shown(['foster']);
  await status.selectOption('Available Only');
  await expect(page.getByText('No animals match your filters')).toBeVisible();
  await page.getByRole('button', { name: 'Clear Filters' }).click();
  await expect(search).toHaveValue('');
  await shown(['available', 'bite_quarantine']);
});
