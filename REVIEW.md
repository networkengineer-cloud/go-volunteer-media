# Review rules

Extra rules for whoever builds or reviews a change to this repo. The factory
adds this file to the instructions of both.

## Database changes

Migrations run on every app start, while other replicas serve traffic.

- For a change to `internal/models` or `internal/database`, run
  `RunMigrations` twice on Postgres and look at the SQL of the second run. A
  new `ALTER TABLE` on an existing table is a finding, even with
  `IF NOT EXISTS` or if it ends where it started: it still locks the table.
  `TestRunMigrations_SecondRunAltersNoTables` checks this. Adding an exception
  to that test is a finding too.
- For each lock the change takes, say what waits on it while a long
  transaction (such as `pg_dump`) is open.
- "It gets put back afterwards" is not a reason to rule something out. Check
  what other replicas see in between, and what is left if startup fails there.

## Login and sessions

All open tabs share one login token in `localStorage`. Removing or replacing it
acts on every tab at once, along with whatever is typed there.

- For a change to `AuthContext`, `api/client.ts`, `utils/sessionToken.ts`, the
  route guards in `App.tsx`, or a handler that answers 401, list every place
  that removes or replaces the token. Check each one with a second tab open
  that has unsaved text in it (`frontend/tests/shared-device-tabs.spec.ts`
  shows how).
- Try each of these, because they must not all end the same way:
  - `/api/me` answers 503, or there's no network: nobody is signed out, no tab
    loses its page, and there's a way to retry.
  - The session has expired or been revoked (401): every tab says so, and comes
    back to its page after login.
  - Someone logs out: every tab goes to login, and none comes back to its page,
    because someone else may be next at the device.
  - Someone else logs in: no tab still shows, or can save, the previous
    person's data.
  - A mistyped password: an error, and nothing else changes.
- Anything personal kept in `localStorage` or `sessionStorage` needs the user's
  `public_id` in its key, or has to be cleared at logout. Volunteers share
  devices.
- When a status code changes, check what counts it: the alerts in
  `observability/grafana/alerts/` (such as `GVMAuth401Spike`) and the attempt
  limits.
