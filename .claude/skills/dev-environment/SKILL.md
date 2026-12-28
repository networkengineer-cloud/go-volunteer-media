---
name: dev-environment
description: "Use when starting, seeding, resetting, or troubleshooting the go-volunteer-media dev stack, or when you need a make target, seed login, dev URL, or environment variable."
argument-hint: [task: start | seed | reset-db | docker | env-vars]
---

# Development Environment

## Quick Start

```bash
# 1. Full Docker stack (API + Postgres + frontend build)
make docker-build   # builds image (includes frontend)
make docker-run     # starts docker compose (postgres_dev + API container)
make docker-logs    # tail logs

# 2. Local-only (faster iteration — Vite proxies /api to :8080)
make db-start       # start only postgres_dev container
make dev-backend    # go run cmd/api/main.go  (port 8080)
make dev-frontend   # cd frontend && npm run dev  (port 5173, proxy to 8080)
```

Open `http://localhost:5173` in local mode or `http://localhost:8080` in Docker mode.

## All Make Targets

| Command | What it does |
|---|---|
| `make setup` | `go mod download` + `cd frontend && npm install` |
| `make dev-backend` | Start Go API server (hot-reload not built-in; use `air` for live reload) |
| `make dev-frontend` | Start Vite dev server with proxy |
| `make build` | Build backend binary + `frontend/dist` |
| `make build-frontend` | Build frontend only (outputs to `frontend/dist`) |
| `make docker-build` | Build Docker image (runs `make build-frontend` first) |
| `make docker-run` | `docker compose up -d` |
| `make docker-stop` | `docker compose down` |
| `make docker-logs` | `docker compose logs -f` |
| `make db-start` | `docker compose up -d postgres_dev` |
| `make db-stop` | `docker compose down -v`: stops the **whole stack and deletes the database volumes**. To stop and keep the data: `docker compose stop postgres_dev` |
| `make db-shell` | Open `psql` inside dev postgres container |
| `make seed` | Run seed script (`cmd/seed/main.go`) |
| `make seed-force` | Seed with `--force` flag (overwrites existing data) |
| `make db-reseed` | Full reset, **deletes all local data**: db-stop → db-start → seed |
| `make test` | `go test -v ./...` |
| `make lint` | Run `golangci-lint run` |
| `make fmt` | `go fmt ./...` + `cd frontend && npm run lint -- --fix` |

## A sanitized copy of prod

`DEPLOYMENT.md` ("Backup Strategy") has the whole workflow. Locally:

```bash
make db-start && task local:load   # replaces the local database; needs an Azure login
```

- Sign in as `test-volunteer`, `test-groupadmin` (admin of modsquad) or `test-siteadmin`. The
  command prints how to get their password. They keep the same `public_id` in every copy, so their
  LaunchDarkly targets stay valid. Nobody else can sign in.
- Azure dev is off unless somebody is testing: `task dev:up`, `task dev:down`, or the *Dev on/off*
  workflow in GitHub Actions. That workflow also turns it off every night; `task dev:up KEEP=2` skips two
  nights. GitHub pauses the schedule after 60 days without activity in the repository.
- A Terraform plan for dev can fail while the server is stopped. Run `task dev:up` first.
- A new column needs a rule in `internal/sanitize/rules.go`; a test fails until it has one.

## Seed Data Credentials

After `make seed` or `make db-reseed`, these users are available:

| Username | Role | Password |
|---|---|---|
| `admin` | Site Admin | `demo1234` |
| `mjaeger` | Group Admin (ModSquad) | `demo1234` |
| `snijem` | Group Admin (ModSquad) | `demo1234` |
| `twallace` | Volunteer | `volunteer2026!` |
| `alex`, `jordan`, `casey`, `taylor` | Volunteer | `volunteer2026!` |

Source of truth: `internal/database/seed.go` (`cmd/seed/main.go` runs it and prints these logins)

These passwords are used only for a database on this machine or its Docker
network. Seeding any other database (`DB_HOST` with a domain name) sets
`SEED_PASSWORD` (12 to 72 bytes) for every account, or a random password printed once.

## Environment Variables

Copy `.env.example` to `.env` before first run and set `JWT_SECRET` in it (`openssl rand -base64 32`): the server refuses to start with the example value.

| Variable | Required | Default (dev) | Description |
|---|---|---|---|
| `PORT` | No | `8080` | API listen port |
| `DB_HOST` | No | `localhost` | Postgres host |
| `DB_PORT` | No | `5432` | Postgres port |
| `DB_USER` | No | `postgres` | Postgres user |
| `DB_PASSWORD` | No | `postgres` | Postgres password |
| `DB_NAME` | No | `volunteer_media_dev` | Database name |
| `DB_SSLMODE` | No | `disable` | SSL mode |
| `JWT_SECRET` | **Yes** | — | Min 32 chars; validated on startup |
| `ALLOWED_ORIGINS` | No | `http://localhost:5173` | CORS allowed origins |
| `AUTH_RATE_LIMIT_PER_MINUTE` | No | `5` | Auth rate limit per account (username/email) + client IP |
| `AUTH_IP_RATE_LIMIT_PER_MINUTE` | No | `60` | Login rate limit per client IP, across accounts |
| `AUTH_RECOVERY_IP_RATE_LIMIT_PER_MINUTE` | No | `5` | Request-reset / reset / setup password, per client IP, shared across the three |
| `AUTH_RECOVERY_IP_RATE_LIMIT_PER_HOUR` | No | `20` | Same three routes, per client IP per hour |
| `FRONTEND_URL` | No | `http://localhost:5173` | Used in emails |
| `SHELTER_TIMEZONE` | No | `America/Chicago` | Seeds the `shelter_timezone` site setting on first start, and is its fallback; change it later in Admin → Site Settings |
| `EMAIL_ENABLED` | No | on | Email is on unless this is `false` or `0` |
| `EMAIL_PROVIDER` | No | `smtp` | `smtp` or `resend` |
| `RESEND_API_KEY/FROM_EMAIL/FROM_NAME` | No | — | Resend provider settings |
| `SMTP_HOST/PORT/USERNAME/PASSWORD/FROM_EMAIL/FROM_NAME` | No | — | SMTP provider settings (email is optional in dev) |

## Vite Proxy (local-only mode)

When running `make dev-frontend`, Vite (`frontend/vite.config.ts`) proxies:
- `/api` → `http://localhost:8080`
- `/uploads` → `http://localhost:8080`

This means the React app can call `/api/...` without CORS issues in dev.

## Common Troubleshooting

```bash
# Port already in use
lsof -ti:8080 | xargs kill -9   # kill backend
lsof -ti:5173 | xargs kill -9   # kill frontend

# Database connection failed
pg_isready                        # check if postgres is up
make db-start                     # start the dev container

# Stale Go test cache
go clean -testcache

# Frontend dependencies out of sync
cd frontend && npm ci            # keep package-lock.json: it is committed

# Full environment reset (deletes all local data)
make db-reseed
```
