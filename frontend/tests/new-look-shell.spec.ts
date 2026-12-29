import { test, expect, type Locator, type Page } from '@playwright/test';
import { loginAsAdmin, loginAsGroupAdmin, loginAsVolunteer } from './helpers/auth';
import { busiestGroup } from './helpers/groups';
import { turnOnNewLook } from './helpers/new-look';

/**
 * The new look's shell: the header, bottom nav, More page and desktop bar that
 * replace the navigation bar and the group page's tab strip.
 *
 * As in new-look-toggle.spec.ts, the flag is set on the real /api/me response.
 * Scheduling and scripts are switched on in the group responses the same way, so
 * every tab is there whatever the database holds.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 860 };

async function offerNewLook(page: Page, available: boolean) {
  await page.unroute('**/api/me');
  await page.route('**/api/me', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), new_look_available: available } });
  });
}

async function giveGroupsEveryTab(page: Page) {
  const everyTab = { has_protocols: true, scheduling_enabled: true };
  await page.route(/\/api\/groups(\/\d+)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: Array.isArray(body) ? body.map((group) => ({ ...group, ...everyTab })) : { ...body, ...everyTab },
    });
  });
}

// Opens the default group and returns its id.
async function openGroup(page: Page) {
  await page.goto('/dashboard');
  await page.waitForURL(/\/groups\/\d+/);
  return page.url().match(/\/groups\/(\d+)/)![1];
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main navigation' });
const header = (page: Page) => page.locator('.nl-bar');

async function expectOldLook(page: Page) {
  await expect(page.getByRole('tablist', { name: 'Group view modes' })).toBeVisible();
  await expect(page.locator('.navigation')).toBeVisible();
  await expect(page.locator('.nl-bar, .nl-bottom')).toHaveCount(0);
}

// A page may still be loading when its test ends, and the routes above would then
// fail on the closed browser.
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

for (const [device, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
  test.describe(`without the new look, on a ${device}`, () => {
    test.use({ viewport });

    test('nothing changes when the flag is off, even with the switch on', async ({ page }) => {
      await offerNewLook(page, true);
      await loginAsVolunteer(page);
      await turnOnNewLook(page);
      await offerNewLook(page, false);
      const group = await openGroup(page);
      await expectOldLook(page);

      // The new address means nothing here.
      await page.goto(`/groups/${group}?view=more`);
      await expect(page.getByRole('tab', { name: 'Activity Feed' })).toHaveAttribute('aria-selected', 'true');
    });

    test('nothing changes when the switch is off', async ({ page }) => {
      await offerNewLook(page, true);
      await loginAsVolunteer(page);
      await openGroup(page);
      await expectOldLook(page);
    });

    test("today's tabs keep their address after reload and Back", async ({ page }) => {
      await giveGroupsEveryTab(page);
      await loginAsVolunteer(page);
      const group = await openGroup(page);
      const tab = (name: string | RegExp) => page.getByRole('tab', { name });

      await tab(/^Animals/).click();
      await expect(page).toHaveURL(`/groups/${group}?view=animals`);
      await tab('Members').click();
      await expect(page).toHaveURL(`/groups/${group}?view=members`);

      await page.reload();
      await expect(tab('Members')).toHaveAttribute('aria-selected', 'true');
      await page.goBack();
      await expect(tab(/^Animals/)).toHaveAttribute('aria-selected', 'true');
      await page.goBack();
      await expect(tab('Activity Feed')).toHaveAttribute('aria-selected', 'true');
    });
  });
}

// Each tab, by what is on the page once it is open.
const PANELS = {
  activity: '.nl-home',
  animals: '.nl-animals',
  schedule: '.nl-schedule',
  protocols: '.nl-list:has(h1:text-is("Scripts"))',
  members: '.nl-list:has(h1:text-is("Members"))',
  documents: '.nl-list:has(h1:text-is("Documents"))',
  more: '.nl-more',
};

test.describe('new look on a phone', () => {
  test.use({ viewport: PHONE });

  test.beforeEach(async ({ page }) => {
    await offerNewLook(page, true);
    await giveGroupsEveryTab(page);
    await loginAsVolunteer(page);
    await turnOnNewLook(page);
  });

  test('replaces the navigation bar at once, without a reload', async ({ page }) => {
    await expect(page.locator('.navigation')).toHaveCount(0);
    await expect(header(page)).toContainText('My settings');
    await expect(nav(page).getByRole('link')).toHaveText(['Home', 'Animals', 'Schedule', 'More']);
    await expect(nav(page).getByRole('link', { name: 'More' })).toHaveAttribute('aria-current', 'page');
  });

  test('each tab keeps its address after reload and Back', async ({ page }) => {
    const group = await openGroup(page);
    await expect(page.locator(PANELS.activity)).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Group view modes' })).toHaveCount(0);

    const steps = [
      { link: 'Animals', view: 'animals', title: 'Animals' },
      { link: 'Schedule', view: 'schedule', title: 'Schedule' },
      { link: 'Home', view: 'activity', title: /\S/ },
      { link: 'More', view: 'more', title: 'More' },
    ] as const;
    for (const { link, view, title } of steps) {
      await nav(page).getByRole('link', { name: link }).click();
      await expect(page).toHaveURL(`/groups/${group}?view=${view}`);
      await page.reload();
      await expect(page.locator(PANELS[view])).toBeVisible();
      await expect(page.locator('.nl-bar__title')).toHaveText(title);
      await expect(nav(page).getByRole('link', { name: link })).toHaveAttribute('aria-current', 'page');
    }
    for (const { view } of [...steps].reverse().slice(1)) {
      await page.goBack();
      await expect(page).toHaveURL(`/groups/${group}?view=${view}`);
      await expect(page.locator(PANELS[view])).toBeVisible();
    }
  });

  test('More leads to the other pages, and Back returns to it', async ({ page }) => {
    const group = await openGroup(page);
    await nav(page).getByRole('link', { name: 'More' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'More' })).toBeAttached();
    await expect(page.getByText('Admin tools')).toHaveCount(0);

    for (const [link, view] of [['Scripts', 'protocols'], ['Members', 'members'], ['Documents', 'documents']] as const) {
      await page.locator('.nl-more').getByRole('link', { name: link }).click();
      await expect(page).toHaveURL(`/groups/${group}?view=${view}`);
      await page.reload();
      await expect(page.locator(PANELS[view])).toBeVisible();
      await expect(page.locator('.nl-bar__title')).toHaveText(link);
      await header(page).getByRole('button', { name: 'Back' }).click();
      await expect(page.locator(PANELS.more)).toBeVisible();
    }

    await page.getByRole('link', { name: /Name, contact info/ }).click();
    await expect(page).toHaveURL('/settings');
    await header(page).getByRole('button', { name: 'Back' }).click();
    await expect(page).toHaveURL(`/groups/${group}?view=more`);
  });

  test('shows the name of the dog, and Back goes to where you were', async ({ page }) => {
    await page.goto(`/groups/${await busiestGroup(page)}`);
    await nav(page).getByRole('link', { name: 'Animals' }).click();
    const row = page.locator('.nl-animals__row').first();
    const name = (await row.locator('strong').innerText()).trim();
    await row.click();
    await expect(page).toHaveURL(/\/animals\/\d+\/view/);
    await expect(page.locator('.nl-bar__title')).toHaveText(name);
    await expect(nav(page).getByRole('link', { name: 'Animals' })).toHaveAttribute('aria-current', 'page');
    const dogPage = page.url();

    await header(page).getByRole('button', { name: 'Back' }).click();
    await expect(page.locator(PANELS.animals)).toBeVisible();

    // Opened from a link in an email, there is nowhere to go back to.
    const direct = await page.context().newPage();
    await direct.setViewportSize(PHONE);
    await offerNewLook(direct, true);
    await direct.goto(dogPage);
    await expect(direct.locator('.nl-bar__title')).toHaveText(name);
    await header(direct).getByRole('button', { name: 'Back' }).click();
    await expect(direct).toHaveURL(/\?view=animals$/);
  });

  test('switches theme and group from More', async ({ page }) => {
    // Saving it for real would move the other tests, which share this user.
    let saved: unknown;
    await page.route('**/api/default-group', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      saved = route.request().postDataJSON();
      await route.fulfill({ json: {} });
    });
    const group = await openGroup(page);
    await nav(page).getByRole('link', { name: 'More' }).click();

    const theme = page.getByRole('combobox', { name: 'Theme' });
    const dark = page.locator('html[data-theme="dark"]');
    await theme.selectOption('Dark');
    await expect(dark).toHaveCount(1);
    await page.emulateMedia({ colorScheme: 'dark' });
    await theme.selectOption('Light');
    await expect(dark).toHaveCount(0);
    await theme.selectOption('Follow system');
    await expect(dark).toHaveCount(1);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(dark).toHaveCount(0);

    const picker = page.getByRole('combobox', { name: 'Switch group' });
    const other = await picker.locator(`option:not([value="${group}"])`).first().getAttribute('value');
    await picker.selectOption(other);
    await expect(page).toHaveURL(`/groups/${other}?view=activity`);
    expect(saved).toEqual({ group_id: Number(other) });

    // It is the group from now on, also on pages without one in their address.
    await page.locator('.nl-bottom').getByRole('link', { name: 'More' }).click();
    await page.getByRole('link', { name: /Name, contact info/ }).click();
    await nav(page).getByRole('link', { name: 'Home' }).click();
    await expect(page).toHaveURL(`/groups/${other}?view=activity`);
  });

  test('Log out', async ({ page }) => {
    await openGroup(page);
    await nav(page).getByRole('link', { name: 'More' }).click();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL('/login');
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
    await expect(page.locator('.nl-bar, .nl-bottom')).toHaveCount(0);
  });

  test('Log out stays reachable without a group', async ({ page }) => {
    await page.route('**/api/groups', (route) => route.fulfill({ json: [] }));
    await page.unroute('**/api/me');
    await page.route('**/api/me', async (route) => {
      const response = await route.fetch();
      const me = await response.json();
      await route.fulfill({ response, json: { ...me, new_look_available: true, groups: [], default_group_id: null } });
    });
    await page.goto('/dashboard');
    await expect(nav(page).getByRole('link')).toHaveText(['Home', 'More']);
    await nav(page).getByRole('link', { name: 'More' }).click();
    await expect(page.getByRole('button', { name: 'Log out' })).toBeVisible();
  });
});

// The actions of today's Quick Actions bar, each on the page it belongs to.
for (const [device, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
  test.describe(`new look: what group admins add, on a ${device}`, () => {
    test.use({ viewport });

    // Only the one for this device is visible: in the header, or on the page.
    const announcement = (page: Page) => page.getByRole('link', { name: 'Announcement', exact: true });
    const addAnimal = (page: Page) => page.getByRole('link', { name: 'Add animal', exact: true });
    const addScript = (page: Page) => page.getByRole('button', { name: 'Add a script' });

    test.beforeEach(async ({ page }) => {
      await offerNewLook(page, true);
      await giveGroupsEveryTab(page);
    });

    test('a group admin finds each action on its own page', async ({ page }) => {
      await loginAsGroupAdmin(page);
      await turnOnNewLook(page);
      const group = await openGroup(page);

      await announcement(page).click();
      await expect(page).toHaveURL(`/groups/${group}/announcements/new`);
      await expect(page.getByText('Quick Actions')).toHaveCount(0);

      await page.goto(`/groups/${group}?view=protocols`);
      await addScript(page).click();
      await expect(page.getByRole('dialog', { name: 'Add a script' })).toBeVisible();

      await page.goto(`/groups/${group}?view=animals`);
      await expect(announcement(page)).toHaveCount(0);
      await addAnimal(page).click();
      await expect(page).toHaveURL(`/groups/${group}/animals/new`);
    });

    test('they follow Viewing as', async ({ page }) => {
      await loginAsAdmin(page);
      await turnOnNewLook(page);
      const group = await openGroup(page);
      const manageTags = page.getByRole('link', { name: 'Manage tags' });

      await expect(announcement(page)).toBeVisible();
      await page.goto(`/groups/${group}?view=animals`);
      await expect(manageTags).toHaveAttribute('href', `/admin/animal-tags?group=${group}`);

      await page.goto(`/groups/${group}`);
      await page.getByRole('combobox', { name: 'Viewing as' }).selectOption('member');
      await expect(announcement(page)).toHaveCount(0);

      await page.goto(`/groups/${group}?view=animals`);
      await expect(page.getByText('Previewing as Member')).toBeVisible();
      await expect(addAnimal(page)).toHaveCount(0);
      await expect(manageTags).toHaveCount(0);

      await page.goto(`/groups/${group}?view=protocols`);
      await expect(page.locator(PANELS.protocols).getByText(/^\d+ scripts?$/)).toBeVisible();
      await expect(addScript(page)).toHaveCount(0);

      await page.goto(`/groups/${group}?view=more`);
      await expect(page.getByRole('link', { name: 'Admin tools' })).toBeVisible();
    });

    test('volunteers have none of them', async ({ page }) => {
      await loginAsVolunteer(page);
      await turnOnNewLook(page);
      const group = await openGroup(page);
      await expect(page.locator(PANELS.activity)).toBeVisible();
      await expect(announcement(page)).toHaveCount(0);
      await page.goto(`/groups/${group}?view=animals`);
      await expect(page.locator(PANELS.animals)).toBeVisible();
      await expect(addAnimal(page)).toHaveCount(0);
    });
  });
}

// A page wider than the phone would stretch the bottom nav, with More off the screen.
test('new look: no page is wider than a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await offerNewLook(page, true);
  await giveGroupsEveryTab(page);
  await loginAsAdmin(page);
  await turnOnNewLook(page);
  const group = await openGroup(page);

  const pages: [string, Locator][] = [
    [`/groups/${group}`, page.getByRole('combobox', { name: 'Viewing as' })],
    [`/groups/${group}?view=animals`, page.locator('.nl-animals__row').first()],
    [`/groups/${group}?view=members`, page.locator('.nl-members .nl-list__row').first()],
    [`/groups/${group}/announcements/new`, page.getByRole('switch', { name: /Email/ })],
    ['/admin/groups', page.locator('.nl-groups__row').first()],
    ['/admin/animals', page.locator('.nl-admin-animals__row').first()],
    ['/admin/animal-tags', page.getByRole('navigation', { name: 'Kinds of tags' })],
    ['/admin/site-settings', page.getByRole('button', { name: 'Save settings' })],
    ['/admin/api-tokens', page.getByRole('heading', { name: 'API tokens' })],
  ];
  for (const [address, content] of pages) {
    await page.goto(address);
    await expect(content).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), address).toBe(PHONE.width);
  }
});

test.describe('new look on desktop', () => {
  test.use({ viewport: DESKTOP });

  test.beforeEach(async ({ page }) => {
    await offerNewLook(page, true);
    await giveGroupsEveryTab(page);
  });

  test('each tab keeps its address after reload and Back', async ({ page }) => {
    await loginAsVolunteer(page);
    await turnOnNewLook(page);
    const group = await openGroup(page);
    await expect(page.locator('.nl-bottom')).toBeHidden();
    await expect(nav(page).getByRole('link')).toHaveText(['Home', 'Animals', 'Schedule', 'Scripts', 'Docs', 'Members']);
    await expect(header(page).getByRole('link', { name: 'Admin' })).toHaveCount(0);

    const steps = [['Animals', 'animals'], ['Schedule', 'schedule'], ['Scripts', 'protocols'], ['Docs', 'documents'], ['Members', 'members'], ['Home', 'activity']] as const;
    for (const [link, view] of steps) {
      await nav(page).getByRole('link', { name: link }).click();
      await expect(page).toHaveURL(`/groups/${group}?view=${view}`);
      await page.reload();
      await expect(page.locator(PANELS[view])).toBeVisible();
      await expect(nav(page).getByRole('link', { name: link })).toHaveAttribute('aria-current', 'page');
    }
    for (const [, view] of [...steps].reverse().slice(1)) {
      await page.goBack();
      await expect(page.locator(PANELS[view])).toBeVisible();
    }
  });

  test('the My settings menu holds Settings, Switch group and Log out', async ({ page }) => {
    await loginAsVolunteer(page);
    await turnOnNewLook(page);
    const group = await openGroup(page);
    const button = header(page).getByRole('button', { name: 'My settings' });
    const settings = header(page).getByRole('link', { name: 'Settings', exact: true });

    await button.click();
    await expect(page.locator('#nl-account-menu').getByRole('link')).toHaveText([/^Settings/]);
    await expect(page.getByRole('combobox', { name: 'Switch group' })).toHaveValue(group);
    await page.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await expect(button).toBeFocused();

    await button.click();
    await settings.click();
    await expect(page).toHaveURL('/settings');
    await expect(settings).toBeHidden();

    await button.click();
    await header(page).getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL('/login');
  });

  test('site admins get Admin, and keep Viewing as on the group page', async ({ page }) => {
    await loginAsAdmin(page);
    await turnOnNewLook(page);
    await openGroup(page);
    await expect(page.getByRole('combobox', { name: 'Viewing as' })).toBeVisible();
    await header(page).getByRole('link', { name: 'Admin' }).click();
    await expect(page).toHaveURL('/admin/dashboard');
    await expect(header(page).getByRole('link', { name: 'Admin' })).toHaveAttribute('aria-current', 'page');
  });

  test("group admins get to their admin pages from the group's own", async ({ page }) => {
    await loginAsGroupAdmin(page);
    await turnOnNewLook(page);
    const group = await openGroup(page);
    const steps = [
      ['Animals', 'Edit several', '/admin/animals'],
      ['Animals', 'Manage tags', `/admin/animal-tags?group=${group}`],
      ['Members', 'Manage member tags', `/admin/animal-tags?group=${group}&tab=member`],
      ['Members', 'Add user', '/users/new'],
      ['Members', /^Manage Alex R\./, /\/users\?person=\d+$/],
    ] as const;
    for (const [tab, link, path] of steps) {
      await nav(page).getByRole('link', { name: tab }).click();
      await page.getByRole('link', { name: link }).click();
      await expect(page).toHaveURL(path);
      await expect(nav(page).getByRole('link', { name: tab })).toHaveAttribute('aria-current', 'page');
    }
  });

  test('the bar fits the narrowest window that has it', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 860 });
    await loginAsAdmin(page);
    await turnOnNewLook(page);
    await openGroup(page);
    await expect(header(page).getByRole('link', { name: 'Admin' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(900);
    // The group's name gives way first.
    expect(await header(page).locator('.nl-bar__group').evaluate((name) => name.scrollWidth - name.clientWidth)).toBe(0);
  });
});
