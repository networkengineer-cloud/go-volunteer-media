# Review rules

Extra rules for whoever reviews a change to this repo. The factory adds this
file to its reviewer's instructions.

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
