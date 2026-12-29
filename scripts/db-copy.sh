#!/usr/bin/env bash
# Backs up prod, makes a sanitized copy of a backup, and runs Azure dev on that copy only while
# somebody is testing. DEPLOYMENT.md explains when to use what; `task --list` has the shortcuts.
#
# Needs az (signed in), docker, curl and jq. sanitized-make also needs Go.
# Works with the bash 3.2 that macOS has.
#
# This repository is public: never write a dump to the repository folder, or what is in it to the
# output, which can end up in a workflow's log.
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage: scripts/db-copy.sh <command>

  backup-setup [--yes]    Create the storage account for the backups. Needed once
  prod-backup             Back up prod's database and files
  sanitized-make          Make a sanitized copy of the newest backup
  dev-up                  Turn dev on: the database server, then the app
      --fresh [--yes]     Load the newest sanitized copy first, and leave the app off for a deploy
      --keep <nights>     Leave it on for this many nights (1 to 7), or until dev-down
  dev-down                Turn dev off
      --nightly           Unless --keep said otherwise
  local-load [--yes]      Replace the local Docker database with the newest sanitized copy
USAGE
}

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DATABASE=volunteermedia # Of dev
PG_IMAGE=pgvector/pgvector:pg15 # The version of the servers
BACKUP_GROUP=rg-volunteer-media-backup
BACKUP_ACCOUNT=stvolmediabackup
BACKUP_REGION=eastus2 # Not prod's, which is centralus
KEEP_DAYS=90
KEEP_NEWEST=3 # However old they are
POLL=${DB_COPY_POLL:-15}
SCRATCH="db-copy-scratch-$$"
DEV_APP=ca-volunteer-media-dev
DEV_ALERT=alert-app-errors-volunteer-media-dev
DEV_URL=https://dev.myhaws.org
LOCAL_CONTAINER=volunteer_media_db_dev # From docker-compose.yml, as is the database
LOCAL_DATABASE=volunteer_media_dev
ROW_COUNTS="SELECT concat_ws(' ', (SELECT count(*) FROM users), (SELECT count(*) FROM animals),
  (SELECT count(*) FROM animal_comments))"

ASSUME_YES=""
FRESH=""
KEEP=""
NIGHTLY=""
WORK=""
OPEN_FIREWALLS=""

# --- basics ------------------------------------------------------------------------------------
say() { echo "$*"; }
die() { echo "Error: $*" >&2; exit 1; }

# shellcheck disable=SC2329 # called by the trap
cleanup() {
  local status=$? env
  trap - EXIT
  trap '' INT TERM HUP # A second Ctrl-C must not stop this, or the az below
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
  docker rm -f "db-copy-pg-$$" "$SCRATCH" > /dev/null 2>&1 || true
  for env in $OPEN_FIREWALLS; do
    az postgres flexible-server firewall-rule delete -g "$(group "$env")" -s "$(server "$env")" -n "db-copy-$$" --yes -o none ||
      echo "Warning: delete the firewall rule db-copy-$$ of $(server "$env") yourself, it is still there." >&2
  done
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi # Again, for what the containers still wrote
  exit "$status"
}

start_work() {
  local tool
  for tool in az docker curl jq "$@"; do command -v "$tool" > /dev/null || die "$tool is not installed"; done
  az account show --query id -o tsv > /dev/null || die "sign in to Azure first: az login"
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/db-copy.XXXXXX")
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
}

confirm() {
  local answer=""
  [ -z "$ASSUME_YES" ] || return 0
  printf '%s Type yes to go on: ' "$1"
  read -r answer || die "nobody answered. Use --yes to go on without being asked"
  [ "$answer" = yes ] || die "stopped, nothing was changed"
}

group() { echo "rg-volunteer-media-$1"; }
server() { echo "psql-volunteer-media-$1"; }

refuse_prod() { case "$1" in *prod*) die "this must never write to $1" ;; esac; }

days_ago() { date -u -v-"$1"d +%Y%m%d 2> /dev/null || date -u -d "$1 days ago" +%Y%m%d; }

# --- databases ---------------------------------------------------------------------------------
vault() { az keyvault list -g "$(group "$1")" --query '[0].name' -o tsv; }

# Only for setting PGPASSWORD: never pass it as an argument, or print it.
db_password() {
  az keyvault secret show --vault-name "$(vault "$1")" --name postgresql-admin-password --query value -o tsv ||
    die "can't read the database password from the Key Vault of $1"
}

open_firewall() {
  local address
  address=$(curl -fsS https://api.ipify.org) || die "can't find out this machine's address"
  [[ "$address" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || die "this machine has no IPv4 address"
  OPEN_FIREWALLS="$OPEN_FIREWALLS $1" # First, so that it is also removed when creating it is interrupted
  az postgres flexible-server firewall-rule create -g "$(group "$1")" -s "$(server "$1")" -n "db-copy-$$" \
    --start-ip-address "$address" --end-ip-address "$address" -o none
}

# Runs a Postgres tool, with $WORK as /work. In the background, because bash runs a trap only when
# the command in the foreground has ended: Ctrl-C must not wait for a dump.
pg() {
  docker run --rm --name "db-copy-pg-$$" -e PGPASSWORD -e PGSSLMODE=require -v "$WORK:/work" "$PG_IMAGE" "$@" &
  wait $!
}

# Reads the whole file: the list is at its start, and is there even if the rest is missing.
check_dump() {
  local file=$1 list table
  list="$WORK/list"
  pg pg_restore --list "/work/$file" > "$list" || die "$file is not a complete backup"
  for table in users animals; do
    grep -q "TABLE DATA public $table " "$list" || die "$file has no $table"
  done
  pg pg_restore --file=/dev/null "/work/$file" || die "$file is not a complete backup"
}

# --- files -------------------------------------------------------------------------------------
account_group() {
  case "$1" in
    "$BACKUP_ACCOUNT") echo "$BACKUP_GROUP" ;;
    stvolunteermediaprod) group prod ;;
    stvolunteermediadev) group dev ;;
    *) die "unknown storage account $1" ;;
  esac
}

# storage <account> <arguments of az storage>. The key travels in the environment. The empty ones
# keep az from using another account, which the shell or its settings may name.
storage() {
  local account=$1 key_file="$WORK/key.$1"
  shift
  if [ ! -s "$key_file" ]; then
    az storage account keys list -g "$(account_group "$account")" -n "$account" --query '[0].value' -o tsv > "$key_file" ||
      die "can't get access to the storage account $account. If it isn't there yet, backup-setup creates it"
  fi
  AZURE_STORAGE_CONNECTION_STRING='' AZURE_STORAGE_SAS_TOKEN='' AZURE_STORAGE_ACCOUNT_URL='' AZURE_STORAGE_AUTH_MODE=key \
    AZURE_STORAGE_ACCOUNT=$account AZURE_STORAGE_KEY=$(cat "$key_file") az storage "$@"
}

# list_blobs <account> <container> [prefix]. Leaves out copies that failed or aren't finished.
list_blobs() {
  storage "$1" blob list -c "$2" --prefix "${3:-}" --num-results '*' --include c \
    --query "[?properties.copy.status==null || properties.copy.status=='success'].name" -o tsv
}

in_an_hour() { date -u -v+1H +%Y-%m-%dT%H:%MZ 2> /dev/null || date -u -d '1 hour' +%Y-%m-%dT%H:%MZ; }

# copy_blobs <from> <to> <file with names>: Azure copies them, not this machine.
copy_blobs() {
  local from=$1 to=$2 sas name encoded started=0 missing metadata=()
  refuse_prod "$to"
  # A file's metadata has its caption. Azure copies that too, unless it gets other metadata.
  [ "$to" = "$BACKUP_ACCOUNT" ] || metadata=(--metadata sanitized=true)
  sort -u "$3" > "$WORK/wanted"
  list_blobs "$from" uploads | sort -u > "$WORK/source"
  list_blobs "$to" uploads | sort -u > "$WORK/there"
  missing=$(comm -23 "$WORK/wanted" "$WORK/source" | wc -l | tr -d ' ')
  [ $((missing * 2)) -le "$(wc -l < "$WORK/wanted")" ] ||
    die "$missing of $(wc -l < "$WORK/wanted" | tr -d ' ') files are not in $from"
  [ "$missing" = 0 ] || echo "Warning: $missing files are not in $from, so they can't be copied." >&2
  comm -12 "$WORK/wanted" "$WORK/source" | comm -23 - "$WORK/there" > "$WORK/new"
  NEW_FILES=$(wc -l < "$WORK/new" | tr -d ' ')
  [ "$NEW_FILES" != 0 ] || return 0

  sas=$(storage "$from" container generate-sas --name uploads --permissions r --expiry "$(in_an_hour)" --https-only -o tsv)
  storage "$to" container show --name uploads -o none # Gets the key before the copies below need it
  while IFS= read -r name; do
    encoded=$(jq -rn --arg name "$name" '$name | @uri | gsub("%2F"; "/")')
    # Failures show in the check below.
    storage "$to" blob copy start --destination-container uploads --destination-blob "$name" -o none \
      ${metadata[@]+"${metadata[@]}"} \
      --source-uri "https://$from.blob.core.windows.net/uploads/$encoded?$sas" < /dev/null &
    started=$((started + 1))
    if [ $((started % 8)) = 0 ]; then wait; fi
  done < "$WORK/new"
  wait

  local tries=0
  while [ -n "$(storage "$to" blob list -c uploads --num-results '*' --include c \
    --query "[?properties.copy.status=='pending'].name" -o tsv)" ]; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || die "Azure is still copying files after a long wait. Run this again later"
    sleep "$POLL"
  done
  list_blobs "$to" uploads | sort -u > "$WORK/there"
  missing=$(comm -23 "$WORK/new" "$WORK/there" | wc -l | tr -d ' ')
  [ "$missing" = 0 ] || die "$missing of $NEW_FILES files were not copied. Run this again"
}

# --- backups -----------------------------------------------------------------------------------
backup_setup() {
  confirm "This creates the storage account $BACKUP_ACCOUNT in $BACKUP_REGION, for backups with real data."
  local container id
  az group create -n "$BACKUP_GROUP" -l "$BACKUP_REGION" -o none
  az storage account create -g "$BACKUP_GROUP" -n "$BACKUP_ACCOUNT" -l "$BACKUP_REGION" --sku Standard_LRS --kind StorageV2 \
    --allow-blob-public-access false --min-tls-version TLS1_2 --https-only true -o none
  az storage account blob-service-properties update -g "$BACKUP_GROUP" -n "$BACKUP_ACCOUNT" --enable-versioning true \
    --enable-delete-retention true --delete-retention-days 7 -o none
  cat > "$WORK/policy.json" <<'POLICY'
{"rules": [{"name": "delete-old-versions", "enabled": true, "type": "Lifecycle", "definition": {
  "filters": {"blobTypes": ["blockBlob"]},
  "actions": {"version": {"delete": {"daysAfterCreationGreaterThan": 30}}}}}]}
POLICY
  az storage account management-policy create -g "$BACKUP_GROUP" --account-name "$BACKUP_ACCOUNT" \
    --policy "@$WORK/policy.json" -o none
  for container in database sanitized uploads; do storage "$BACKUP_ACCOUNT" container create --name "$container" -o none; done
  id=$(az storage account show -g "$BACKUP_GROUP" -n "$BACKUP_ACCOUNT" --query id -o tsv)
  az lock create --name keep-backups --lock-type CanNotDelete --resource "$id" --notes "Backups of prod" -o none
  say "The storage account $BACKUP_ACCOUNT is ready."
}

prod_backup() {
  local name user database
  name="prod-$(date -u +%Y%m%d-%H%M%S).dump"
  storage "$BACKUP_ACCOUNT" container show --name database -o none # Before the dump, which takes a while
  # From the app, because restoring a backup moves it to another database.
  database=$(az containerapp show -g "$(group prod)" -n ca-volunteer-media-prod \
    --query "properties.template.containers[0].env[?name=='DB_NAME'].value | [0]" -o tsv)
  [ -n "$database" ] || die "can't find out which database prod uses"
  say "Backing up prod's database..."
  PGPASSWORD=$(db_password prod)
  export PGPASSWORD
  user=$(az postgres flexible-server show -g "$(group prod)" -n "$(server prod)" --query administratorLogin -o tsv)
  open_firewall prod
  pg pg_dump -h "$(server prod).postgres.database.azure.com" -U "$user" -d "$database" \
    -Fc --no-owner --no-acl --no-comments -f "/work/$name" || die "the dump failed"
  check_dump "$name"
  storage "$BACKUP_ACCOUNT" blob upload -c database -n "$name" -f "$WORK/$name" --no-progress -o none

  say "Copying new files..."
  list_blobs stvolunteermediaprod uploads > "$WORK/all-files"
  copy_blobs stvolunteermediaprod "$BACKUP_ACCOUNT" "$WORK/all-files"
  delete_old_backups
  say "Backed up prod: $name ($(du -h "$WORK/$name" | cut -f1 | tr -d ' ')) and $NEW_FILES new files."
}

delete_old_backups() {
  local oldest name
  oldest=$(days_ago "$KEEP_DAYS")
  list_blobs "$BACKUP_ACCOUNT" database prod- | sort -r | tail -n +$((KEEP_NEWEST + 1)) > "$WORK/older"
  while IFS= read -r name; do
    [[ "$name" =~ ^prod-([0-9]{8})-[0-9]{6}\.dump$ ]] || continue
    [ "${BASH_REMATCH[1]}" -lt "$oldest" ] || continue
    storage "$BACKUP_ACCOUNT" blob delete -c database -n "$name" -o none < /dev/null
  done < "$WORK/older"
}

# --- the sanitized copy ------------------------------------------------------------------------
# The password of the test logins, made the first time.
test_password() {
  local dev_vault
  dev_vault=$(vault dev)
  if az keyvault secret show --vault-name "$dev_vault" --name test-login-password --query value -o tsv 2> "$WORK/vault-error"; then
    return 0
  fi
  grep -q SecretNotFound "$WORK/vault-error" || die "can't read the Key Vault of dev: $(head -n 1 "$WORK/vault-error")"
  random_password > "$WORK/test-password"
  az keyvault secret set --vault-name "$dev_vault" --name test-login-password --file "$WORK/test-password" --encoding utf-8 -o none ||
    die "can't save the test password in the Key Vault of dev"
  cat "$WORK/test-password"
}

random_password() { od -An -tx1 -N16 /dev/urandom | tr -d ' \n'; }

# A new database in memory, which only this machine can reach and which ends with this script.
start_scratch() {
  local tries=0
  POSTGRES_PASSWORD=$(random_password)
  export POSTGRES_PASSWORD
  docker run -d --rm --name "$SCRATCH" --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD -e POSTGRES_DB=sanitize_scratch \
    -p 127.0.0.1::5432 -v "$WORK:/work" "$PG_IMAGE" > /dev/null
  # Over TCP: while the image sets itself up, it only answers on its socket.
  until docker exec "$SCRATCH" pg_isready -q -h 127.0.0.1 -U postgres; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || die "the throwaway database doesn't start"
    sleep 1
  done
}

sanitized_make() {
  local backup copy port rows password file
  backup=$(list_blobs "$BACKUP_ACCOUNT" database prod- | sort | tail -n 1)
  [ -n "$backup" ] || die "there is no backup yet. Run prod-backup first"
  copy=${backup%.dump}
  password=$(test_password)

  say "Restoring $backup in a throwaway database..."
  storage "$BACKUP_ACCOUNT" blob download -c database -n "$backup" -f "$WORK/raw.dump" --no-progress -o none
  check_dump raw.dump
  start_scratch
  docker exec "$SCRATCH" pg_restore -U postgres -d sanitize_scratch --no-owner --no-acl --exit-on-error /work/raw.dump
  rm -f "$WORK/raw.dump"

  say "Sanitizing..."
  mkdir "$WORK/samples"
  port=$(docker port "$SCRATCH" 5432/tcp | head -n 1)
  (cd "$ROOT" && DB_HOST=localhost DB_PORT=${port##*:} DB_USER=postgres DB_PASSWORD=$POSTGRES_PASSWORD DB_NAME=sanitize_scratch \
    SANITIZE_TEST_PASSWORD=$password go run ./cmd/sanitize --files "$WORK/found.json" --samples "$WORK/samples") ||
    die "nothing was saved"
  rows=$(docker exec "$SCRATCH" psql -U postgres -d sanitize_scratch -Atc "$ROW_COUNTS")
  jq --arg rows "$rows" '. + {rows: $rows}' "$WORK/found.json" > "$WORK/files.json"
  docker exec "$SCRATCH" pg_dump -U postgres -d sanitize_scratch -Fc --no-owner --no-acl --no-comments -f /work/copy.dump
  check_dump copy.dump

  # The dump last: a copy that has it is complete.
  for file in files.json samples/sample.pdf samples/sample.docx copy.dump; do
    storage "$BACKUP_ACCOUNT" blob upload -c sanitized -n "$copy/$file" -f "$WORK/$file" --overwrite true --no-progress -o none
  done
  say "The sanitized copy of $backup is ready: $(row_text "$rows")."
}

row_text() {
  local users animals notes
  read -r users animals notes <<< "$1"
  echo "$users users, $animals animals and $notes notes"
}

# Downloads the newest copy to $WORK and checks it, before anything is replaced.
fetch_copy() {
  local file
  COPY=$(list_blobs "$BACKUP_ACCOUNT" sanitized | sed -n 's#/copy\.dump$##p' | sort | tail -n 1)
  [ -n "$COPY" ] || die "there is no sanitized copy yet. Run sanitized-make first"
  mkdir -p "$WORK/samples"
  for file in files.json samples/sample.pdf samples/sample.docx copy.dump; do
    storage "$BACKUP_ACCOUNT" blob download -c sanitized -n "$COPY/$file" -f "$WORK/$file" --no-progress -o none
  done
  check_dump copy.dump
}

check_rows() {
  local expected
  expected=$(jq -r .rows "$WORK/files.json")
  [ "$1" = "$expected" ] || die "the copy has $(row_text "$expected"), but $2 now has $(row_text "$1"). Load it again"
}

# Everything that can stop load_dev beforehand, while dev still works.
choose_copy() {
  refuse_prod "$(server dev)"
  PGPASSWORD=$(db_password dev)
  export PGPASSWORD
  fetch_copy
  confirm "This replaces everything in the database of $(server dev) with the sanitized copy $COPY."
}

# Replaces dev's database, after choose_copy. The app must be off.
load_dev() {
  local target host user document sample
  target=$(server dev)
  say "Loading $COPY into $target..."
  host="$target.postgres.database.azure.com"
  user=$(az postgres flexible-server show -g "$(group dev)" -n "$target" --query administratorLogin -o tsv)
  open_firewall dev
  pg psql -q -h "$host" -U "$user" -d "$DATABASE" -v ON_ERROR_STOP=1 -c 'DROP SCHEMA IF EXISTS public CASCADE' -c 'CREATE SCHEMA public'
  pg pg_restore -h "$host" -U "$user" -d "$DATABASE" --no-owner --no-acl --exit-on-error /work/copy.dump ||
    die "loading failed, and dev's database is incomplete. Run this again"
  pg psql -h "$host" -U "$user" -d "$DATABASE" -Atc "$ROW_COUNTS" > "$WORK/rows"
  check_rows "$(cat "$WORK/rows")" "$target"

  say "Copying photos..."
  jq -r '.media[]' "$WORK/files.json" > "$WORK/media"
  copy_blobs "$BACKUP_ACCOUNT" stvolunteermediadev "$WORK/media"
  jq -r '.documents[] | [.path, .sample] | @tsv' "$WORK/files.json" > "$WORK/documents"
  while IFS=$'\t' read -r document sample; do
    storage stvolunteermediadev blob upload -c uploads -n "$document" -f "$WORK/samples/sample.$sample" \
      --content-type "$(document_type "$sample")" --overwrite true --no-progress -o none < /dev/null
  done < "$WORK/documents"
  say "Dev has the sanitized copy $COPY: $(row_text "$(cat "$WORK/rows")")."
}

document_type() {
  case "$1" in
    docx) echo application/vnd.openxmlformats-officedocument.wordprocessingml.document ;;
    *) echo application/pdf ;;
  esac
}

local_load() {
  docker exec "$LOCAL_CONTAINER" pg_isready -q -U postgres || die "the local database isn't running. Start it with: make db-start"
  fetch_copy
  confirm "This replaces everything in the local database $LOCAL_DATABASE with the sanitized copy $COPY."
  docker exec "$LOCAL_CONTAINER" dropdb -U postgres --force --if-exists "$LOCAL_DATABASE"
  docker exec "$LOCAL_CONTAINER" createdb -U postgres "$LOCAL_DATABASE"
  docker exec -i "$LOCAL_CONTAINER" pg_restore -U postgres -d "$LOCAL_DATABASE" --no-owner --no-acl --exit-on-error < "$WORK/copy.dump" ||
    die "loading failed, and the local database is incomplete. Run this again"
  check_rows "$(docker exec "$LOCAL_CONTAINER" psql -U postgres -d "$LOCAL_DATABASE" -Atc "$ROW_COUNTS")" "the local database"
  cat <<TEXT
The local database has the sanitized copy $COPY.

Sign in as test-volunteer, test-groupadmin or test-siteadmin. Their password:
  az keyvault secret show --vault-name $(vault dev) --name test-login-password --query value -o tsv

Photos are in the storage of dev, once dev has been loaded too. To see them, put this in .env:
  STORAGE_PROVIDER=azure
  AZURE_STORAGE_ACCOUNT_NAME=stvolunteermediadev
  AZURE_STORAGE_CONTAINER_NAME=uploads
  AZURE_STORAGE_ACCOUNT_KEY=<from: az storage account keys list -n stvolunteermediadev --query '[0].value' -o tsv>
TEXT
}

# --- dev on and off ----------------------------------------------------------------------------
server_state() { az postgres flexible-server show -g "$(group dev)" -n "$(server dev)" --query state -o tsv; }

# Waits while Azure is still changing something: it refuses to start or stop the server then.
# Leaves the state in STATE.
wait_for_server() {
  local tries=0
  while STATE=$(server_state); do
    case " $* " in *" $STATE "*) return 0 ;; esac
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || die "the database server is still $STATE after a long wait"
    sleep "$POLL"
  done
  die "can't get the state of the database server"
}

server_on() {
  wait_for_server Ready Stopped
  if [ "$STATE" = Stopped ]; then
    say "Starting the database server. This takes a few minutes..."
    az postgres flexible-server start -g "$(group dev)" -n "$(server dev)" -o none
    wait_for_server Ready
  fi
}

server_off() {
  wait_for_server Ready Stopped
  if [ "$STATE" = Ready ]; then
    say "Stopping the database server..."
    az postgres flexible-server stop -g "$(group dev)" -n "$(server dev)" -o none
  fi
}

active_revisions() {
  az containerapp revision list -g "$(group dev)" -n "$DEV_APP" --query '[?properties.active].name' -o tsv
}

app_on() {
  local latest active
  latest=$(az containerapp show -g "$(group dev)" -n "$DEV_APP" --query properties.latestRevisionName -o tsv)
  active=$(active_revisions)
  if ! grep -qx -- "$latest" <<< "$active"; then
    az containerapp revision activate -g "$(group dev)" -n "$DEV_APP" --revision "$latest" -o none
  fi
}

# Every revision: after a deploy that failed, the one before it still runs.
app_off() {
  local revision active
  active=$(active_revisions)
  for revision in $active; do
    az containerapp revision deactivate -g "$(group dev)" -n "$DEV_APP" --revision "$revision" -o none
  done
}

# The alert mails when the app doesn't run.
alert() { az monitor metrics alert update -g "$(group dev)" -n "$DEV_ALERT" --enabled "$1" -o none; }

wait_for_app() {
  local tries=0
  until curl -fsS -m 10 "$DEV_URL/health" > /dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 40 ] || die "the app doesn't answer at $DEV_URL. Look at: az containerapp logs show -g $(group dev) -n $DEV_APP"
    sleep "$POLL"
  done
}

shelter_day() { TZ=America/Chicago date -v+"$1"d +%F 2> /dev/null || TZ=America/Chicago date -d "$1 days" +%F; }

# Until when the nightly stop leaves dev on, as a tag of the server.
keep_until() { az postgres flexible-server show -g "$(group dev)" -n "$(server dev)" --query 'tags."keep-until"' -o tsv; }

# change_keep <Merge|Delete> <date>
change_keep() {
  local id
  id=$(az postgres flexible-server show -g "$(group dev)" -n "$(server dev)" --query id -o tsv)
  az tag update --resource-id "$id" --operation "$1" --tags "keep-until=$2" -o none
}

dev_up() {
  if [ -n "$FRESH" ]; then
    choose_copy
    alert false
    app_off
  fi
  server_on
  if [ -n "$KEEP" ]; then change_keep Merge "$(shelter_day "$KEEP")"; fi
  if [ -n "$FRESH" ]; then
    load_dev
    cat <<TEXT

The app is still off, so that a new version finds prod's tables as they are. Now either
  ./scripts/deploy-ghcr-az.sh --env dev     to try a new version, and then
  task dev:up                               to turn on what isn't on yet, the alert included
TEXT
    return 0
  fi
  app_on
  wait_for_app
  alert true
  say "Dev is on: $DEV_URL. Turn it off with: task dev:down"
}

dev_down() {
  local keep today
  keep=$(keep_until)
  if [ -n "$NIGHTLY" ]; then
    today=$(shelter_day 0)
    if [ -n "$keep" ] && [[ ! "$keep" < "$today" ]]; then
      say "Dev stays on until $keep."
      return 0
    fi
  fi
  alert false
  app_off
  if [ -n "$keep" ]; then change_keep Delete "$keep"; fi
  server_off
  say "Dev is off."
}

# --- commands ----------------------------------------------------------------------------------
main() {
  local command=${1:-}
  [ $# = 0 ] || shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --yes) ASSUME_YES=1 ;;
      --fresh) FRESH=1 ;;
      --nightly) NIGHTLY=1 ;;
      --keep)
        [[ "${2:-}" =~ ^[1-7]$ ]] || die "--keep needs a number of nights, 1 to 7"
        KEEP=$2
        shift
        ;;
      *) usage >&2; exit 2 ;;
    esac
    shift
  done
  case "$command" in
    backup-setup) start_work; backup_setup ;;
    prod-backup) start_work; prod_backup ;;
    sanitized-make) start_work go; sanitized_make ;;
    dev-up) start_work; dev_up ;;
    dev-down) start_work; dev_down ;;
    local-load) start_work; local_load ;;
    -h | --help | help) usage ;;
    *) usage >&2; exit 2 ;;
  esac
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
