#!/usr/bin/env bash
# Quick checks for a change: Go tests (with a real Postgres), Vitest, type check and ESLint.
#
#   bash scripts/check.sh
#
# Works from a fresh clone on Ubuntu with Docker, Go, Node and jq. Uses test data only and cleans up
# after itself. Exits 0 only if everything passed.
#
# Keep it to a few minutes on 2 cores. Slower checks (the race detector, Playwright) belong in
# .github/workflows/test.yml.
#
# The factory (twallac10/factory) runs this on main and on the new commits, and blocks only what
# worked on main. For that it reads tab-separated lines from $FACTORY_CHECK_REPORT:
# ran/fail/error <suite> [<test or reason>], then "done".
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 1
ROOT=$PWD

WORK=$(mktemp -d)
DB="gvm-check-$$"
MADE_DIST=""

# shellcheck disable=SC2329 # called by the trap
cleanup() {
  docker rm -f "$DB" >/dev/null 2>&1
  [[ -n "$MADE_DIST" ]] && rm -rf "$ROOT/frontend/dist"
  rm -rf "$WORK"
}
trap cleanup EXIT
trap 'exit 143' INT TERM

# --- reporting -------------------------------------------------------------------------------
# Suites run in parallel, so each writes its lines to its own file; finish() puts them together.
say() { local IFS=$'\t'; printf '%s\n' "$*" >> "$WORK/$2.report"; }
ran() { say ran "$1"; }
fail() { say fail "$1" "$2"; }
broken() { say error "$1" "$2"; }
# Reads test names on stdin. A suite that failed without naming a test still has to count.
fails() {
  local suite=$1 exit=$2 name any=""
  while IFS= read -r name; do [[ -n "$name" ]] && { fail "$suite" "$name"; any=1; }; done
  if [[ "$exit" != 0 && -z "$any" ]]; then fail "$suite" "exited $exit without naming a failed test"; fi
}
step() { printf '%4ds  %s\n' "$SECONDS" "$*"; }

finish() {
  local bad suite count
  # A suite that died without a word must not look like a pass.
  for suite in ${EXPECTED-}; do
    grep -qsE "^(ran|error)"$'\t'"$suite"'(\t|$)' "$WORK/$suite.report" || broken "$suite" "it stopped before the end"
  done
  cat "$WORK"/*.report > "$WORK/all" 2>/dev/null
  if [[ -n "${FACTORY_CHECK_REPORT:-}" ]]; then { cat "$WORK/all"; echo "done"; } >> "$FACTORY_CHECK_REPORT"; fi
  bad=$(grep -E $'^(fail|error)\t' "$WORK/all" | sort -u)
  if [[ -z "$bad" ]]; then step "Everything passed."; exit 0; fi
  # Details first and the list last, so the end of the output is the part worth reading.
  while read -r suite; do
    if [[ -s "$WORK/$suite.log" ]]; then echo "--- $suite"; tail -n 40 "$WORK/$suite.log" | cut -c1-300; fi
  done < <(cut -f2 <<<"$bad" | sort -u)
  echo
  step "Not passing:"
  sed $'s/^fail\t/  failed   /; s/^error\t/  not run  /; s/\t/: /' <<<"$bad" | cut -c1-220 | head -n 25
  count=$(wc -l <<<"$bad")
  if ((count > 25)); then echo "  ...and $((count - 25)) more"; fi
  exit 1
}

# --- setup -----------------------------------------------------------------------------------
for tool in docker go node npm jq; do
  command -v "$tool" >/dev/null || { broken setup "$tool isn't installed"; finish; }
done

export JWT_SECRET='L5WTt6D+6R55YfKzwqPRAEX5bR0bkNo4i58jYKL0wsk=' # test-only, same as test.yml
export DB_HOST=127.0.0.1 DB_USER=postgres DB_PASSWORD=postgres DB_NAME=volunteer_media_test DB_SSLMODE=disable
# Nothing the app is configured with may leak in from the caller, least of all a real service.
unset "${!AZURE_STORAGE_@}" "${!RESEND_@}" "${!SMTP_@}" "${!EMAIL_@}" "${!VOYAGE_@}" "${!OTEL_@}" "${!AUTH_@}" "${!LOG_@}" \
  "${!DB_CONN_@}" "${!DB_LOG_@}" "${!DB_MAX_@}" "${!DB_QUERY_@}" "${!DB_SLOW_@}" "${!DB_STATEMENT_@}" \
  "${!COVERAGE_@}" "${!SCHEDULE_@}" "${!SEMANTIC_@}" "${!SHELTER_@}" "${!WEEKLY_@}" \
  STORAGE_PROVIDER ALLOWED_ORIGINS ENABLE_HSTS ENV FRONTEND_URL PORT

# go:embed needs this directory to exist.
if [[ ! -e frontend/dist ]]; then
  mkdir -p frontend/dist && echo '<!doctype html>' > frontend/dist/index.html
  MADE_DIST=1
fi

start_db() {
  docker run -d --rm --name "$DB" -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data \
    -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=volunteer_media_test \
    pgvector/pgvector:pg15 -c fsync=off -c max_connections=300 || return 1
  local _
  for _ in $(seq 60); do
    # Over TCP: while the image is still initialising, it only answers on its socket.
    if docker exec "$DB" psql -qh 127.0.0.1 -U postgres -c 'SELECT 1' volunteer_media_test 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  return 1
}

step "Starting Postgres and installing frontend packages"
start_db > "$WORK/postgres.log" 2>&1 & db_job=$!
if [[ ! -e frontend/node_modules/.package-lock.json || frontend/package-lock.json -nt frontend/node_modules/.package-lock.json ]]; then
  (cd frontend && npm ci --no-audit --no-fund) > "$WORK/npm.log" 2>&1 & npm_job=$!
fi
db_ok=1; npm_ok=1
wait "$db_job" || { db_ok=""; broken postgres "the database container didn't start"; }
DB_PORT=$(docker port "$DB" 5432/tcp 2>/dev/null | head -1); export DB_PORT=${DB_PORT##*:}
# With no container, a port nothing listens on: the tests would default to 5432, maybe someone's own database.
[[ -n "$db_ok" && -n "$DB_PORT" ]] || export DB_PORT=1
if [[ -n "${npm_job:-}" ]]; then wait "$npm_job" || { npm_ok=""; broken npm "npm ci failed"; }; fi

# --- Go --------------------------------------------------------------------------------------
go_tests() {
  local code
  go test -json -timeout 6m ./... > "$WORK/go.json" 2> "$WORK/go.err"; code=$?
  cat "$WORK/go.err" > "$WORK/go.log"
  if ! grep -q '"Action"' "$WORK/go.json"; then broken go "go test didn't start"; return; fi
  # A package can stop part-way (panic, os.Exit, timeout) after naming a failed test, and the rest
  # of its tests then never run. Go ends a package that ran to the end with a line saying FAIL.
  jq -rs '
    group_by(.Package)[] | select(.[0].Package and any(.[]; .Action == "fail" and .Test == null))
    | (.[0].Package | sub("^github.com/[^/]+/[^/]+/"; "")) as $p
    | (map(select(.Action == "fail" and .Test) | .Test)) as $failed
    | ((map(select(.Action == "run") | .Test) - map(select(.Test and (.Action | IN("pass", "fail", "skip"))) | .Test)) != []) as $unfinished
    | any(.[]; .Test == null and .Action == "output" and (.Output | endswith("FAIL\n"))) as $ended
    | ($failed[] | "\($p) \(.)"),
      (if $failed == [] or $unfinished or ($ended | not) then "\($p) (build failed, crashed or timed out)" else empty end)
  ' "$WORK/go.json" | sort -u | fails go "$code"
  # The output of the failed tests, for the log.
  jq -rs '(map(select(.Action == "fail") | "\(.Package) \(.Test)")) as $bad
    | .[] | select((.Action == "output" and ("\(.Package) \(.Test)" | IN($bad[]))) or .Action == "build-output") | .Output' "$WORK/go.json" \
    | grep -v '^$' | grep -vE '^(=== |\{)' >> "$WORK/go.log"
  ran go
  # These skip themselves when they can't reach the database, which would look like a pass.
  if [[ -n "$db_ok" ]]; then
    if grep -qE 'skipping: (no Postgres reachable|could not connect to postgres)' "$WORK/go.json"; then
      broken postgres "the Postgres tests skipped themselves"
    else
      ran postgres
    fi
  fi
}

# --- frontend --------------------------------------------------------------------------------
frontend_checks() {
  local code
  cd "$ROOT/frontend" || return
  npx tsc -b > "$WORK/tsc.log" 2>&1; code=$?
  # Without line numbers, so a known error that moves isn't a new one.
  sed -nE 's/^([^(]+)\([0-9,]+\): error (TS[0-9]+: .*)/\1 \2/p' "$WORK/tsc.log" | sort -u | fails tsc "$code"
  ran tsc

  npx eslint . --format json --output-file "$WORK/eslint.json" > "$WORK/eslint.log" 2>&1; code=$?
  if [[ -s "$WORK/eslint.json" ]]; then
    jq -r --arg root "$ROOT/" '.[] | (.filePath | ltrimstr($root)) as $f | .messages[] | select(.severity == 2) | "\($f) \(.ruleId): \(.message | split("\n")[0])"' "$WORK/eslint.json" \
      | sort -u | tee -a "$WORK/eslint.log" | fails eslint "$code"
    ran eslint
  else
    broken eslint "eslint didn't produce a report"
  fi

  # Vitest's 5 seconds is too short for the slowest tests while Go compiles on the same 2 cores.
  npx vitest run --testTimeout=20000 --reporter=default --reporter=json --outputFile.json="$WORK/vitest.json" > "$WORK/vitest.log" 2>&1; code=$?
  if [[ -s "$WORK/vitest.json" ]]; then
    jq -r --arg root "$ROOT/" '.testResults[] | (.name | ltrimstr($root)) as $f
      | if .status == "failed" and ([.assertionResults[] | select(.status == "failed")] | length) == 0 then "\($f) (failed to load)"
        else .assertionResults[] | select(.status == "failed") | "\($f) \(.fullName)" end' "$WORK/vitest.json" \
      | sort -u | fails vitest "$code"
    ran vitest
  else
    broken vitest "vitest didn't produce a report"
  fi
}

# --- run -------------------------------------------------------------------------------------
EXPECTED="go${db_ok:+ postgres}${npm_ok:+ tsc eslint vitest}"
step "Go tests, type check, ESLint and Vitest"
go_tests & go_job=$!
if [[ -n "$npm_ok" ]]; then frontend_checks & front_job=$!; fi
wait "$go_job"; step "Go done"
[[ -n "${front_job:-}" ]] && { wait "$front_job"; step "Frontend done"; }

finish
