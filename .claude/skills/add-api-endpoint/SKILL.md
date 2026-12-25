---
name: add-api-endpoint
description: "Use when adding or extending a backend endpoint, Gin handler, or GORM model in go-volunteer-media, including the typed client method and tests that go with it."
argument-hint: [feature name or description]
---

# Add a New API Endpoint

Follow these steps in order. Each step maps to a specific file.

## Step 1 — Define or update the model (`internal/models/models.go`)

Add a new struct or update an existing one. Models in this codebase declare
their base fields explicitly — none embed `gorm.Model`, because it has no
`json` tags and would serialise as `ID`/`CreatedAt`. Copy this shape:

```go
type Foo struct {
    ID          uint           `gorm:"primaryKey" json:"id"`
    CreatedAt   time.Time      `json:"created_at"`
    UpdatedAt   time.Time      `json:"updated_at"`
    DeletedAt   gorm.DeletedAt `gorm:"index" json:"-"`
    GroupID     uint           `gorm:"not null;index" json:"group_id"`
    Name        string         `gorm:"not null" json:"name"`
    Description string         `json:"description"`
}
```

Rules:
- Use `gorm:"not null"` for required fields
- Foreign keys must have a matching `gorm:"index"` or `gorm:"uniqueIndex"`
- Include `DeletedAt gorm.DeletedAt` for soft delete; omit it only for
  append-only or join tables (e.g. `ShiftSlot`, `CommentHistory`)
- JSON field names use `snake_case`; secrets and internal bookkeeping get
  `json:"-"`
- Adding a column is safe. Renaming or dropping one is **not** handled by
  AutoMigrate — it needs explicit SQL in `database.go` and review

## Step 2 — Register the migration (`internal/database/database.go`)

Add the new model to the `db.AutoMigrate(...)` call inside `RunMigrations`:

```go
err := db.AutoMigrate(
    // ... existing models ...
    &models.Foo{},
)
```

If the feature needs default seed data, add a `createDefaultFoos(db)` call and implement the function following the existing `createDefaultGroups` / `createDefaultAnimalTags` pattern.

## Step 3 — Write the Gin handler (`internal/handlers/foo.go`)

Copy [handler-template.go](./handler-template.go) to `internal/handlers/foo.go`,
drop the `//go:build ignore` line, and rename `Foo`. It has list, get, create,
update and delete. Each handler is a closure that takes `*gorm.DB` and returns
`gin.HandlerFunc`.

Key rules for handlers:
- **First line is always `db := middleware.GetDB(c, db)`.** It returns the
  request-scoped DB (bound by `DBMiddleware`) with the request context
  already applied, so no separate `WithContext` call is needed. Shadow with
  `:=`; never assign to the closure's `db` with `=` — that mutates state
  shared by every request (150+ call sites follow this)
- Authorize before any group-scoped query with
  `callerCan(c, db, authz.<Action>, groupID)` — the central policy in
  `internal/authz`. Pick the Action that names what the
  endpoint does (`ViewGroup`, `PostContent`, `ManageContent`, …); if none
  fits, add one to the policy table with a test rather than checking roles
  inline. Never read `is_admin` or `is_group_admin` in a handler — the
  `handler-inline-role-check` Semgrep rule flags it. See the
  `group-auth-pattern` skill
- Read identity from context, never from the request body:
  `middleware.GetUserID(c)` returns a typed `(uint, bool)`
- Return a generic message to the client and log the real error with
  `middleware.GetLogger(c).Error(msg, err)` — don't send `err.Error()`,
  which can leak SQL and internals
- Admin-only operations go in a separate handler or file (e.g., `foo_admin.go`)
- `respond.go` has `respondNotFound(c, msg)` and `respondInternalError(c, msg)`;
  use them where they fit. Everything else is a direct `c.JSON(status, ...)` —
  403s use `c.JSON(http.StatusForbidden, gin.H{"error": "Access denied"})`
- Return early on every error path

## Step 4 — Register the route (`cmd/api/main.go`)

Find the appropriate router group and add the route. Authenticated routes hang
off `protected`; site-admin routes off `admin := protected.Group("/admin")`;
group-scoped routes off `group := protected.Group("/groups/:id")`:

```go
group.GET("/foos", handlers.GetFoos(db))
group.GET("/foos/:fooId", handlers.GetFooByID(db))
group.POST("/foos", handlers.CreateFoo(db))
group.PUT("/foos/:fooId", handlers.UpdateFoo(db))
group.DELETE("/foos/:fooId", handlers.DeleteFoo(db))
```

Route parameter naming convention: `:id` for group ID, `:animalId`/`:fooId` for nested entity IDs.

## Step 5 — Add a typed frontend API method (`frontend/src/api/client.ts`)

Copy the section in [client-template.ts](./client-template.ts) into the
centralized API client and rename `Foo`. Never call `axios` directly in
components.

TypeScript interface rules:
- Field names exactly match the Go model's JSON tags (`snake_case`)
- `id`, `created_at`, `updated_at` are present because every model declares them explicitly (Step 1)
- Use `number` for Go `uint`/`int`, `string` for Go `string`, `boolean` for Go `bool`

## Step 6 — Write tests

**Backend** — create `internal/handlers/foo_test.go`. Follow the pattern in any existing `*_test.go` in that directory. Use `test_helpers.go` shared utilities.

If the behaviour depends on Postgres (JSONB, full-text, pgvector, row
locking, or two requests racing), put those tests in
`foo_postgres_test.go` using `openSearchTestPostgres(t)` — SQLite will not
catch those bugs. See the `run-tests` skill for running them locally.

**Frontend E2E** — if the feature has a user-facing UI, add a Playwright spec in `frontend/tests/foo.spec.ts`. See the `playwright-e2e-test` skill for the test authoring workflow.

Also update `API.md` with the new endpoint(s) — this is required before the PR can merge.

## Checklist

- [ ] Model added/updated in `models.go`
- [ ] Model added to `AutoMigrate` in `database.go`
- [ ] Handler file created in `internal/handlers/`
- [ ] Route registered in `cmd/api/main.go`
- [ ] TypeScript interface + API method added in `frontend/src/api/client.ts`
- [ ] Handler starts with `db := middleware.GetDB(c, db)`
- [ ] Backend test file added (plus `_postgres_test.go` if Postgres-specific)
- [ ] E2E test added (if UI is involved)
- [ ] `API.md` updated with new endpoint(s)
