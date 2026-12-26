#!/usr/bin/env bash
# Read-only checks on the actual Ghostel VPS. No updates, restarts or secret output.
set -u
APP_ROOT="${APP_ROOT:-$HOME/apps/app-Gostel}"
WEBSITE_ROOT="${WEBSITE_ROOT:-$HOME/apps/GhostelAPPweb}"
WEB_APP_ROOT="${WEB_APP_ROOT:-/var/www/ghostel-web-app}"
WEBSITE_STATIC_ROOT="${WEBSITE_STATIC_ROOT:-/var/www/ghostel}"
BACKUP_ROOT="${BACKUP_ROOT:-/var/backups/ghostel}"
DEPLOYMENT_LAYOUT="${DEPLOYMENT_LAYOUT:-checkout}"
CORE_SERVICE="${CORE_SERVICE:-ghostel-app}"
WEBSITE_SERVICE="${WEBSITE_SERVICE:-ghostel-web-api}"
CORE_PYTHON="${CORE_PYTHON:-$APP_ROOT/backend/.venv/bin/python}"
WEBSITE_PYTHON="${WEBSITE_PYTHON:-$WEBSITE_ROOT/backend/.venv/bin/python}"
SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
failed=0
check() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then printf 'PASS %s\n' "$label"
  else printf 'BLOCK %s\n' "$label"; failed=1; fi
}
clean_repo() {
  local changes
  changes=$(git -C "$1" status --porcelain --untracked-files=normal) || return 1
  [[ -z "$changes" ]]
}
repo_revision() {
  local revision
  revision=$(git -C "$2" rev-parse --verify HEAD 2>/dev/null) || return 1
  printf 'INFO %s revision: %s\n' "$1" "$revision"
}
case "$DEPLOYMENT_LAYOUT" in
  checkout)
    check 'core checkout clean' clean_repo "$APP_ROOT"
    repo_revision core "$APP_ROOT" || failed=1
    check 'website checkout clean' clean_repo "$WEBSITE_ROOT"
    repo_revision website "$WEBSITE_ROOT" || failed=1
    ;;
  artifacts)
    check 'core release artifact hashes' python3 "$SCRIPT_ROOT/verify-release-files.py" "$APP_ROOT" "${CORE_MANIFEST:-}"
    check 'website release artifact hashes' python3 "$SCRIPT_ROOT/verify-release-files.py" "$WEBSITE_ROOT" "${WEBSITE_MANIFEST:-}"
    ;;
  *) echo 'BLOCK: unsupported DEPLOYMENT_LAYOUT'; exit 1 ;;
esac
check 'core Python environment' test -x "$CORE_PYTHON"
check 'website Python environment' test -x "$WEBSITE_PYTHON"
check 'core service active' systemctl is-active --quiet "$CORE_SERVICE"
check 'website service active' systemctl is-active --quiet "$WEBSITE_SERVICE"
check 'Nginx active' systemctl is-active --quiet nginx
check 'Nginx configuration valid (run as privileged operator)' nginx -t
check 'browser app entry exists' test -s "$WEB_APP_ROOT/index.html"
check 'website entry exists' test -s "$WEBSITE_STATIC_ROOT/index.html"
check 'backup directory exists' test -d "$BACKUP_ROOT"
for url in https://api.ghostel.app/api/ https://panel-api.ghostel.app/api/ https://app.ghostel.app/ https://ghostel.app/; do
  check "$url HTTP 2xx" bash -c 'status=$(curl --silent --show-error --connect-timeout 5 --max-time 15 --output /dev/null --write-out "%{http_code}" "$1") && [[ $status == 2[0-9][0-9] ]]' _ "$url"
done
if (( failed )); then
  echo 'BLOCK: resolve preflight failures before any production change.'
  exit 1
fi
echo 'PASS: read-only checks passed; backups, staging tests and release approval are separate requirements.'
