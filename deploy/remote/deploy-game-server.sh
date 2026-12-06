#!/usr/bin/env bash
# Runs ON THE VM (piped via `ssh host 'bash -s' < deploy/remote/deploy-game-server.sh`).
#
# Expects the new files already uploaded to $APP_DIR/incoming/{server.mjs,compose.yml}.
# 1. keeps the current server.mjs/compose.yml as *.prev
# 2. activates the new files, recreates the container
# 3. polls http://127.0.0.1:$PORT/health
# 4. on failure: restores *.prev, recreates again, exits non-zero (job turns red)
#
# Env (all optional): APP_DIR (default ~/catcrime), PORT (8090), HEALTH_RETRIES (30),
# HEALTH_INTERVAL (2 seconds), DOCKER (docker), CURL (curl) – the last two exist for local tests.
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/catcrime}"
PORT="${PORT:-8090}"
HEALTH_URL="http://127.0.0.1:${PORT}/health"
HEALTH_RETRIES="${HEALTH_RETRIES:-30}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-2}"
DOCKER="${DOCKER:-docker}"
CURL="${CURL:-curl}"
INCOMING="$APP_DIR/incoming"

log() { printf '[game-deploy] %s\n' "$*"; }

compose() { $DOCKER compose -f "$APP_DIR/compose.yml" --project-directory "$APP_DIR" "$@"; }

healthy() {
  local i
  for ((i = 1; i <= HEALTH_RETRIES; i++)); do
    if body="$($CURL -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null)"; then
      log "health ok after $i attempt(s): $body"
      return 0
    fi
    sleep "$HEALTH_INTERVAL"
  done
  return 1
}

for f in server.mjs compose.yml; do
  [[ -s "$INCOMING/$f" ]] || { log "missing $INCOMING/$f"; exit 1; }
done

# Validate the new compose file before touching the running container.
$DOCKER compose -f "$INCOMING/compose.yml" --project-directory "$APP_DIR" config --quiet

had_previous=false
if [[ -f "$APP_DIR/server.mjs" ]]; then
  had_previous=true
  cp -p "$APP_DIR/server.mjs" "$APP_DIR/server.mjs.prev"
  [[ -f "$APP_DIR/compose.yml" ]] && cp -p "$APP_DIR/compose.yml" "$APP_DIR/compose.yml.prev"
fi

# Readable for the container user (uid 1000 "node"), files replaced via rename.
chmod 0644 "$INCOMING/server.mjs" "$INCOMING/compose.yml"
mv -f "$INCOMING/server.mjs" "$APP_DIR/server.mjs"
mv -f "$INCOMING/compose.yml" "$APP_DIR/compose.yml"

log "starting new version"
if compose up -d --force-recreate --remove-orphans && healthy; then
  log "deployed successfully"
  exit 0
fi

log "NEW VERSION UNHEALTHY – logs:"
compose logs --tail=50 || true

if [[ "$had_previous" == true ]]; then
  log "rolling back to previous server.mjs"
  cp -p "$APP_DIR/server.mjs" "$APP_DIR/server.mjs.failed"
  mv -f "$APP_DIR/server.mjs.prev" "$APP_DIR/server.mjs"
  [[ -f "$APP_DIR/compose.yml.prev" ]] && mv -f "$APP_DIR/compose.yml.prev" "$APP_DIR/compose.yml"
  if compose up -d --force-recreate --remove-orphans && healthy; then
    log "rollback healthy – previous version is live again"
  else
    log "ROLLBACK ALSO UNHEALTHY – manual action needed"
  fi
else
  log "first deployment failed – nothing to roll back to, stopping container"
  compose down || true
fi
exit 1
