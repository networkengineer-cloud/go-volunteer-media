# go-volunteer-media

**MyHAWS Volunteer Portal** — a Go (Gin) + Postgres (GORM) API serving a
React/TS (Vite) SPA. Animal-shelter volunteers use it to read animal profiles,
log session reports, share photos/videos, read care protocols, and coordinate
shift coverage. Invite-only: there is no public registration.

Deployed to Azure Container Apps via Terraform. In production the Go binary
also serves the SPA — `frontend/dist` is embedded into the binary via `go:embed`
(`frontend/` Go package), so there is no separate web server.

`.github/copilot-instructions.md` is the shorter, shared version of this file
(kept accurate for Copilot). This file is the fuller Claude-facing map.

## Domain model

`internal/models/models.go` holds every model, in one file. The core
shape:

- **Group** — the primary tenant boundary (dogs, cats, modsquad…). Almost all
  content hangs off a group, and almost all authorization is "is this user in
  this group / an admin of it".
- **User** ↔ **UserGroup** — membership join table, and where *group admin* is
  recorded. Site admin is a bool on `User`. `User.PublicID` is a random UUID:
  use it, not the sequential `id`, for anything that leaves the app.
- **Animal** — the central content object, scoped to a group. Satellites:
  `AnimalImage`, `AnimalVideo`, `AnimalComment` (+ `CommentHistory`,
  `SessionMetadata` for structured session reports), `AnimalTag`,
  `AnimalNameHistory`, `AnimalBQIncident`, protocol documents.
- **Protocol** / **Script** / **GroupDocument** — care documentation, per group.
- **Update** / **Announcement** — feed content; announcements can fan out to
  email and GroupMe.
- **ShiftSlot** / **ShiftCoverageRequest** — the scheduling feature: recurring
  volunteer shifts and requests to have one covered.
- **SiteSetting**, **APIToken**, tag models round it out.

Migrations run on startup: `database.Migrate()` AutoMigrates these
models and seeds default groups/tags/settings. There are no migration files —
schema changes are struct changes. Adding a column is safe; renaming or
dropping is not automatic.

## Backend layout (`internal/`)

| Package | What lives there |
| --- | --- |
| `handlers` | One handler file per feature area, each with a `_test.go`. All business logic. |
| `middleware` | Auth, DB-per-request, CORS, security headers, request ID, body-size caps, Cloudflare IP handling. |
| `ratelimit` | Replica-safe fixed-window rate limiter; counters in Postgres. Used by the auth endpoints (per account + IP, and per IP). |
| `auth` | JWT issue/verify, bcrypt, `JWT_SECRET` entropy validation. |
| `authz` | The authorization policy: roles, actions, `CallerCan`, `GroupsWhere`, `CheckManageUser`. |
| `database` | Connection setup, migrations, seed data (`seed.go`), pgvector readiness check. Forces `time.Local` to UTC in `init()`. |
| `shelterclock` | "What day is it at the shelter": the `shelter_timezone` site setting (fallback `SHELTER_TIMEZONE`, else America/Chicago). |
| `storage` | `storageProvider` abstraction: `postgres` (default) or `azure` blob. See the `image-upload` skill. |
| `mcpserver` | Read-only MCP server at `/mcp` with its own OAuth sign-in, so Claude can read the portal as a pilot user. See `docs/MCP.md`. |
| `featureflag` | Per-user flags from LaunchDarkly. Fails closed; sends only `User.PublicID` (the key) and the username (`name`). |
| `email` | Provider abstraction: Resend or SMTP. No-ops cleanly when unconfigured. |
| `groupme` | Outbound GroupMe bot posts for announcements/coverage requests. |
| `embedding` | Voyage embeddings + a background reconciliation sweep that backfills missing vectors. |
| `convert` | LibreOffice-backed DOCX→PDF conversion for uploaded documents. |
| `telemetry`, `logging` | OpenTelemetry (no-op without an OTLP endpoint) and structured logging. |
| `sanitize` | Turns a restored prod backup into a copy without personal data (`cmd/sanitize`, `scripts/db-copy.sh`). Every column needs a rule in `rules.go`. |
| `upload`, `maintenance`, `lifecycle`, `version` | Upload validation, maintenance mode, shutdown hooks, build SHA. |

Handlers are **closures over dependencies** — `handlers.CreateAnimal(db, emailService, embedder)` returns a `gin.HandlerFunc`. Routes are all registered in
`cmd/api/main.go`, which is also where every service
is constructed and wired.

## Request flow

```
request → core middleware → SecurityHeaders → RequestID → Logging
        → DBMiddleware (binds request-scoped *gorm.DB) → MaxRequestBodySize → CORS
        → /api group
             ├── public: /login, /reset-password, /settings, /images/:uuid, /videos/:uuid
             └── AuthRequired(db)  ← JWT bearer token OR API token
                   ├── /admin/**            → AdminRequired() (site admin only)
                   ├── /groups/:id/**       → group checks INSIDE handlers
                   └── everything else      → per-handler checks
```

`AuthRequired` loads the caller's account on every request and sets the context
keys `user_id` (uint) and `is_admin` (bool) from it, so deleting or demoting
someone takes effect at once. It refuses a JWT whose `TokenVersion` isn't the
user's: raise `User.TokenVersion` to sign someone out everywhere, and change
passwords only through `changePassword` (`handlers/sessions.go`), which does
that and revokes API tokens and MCP grants. Read the caller with
`middleware.GetUserID(c)`; don't read `is_admin` in a handler (Semgrep's
`handler-inline-role-check` flags it). Ask `callerCan` or the other `authz`
checks instead.

`c.ClientIP()` is only trustworthy because of
`middleware.ConfigureTrustedProxies`. To count attempts per caller, key on
`middleware.ClientSource(c)`.

Route-level tiers (public, authenticated, `/admin/**` site admin) are
middleware. Everything group-scoped is decided by the central policy in
`internal/authz`: handlers call
`callerCan(c, db, authz.<Action>, groupID)` and the policy table maps each
action to a minimum role (member < group admin < site admin). Never check
`is_admin` / `is_group_admin` inline. Read the `group-auth-pattern` skill
before touching authorization.

## Frontend layout (`frontend/src/`)

- `App.tsx` — all ~19 routes, each wrapped in a protection component.
- `api/client.ts` (~1,200 lines) — the single typed axios client. Reads
  `localStorage['token']`, redirects to `/login` on 401, which signs out every
  open tab, so a handler must not answer 401 to a signed-in user's wrong input
  (a mistyped current password is a 400). Every backend call
  goes through here; add a typed method rather than calling axios directly.
- `pages/` — one component + one CSS file per screen. `pages/group/` holds the
  scheduling sub-components (`ScheduleTab`, `ScheduleOverview`,
  `NeedsCoverageList`, `RequestCoverageRangeForm`, `scheduleGrid.ts`).
- `components/` — shared UI (`Modal`, `Toast`, `ConfirmDialog`, `FormField`,
  `ProtocolViewer`/`ProtocolPdfViewer`/`ProtocolDocxViewer`, `VideoUpload`…).
  A new dialog gets its focus trap, Escape and scroll lock from `hooks/useDialog`.
  `ProtocolDocxViewer` shows a Word file in a sandboxed frame, so that the file's CSS can't
  reach the app. Never give it `allow-scripts`. The app's CSS doesn't reach it either: style it in
  `ProtocolDocxPage.css`.
- `components/CrashBoundary` shows a crash screen instead of a blank page, in both looks. One is
  around the page in `App.tsx`, so the menus stay, and one around the whole app in `main.tsx`: it
  can't use contexts or the router.
- `components/newlook/` — the new look (flag `new-look-toggle`, below).
  `NewLookShell` replaces `Navigation` and the group page's tab strip: header and
  bottom nav below 900px, one bar from there up. A new signed-in page needs its
  title in `PAGE_TITLES` there, or `useShellTitle` when the title is loaded. Its
  main action goes in `HeaderAction`; there is no Quick Actions bar in this look.
  `home/HomePage` is the group page's Home there, instead of `GroupPage`'s inline
  feed, and its filter is in the address (`utils/feedFilters.ts`).
  `schedule/SchedulePage` is its schedule there, one address per tab
  (`scheduleTabPath`). Back-to-back hours are one block (`shiftBlocks`), and every
  change to a shift goes through `HourSheet`. `RegularHours` changes the regular hours, a
  day at a time on phones and the whole week on desktop; what a tap does to a day is in
  `weekHours.ts`. It sends the whole week, so what someone did to a day is kept apart
  (`DayChange`) and put on top of the hours that are saved now, or it would undo planned changes.
  `animals/AnimalsPage` is its list of animals there, which loads every animal but
  the archived ones and filters in the browser (`utils/animalFilters.ts`).
  `numbers/NumbersPage` is a group's numbers (`numbersPath`), which today's look doesn't have, and
  `NumbersRow` sums them up above that list. `handlers/animal_numbers.go` never counts or names
  archived animals or their sessions and shows no departures. That is on purpose: archived can mean
  that an animal died. The length of stay is only in the answer for who has `show_length_of_stay` on.
  Announcements are pages there, which today's look doesn't have:
  `/groups/:groupId/announcements/new` and `/:id`, in `announcements/`.
  `animal/AnimalPage` is an animal's page there; `AnimalDetailPage` picks between
  the two looks. Both looks' forms for a note share `hooks/useSessionForm`
  (fields, drafts, automatic tags): the new one is `notes/SessionForm`, always in
  `notes/NoteSheet`.
  `animalForm/AnimalFormPage` adds and edits an animal there; `pages/AnimalForm`
  picks between the two looks. The animal is saved first, then its tags, scripts and
  protocol, each on its own (`saveAnimal.ts`), and what fails can be tried again
  without the rest. After an answer that got lost, `findOut` looks what the server has
  before anything is sent again. A change of scripts is applied to a fresh copy, because the
  server replaces the whole set.
  A photo that was just added there can be edited in `photos/EditPhotoSheet`, always from its original.
  `photos/PhotosView` is that page's Photos tab, at the address of today's
  `PhotoGallery`, which picks between the two looks. Every new photo goes through
  `photos/picture.ts`, which turns it upright and shrinks it in the browser: the
  server ignores the EXIF orientation. `photos/uploads.ts` uploads outside the
  pages, and `photos/keptPhotos.ts` keeps what isn't uploaded yet in IndexedDB. An upload is tried again
  with the same `uploadKey`, or the photo can be there twice.
  A photo opens in `photos/PhotoViewer`. A note has all its photos in
  `image_urls` and the first in `image_url`, which is the only one today's look
  shows: read them with `noteImages`.
  `files/FilesPage` is its scripts and its documents there, told apart by `fileLists.ts`.
  One that is open has its own address (`groupFilePath`) and shows its first page; the rest
  is in `FullScreenFile`. It reads files somebody else made: a Word file goes through
  DOMPurify (`word.ts`), and a PDF's links stay within their page (`pdf.ts`).
  `members/MembersPage` is its members there. Member tags are made and deleted on the Tags
  page (`memberTagsPath`), not there.
  `settings/SettingsPage` is My settings there; `pages/Settings` picks between the two
  looks. After a save it calls `updateUser` from `useAuth()`, or the rest of the app keeps
  the old name and choices until a reload.
  `profile/ProfilePage` is someone's profile there; `pages/UserProfilePage` picks between
  the two looks. How much it shows follows from which of `GetUserProfile`'s three answers
  came: only the person and site admins get statistics, and group admins get tags.
  `admin/AdminHome` is the Admin page there, and `admin/people/UsersPage` everyone's
  accounts, which group admins get as Manage members, for their own groups. They have no Admin
  page: they get to it, the tags and `/admin/animals` from the group's Members and Animals. The person that is
  open is `?person=` in its address: a page on phones, beside the table on desktop. Adding
  someone has a page of its own, `/users/new`, which today's look doesn't have. The list loads
  everyone and filters in the browser. `permissions` in `people.ts` follows `internal/authz`,
  so change them together: it only decides what to offer, and the server decides what happens.
  Every change to an account goes through `useChange`.
  `admin/groups/GroupsPage` is the groups there, for site admins, laid out like the people:
  the open one is `?group=`, and adding one is `/admin/groups/new`. `GroupForm` does both.
  The API updates a group's details all at once and scheduling and the weekly email
  separately, so `saveGroup.ts` sends each part on its own, on top of a fresh copy. After a
  change to a group call `refreshGroups` (`ShellHeaderContext`), or the menus keep the old one.
  `admin/tags/TagsPage` is one group's tags there, a tab for each kind (`tags.ts`). The database
  keeps a deleted tag and allows each name once, so what makes or renames one frees the name first.
  `admin/site/SitePage` is the site settings there, with the announcements to everyone on a
  second tab. The API saves each setting on its own, so some can fail and others not.
  `admin/tokens/TokensPage` is the viewer's own API tokens there.
  `admin/animals/AnimalsPage` is the list to change many animals at once there. Like today's it
  has only the groups the viewer is an admin of, and only site admins export and import.
  What admin lists and forms share is `admin/Admin.css`, `ChangeSheet` and `useChange`.
  A field with its label, hint and problem is `Field`, a colored message on the page is
  `Notice`, and an on/off choice is `Switch`.
  A list that loads in pages uses `usePagedList`, which brings
  Back to the same place.
  Colors are the `--nl-*` tokens in `src/newLook.css`.
- `contexts/` — `AuthContext`, `SiteSettingsContext`, `ThemeContext` (light/dark),
  `ToastContext`. Consume via the `hooks/` wrappers (`useAuth`, `useToast`…).
  Tabs share one login, so `AuthContext` watches the stored token: when another
  tab signs in as someone else this tab reloads, and when it logs out this tab
  does too.
- `utils/`, `types/` — date/animal helpers and shared TS types.

Vite dev server proxies `/api` and `/uploads` to `localhost:8080`.

## Skills

- `dev-environment` — running the stack, seed credentials, DB reset.
- `add-api-endpoint` — the full model → handler → route → client → test loop.
- `add-frontend-page` — page + CSS + route + nav + E2E test.
- `group-auth-pattern` — the central authz policy (roles × actions). Read before any
  handler authorization change.
- `image-upload` — the storage-provider abstraction.
- `frontend-styling` — **read before touching any `.css` file.**
- `run-tests`, `playwright-e2e-test` — test suites and E2E conventions.
- `roadmap-update` — how to report completed work (never edit `ROADMAP.md`).
  User-invoked only: suggest `/roadmap-update` rather than running it.

## Commands

```bash
make docker-run                      # full stack (see dev-environment skill)
make dev-backend / make dev-frontend # local-only iteration
make seed / make db-reseed           # demo data (users in internal/database/seed.go)
task --list                          # prod backups, the sanitized copy, Azure dev on/off (DEPLOYMENT.md)
go build ./... && go vet ./... && gofmt -l internal/
cd frontend && npx tsc -b && npx vitest run   # not `tsc --noEmit`: the root tsconfig only holds references, so it checks nothing
cd frontend && npm run test:e2e      # Playwright, specs in frontend/tests/
```

CI has two workflows:

- `.github/workflows/pr-checks.yml` runs **automatically on every PR**:
  golangci-lint (`.golangci.yml`, new issues only), ESLint on changed files,
  `tsc -b`, all Go tests (with Postgres), Vitest, the Playwright specs that
  aren't in `frontend/tests/known-broken.txt`, Semgrep
  (custom rules in `tools/semgrep/` + registry rulesets, new findings only),
  govulncheck, OSV-Scanner, Trivy (Terraform/Dockerfiles), actionlint and
  zizmor. Security results land in code scanning. When a review comment
  would repeat a convention from this file, add a Semgrep rule (with a test
  in `tools/semgrep/`) instead.
- `.github/workflows/test.yml` is triggered manually (`workflow_dispatch`): Go
  tests with the race detector and coverage thresholds, the frontend build, and
  every Playwright spec. The ones in `known-broken.txt` fail on `main`; the list
  should only get shorter.

## Test baseline — read before claiming a regression

These fail on clean `main`. Do not spend a session proving they are unrelated:

- `go test ./internal/convert/...` — `TestLibreOfficeConverter_ToPDF_InvalidInput`,
  only where LibreOffice is installed (it skips itself elsewhere)

Counts drift. Confirm the current baseline on `main` rather than trusting this
list, and say which failures are pre-existing in the PR body:

```bash
git stash && go test ./internal/handlers/... ; cd frontend && npx vitest run ; cd .. && git stash pop
```

## Backend conventions

- **Never reassign a handler's `db` parameter with `=`.** Handlers are closures
  over `db *gorm.DB`; assigning to it mutates shared state across requests. Use
  `db := middleware.GetDB(c, db)` inside the handler body (150+ call sites).
- Group authorization is enforced *inside* handlers through `internal/authz`,
  not by middleware. Read the handler before changing route protection. New
  permissions are a new `authz.Action` in the policy table (with a row in
  `TestPolicyMatrix`), not an inline check. See the `group-auth-pattern` skill.
- `models.User` marshals to JSON as `models.Author` (IDs and names only), so
  naming who wrote something can't expose contact details. A response meant to
  carry more copies the fields into its own type, as `accountResponse` and the
  members list do, and applies `HideEmail` / `HidePhoneNumber`.
- Routes are registered in `cmd/api/main.go`; typed client methods go in
  `frontend/src/api/client.ts`.
- Anything that decides which calendar day or week "now" is (today,
  this week, past-date checks) uses `internal/shelterclock` in the backend and
  `useShelterTimeZone` / `utils/shelterTime` in the frontend, never
  `time.Now().UTC()` or the browser's zone. The server runs in UTC, the
  shelter doesn't: UTC "today" is wrong every US evening.
- Tests live beside the code; a `_postgres_test.go` suffix means the test
  needs a real Postgres (pgvector, full-text, concurrency), not SQLite.

## Feature flags

Backend env-var flags (`SCHEDULE_EMAIL_NOTIFICATIONS_ENABLED`,
`COVERAGE_REQUESTS_FEED_ENABLED`, `WEEKLY_COVERAGE_REMINDER_ENABLED`,
`SEMANTIC_SEARCH_ENABLED`) are wired through
`terraform/environments/{dev,prod}/main.tf` to the container app. Each is
opt-in: on only when set to `"true"` or `"1"` (`embedding.OptInEnvFlag`), off
when unset; a configured API key alone is not enough. When a feature
"doesn't appear in prod despite the flag being on", check for a *second* gate on
the frontend — that class of bug cost a prod debugging session in #315.

Per-user rollouts use LaunchDarkly through `internal/featureflag`
(`LAUNCHDARKLY_SDK_KEY`, unset means off). The browser never contacts
LaunchDarkly: there is no React SDK, client-side ID or CSP entry, so report a
flag the frontend needs through an API response. The flags:

- `mcp-pilot`: while it is off, every route in `internal/mcpserver` must be a 404.
- `new-look-toggle`: `GET /api/me` returns it as `new_look_available`, which
  shows the "Try the new look" switch in `pages/Settings.tsx`. It is the only
  gate. The switch is stored per device under the user's `public_id`
  (`frontend/src/utils/newLook.ts`). So far it changes the navigation, a
  group's Home, its schedule, its animals and their numbers, an animal's page and photos,
  adding and editing an animal, announcements, a group's scripts, members and
  documents, My settings, people's profiles, the Admin page, Users, Groups,
  Tags, Site settings, API tokens and the admins' animals; the other pages are today's.
  Whatever renders the new look must ask `useNewLook()`, which checks the flag as well as the choice, so turning
  the flag off also ends it for people who opted in, and which re-renders when
  the switch changes.
  Flag changes are not live. The switch picks them up when someone opens
  Settings, which fetches `/api/me` itself. `useAuth()`'s `user` is not
  refetched then, so `useNewLook()` picks them up only on a page reload or the
  next login.

Optional integrations degrade rather than fail: no `VOYAGE_API_KEY` → search is
keyword-only; no email config → password reset and notifications are disabled;
no OTLP endpoint → telemetry is a no-op.

## Code layout traps

- `frontend/src/pages/GroupPage.tsx` is ~1,900 lines and renders the group
  activity feed **inline**. Cards for a new activity type are added there, in
  the `activity.type` switch — not in a component. An unrendered type silently
  falls through to `<p>{activity.content}</p>`, which is empty (#318). The new
  look's Home has its own switch: `card` in `components/newlook/home/HomePage.tsx`.
- The group page's tab is its `?view=` address (`utils/groupView.ts`), not state:
  link with `groupViewPath`, and add a tab to `resolveGroupView`. A tab the
  person or group doesn't have shows Home.
- `frontend/src/pages/GroupPage.css` is ~1,800 lines.
- `internal/models/models.go` is one file for every model — grep it, don't
  expect per-model files.
- `cmd/api/main.go` is the only route table; a handler that exists but isn't
  reachable is almost always a missing line there.

## Workflow

- Never commit directly to `main`. Branch `feature/`, `fix/`, `refactor/`,
  `docs/`, `perf/`, `test/`. Conventional Commits.
- `ROADMAP.md` is Product-Owner-owned — never edit it. When a feature is
  done, suggest the user run `/roadmap-update`, which files the issue for the
  Product Owner.
- Do not create summary/status/assessment `.md` files.
- `docs/superpowers/` is gitignored — never force-add plan or spec files.
- `.github/copilot-instructions.md` and
  `.github/instructions/development-workflow.instructions.md` are what Copilot
  reads. They point here and to the skills: put new guidance in this file or a
  skill, not there.

## Reference docs

`README.md` (features/stack) · `SETUP.md` · `DEPLOYMENT.md` · `TESTING.md` ·
`API.md` · `STORAGE.md` · `SECURITY.md` · `docs/EMAIL_CONFIGURATION.md` · `docs/MCP.md` ·
`terraform/README.md`
