# Broken E2E specs

These Playwright specs fail against the current app. Fix them, or mark them
`test.fixme`, before opening a PR that depends on E2E or starting the E2E job
in `test.yml`. In CI each failing test runs three times with a timeout
(`retries: 2`), which is most of why that job takes about two hours.

When a spec passes on all four projects, tick it in the checklist and delete
its section below. Delete this file when the list is empty.

## Baseline

Full local run on 2026-12-20, after the seed-login fix (`f834071`), all four
projects, 4 workers, freshly seeded dev database: **669 passed, 335 failed**, 236 skipped, 44 did not run.

Rerun to check progress (needs the dev database and a `.env` with `JWT_SECRET`):

```bash
make db-reseed
cd frontend && npx playwright test --reporter=line
```

## Specs

- [ ] `add-user-form-ux.spec.ts`: 12 tests, 48 failures across projects
- [ ] `comments-pagination.spec.ts`: 10 tests, 40 failures across projects
- [ ] `volunteer-profile-picture.spec.ts`: 9 tests, 36 failures across projects
- [ ] `site-settings-admin.spec.ts`: 8 tests, 32 failures across projects
- [ ] `dark-mode-contrast.spec.ts`: 7 tests, 27 failures across projects
- [ ] `settings.spec.ts`: 6 tests, 24 failures across projects
- [ ] `animal-tagging.spec.ts`: 6 tests, 22 failures across projects
- [ ] `animal-page-ux-fix.spec.ts`: 5 tests, 20 failures across projects
- [ ] `invite-user-security.spec.ts`: 5 tests, 20 failures across projects
- [ ] `dark-mode-activity-filter.spec.ts`: 4 tests, 16 failures across projects
- [ ] `protocol-scrolling-ux.spec.ts`: 3 tests, 12 failures across projects
- [ ] `protocol-document-mobile.spec.ts`: 2 tests, 8 failures across projects
- [ ] `dark-mode-field-fixes.spec.ts`: 2 tests, 5 failures across projects
- [ ] `activity-feed-animal-links.spec.ts`: 1 test, 4 failures across projects
- [ ] `activity-feed.spec.ts`: 1 test, 4 failures across projects
- [ ] `animal-form-ux.spec.ts`: 1 test, 4 failures across projects
- [ ] `default-group.spec.ts`: 1 test, 4 failures across projects
- [ ] `protocol-document-modal.spec.ts`: 1 test, 4 failures across projects
- [ ] `group-documents-ux.spec.ts`: 2 tests, 2 failures across projects
- [ ] `navigation-hover.spec.ts`: 1 test, 2 failures across projects
- [ ] `admin-password-reset.spec.ts`: 1 test, 1 failure across projects

### `add-user-form-ux.spec.ts`

- `:28` Add User Form UX › form has clear visual hierarchy and professional design (all projects)
- `:52` Add User Form UX › username field has inline validation (all projects)
- `:106` Add User Form UX › password field shows strength indicator (all projects)
- `:131` Add User Form UX › password toggle shows/hides password (all projects)
- `:150` Add User Form UX › admin checkbox has clear visual design (all projects)
- `:196` Add User Form UX › form prevents submission with validation errors (all projects)
- `:213` Add User Form UX › form shows loading state during submission (all projects)
- `:232` Add User Form UX › form shows success message and auto-closes (all projects)
- `:275` Add User Form UX › form is keyboard accessible (all projects)
- `:304` Add User Form UX › form is responsive on mobile (all projects)
- `:360` Add User Form UX › password field shows helpful hint text (all projects)
- `:398` Add User Form UX › form handles server errors gracefully (all projects)

### `comments-pagination.spec.ts`

- `:22` Comments Pagination UX › should display comment count indicator (all projects)
- `:44` Comments Pagination UX › should have sort order toggle button (all projects)
- `:66` Comments Pagination UX › should toggle sort order when clicked (all projects)
- `:92` Comments Pagination UX › should show load more button when there are more comments (all projects)
- `:131` Comments Pagination UX › should load more comments when button is clicked (all projects)
- `:166` Comments Pagination UX › should have accessible ARIA labels (all projects)
- `:196` Comments Pagination UX › should maintain pagination state when filtering by tags (all projects)
- `:231` Comments Pagination UX › should be responsive on mobile viewport (all projects)
- `:270` Comments Pagination UX › should show end of comments message when all loaded (all projects)
- `:304` Comments Pagination UX › should take screenshot of pagination UI (all projects)

### `volunteer-profile-picture.spec.ts`

- `:21` Volunteer Profile Picture Selection › regular volunteer can see Set as Profile Picture button (all projects)
- `:77` Volunteer Profile Picture Selection › volunteer can successfully set a profile picture (all projects)
- `:141` Volunteer Profile Picture Selection › profile picture updates are reflected on animal card (all projects)
- `:210` Volunteer Profile Picture Selection › loading state shows while setting profile picture (all projects)
- `:253` Volunteer Profile Picture Selection › profile badge appears on newly selected photo (all projects)
- `:299` Volunteer Profile Picture Selection › button is disabled during profile picture update (all projects)
- `:339` Volunteer Profile Picture Selection › accessibility: button has proper aria-label (all projects)
- `:367` Volunteer Profile Picture Selection › help text explains what the action does (all projects)
- `:402` Volunteer Profile Picture Selection › multiple volunteers can set profile pictures independently (all projects)

### `site-settings-admin.spec.ts`

- `:38` Admin Site Settings › Branding Settings › should display branding configuration form (all projects)
- `:71` Admin Site Settings › Branding Settings › should update site name and reflect in navigation immediately (all projects)
- `:111` Admin Site Settings › Branding Settings › should update short name and description (all projects)
- `:151` Admin Site Settings › Branding Settings › should enforce validation: required fields (all projects)
- `:182` Admin Site Settings › Branding Settings › should enforce validation: max length (all projects)
- `:227` Admin Site Settings › Hero Image Upload › should display hero image upload form (all projects)
- `:247` Admin Site Settings › Hero Image Upload › should show upload button and preview area (all projects)
- `:262` Admin Site Settings › Site Name in Authentication Pages › should display custom site name on login page (all projects)

### `dark-mode-contrast.spec.ts`

- `:30` Dark Mode Contrast & Readability › Comment Form Dark Mode › comment form should be visible and readable in dark mode (all projects)
- `:84` Dark Mode Contrast & Readability › Comment Form Dark Mode › comment form buttons should be readable in dark mode (all projects)
- `:127` Dark Mode Contrast & Readability › Comment Cards Dark Mode › existing comment cards should be readable in dark mode (all projects)
- `:194` Dark Mode Contrast & Readability › Group Selector Dark Mode › group selector on dashboard should be readable in dark mode (all projects)
- `:234` Dark Mode Contrast & Readability › Group Selector Dark Mode › group selector on group page should be readable in dark mode (chromium, mobile-chrome, tablet)
- `:317` Dark Mode Contrast & Readability › Mobile Dark Mode › comment form should be readable in dark mode on mobile (all projects)
- `:345` Dark Mode Contrast & Readability › Mobile Dark Mode › group selector should be readable in dark mode on mobile (all projects)

### `settings.spec.ts`

- `:29` Settings Page › should display settings page with all sections (all projects)
- `:142` Settings Page › should toggle privacy settings (all projects)
- `:163` Settings Page › should save profile with phone number and privacy settings (all projects)
- `:189` Settings Page › should toggle email notifications (all projects)
- `:205` Settings Page › should save notification preferences (all projects)
- `:266` Settings Page › should disable buttons while saving (all projects)

### `animal-tagging.spec.ts`

- `:25` Animal Tagging System › should display default animal tags in admin page (all projects)
- `:48` Animal Tagging System › should create a new animal tag (mobile-chrome, mobile-safari, tablet)
- `:73` Animal Tagging System › should display tags on animal detail page (all projects)
- `:128` Animal Tagging System › should allow editing animal tags in animal form (all projects)
- `:175` Animal Tagging System › should delete an animal tag from admin page (all projects)
- `:205` Animal Tagging System › should edit an existing animal tag (mobile-chrome, mobile-safari, tablet)

### `animal-page-ux-fix.spec.ts`

- `:19` Animal Page UX Fixes › animal main info box should have dark mode styling (all projects)
- `:54` Animal Page UX Fixes › tag filters should have dark mode styling (all projects)
- `:84` Animal Page UX Fixes › breadcrumb should include Animals link (all projects)
- `:106` Animal Page UX Fixes › Animals link should navigate to animals tab with query parameter (all projects)
- `:136` Animal Page UX Fixes › light mode should have good contrast on animal page (all projects)

### `invite-user-security.spec.ts`

- `:25` Invite-Only User Creation Security › 1. Complete invite flow: create user, set password, login (all projects)
- `:65` Invite-Only User Creation Security › 2. User cannot login before password setup is complete (all projects)
- `:171` Invite-Only User Creation Security › 6. Password strength indicator works correctly (all projects)
- `:210` Invite-Only User Creation Security › 8. Manual password option still works (all projects)
- `:264` Invite-Only User Creation Security › 10. SetupPassword page exists and has password strength indicator (all projects)

### `dark-mode-activity-filter.spec.ts`

- `:9` Dark Mode Activity Filter Bar › activity filter bar has correct dark mode colors (all projects)
- `:62` Dark Mode Activity Filter Bar › activity filter bar inputs have correct dark mode colors (all projects)
- `:84` Dark Mode Activity Filter Bar › quick filter buttons have correct dark mode colors (all projects)
- `:108` Dark Mode Activity Filter Bar › dark mode colors match between filter bar and activity cards (all projects)

### `protocol-scrolling-ux.spec.ts`

- `:242` Protocol Document Scrolling & Visibility › PDF viewer should be scrollable on desktop viewport (all projects)
- `:280` Protocol Document Scrolling & Visibility › PDF viewer should allow scrolling through content on desktop (all projects)
- `:321` Protocol Document Scrolling & Visibility › PDF viewer should be scrollable on mobile viewport (all projects)

### `protocol-document-mobile.spec.ts`

- `:247` Protocol Document Mobile Responsiveness › download button should trigger file download (all projects)
- `:317` Protocol Document Mobile Responsiveness › modal content should not overflow horizontally on mobile (all projects)

### `dark-mode-field-fixes.spec.ts`

- `:12` Dark Mode Field Fixes › login page - username and password fields should have dark backgrounds in dark mode (all projects)
- `:89` Dark Mode Field Fixes › password setup page - password fields should have dark backgrounds in dark mode (mobile-safari)

### `activity-feed-animal-links.spec.ts`

- `:29` Activity Feed Animal Links › regular user can click animal name link in activity feed to view animal profile (all projects)

### `activity-feed.spec.ts`

- `:56` Activity Feed UX › switches between activity feed and animals view (all projects)

### `animal-form-ux.spec.ts`

- `:81` Animal Form UX Improvements › should NOT show duplicate date field when Bite Quarantine is selected (all projects)

### `default-group.spec.ts`

- `:196` Default Group Feature › should display comments in activity feed (all projects)

### `protocol-document-modal.spec.ts`

- `:225` Protocol Document Modal UX › should open protocol document in modal instead of new tab (all projects)

### `group-documents-ux.spec.ts`

- `:154` Group Documents UX › clicking Upload Document opens the modal (mobile-chrome)
- `:168` Group Documents UX › modal closes on Cancel (mobile-chrome)

### `navigation-hover.spec.ts`

- `:187` Navigation Hover Visual Feedback › hovering should provide visual feedback with background change (chromium, tablet)

### `admin-password-reset.spec.ts`

- `:124` Admin Password Reset › password reset modal should validate minimum password length (chromium)
