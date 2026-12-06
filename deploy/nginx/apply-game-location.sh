#!/usr/bin/env bash
# Idempotently inserts the /game-ws location (pougetdesigns-game.conf.snippet) into the
# HTTPS server block of the pougetdesigns.com nginx config, right before `location / {`.
#
#   sudo deploy/nginx/apply-game-location.sh            # on the VM, from a repo checkout
#   cat snippet | ssh vm 'sudo bash -s' ...             # or copy both files over first
#
# Steps: backup -> insert (only if the BEGIN marker is missing) -> `nginx -t`
#        -> ok: `systemctl reload nginx` | fail: restore backup, exit 1.
#
# Env (for local tests): CONF, SNIPPET, NGINX (nginx), SYSTEMCTL (systemctl), BACKUP_DIR
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="${CONF:-/etc/nginx/sites-available/pougetdesigns.conf}"
SNIPPET="${SNIPPET:-$HERE/pougetdesigns-game.conf.snippet}"
NGINX="${NGINX:-nginx}"
SYSTEMCTL="${SYSTEMCTL:-systemctl}"
BACKUP_DIR="${BACKUP_DIR:-$(dirname "$CONF")}"
MARKER="# BEGIN catcrime-game-ws"

log() { printf '[apply-game-location] %s\n' "$*"; }

[[ -f "$CONF" ]] || { log "config not found: $CONF"; exit 1; }
[[ -f "$SNIPPET" ]] || { log "snippet not found: $SNIPPET"; exit 1; }

if grep -qF "$MARKER" "$CONF"; then
  log "already present in $CONF – nothing to do"
  exit 0
fi

# Exactly one `location / {` must exist (the one in the 443 server block).
count="$(grep -cE '^[[:space:]]*location[[:space:]]+/[[:space:]]*\{' "$CONF" || true)"
if [[ "$count" != 1 ]]; then
  log "expected exactly one 'location / {' in $CONF, found $count – aborting"
  exit 1
fi

# Backups next to sites-available would NOT be loaded (only sites-enabled is included),
# but keep the name obviously non-config anyway.
backup="$BACKUP_DIR/$(basename "$CONF").bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$CONF" "$backup"
log "backup: $backup"

tmp="$(mktemp "${CONF}.tmp.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
awk -v snippet="$SNIPPET" '
  !done && /^[[:space:]]*location[[:space:]]+\/[[:space:]]*\{/ {
    while ((getline line < snippet) > 0) print line
    close(snippet)
    print ""
    done = 1
  }
  { print }
' "$CONF" > "$tmp"
# Keep owner/mode of the original, then replace in one rename.
chmod --reference="$CONF" "$tmp" 2>/dev/null || chmod 0644 "$tmp"
chown --reference="$CONF" "$tmp" 2>/dev/null || true
mv -f "$tmp" "$CONF"
trap - EXIT

if $NGINX -t; then
  $SYSTEMCTL reload nginx
  log "inserted /game-ws location and reloaded nginx"
else
  log "nginx -t failed – restoring backup"
  cp -p "$backup" "$CONF"
  if $NGINX -t; then
    log "backup restored, config valid again (nginx was NOT reloaded)"
  else
    log "WARNING: restored config still fails nginx -t – check manually"
  fi
  exit 1
fi
