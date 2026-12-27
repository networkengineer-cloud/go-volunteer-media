import { readFileSync } from 'node:fs';
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { loginAsGroupAdmin, testUsers } from './helpers/auth';

/**
 * Adding, editing and deleting an animal in the new look, against the real API.
 *
 * A test makes the animals it needs, and they are deleted again afterwards, as
 * are the two scripts made for this file.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };
const PROTOCOL = readFileSync(new URL('./fixtures/protocol.pdf', import.meta.url));

// In every name made here, so that the cleanup finds them.
const RUN = `${Date.now()}${Math.floor(Math.random() * 1000)}`;

interface Named { id: number; name: string }
interface Script { id: number; title: string }
interface Animal extends Named {
  status: string;
  scripts?: Script[];
  tags?: Named[];
  protocol_document_url?: string;
}

let api: { headers: { Authorization: string } };
let group: number;
let tag: Named;
let scripts: [Script, Script];

// One worker for the file, so that the scripts are made and removed once.
test.describe.configure({ mode: 'default' });

test.beforeAll(async ({ request }) => {
  const signIn = async (data: { username: string; password: string }) => {
    const response = await request.post('/api/login', { data });
    expect(response.ok()).toBe(true);
    return { headers: { Authorization: `Bearer ${(await response.json()).token}` } };
  };
  api = await signIn(testUsers.groupAdmin);

  const groups = await (await request.get('/api/groups', api)).json();
  const modsquad = groups.find(({ name }: Named) => name === 'modsquad');
  group = modsquad.id;
  if (!modsquad.has_protocols) {
    const { name, description, image_url, hero_image_url, groupme_bot_id, groupme_enabled } = modsquad;
    const response = await request.put(`/api/admin/groups/${group}`, {
      ...(await signIn(testUsers.admin)),
      data: { name, description, image_url, hero_image_url, groupme_bot_id, groupme_enabled, has_protocols: true },
    });
    expect(response.ok()).toBe(true);
  }
  [tag] = await (await request.get(`/api/groups/${group}/animal-tags`, api)).json();

  const makeScript = async (title: string): Promise<Script> => {
    const response = await request.post(`/api/groups/${group}/scripts`, {
      ...api,
      multipart: { title, description: 'Made by a test.', file: { name: 'protocol.pdf', mimeType: 'application/pdf', buffer: PROTOCOL } },
    });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  scripts = [await makeScript(`Form script A ${RUN}`), await makeScript(`Form script B ${RUN}`)];
});

test.afterAll(async ({ request }) => {
  for (const { id } of scripts ?? []) {
    expect((await request.delete(`/api/groups/${group}/scripts/${id}`, api)).ok()).toBe(true);
  }
});

test.afterEach(async ({ page, request }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  for (const { id } of await animalsNamed(request, RUN)) {
    // The notes first, or they stay in the group's feed.
    const { comments } = await (await request.get(`/api/groups/${group}/animals/${id}/comments?limit=100`, api)).json();
    for (const comment of comments ?? []) {
      expect((await request.delete(`/api/groups/${group}/animals/${id}/comments/${comment.id}`, api)).ok()).toBe(true);
    }
    expect((await request.delete(`/api/groups/${group}/animals/${id}`, api)).ok()).toBe(true);
  }
});

// Sorts after the seeded animals, which other specs pick from the top.
const animalName = (what: string) => `Zz ${what} ${RUN}`;

async function animalsNamed(request: APIRequestContext, part: string): Promise<Animal[]> {
  const response = await request.get(`/api/groups/${group}/animals?status=all&name=${encodeURIComponent(part)}`, api);
  expect(response.ok()).toBe(true);
  return response.json();
}

async function makeAnimal(request: APIRequestContext, name: string): Promise<number> {
  const response = await request.post(`/api/groups/${group}/animals`, {
    ...api,
    data: { name, species: 'Dog', breed: 'Mix', age: 2, status: 'available' },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).id;
}

async function getAnimal(request: APIRequestContext, id: number): Promise<Animal> {
  const response = await request.get(`/api/groups/${group}/animals/${id}`, api);
  expect(response.ok()).toBe(true);
  return response.json();
}

const scriptIds = async (request: APIRequestContext, id: number) =>
  ((await getAnimal(request, id)).scripts ?? []).map((script) => script.id).sort((a, b) => a - b);

// Signs in as a group admin with the new look on.
async function openNewLook(page: Page) {
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: true } });
  });
  await loginAsGroupAdmin(page);
  await page.goto('/settings');
  const toggle = page.getByRole('checkbox', { name: 'Try the new look' });
  await page.locator('label.toggle', { has: toggle }).click();
  await expect(toggle).toBeChecked();
}

const animalsList = () => `/groups/${group}?view=animals`;
const formPage = (id: number) => `/groups/${group}/animals/${id}`;
const animalPage = (id: number) => `/groups/${group}/animals/${id}/view`;

async function chooseScript(page: Page, script: Script) {
  await page.getByRole('button', { name: 'Choose scripts' }).click();
  const sheet = page.getByRole('dialog', { name: /^Choose scripts/ });
  await sheet.getByRole('checkbox', { name: script.title }).check();
  await sheet.getByRole('button', { name: /^Use \d+ scripts?$/ }).click();
  await expect(sheet).toBeHidden();
}

async function pickFile(page: Page, button: string, file: string | { name: string; mimeType: string; buffer: Buffer }) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button }).click();
  await (await chooser).setFiles(file);
}

async function png(page: Page): Promise<Buffer> {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 90;
    const context = canvas.getContext('2d')!;
    context.fillStyle = 'teal';
    context.fillRect(0, 0, 120, 90);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return Buffer.from(data, 'base64');
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('new look: the animal form on a phone', () => {
  test.use({ viewport: PHONE });

  test('an animal is added with a tag, a script, a protocol and a photo', async ({ page, request }) => {
    const name = animalName('Added');
    await openNewLook(page);
    await page.goto(animalsList());
    await page.getByRole('link', { name: 'Add animal' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Add animal' })).toBeVisible();

    await page.getByRole('textbox', { name: /^Name/ }).fill(name);
    await page.getByRole('textbox', { name: 'Species' }).fill('Dog');
    await page.getByRole('textbox', { name: 'Breed' }).fill('Beagle');
    await page.getByRole('textbox', { name: 'Years' }).fill('3');
    await page.getByRole('checkbox', { name: tag.name, exact: true }).check();
    await chooseScript(page, scripts[0]);
    await expect(page.getByRole('button', { name: `Remove ${scripts[0].title}` })).toBeVisible();
    await pickFile(page, 'Add a protocol document', { name: 'protocol.pdf', mimeType: 'application/pdf', buffer: PROTOCOL });
    await expect(page.getByText('Uploads when you save.')).toBeVisible();
    await pickFile(page, 'Take or pick a photo', { name: 'photo.png', mimeType: 'image/png', buffer: await png(page) });
    await expect(page.getByRole('img', { name: 'The main photo' })).toBeVisible();

    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 320, height: 700 });
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.setViewportSize(PHONE);

    await page.getByRole('button', { name: 'Add animal' }).click();
    await expect(page).toHaveURL(animalsList());
    await page.getByRole('link', { name }).click();

    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Status and tags' })).toContainText(tag.name);
    await expect(page.getByRole('button', { name: `See ${name}'s photo` })).toBeVisible();
    await page.getByRole('navigation', { name }).getByRole('link', { name: /^Scripts/ }).click();
    const files = page.getByRole('region', { name: 'Protocol and scripts' });
    await expect(files.getByRole('button', { name: scripts[0].title })).toBeVisible();
    await expect(files.getByRole('button', { name: /protocol\.pdf/ })).toBeVisible();

    const [animal] = await animalsNamed(request, name);
    const images = await (await request.get(`/api/groups/${group}/animals/${animal.id}/images`, api)).json();
    expect(images).toEqual([expect.objectContaining({ is_profile_picture: true })]);
  });

  test('scripts that fail to save can be tried again on the new animal\'s page', async ({ page, request }) => {
    const name = animalName('Retried');
    await openNewLook(page);
    await page.route('**/api/groups/*/animals/*/scripts', (route) => route.fulfill({ status: 500, json: { error: 'Failed on purpose' } }), { times: 1 });
    await page.goto(`/groups/${group}/animals/new`);
    await page.getByRole('textbox', { name: /^Name/ }).fill(name);
    await chooseScript(page, scripts[0]);
    await page.getByRole('button', { name: 'Add animal' }).click();

    await expect(page).toHaveURL(/\/animals\/\d+\/view$/);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    const notice = page.getByText(`${name} is added, but the scripts you chose weren't saved.`);
    await expect(notice).toBeVisible();
    const [{ id }] = await animalsNamed(request, name);
    expect(await scriptIds(request, id)).toEqual([]);

    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(notice).toBeHidden();
    expect(await scriptIds(request, id)).toEqual([scripts[0].id]);

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(notice).toBeHidden();
  });
});

test.describe('new look: the animal form on desktop', () => {
  test.use({ viewport: DESKTOP });

  test('a bite quarantine starts and ends', async ({ page, request }) => {
    const name = animalName('Quarantined');
    const id = await makeAnimal(request, name);
    await openNewLook(page);
    await page.goto(formPage(id));
    const status = page.getByRole('combobox', { name: 'Status' });
    const save = page.getByRole('button', { name: 'Save changes' });

    await status.selectOption({ label: 'Bite quarantine' });
    await expect(page.getByLabel(/^Bite date/)).not.toHaveValue('');
    await expect(page.getByLabel('Quarantine ends')).not.toHaveValue('');
    const whatHappened = page.getByRole('textbox', { name: /^What happened/ });
    await expect(whatHappened).toBeVisible();
    await save.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Write what happened.' })).toBeVisible();
    await expect(whatHappened).toBeFocused();
    expect((await getAnimal(request, id)).status).toBe('available');

    await whatHappened.fill('Nipped a hand at the gate.');
    await save.click();
    await expect(page).toHaveURL(animalPage(id));
    await expect(page.getByRole('region', { name: /^Bite quarantine until/ })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Notes' }).getByRole('article')).toContainText('BITE QUARANTINE');

    await page.getByRole('link', { name: 'Edit details' }).click();
    await status.selectOption({ label: 'Available' });
    await save.click();
    const sheet = page.getByRole('dialog', { name: 'End bite quarantine?' });
    await sheet.getByRole('button', { name: 'End quarantine' }).click();

    await expect(page).toHaveURL(animalPage(id));
    await expect(page.getByText(/^1 past quarantine/)).toBeVisible();
    await expect(page.getByRole('region', { name: /^Bite quarantine until/ })).toBeHidden();
  });

  test('a script chosen elsewhere while the form is open is kept', async ({ page, request }) => {
    const id = await makeAnimal(request, animalName('Shared'));
    await openNewLook(page);
    await page.goto(formPage(id));
    await expect(page.getByText('None chosen yet.')).toBeVisible();

    const elsewhere = await request.put(`/api/groups/${group}/animals/${id}/scripts`, { ...api, data: { script_ids: [scripts[0].id] } });
    expect(elsewhere.ok()).toBe(true);
    await chooseScript(page, scripts[1]);
    await page.getByRole('button', { name: 'Save changes' }).click();

    await expect(page).toHaveURL(animalPage(id));
    expect(await scriptIds(request, id)).toEqual([scripts[0].id, scripts[1].id].sort((a, b) => a - b));
    const files = page.getByRole('region', { name: 'Protocol and scripts' });
    await expect(files.getByRole('button', { name: scripts[0].title })).toBeVisible();
    await expect(files.getByRole('button', { name: scripts[1].title })).toBeVisible();
  });

  test('an animal is deleted after asking', async ({ page, request }) => {
    const name = animalName('Deleted');
    const id = await makeAnimal(request, name);
    await openNewLook(page);
    await page.goto(formPage(id));
    const sheet = page.getByRole('dialog', { name: `Delete ${name}?` });

    await page.getByRole('button', { name: `Delete ${name}` }).click();
    await sheet.getByRole('button', { name: `Keep ${name}` }).click();
    await expect(sheet).toBeHidden();
    expect((await getAnimal(request, id)).name).toBe(name);

    await page.getByRole('button', { name: `Delete ${name}` }).click();
    await sheet.getByRole('button', { name: `Delete ${name}` }).click();
    await expect(page).toHaveURL(animalsList());
    expect((await request.get(`/api/groups/${group}/animals/${id}`, api)).status()).toBe(404);
  });
});

test('without the new look, adding an animal shows today\'s form', async ({ page }) => {
  await loginAsGroupAdmin(page);
  await page.goto(`/groups/${group}/animals/new`);
  await expect(page.getByRole('heading', { name: 'Add New Animal' })).toBeVisible();
});
