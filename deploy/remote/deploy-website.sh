#!/usr/bin/env bash
# Runs ON THE VM (piped via `ssh host 'bash -s' -- <cmd> [args] < deploy/remote/deploy-website.sh`).
#
# Two layouts are supported:
#   legacy   /var/www/pougetdesigns is a plain directory (today's state). The workflow rsyncs
#            straight into it with --delay-updates (all renames at the very end).
#   release  /var/www/pougetdesigns -> /var/www/pougetdesigns-releases/current -> <sha>
#            (one-time manual switch, see deploy/README.md). The workflow rsyncs into a new
#            release dir (hard-linking unchanged files from the current one) and then swaps
#            the `current` symlink atomically. The last $KEEP releases are kept.
#
# Commands:
#   mode                     prints "release" or "legacy"
#   prepare <name>           creates the release dir, prints the --link-dest path (may be empty)
#   activate <name>          atomically points `current` at <name>, prunes old releases
#   list                     lists releases (newest first), marks the active one
#   rollback [name]          activates <name>, or the release before the current one
#
# Env: WEB_ROOT (/var/www/pougetdesigns), RELEASES_DIR (/var/www/pougetdesigns-releases), KEEP (3)
set -euo pipefail

WEB_ROOT="${WEB_ROOT:-/var/www/pougetdesigns}"
RELEASES_DIR="${RELEASES_DIR:-/var/www/pougetdesigns-releases}"
KEEP="${KEEP:-3}"
CURRENT="$RELEASES_DIR/current"

log() { printf '[web-deploy] %s\n' "$*" >&2; }
die() { log "$*"; exit 1; }

valid_name() { [[ "$1" =~ ^[A-Za-z0-9._-]+$ && "$1" != "current" && "$1" != .* ]]; }

mode() {
  if [[ -L "$WEB_ROOT" && -d "$RELEASES_DIR" && -w "$RELEASES_DIR" ]]; then
    echo release
  elif [[ -d "$WEB_ROOT" && ! -L "$WEB_ROOT" ]]; then
    echo legacy
  else
    die "unexpected layout: $WEB_ROOT"
  fi
}

active_release() { [[ -L "$CURRENT" ]] && basename "$(readlink "$CURRENT")" || true; }

# Release dirs, newest activation first (activate touches the dir).
releases_by_age() {
  find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%T@ %f\n' \
    | sort -rn | cut -d' ' -f2-
}

prepare() {
  local name="$1" active
  valid_name "$name" || die "invalid release name: $name"
  [[ "$(mode)" == release ]] || die "prepare needs release layout"
  active="$(active_release)"
  mkdir -p "$RELEASES_DIR/$name"
  # Hard-link unchanged files from the live release, unless we are re-deploying into it.
  if [[ -n "$active" && "$active" != "$name" && -d "$RELEASES_DIR/$active" ]]; then
    echo "$RELEASES_DIR/$active/"
  fi
}

activate() {
  local name="$1" tmp
  valid_name "$name" || die "invalid release name: $name"
  [[ -f "$RELEASES_DIR/$name/index.html" ]] || die "$RELEASES_DIR/$name has no index.html"
  [[ -f "$RELEASES_DIR/$name/404.html" ]] || die "$RELEASES_DIR/$name has no 404.html"
  touch "$RELEASES_DIR/$name"
  tmp="$RELEASES_DIR/.current.$$"
  ln -sfn "$name" "$tmp"
  mv -Tf "$tmp" "$CURRENT"   # rename(2) => atomic switch
  log "active release: $name"
  prune
}

prune() {
  local active n=0 r
  active="$(active_release)"
  while IFS= read -r r; do
    [[ -z "$r" ]] && continue
    n=$((n + 1))
    if (( n > KEEP )) && [[ "$r" != "$active" ]]; then
      log "removing old release $r"
      rm -rf -- "${RELEASES_DIR:?}/$r"
    fi
  done < <(releases_by_age)
}

list() {
  local active r
  active="$(active_release)"
  while IFS= read -r r; do
    [[ "$r" == "$active" ]] && echo "* $r" || echo "  $r"
  done < <(releases_by_age)
}

rollback() {
  local target="${1:-}" active
  active="$(active_release)"
  if [[ -z "$target" ]]; then
    target="$(releases_by_age | grep -vxF -- "$active" | head -n1 || true)"
    [[ -n "$target" ]] || die "no previous release to roll back to"
  fi
  [[ -d "$RELEASES_DIR/$target" ]] || die "unknown release: $target"
  activate "$target"
}

cmd="${1:-}"; shift || true
case "$cmd" in
  mode) mode ;;
  prepare) prepare "${1:?release name}" ;;
  activate) activate "${1:?release name}" ;;
  list) list ;;
  rollback) rollback "${1:-}" ;;
  *) die "usage: $0 {mode|prepare <name>|activate <name>|list|rollback [name]}" ;;
esac
