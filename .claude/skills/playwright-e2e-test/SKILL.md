---
name: playwright-e2e-test
description: "Use when adding or changing a Playwright spec in go-volunteer-media, or deciding whether something needs an E2E or a unit test."
argument-hint: [feature or page to test]
---

# Writing Playwright E2E Tests

## Where Tests Live

```
frontend/tests/               ← primary location for feature E2E specs
frontend/tests/helpers/       ← auth.ts (logins), data.ts (a test's own people and animals), api-mocks.ts (mocked API responses)
frontend/playwright.config.ts ← Playwright config (baseURL, browser list, webserver)
frontend/scripts/e2e-webserver.mjs  ← dev server startup script for tests
```

Naming convention: `frontend/tests/<feature-name>.spec.ts`. Playwright only runs
`frontend/tests/`; the root `tests/users-page.spec.ts` is never run, so don't
add specs there.

## Test File Scaffold

```typescript
import { test, expect } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';

test.describe('Foo Feature', () => {
  // Authenticate before each test (if the page requires login)
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test('displays list of foos', async ({ page }) => {
    await page.goto('/groups/1/foos'); // 1 = ModSquad group (seeded by cmd/seed/main.go)
    await expect(page.getByRole('heading', { name: 'Foo' })).toBeVisible();
    await expect(page.getByRole('list')).toBeVisible();
  });

  test('can create a new foo', async ({ page }) => {
    await page.goto('/groups/1/foos'); // 1 = ModSquad group (seeded by cmd/seed/main.go)
    await page.getByRole('button', { name: 'Add Foo' }).click();
    await page.getByLabel('Name').fill('Test Foo');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Test Foo')).toBeVisible();
  });

  test('shows error when API fails', async ({ page }) => {
    await page.route('**/api/groups/*/foos', route => route.fulfill({ status: 500 }));
    await page.goto('/groups/1/foos'); // 1 = ModSquad group (seeded by cmd/seed/main.go)
    await expect(page.getByRole('alert')).toBeVisible();
  });
});
```

## Seed Credentials

Log in with `loginAsAdmin`, `loginAsGroupAdmin` or `loginAsVolunteer` from
`helpers/auth.ts` rather than filling in the form. If a login fails, check that
the defaults in that file match these seeded accounts (`internal/database/seed.go`);
`E2E_*_USERNAME` / `E2E_*_PASSWORD` override them:

| Use case | Username | Password |
|---|---|---|
| Site admin actions | `admin` | `demo1234` |
| Group admin actions (ModSquad) | `mjaeger` or `snijem` | `demo1234` |
| Regular volunteer | `twallace` | `volunteer2026!` |

## A Test's Own Data

The specs run side by side on one database. A test that changes something, or that
depends on what is there, makes its own people and animals through the API with the
`data` fixture of `helpers/data.ts`, which deletes them again. `openAs` signs in
without the login form:

```typescript
import { test, expect, openAs } from './helpers/data';

test('a volunteer reads a note', async ({ page, data }) => {
  const animal = await data.animal();
  await data.note(animal, 'Good walk today.');
  await openAs(page, await data.person(), `/groups/${data.modsquad}/animals/${animal.id}/view`);
  await expect(page.getByText('Good walk today.')).toBeVisible();
});
```

What a test makes in another way, such as through a form, it hands to
`data.afterwards(() => …)` to delete: that also runs when the test fails midway.

## Selector Priority (Playwright best practice)

Use selectors in this order of preference:
1. `getByRole()` — semantic and accessible
2. `getByLabel()` — form fields
3. `getByText()` — visible text content
4. `getByTestId()` — add `data-testid` attributes only when above options aren't possible
5. CSS selectors — last resort

**Avoid** `page.$('.my-class')` — brittle and not accessibility-aware.

## Accessibility Checks

Every new spec should verify:
- Headings are semantically correct (`getByRole('heading', { level: 1 })`)
- Interactive elements are keyboard-accessible (`page.keyboard.press('Tab')`)
- Error messages use `role="alert"` (automatically announced to screen readers)
- Form labels are associated with inputs (`getByLabel(...)` succeeds)

## When to Write E2E vs Unit Tests

| Scenario | Test type |
|---|---|
| New page/screen | E2E (Playwright) |
| User login / auth flow | E2E |
| Form submission + backend interaction | E2E |
| Navigation / routing | E2E |
| UI component in isolation (no network) | Unit (Vitest) |
| Utility function / hook | Unit (Vitest) |
| Pure logic / calculation | Unit (Vitest) |

## Running Your Tests

```bash
cd frontend

# All E2E tests
npx playwright test

# Your new spec only
npx playwright test tests/foo-page.spec.ts

# Debug mode (interactive)
npx playwright test tests/foo-page.spec.ts --ui

# View report after failure
npx playwright show-report
```

## Looking at Existing Tests for Patterns

Before writing a new spec, read a similar existing one:
- `frontend/tests/authentication.spec.ts` — login/logout flow
- `frontend/tests/activity-feed.spec.ts` — group-scoped page with data, as a volunteer and as an admin
- `frontend/tests/accounts.spec.ts` — admin form, then signing in as the new person
- `frontend/tests/dark-mode.spec.ts` — text that can be read in both themes (`helpers/contrast.ts`)
