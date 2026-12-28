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
case "$*" in
  "account show"*) echo "00000000-0000-0000-0000-000000000000" ;;
  "keyvault list"*) case "$*" in *prod*) echo kv-prod ;; *) echo kv-dev ;; esac ;;
  "keyvault secret show"*test-login-password*) [ -f "$T/test-password" ] || exit 3; cat "$T/test-password" ;;
  "keyvault secret show"*) cat "$T/password" ;;
  "keyvault secret set"*) cat "$(arg --file "$@")" > "$T/test-password" ;;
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
  "postgres flexible-server show"*state*)
    head -1 "$T/server_state"
    if [ "$(wc -l < "$T/server_state")" -gt 1 ]; then sed 1d "$T/server_state" > "$T/s"; mv "$T/s" "$T/server_state"; fi ;;
  "postgres flexible-server show"*keep-until*) cat "$T/keep_until" 2>/dev/null; true ;;
  "postgres flexible-server start"*) echo Ready > "$T/server_state" ;;
  "postgres flexible-server stop"*) echo Stopped > "$T/server_state" ;;
  "containerapp show"*) echo "ca-volunteer-media-dev--rev1" ;;
  "containerapp revision show"*replicas*) echo 0 ;;
  "containerapp revision show"*active*) cat "$T/app_active" 2>/dev/null || echo true ;;
  "containerapp revision show"*health*) printf 'Healthy\nRunning\n' ;;
  "containerapp revision deactivate"*) echo false > "$T/app_active" ;;
  "containerapp revision activate"*) echo true > "$T/app_active" ;;
esac
STUB
  cat > "$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "$CALLS"
work=$(sed -n 's/.*-v \([^ ]*\):\/work.*/\1/p' <<< "$*")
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
  *"count(*)"*) echo "10 20 30" ;;
  "port "*) echo "127.0.0.1:54321" ;;
  "ps "*|"inspect "*) echo volunteer_media_db_dev ;;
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
chicago_day() { TZ=America/Chicago date -v+"$1"d +%F 2>/dev/null || TZ=America/Chicago date -d "$1 days" +%F; }

# --- backing up prod ---------------------------------------------------------------------------
test_backup_saves_a_dated_dump() {
  run prod-backup; ok
  grep -qE '^prod-[0-9]{8}-[0-9]{6}\.dump$' "$T/blobs/stvolmediabackup.db" || fail "no dated dump"
  in_order ' pg_dump ' ' pg_restore --list ' ' pg_restore --file=/dev/null ' 'az storage blob upload .*-c db '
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
  local old="$T/blobs/stvolmediabackup.db" d
  for d in 100 200 300 400; do echo "prod-$(days_ago $d)-010000.dump"; done > "$old"
  echo "prod-$(days_ago 10)-010000.dump" >> "$old"
  run prod-backup; ok
  # The new one, the one of 10 days ago, and the newest of the old ones.
  [ "$(wc -l < "$old" | tr -d ' ')" = 3 ] || fail "left: $(cat "$old")"
  grep -q "$(days_ago 100)" "$old" || fail "deleted the third newest"
}
test_backup_deletes_nothing_when_it_fails() {
  local old="$T/blobs/stvolmediabackup.db" d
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

# --- run ---------------------------------------------------------------------------------------
if [ "${1:-}" = "--one" ]; then
  T=$(mktemp -d "${TMPDIR:-/tmp}/db-copy-test.XXXXXX"); export T CALLS="$T/calls"
  trap 'rm -rf "$T"' EXIT
  mkdir -p "$T/bin" "$T/blobs" "$T/content" "$T/tmp"; : > "$CALLS"; : > "$T/out"
  echo "$PASSWORD" > "$T/password"; echo Ready > "$T/server_state"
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
