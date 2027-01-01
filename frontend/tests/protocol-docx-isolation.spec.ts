import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { colored, hiddenLinkToPlace, linkToPlace, makeDocx, pageBreak, paragraph, picture, place, shape, table } from './helpers/docx';

/**
 * A Word protocol is a file that somebody uploaded. Whatever it holds, it must stay
 * inside the viewer: the app around it, the Close button most of all, keeps working.
 *
 * The API is mocked: this needs documents that Word would never write.
 */

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

// What the server sends with the app, and Vite doesn't. It decides what a frame may show.
const securityHeaders = readFileSync(new URL('../../internal/middleware/security.go', import.meta.url), 'utf8');
const CSP = [...securityHeaders.matchAll(/^\s*(?:csp := )?"([a-z]+-[a-z]+ [^"]*)"/gm)].map(([, directive]) => directive).join('');

const openProtocol = async (page: Page, docx: Buffer) => {
  // For the tabs that links open too: a 401 from a real API would sign out this one.
  await page.context().addInitScript(() => localStorage.setItem('token', 'test-token'));
  await page.context().route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/api/documents/abc') {
      return route.fulfill({
        body: docx,
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      });
    }
    const answers: Record<string, unknown> = {
      '/api/me': { id: 1, username: 'vol', is_admin: false, groups: [] },
      '/api/groups/1': { id: 1, name: 'Dogs', has_protocols: true },
      '/api/groups/1/membership': { is_member: true, is_group_admin: false },
      '/api/groups/1/comment-tags': [],
      '/api/groups/1/animals/2': {
        id: 2, group_id: 1, name: 'Rex', status: 'available', tags: [], scripts: [],
        protocol_document_url: '/api/documents/abc', protocol_document_name: 'rex.docx',
      },
      '/api/groups/1/animals/2/comments': { comments: [], total: 0, hasMore: false, limit: 10, offset: 0 },
    };
    return route.fulfill({ json: answers[pathname] ?? {} });
  });
  expect(CSP).toContain("frame-src 'self' blob:");
  await page.route('**/groups/1/animals/2/view', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': CSP, 'x-frame-options': 'DENY' } });
  });
  await page.goto('/groups/1/animals/2/view');
  await page.getByRole('button', { name: /view.*protocol/i }).click();

  const viewer = page.getByRole('dialog');
  await expect(viewer.locator('iframe')).toBeVisible();
  return { viewer, doc: viewer.frameLocator('iframe') };
};

// The element that a click in the middle of this one would reach.
const isOnTop = (element: Element) => {
  const box = element.getBoundingClientRect();
  const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return element.contains(hit);
};

for (const [device, viewport] of Object.entries({ phone: PHONE, desktop: DESKTOP })) {
  test.describe(`a Word protocol on a ${device}`, () => {
    test.use({ viewport });

    test('cannot cover the app with a shape', async ({ page }) => {
      const { viewer, doc } = await openProtocol(page, await makeDocx({
        body: [
          paragraph('Walk Rex twice a day.'),
          shape('position:fixed; top:0; left:0; width:100vw; height:100vh; z-index:2147483647'),
        ],
      }));

      // The attack did get through to the page that it is on.
      await expect(doc.locator('svg')).toHaveCSS('position', 'fixed');
      const close = viewer.getByRole('button', { name: 'Close protocol document' });
      expect(await close.evaluate(isOnTop)).toBe(true);
      expect(await viewer.getByRole('button', { name: 'Download protocol document' }).evaluate(isOnTop)).toBe(true);
      await close.click();
      await expect(viewer).toBeHidden();
    });

    test('cannot style the app', async ({ page }) => {
      const css = (selector: string) =>
        `red } ${selector} { display: none !important } html, body { visibility: hidden !important; outline: 7px solid red !important } x {`;
      const { viewer, doc } = await openProtocol(page, await makeDocx({
        body: [colored(css('.protocol-viewer-close'), 'Walk Rex twice a day.')],
        styleColor: css('button'),
      }));

      // The attack did get through to the page that it is on.
      await expect(doc.locator('body')).toHaveCSS('outline-width', '7px');
      await expect(page.locator('body')).not.toHaveCSS('outline-width', '7px');
      await viewer.getByRole('button', { name: 'Close protocol document' }).click();
      await expect(viewer).toBeHidden();
      await expect(page.getByRole('button', { name: /view.*protocol/i })).toBeVisible();
    });

    test('shows all of a page that is wider than the screen', async ({ page }) => {
      const { doc } = await openProtocol(page, await makeDocx({
        body: [paragraph('Walk Rex twice a day.'), table(['Morning', 'Noon', 'Evening', 'Last column'], 4320)],
      }));

      const column = doc.getByText('Last column');
      await expect(column).toBeInViewport({ ratio: 0.99 }); // all of it, but for rounding
      await expect.poll(() => doc.locator('html').evaluate((html) => html.scrollWidth - html.clientWidth)).toBe(0);
    });
  });
}

test.describe('a Word protocol on a phone', () => {
  test.use({ viewport: PHONE });

  test('keeps the shape of its pictures', async ({ page }) => {
    const { doc } = await openProtocol(page, await makeDocx({ body: [picture(5, 3), paragraph('Below')] }));

    const shown = await doc.locator('img').evaluate((img: HTMLImageElement) => ({ width: img.offsetWidth, height: img.offsetHeight }));
    expect(shown.width).toBeLessThan(PHONE.width);
    expect(shown.width / shown.height).toBeCloseTo(5 / 3, 1);
  });

  test('makes only the page that is too wide smaller, without space after it', async ({ page }) => {
    const { doc } = await openProtocol(page, await makeDocx({
      body: [
        paragraph('Walk Rex twice a day.'),
        pageBreak,
        table(['Morning', 'Noon', 'Evening', 'Last column'], 4320),
        pageBreak,
        paragraph('The last page'),
      ],
    }));

    const height = async (text: string) => (await doc.getByText(text).boundingBox())!.height;
    await expect.poll(async () => (await height('Last column')) / (await height('The last page'))).toBeLessThan(0.5);
    expect(await height('Walk Rex twice a day.')).toBeGreaterThan(12);

    const blank = await doc.locator('html').evaluate((html) => {
      const pages = html.querySelectorAll('section.docx');
      return html.scrollHeight - html.scrollTop - pages[pages.length - 1].getBoundingClientRect().bottom;
    });
    expect(blank).toBeLessThan(40);
  });
});

test('a Word protocol cannot load anything from elsewhere', async ({ page }) => {
  let reached = false;
  await page.route('https://tracker.test/**', (route) => {
    reached = true;
    return route.fulfill({ status: 204 });
  });
  const refused = page.waitForEvent('requestfailed', (request) => request.url().includes('tracker.test'));
  const { doc } = await openProtocol(page, await makeDocx({
    body: [paragraph('Walk Rex twice a day.')],
    styleColor: 'red; background-image: url(https://tracker.test/seen.png)',
  }));

  await expect(doc.getByText('Walk Rex twice a day.')).toBeVisible();
  // The address did get into its CSS.
  await expect(doc.locator('p').first()).toHaveCSS('background-image', /tracker\.test/);
  expect((await refused).failure()?.errorText).toBe('csp');
  expect(reached).toBe(false);
});

test('links in a Word protocol never replace the portal', async ({ page, context }) => {
  await context.route(/^https?:\/\/(www\.)?example\.com\//, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>Elsewhere</title>' }));
  const links = {
    plain: 'https://example.com/plain',
    'upper case': 'HTTPS://example.com/upper',
    'no scheme': '//example.com/none',
    'the portal': '/groups/1',
    script: 'javascript:top.document.title="owned"',
  };
  const { viewer, doc } = await openProtocol(page, await makeDocx({ body: [paragraph('See also:')], links }));
  const portal = page.url();

  for (const text of ['plain', 'upper case', 'no scheme', 'the portal']) {
    const [tab] = await Promise.all([page.waitForEvent('popup'), doc.getByText(text, { exact: true }).click()]);
    await tab.waitForLoadState();
    expect(await tab.evaluate(() => window.opener)).toBeNull();
    await tab.close();
  }

  await expect(doc.getByText('script', { exact: true })).toBeVisible();
  await expect(doc.locator('a', { hasText: 'script' })).not.toHaveAttribute('href');
  await doc.getByText('script', { exact: true }).click();
  await expect(page).not.toHaveTitle('owned');

  expect(page.url()).toBe(portal);
  await expect(viewer).toBeVisible();
  await expect(doc.getByText('See also:')).toBeVisible();
});

for (const href of ['mailto:vet@example.com', 'tel:+15550100', 'ms-word:ofe|u|https://example.com/care.docx', 'about:blank']) {
  test(`a link to ${href.split(':')[0]}: leaves the Word protocol open`, async ({ page }) => {
    const { viewer, doc } = await openProtocol(page, await makeDocx({ body: [paragraph('Walk Rex twice a day.')], links: { 'a link': href } }));
    const portal = page.url();
    await viewer.locator('iframe').evaluate((frame) => frame.addEventListener('load', () => { document.title = 'frame replaced'; }));

    await doc.getByText('a link').click();
    await page.waitForTimeout(500); // for what must not happen

    await expect(page).not.toHaveTitle('frame replaced');
    await expect(doc.getByText('Walk Rex twice a day.')).toBeVisible();
    expect(page.url()).toBe(portal);
  });
}

test('a link within a Word protocol scrolls to its place', async ({ page }) => {
  const { doc } = await openProtocol(page, await makeDocx({
    body: [
      linkToPlace('feeding', 'Go to feeding'),
      ...Array.from({ length: 80 }, (_, i) => paragraph(`Step ${i + 1}`)),
      place('feeding', 'Feeding Rex'),
    ],
  }));

  const target = doc.getByText('Feeding Rex');
  await expect(target).not.toBeInViewport();
  await doc.getByText('Go to feeding').click();
  await expect(target).toBeInViewport();
});

test('Escape closes the viewer, also from inside the document', async ({ page }) => {
  const { viewer, doc } = await openProtocol(page, await makeDocx({ body: [paragraph('Walk Rex twice a day.')] }));

  await doc.getByText('Walk Rex twice a day.').click();
  await expect(viewer.locator('iframe')).toBeFocused();
  await expect(viewer.locator('.protocol-docx-viewer--focused')).toHaveCount(0); // only for the keyboard
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
});

for (const [kind, links] of Object.entries({ 'without links': {}, 'with a link': { 'the plan': 'https://example.com/plan' } })) {
  test(`the keyboard scrolls a Word protocol ${kind}, and stays in the viewer`, async ({ page }) => {
    const { viewer, doc } = await openProtocol(page, await makeDocx({
      body: Array.from({ length: 80 }, (_, i) => paragraph(`Step ${i + 1}`)),
      links,
    }));
    const frame = viewer.locator('iframe');
    const download = viewer.getByRole('button', { name: 'Download protocol document' });
    const close = viewer.getByRole('button', { name: 'Close protocol document' });
    await expect(doc.getByText('Step 1', { exact: true })).toBeVisible();

    // Backwards from the start, to the last stop.
    await page.keyboard.press('Shift+Tab');
    await expect(frame).toBeFocused();
    await expect(viewer.locator('.protocol-docx-viewer--focused')).toBeVisible();
    await page.keyboard.press('PageDown');
    await expect.poll(() => doc.locator('html').evaluate((html) => html.scrollTop)).toBeGreaterThan(0);

    for (const text of Object.keys(links)) {
      await page.keyboard.press('Tab');
      await expect(doc.locator('a', { hasText: text })).toBeFocused();
    }
    await page.keyboard.press('Tab');
    await expect(download).toBeFocused();
    await expect(viewer.locator('.protocol-docx-viewer--focused')).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(frame).toBeFocused();
  });
}

test('Tab after a click goes on from there, and stays in the viewer', async ({ page }) => {
  const { viewer, doc } = await openProtocol(page, await makeDocx({
    body: [paragraph('Above'), place('there', 'A place'), linkToPlace('there', 'Go there'), paragraph('Below'), hiddenLinkToPlace('there', 'Hidden')],
  }));
  const link = doc.locator('a', { hasText: 'Go there' });
  const download = viewer.getByRole('button', { name: 'Download protocol document' });

  await doc.getByText('Above').click();
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await page.keyboard.press('Tab'); // the link after it is hidden
  await expect(download).toBeFocused();

  await doc.getByText('Below').click();
  await page.keyboard.press('Tab');
  await expect(download).toBeFocused();

  // Coming back starts at the top again.
  await page.keyboard.press('Shift+Tab');
  await expect(viewer.locator('iframe')).toBeFocused();
});

test('coming back to the window does not outline a document that was clicked', async ({ page }) => {
  const { viewer, doc } = await openProtocol(page, await makeDocx({ body: [paragraph('Walk Rex twice a day.')] }));
  const outline = viewer.locator('.protocol-docx-viewer--focused');
  // Playwright's pages never lose the focus.
  const leaveAndReturn = () => doc.locator('html').evaluate((html) => {
    for (const type of ['blur', 'focus']) html.ownerDocument.defaultView!.dispatchEvent(new Event(type));
  });

  await doc.getByText('Walk Rex').click();
  await leaveAndReturn();
  await page.waitForTimeout(200); // for what must not happen
  await expect(outline).toHaveCount(0);

  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(outline).toBeVisible();
  await leaveAndReturn();
  await expect(outline).toBeVisible();
});
