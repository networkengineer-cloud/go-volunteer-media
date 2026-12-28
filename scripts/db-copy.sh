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
USAGE
}

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
DATABASE=volunteermedia
PG_IMAGE=pgvector/pgvector:pg15 # The version of the servers
BACKUP_GROUP=rg-volunteer-media-backup
BACKUP_ACCOUNT=stvolmediabackup
BACKUP_REGION=eastus2 # Not prod's, which is centralus
KEEP_DAYS=90
KEEP_NEWEST=3 # However old they are
POLL=${DB_COPY_POLL:-15}

ASSUME_YES=""
WORK=""
OPEN_FIREWALLS=""

# --- basics ------------------------------------------------------------------------------------
say() { echo "$*"; }
die() { echo "Error: $*" >&2; exit 1; }

# shellcheck disable=SC2329 # called by the trap
cleanup() {
  local status=$? env
  trap - EXIT INT TERM
  docker rm -f "db-copy-pg-$$" "db-copy-scratch-$$" > /dev/null 2>&1 || true
  for env in $OPEN_FIREWALLS; do
    az postgres flexible-server firewall-rule delete -g "$(group "$env")" -s "$(server "$env")" -n "db-copy-$$" --yes -o none ||
      echo "Warning: delete the firewall rule db-copy-$$ of $(server "$env") yourself, it is still there." >&2
  done
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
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

# storage <account> <arguments of az storage>. The key travels in the environment.
storage() {
  local account=$1 key_file="$WORK/key.$1"
  shift
  if [ ! -s "$key_file" ]; then
    az storage account keys list -g "$(account_group "$account")" -n "$account" --query '[0].value' -o tsv > "$key_file" ||
      die "can't get access to the storage account $account"
  fi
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
  local from=$1 to=$2 sas name encoded started=0 missing
  sort -u "$3" > "$WORK/wanted"
  list_blobs "$from" uploads | sort -u > "$WORK/source"
  list_blobs "$to" uploads | sort -u > "$WORK/there"
  missing=$(comm -23 "$WORK/wanted" "$WORK/source" | wc -l | tr -d ' ')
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
  for container in db sanitized uploads; do storage "$BACKUP_ACCOUNT" container create --name "$container" -o none; done
  id=$(az storage account show -g "$BACKUP_GROUP" -n "$BACKUP_ACCOUNT" --query id -o tsv)
  az lock create --name keep-backups --lock-type CanNotDelete --resource "$id" --notes "Backups of prod" -o none
  say "The storage account $BACKUP_ACCOUNT is ready."
}

prod_backup() {
  local name user
  name="prod-$(date -u +%Y%m%d-%H%M%S).dump"
  say "Backing up prod's database..."
  PGPASSWORD=$(db_password prod)
  export PGPASSWORD
  user=$(az postgres flexible-server show -g "$(group prod)" -n "$(server prod)" --query administratorLogin -o tsv)
  open_firewall prod
  pg pg_dump -h "$(server prod).postgres.database.azure.com" -U "$user" -d "$DATABASE" \
    -Fc --no-owner --no-acl --no-comments -f "/work/$name" || die "the dump failed"
  check_dump "$name"
  storage "$BACKUP_ACCOUNT" blob upload -c db -n "$name" -f "$WORK/$name" --no-progress -o none

  say "Copying new files..."
  list_blobs stvolunteermediaprod uploads > "$WORK/all-files"
  copy_blobs stvolunteermediaprod "$BACKUP_ACCOUNT" "$WORK/all-files"
  delete_old_backups
  say "Backed up prod: $name ($(du -h "$WORK/$name" | cut -f1 | tr -d ' ')) and $NEW_FILES new files."
}

delete_old_backups() {
  local oldest name
  oldest=$(days_ago "$KEEP_DAYS")
  list_blobs "$BACKUP_ACCOUNT" db prod- | sort -r | tail -n +$((KEEP_NEWEST + 1)) > "$WORK/older"
  while IFS= read -r name; do
    [[ "$name" =~ ^prod-([0-9]{8})-[0-9]{6}\.dump$ ]] || continue
    [ "${BASH_REMATCH[1]}" -lt "$oldest" ] || continue
    storage "$BACKUP_ACCOUNT" blob delete -c db -n "$name" -o none < /dev/null
  done < "$WORK/older"
}

# --- commands ----------------------------------------------------------------------------------
main() {
  local command=${1:-}
  [ $# = 0 ] || shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --yes) ASSUME_YES=1 ;;
      *) usage >&2; exit 2 ;;
    esac
    shift
  done
  case "$command" in
    backup-setup) start_work; backup_setup ;;
    prod-backup) start_work; prod_backup ;;
    -h | --help | help) usage ;;
    *) usage >&2; exit 2 ;;
  esac
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
