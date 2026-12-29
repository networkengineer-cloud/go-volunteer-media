#!/usr/bin/env bash
# Tests for scripts/db-copy.sh, and for the backup that scripts/deploy-ghcr-az.sh makes.
#
#   bash scripts/tests/db-copy_test.sh [name]
#
# Nothing here reaches Azure or Docker: stand-ins for the commands come first in PATH. They write
# each call to $CALLS and keep their state in the folder of the test.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1
ROOT=$PWD
SCRIPT=$ROOT/scripts/db-copy.sh
PASSWORD=hunter2-from-the-vault

# --- stand-ins ---------------------------------------------------------------------------------
write_stubs() {
  cat > "$T/bin/az" <<'STUB'
#!/usr/bin/env bash
echo "az $*" >> "$CALLS"
arg() { # the value of option $1
  local want=$1; shift
  while [ $# -gt 0 ]; do [ "$1" = "$want" ] && { echo "$2"; return; }; shift; done
}
container=$(arg -c "$@"); name=$(arg -n "$@")
blobs="$T/blobs/${AZURE_STORAGE_ACCOUNT:-none}.$container"
case "$*" in "storage blob"*|"storage container"*)
  # Real az prefers a connection string to the account's name and key, and looks in its settings when there is none.
  [ "${AZURE_STORAGE_CONNECTION_STRING-unset}${AZURE_STORAGE_SAS_TOKEN-unset}" = "" ] || echo "another account could be used" >> "$CALLS" ;;
esac
case "$*" in
  "storage container create"*|"storage container show"*) used=$(arg --name "$@") ;;
  "storage blob"*) used=$container ;;
esac
if [ -n "${used:-}" ] && ! [[ "$used" =~ ^[a-z0-9-]{3,63}$ ]]; then echo "OutOfRangeInput: container $used" >&2; exit 1; fi
case "$*" in
  "account show"*) echo "00000000-0000-0000-0000-000000000000" ;;
  "keyvault list"*) case "$*" in *prod*) echo kv-prod ;; *) echo kv-dev ;; esac ;;
  "keyvault secret show"*test-login-password*) [ -f "$T/test-password" ] || { echo "(SecretNotFound)" >&2; exit 3; }; cat "$T/test-password" ;;
  "keyvault secret show"*) cat "$T/password" ;;
  "keyvault secret set"*) [ -f "$T/fail.secret_set" ] && exit 1; cat "$(arg --file "$@")" > "$T/test-password" ;;
  "storage account keys list"*) echo "key" ;;
  "storage container generate-sas"*) echo "sig=sas" ;;
  "storage blob list"*pending*) ;;
  "storage blob list"*) prefix=$(arg --prefix "$@"); [ -f "$blobs" ] && grep "^$prefix" "$blobs"; true ;;
  "storage blob copy start"*)
    echo "$(arg --destination-blob "$@")" >> "$T/blobs/$AZURE_STORAGE_ACCOUNT.$(arg --destination-container "$@")" ;;
  "storage blob upload"*) [ -f "$T/fail.upload" ] && exit 1; echo "$name" >> "$blobs" ;;
  "storage blob download"*) cp "$T/content/$(basename "$name")" "$(arg -f "$@")" ;;
  "storage blob delete"*) grep -vx "$name" "$blobs" > "$blobs.new"; mv "$blobs.new" "$blobs" ;;
  "postgres flexible-server show"*administratorLogin*) echo pgadmin ;;
  "postgres flexible-server firewall-rule delete"*) [ -f "$T/slow.cleanup" ] && sleep 2; echo "firewall rule is gone" >> "$CALLS" ;;
  "postgres flexible-server show"*state*)
    if [ -f "$T/state_once" ]; then [ -f "$T/state_asked" ] && exit 1; touch "$T/state_asked"; fi
    head -1 "$T/server_state"
    if [ "$(wc -l < "$T/server_state")" -gt 1 ]; then sed 1d "$T/server_state" > "$T/s"; mv "$T/s" "$T/server_state"; fi ;;
  "postgres flexible-server show"*keep-until*) cat "$T/keep_until" 2>/dev/null; true ;;
  "postgres flexible-server start"*) echo Ready > "$T/server_state" ;;
  "postgres flexible-server stop"*) echo Stopped > "$T/server_state" ;;
  "tag update"*Merge*) sed 's/.*keep-until=\([0-9-]*\).*/\1/' <<< "$*" > "$T/keep_until" ;;
  "tag update"*Delete*) rm "$T/keep_until" ;;
  "containerapp show"*DB_NAME*) cat "$T/prod_database" ;;
  "containerapp show"*) echo "ca-volunteer-media-dev--rev1" ;;
  "containerapp revision show"*replicas*) echo 0 ;;
  "containerapp revision list"*) cat "$T/active" ;;
  "containerapp revision show"*health*) printf 'Healthy\nRunning\n' ;;
  "containerapp revision deactivate"*) grep -vx -- "$(arg --revision "$@")" "$T/active" > "$T/a"; mv "$T/a" "$T/active" ;;
  "containerapp revision activate"*) arg --revision "$@" >> "$T/active" ;;
esac
STUB
  cat > "$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "$CALLS"
work=$(sed -n 's/.*-v \([^ ]*\):\/work.*/\1/p' <<< "$*")
if [ -n "$work" ]; then echo "$work" > "$T/work"; else work=$(cat "$T/work" 2>/dev/null); fi
case "$*" in
  *" pg_dump "*)
    [ -f "$T/slow.pg_dump" ] && sleep 20
    [ -f "$T/fail.pg_dump" ] && exit 1
    out=$(sed -n 's/.*-f \/work\/\([^ ]*\).*/\1/p' <<< "$*")
    if [ -n "$out" ]; then echo dump > "$work/$out"; else echo dump; fi ;;
  *" pg_restore --list "*)
    [ -f "$T/fail.check" ] && exit 1
    printf '1; 0 1 TABLE DATA public users pgadmin\n2; 0 2 TABLE DATA public animals pgadmin\n' ;;
  *" pg_restore --file=/dev/null "*) [ -f "$T/cut.off" ] && exit 1; true ;;
  *" pg_restore "*) [ -f "$T/fail.pg_restore" ] && exit 1; true ;;
  *"count(*)"*) if [ -f "$T/fewer.rows" ]; then echo "10 20 29"; else echo "10 20 30"; fi ;;
  "port "*) echo "127.0.0.1:54321" ;;
  "inspect "*) echo "ghcr.io/example@sha256:abc" ;;
esac
STUB
  cat > "$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
echo "curl $*" >> "$CALLS"
case "$*" in *ipify*) echo 203.0.113.9 ;; *health*) echo '{"status":"healthy"}' ;; esac
STUB
  cat > "$T/bin/go" <<'STUB'
#!/usr/bin/env bash
echo "go $*" >> "$CALLS"
[ -f "$T/fail.go" ] && exit 1
while [ $# -gt 0 ]; do
  case "$1" in
    --files) echo '{"media":["images/animals/a.jpg"],"documents":[{"path":"documents/protocols/b.pdf","sample":"pdf"}]}' > "$2" ;;
    --samples) echo pdf > "$2/sample.pdf"; echo docx > "$2/sample.docx" ;;
  esac
  shift
done
STUB
  chmod +x "$T"/bin/*
}

# --- helpers -----------------------------------------------------------------------------------
fail() { echo "    $*"; echo "    --- calls"; sed 's/^/    /' "$CALLS"; echo "    --- output"; sed 's/^/    /' "$T/out"; exit 1; }
run() { "$SCRIPT" "$@" > "$T/out" 2>&1 < "${ANSWERS:-/dev/null}"; STATUS=$?; }
ok() { [ "$STATUS" = 0 ] || fail "expected success, got exit $STATUS"; }
failed() { [ "$STATUS" != 0 ] || fail "expected a failure"; }
called() { grep -qE -- "$1" "$CALLS" || fail "expected a call like: $1"; }
not_called() { ! grep -qE -- "$1" "$CALLS" || fail "didn't expect a call like: $1"; }
says() { grep -qE -- "$1" "$T/out" || fail "expected output like: $1"; }
in_order() { # each pattern first appears after the one before it
  local last=0 line pattern
  for pattern in "$@"; do
    line=$(grep -nE -- "$pattern" "$CALLS" | cut -d: -f1 | awk -v last="$last" '$1 > last { print; exit }')
    [ -n "$line" ] || fail "expected, in this order: $*   (stuck at: $pattern)"
    last=$line
  done
}
cleaned_up() {
  called 'firewall-rule delete .*-n db-copy-'
  [ -z "$(ls -A "$TMPDIR")" ] || fail "the working folder is still there"
}
days_ago() { date -u -v-"$1"d +%Y%m%d 2>/dev/null || date -u -d "$1 days ago" +%Y%m%d; }
chicago_day() { TZ=America/Chicago date -v"$(printf '%+d' "$1")"d +%F 2>/dev/null || TZ=America/Chicago date -d "$1 days" +%F; }

# --- backing up prod ---------------------------------------------------------------------------
test_backup_saves_a_dated_dump() {
  run prod-backup; ok
  grep -qE '^prod-[0-9]{8}-[0-9]{6}\.dump$' "$T/blobs/stvolmediabackup.database" || fail "no dated dump"
  in_order ' pg_dump ' ' pg_restore --list ' ' pg_restore --file=/dev/null ' 'az storage blob upload .*-c database '
  called ' pg_dump .*-h psql-volunteer-media-prod\.postgres\.database\.azure\.com'
  cleaned_up
}
test_backup_cleans_up_when_the_dump_fails() {
  touch "$T/fail.pg_dump"
  run prod-backup; failed; cleaned_up
  not_called 'storage blob upload'
}
test_backup_cleans_up_when_interrupted() {
  touch "$T/slow.pg_dump"
  "$SCRIPT" prod-backup > "$T/out" 2>&1 < /dev/null & local pid=$!
  for _ in $(seq 100); do grep -q ' pg_dump ' "$CALLS" && break; sleep 0.1; done
  kill -TERM "$pid"; local before=$SECONDS
  wait "$pid"; STATUS=$?
  failed; cleaned_up
  [ $((SECONDS - before)) -lt 10 ] || fail "it waited for the dump instead of stopping"
  called 'docker rm -f db-copy-'
  not_called 'storage blob upload'
}
test_backup_cleans_up_when_interrupted_twice() {
  touch "$T/slow.pg_dump" "$T/slow.cleanup"
  "$SCRIPT" prod-backup > "$T/out" 2>&1 < /dev/null & local pid=$!
  for _ in $(seq 100); do grep -q ' pg_dump ' "$CALLS" && break; sleep 0.1; done
  kill -TERM "$pid"
  for _ in $(seq 100); do grep -q 'firewall-rule delete' "$CALLS" && break; sleep 0.1; done
  pkill -TERM -P "$pid"; kill -TERM "$pid" # Ctrl-C reaches both
  wait "$pid"; STATUS=$?
  failed; cleaned_up; called 'firewall rule is gone'
}
test_backup_uses_the_database_of_the_app() {
  echo volunteermedia_restored > "$T/prod_database"
  run prod-backup; ok; called ' pg_dump .*-d volunteermedia_restored '
  : > "$T/prod_database"; : > "$CALLS"
  run prod-backup; failed; not_called ' pg_dump '
}
test_backup_keeps_file_details() {
  echo images/a.jpg > "$T/blobs/stvolunteermediaprod.uploads"
  run prod-backup; ok; called 'copy start'; not_called '--metadata'
}
test_backup_never_shows_the_password() {
  run prod-backup; ok
  ! grep -q "$PASSWORD" "$CALLS" "$T/out" || fail "the password is visible"
}
test_backup_only_copies_new_files() {
  printf '%s\n' images/a.jpg images/b.jpg 'images/c d.jpg' > "$T/blobs/stvolunteermediaprod.uploads"
  printf '%s\n' images/a.jpg images/b.jpg > "$T/blobs/stvolmediabackup.uploads"
  run prod-backup; ok
  [ "$(grep -c 'blob copy start' "$CALLS")" = 1 ] || fail "expected one copy"
  called 'copy start .*--destination-blob images/c d.jpg .*https://stvolunteermediaprod.blob.core.windows.net/uploads/images/c%20d.jpg\?sig=sas'
}
test_backup_keeps_the_newest_three() {
  local old="$T/blobs/stvolmediabackup.database" d
  for d in 100 200 300 400; do echo "prod-$(days_ago $d)-010000.dump"; done > "$old"
  echo "prod-$(days_ago 10)-010000.dump" >> "$old"
  run prod-backup; ok
  # The new one, the one of 10 days ago, and the newest of the old ones.
  [ "$(wc -l < "$old" | tr -d ' ')" = 3 ] || fail "left: $(cat "$old")"
  grep -q "$(days_ago 100)" "$old" || fail "deleted the third newest"
}
test_backup_deletes_nothing_when_it_fails() {
  local old="$T/blobs/stvolmediabackup.database" d
  for d in 100 200 300 400; do echo "prod-$(days_ago $d)-010000.dump"; done > "$old"
  touch "$T/fail.upload"
  run prod-backup; failed; cleaned_up
  not_called 'storage blob delete'
}
# shellcheck disable=SC1090 # it is the script under test
test_refuse_prod_stops() {
  ( source "$SCRIPT"; refuse_prod psql-volunteer-media-prod ) > "$T/out" 2>&1; STATUS=$?; failed
  ( source "$SCRIPT"; refuse_prod psql-volunteer-media-dev ) > "$T/out" 2>&1; STATUS=$?; ok
}
test_setup_asks_first() {
  echo no > "$T/answers"; ANSWERS="$T/answers" run backup-setup; failed
  not_called ' create '
  run backup-setup --yes; ok
  in_order 'group create' 'storage account create .*--allow-blob-public-access false' 'lock create .*CanNotDelete'
}
test_unknown_commands_are_refused() { run prod-restore; failed; says 'Usage'; }

# --- the sanitized copy ------------------------------------------------------------------------
COPY=prod-20261228-010000
seed_backup() { echo "$COPY.dump" > "$T/blobs/stvolmediabackup.database"; echo dump > "$T/content/$COPY.dump"; }
seed_copy() {
  # A newer one without copy.dump was never finished.
  printf '%s\n' "$COPY/copy.dump" "$COPY/files.json" "$COPY/samples/sample.pdf" "$COPY/samples/sample.docx" \
    "prod-20261229-010000/files.json" > "$T/blobs/stvolmediabackup.sanitized"
  echo dump > "$T/content/copy.dump"; echo pdf > "$T/content/sample.pdf"; echo docx > "$T/content/sample.docx"
  echo '{"media":["images/animals/a.jpg","images/animals/b.mp4"],"documents":[{"path":"documents/protocols/c.docx","sample":"docx"}],"rows":"10 20 30"}' > "$T/content/files.json"
  printf '%s\n' images/animals/a.jpg images/animals/b.mp4 images/animals/other.jpg documents/protocols/c.docx > "$T/blobs/stvolmediabackup.uploads"
}
# shellcheck disable=SC1090,SC2034 # it is the script under test, which uses ASSUME_YES
loading() { ( source "$SCRIPT"; ASSUME_YES=${YES-1}; start_work; choose_copy; load_dev ) > "$T/out" 2>&1 < "${ANSWERS:-/dev/null}"; STATUS=$?; }

test_make_uploads_nothing_when_sanitizing_fails() {
  seed_backup; touch "$T/fail.go"
  run sanitized-make; failed
  not_called 'storage blob upload'; called 'docker rm -f .*db-copy-scratch-'
  [ -z "$(ls -A "$TMPDIR")" ] || fail "the working folder is still there"
}
test_make_uploads_the_dump_last() {
  seed_backup
  run sanitized-make; ok
  [ "$(tail -1 "$T/blobs/stvolmediabackup.sanitized")" = "$COPY/copy.dump" ] || fail "copy.dump was not the last upload"
  [ "$(wc -l < "$T/blobs/stvolmediabackup.sanitized" | tr -d ' ')" = 4 ] || fail "expected 4 files"
}
test_make_keeps_the_scratch_database_private() {
  seed_backup
  run sanitized-make; ok
  called 'docker run .*db-copy-scratch-.*--tmpfs /var/lib/postgresql/data .*-p 127\.0\.0\.1::5432'
}
test_make_without_a_backup_says_so() { run sanitized-make; failed; says 'no backup yet'; }
test_make_creates_the_test_password_once() {
  seed_backup
  run sanitized-make; ok
  local first; first=$(cat "$T/test-password")
  [ "${#first}" -ge 24 ] || fail "too short"
  run sanitized-make; ok
  [ "$first" = "$(cat "$T/test-password")" ] || fail "it was replaced"
  ! grep -q "$first" "$CALLS" "$T/out" || fail "the test password is visible"
}
test_make_stops_when_the_test_password_is_not_saved() {
  seed_backup; touch "$T/fail.secret_set"
  run sanitized-make; failed; says 'test password'
  not_called 'storage blob upload'
}
test_load_dev_leaves_captions_out() {
  seed_copy
  loading; ok
  [ "$(grep -c 'copy start .*--metadata sanitized=true' "$CALLS")" = 2 ] || fail "file details were copied"
}
test_load_dev_notices_missing_photos() {
  seed_copy; echo images/animals/other.jpg > "$T/blobs/stvolmediabackup.uploads"
  loading; failed; says '2 of 2 files'
}
test_only_the_chosen_storage_account_is_used() {
  export AZURE_STORAGE_CONNECTION_STRING='AccountName=stvolunteermediaprod;AccountKey=x' AZURE_STORAGE_SAS_TOKEN=x
  seed_copy
  loading; ok; not_called 'another account'
}
test_load_dev_works_after_an_interrupted_load() { seed_copy; loading; ok; called 'DROP SCHEMA IF EXISTS public CASCADE'; }
test_load_dev_without_a_copy_changes_nothing() { loading; failed; not_called 'psql|firewall-rule'; says 'no sanitized copy yet'; }
test_load_dev_with_a_cut_off_file_changes_nothing() {
  seed_copy; touch "$T/cut.off"
  loading; failed; not_called 'psql|firewall-rule'
}
test_load_dev_only_copies_listed_files() {
  seed_copy
  loading; ok
  [ "$(grep -c 'blob copy start' "$CALLS")" = 2 ] || fail "expected two copies"
  not_called 'other.jpg'
  called 'blob upload .*-n documents/protocols/c.docx .*sample.docx'
  not_called 'copy start .*documents/'
  called ' psql .*-h psql-volunteer-media-dev\.'
  not_called 'psql-volunteer-media-prod'
  cleaned_up
}
test_load_dev_asks_first() {
  seed_copy; echo no > "$T/answers"
  YES='' ANSWERS="$T/answers" loading; failed
  not_called ' psql |firewall-rule'
}
test_load_dev_notices_missing_rows() {
  seed_copy; touch "$T/fewer.rows"
  loading; failed; says 'users'
}
test_local_load_only_touches_the_local_container() {
  seed_copy
  run local-load --yes; ok
  in_order 'docker exec .*volunteer_media_db_dev dropdb' 'docker exec .*volunteer_media_db_dev createdb' 'docker exec .*volunteer_media_db_dev pg_restore'
  not_called 'database\.azure\.com|firewall-rule'
  says 'STORAGE_PROVIDER=azure'
}

# --- dev on and off ----------------------------------------------------------------------------
test_down_stops_in_order() {
  run dev-down; ok
  in_order 'metrics alert update .*alert-app-errors-volunteer-media-dev .*--enabled false' 'containerapp revision deactivate' 'flexible-server stop'
  not_called 'prod'
}
test_down_twice_is_fine() {
  echo Stopped > "$T/server_state"; : > "$T/active"
  run dev-down; ok
  not_called 'flexible-server stop|revision deactivate'
}
test_up_starts_in_order() {
  echo Stopped > "$T/server_state"; : > "$T/active"
  run dev-up; ok
  in_order 'flexible-server start' 'flexible-server show .*state' 'revision activate' 'curl .*https://dev.myhaws.org/health' 'alert update .*--enabled true'
  not_called 'prod'
}
test_up_when_already_on_is_fine() {
  run dev-up; ok
  not_called 'flexible-server start|revision activate'
}
test_up_waits_while_stopping() {
  printf 'Stopping\nStopping\nStopped\n' > "$T/server_state"; : > "$T/active"
  run dev-up; ok
  [ "$(grep -c 'flexible-server start' "$CALLS")" = 1 ] || fail "expected one start"
}
test_down_waits_while_starting() {
  printf 'Starting\nReady\n' > "$T/server_state"
  run dev-down; ok
  in_order 'flexible-server show .*state' 'flexible-server stop'
}
test_up_gives_up_on_a_server_that_never_starts() {
  echo Updating > "$T/server_state"
  run dev-up; failed; says 'Updating'
}
test_up_fresh_leaves_the_app_off() {
  seed_copy; echo Stopped > "$T/server_state"
  run dev-up --fresh --yes; ok
  in_order 'alert update .*--enabled false' 'revision deactivate' 'flexible-server start' ' pg_restore .*-h psql-volunteer-media-dev'
  not_called 'revision activate|--enabled true'
  says 'deploy-ghcr-az.sh --env dev'
}
test_up_fresh_that_fails_leaves_the_app_off() {
  seed_copy; touch "$T/fail.pg_restore"
  run dev-up --fresh --yes; failed; cleaned_up
  not_called 'revision activate'
}
test_up_fresh_changes_nothing_without_a_yes() {
  seed_copy; echo no > "$T/answers"
  ANSWERS="$T/answers" run dev-up --fresh; failed; says 'nothing was changed'
  not_called 'deactivate|--enabled false|flexible-server start'
}
test_up_fresh_changes_nothing_without_a_copy() {
  run dev-up --fresh --yes; failed
  not_called 'deactivate|--enabled false|flexible-server start'
}
test_down_stops_every_revision() {
  printf '%s\n' ca-volunteer-media-dev--old ca-volunteer-media-dev--rev1 > "$T/active"
  run dev-down; ok
  called 'revision deactivate .*--old'; called 'revision deactivate .*--rev1'
}
test_down_asks_for_the_state_once() {
  touch "$T/state_once"
  run dev-down; ok; called 'flexible-server stop'
}
test_nightly_respects_keep() {
  chicago_day 0 > "$T/keep_until"
  run dev-down --nightly; ok; not_called 'deactivate|flexible-server stop'
  run dev-down; ok; called 'flexible-server stop'
}
test_nightly_stops_after_keep() {
  chicago_day -1 > "$T/keep_until"
  run dev-down --nightly; ok; called 'flexible-server stop'
}
test_keep_lasts_until_dev_down() {
  run dev-up --keep 2; ok
  called "tag update .*--operation Merge .*keep-until=$(chicago_day 2)"
  run dev-up; ok
  [ "$(cat "$T/keep_until")" = "$(chicago_day 2)" ] || fail "the second dev-up forgot it"
  run dev-down; ok
  called 'tag update .*--operation Delete .*keep-until'
}
test_keep_needs_a_number() { run dev-up --keep soon; failed; not_called 'flexible-server'; }

# --- the backup before a prod deploy -----------------------------------------------------------
deploy() { "$ROOT/scripts/deploy-ghcr-az.sh" --skip-build "$@" > "$T/out" 2>&1 < /dev/null; STATUS=$?; }

test_prod_deploy_backs_up_first() {
  deploy --env prod; ok
  in_order ' pg_dump ' 'blob upload .*-c database ' 'containerapp update'
}
test_prod_deploy_stops_without_a_backup() {
  touch "$T/fail.pg_dump"
  deploy --env prod; failed
  not_called 'containerapp update'
}
test_skip_backup_skips_it() {
  deploy --env prod --skip-backup; ok
  not_called ' pg_dump '; called 'containerapp update'; says 'Warning.*backup'
}
test_dev_deploy_makes_no_backup() {
  deploy --env dev; ok
  not_called ' pg_dump '; called 'containerapp update'
}

# --- run ---------------------------------------------------------------------------------------
if [ "${1:-}" = "--one" ]; then
  T=$(mktemp -d "${TMPDIR:-/tmp}/db-copy-test.XXXXXX"); export T CALLS="$T/calls"
  trap 'rm -rf "$T"' EXIT
  mkdir -p "$T/bin" "$T/blobs" "$T/content" "$T/tmp"; : > "$CALLS"; : > "$T/out"
  echo "$PASSWORD" > "$T/password"; echo Ready > "$T/server_state"
  echo ca-volunteer-media-dev--rev1 > "$T/active"; echo volunteermedia > "$T/prod_database"
  write_stubs
  export PATH="$T/bin:$PATH" TMPDIR="$T/tmp" DB_COPY_POLL=0
  "$2"
  exit 0
fi
bad=0 total=0
# shellcheck disable=SC2013 # function names have no spaces
for name in $(sed -n 's/^\(test_[a-z_]*\)().*/\1/p' "${BASH_SOURCE[0]}"); do
  case "$name" in *"${1:-}"*) ;; *) continue ;; esac
  total=$((total + 1))
  if output=$(bash "${BASH_SOURCE[0]}" --one "$name" 2>&1); then echo "ok    ${name#test_}"
  else echo "FAIL  ${name#test_}"; echo "$output"; bad=$((bad + 1)); fi
done
echo "$((total - bad)) of $total passed"
[ "$total" -gt 0 ] && [ "$bad" = 0 ]
