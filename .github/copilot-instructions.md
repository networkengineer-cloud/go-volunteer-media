# Copilot instructions (go-volunteer-media)

This is the short version. `CLAUDE.md` is the full map of the codebase, and `.claude/skills/*/SKILL.md` hold the task guides (endpoints, pages, authorization, uploads, CSS, tests). Read the matching guide before starting; if this file disagrees with them, they win.

## Big picture
- Full-stack app: Go (Gin) API + Postgres (GORM) + React/TS (Vite).
- Backend entrypoint + routing/middleware is in [cmd/api/main.go](../cmd/api/main.go); in production the Go server also serves the SPA from `frontend/dist`.
- Core backend packages live under `internal/` (handlers, middleware, auth, database, models, upload, integrations).

## Dev workflows (container-first)
- Build image (includes frontend build): `make docker-build` (runs `make build-frontend` then `docker build`).
- Run stack locally via compose: `make docker-run` (see [docker-compose.yml](../docker-compose.yml)); tail logs with `make docker-logs`.
- Start only dev Postgres: `make db-start`. Stop it and keep the data: `docker compose stop postgres_dev`. `make db-stop` stops the whole stack and **deletes the database volumes**.
- Seed demo data (including demo creds): `make seed` (or `make seed-force`). Reference the seeded users/passwords in [internal/database/seed.go](../internal/database/seed.go) rather than hardcoding.
- The production container image includes `/frontend/dist` (built in [Dockerfile](../Dockerfile)); the API serves it via [cmd/api/main.go](../cmd/api/main.go).
- Optional local-only (non-container) iteration: `make dev-backend` + `make dev-frontend` (Vite proxies `/api` + `/uploads` to `localhost:8080`, see [frontend/vite.config.ts](../frontend/vite.config.ts)).

## Auth + permissions conventions
- JWT auth is required for most `/api/**` routes; clients send `Authorization: Bearer <token>`.
- Middleware stores auth context keys: `user_id` (uint) and `is_admin` (bool) (see [internal/middleware/middleware.go](../internal/middleware/middleware.go)).
- Site-admin-only routes live under `/api/admin/**` and use `AdminRequired()`.
- Group authorization (member / group admin / site admin) is enforced inside handlers through the central policy in [internal/authz](../internal/authz/authz.go): `callerCan(c, db, authz.<Action>, groupID)`. Never check `is_admin` or `is_group_admin` inline; add an `authz.Action` to the policy table instead. Check handler logic before changing route protection.
- Registration is intentionally disabled (invite-only); admins create users via `POST /api/admin/users` (see comment in [cmd/api/main.go](../cmd/api/main.go)).

## Data + migrations
- DB connection defaults to local dev values if env vars are missing (DB_HOST/PORT/USER/PASSWORD/NAME/SSLMODE) (see [internal/database/database.go](../internal/database/database.go)).
- Migrations are run on startup via `database.RunMigrations(db)`; it AutoMigrates models in [internal/models/models.go](../internal/models/models.go) and creates default groups/tags/settings.

## Runtime config (common env vars)
- API listens on `PORT` (default 8080).
- DB: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSLMODE`.
- Auth/security: `JWT_SECRET` (required; validated for length/entropy in [internal/auth/auth.go](../internal/auth/auth.go)), `ALLOWED_ORIGINS` (CORS), `AUTH_RATE_LIMIT_PER_MINUTE` (per account + IP), `AUTH_IP_RATE_LIMIT_PER_MINUTE` (login, per IP), `AUTH_RECOVERY_IP_RATE_LIMIT_PER_MINUTE` / `_PER_HOUR` (password reset and setup, per IP). Auth rate limits are stored in Postgres via [internal/ratelimit](../internal/ratelimit/ratelimit.go) so they hold across replicas.

## Media/document handling (important integration points)
- Images can be served from DB via `GET /api/images/:uuid`; legacy/static uploads are also served from `/uploads` mapped to `public/uploads` (see [cmd/api/main.go](../cmd/api/main.go)).
- The frontend API client is centralized in [frontend/src/api/client.ts](../frontend/src/api/client.ts): axios instance uses `localStorage['token']` and redirects to `/login` on 401.

## Tests (what’s real today)
- Backend: `go test ./...`. Tests in `_postgres_test.go` files skip themselves unless a Postgres with pgvector is running.
- Frontend E2E (Playwright): `cd frontend && npm run test:e2e` (tests live in `frontend/tests/`).
- Frontend unit (Vitest): `cd frontend && npx vitest run`. Type check: `npx tsc -b`.

## When adding/changing API behavior
- Typical flow: add/modify handler in `internal/handlers/` → wire route in [cmd/api/main.go](../cmd/api/main.go) → update typed frontend calls/interfaces in [frontend/src/api/client.ts](../frontend/src/api/client.ts).

## Repo-specific guardrails
- Follow the project’s workflow rules in `.github/instructions/development-workflow.instructions.md` (notably: don’t commit directly to `main`, avoid creating new documentation files unless asked).
