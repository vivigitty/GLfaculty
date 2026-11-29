#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# RTS UAT auto-update: deploys new commits from GitHub (branch $RTS_BRANCH).
#
# Installed on the server as /usr/local/sbin/rts-update (a COPY, run as root
# by rts-update.service / rts-update.timer). It is a copy on purpose: a push
# to GitHub never changes the code that runs as root. Re-install it only when
# this file changes (see docs/DEPLOY_UAT.md).
#
# Flow: fetch → nothing new? exit → backup → fast-forward → npm ci (only if
# package-lock.json changed) → build → seed (adds new policy versions only)
# → restart → health check. Any failure rolls back to the previous commit.
# Git and npm run as the service user, never as root.
#
# Usage: rts-update            deploy if origin has new commits
#        rts-update --force    rebuild and restart even if nothing changed
# ---------------------------------------------------------------------------
set -Eeuo pipefail

APP_DIR="${RTS_APP_DIR:-/opt/rts/app}"
APP_USER="${RTS_USER:-rts}"
BRANCH="${RTS_BRANCH:-main}"
BACKUP_DIR="${RTS_BACKUP_DIR:-/var/backups/rts}"
SERVICE="${RTS_SERVICE:-rts}"
HEALTH_URL="${RTS_HEALTH_URL:-http://127.0.0.1:3000/api/health}"
LOCK_FILE="/run/rts-update.lock"
# A commit that failed to deploy is remembered so the timer does not retry it (and stop the
# service) every few minutes. Pushing a new commit, or --force, tries again.
STATE_DIR="/var/lib/rts-update"
FAILED_FILE="$STATE_DIR/failed-commit"

log() { echo "[rts-update] $*"; }
as_app() { runuser -u "$APP_USER" -- env HOME="/opt/rts" "$@"; }
in_app() { (cd "$APP_DIR" && as_app "$@"); }

healthy() {
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 5 "$HEALTH_URL" | grep -q '"ok":true'; then return 0; fi
    sleep 2
  done
  return 1
}

build_and_restart() {
  local lock_changed="$1"
  # Explicit "|| return 1": set -e does not apply inside a function called from an if.
  if [[ "$lock_changed" == "yes" ]]; then
    log "package-lock.json changed: npm ci"
    in_app npm ci --no-audit --no-fund || return 1
  fi
  log "stopping $SERVICE for the build"
  systemctl stop "$SERVICE" || return 1
  log "npm run build"
  in_app npm run build || return 1
  log "seed (installs new policy versions; never changes existing ones)"
  in_app env NODE_ENV=production npm run seed || return 1
  log "starting $SERVICE"
  systemctl start "$SERVICE" || return 1
  healthy || { log "health check failed: $HEALTH_URL"; return 1; }
}

main() {
  exec 9>"$LOCK_FILE"
  if ! flock -n 9; then log "another update is running; skipping"; exit 0; fi

  local force="no"
  [[ "${1:-}" == "--force" ]] && force="yes"

  in_app git fetch --quiet origin "$BRANCH"
  local prev next
  prev="$(in_app git rev-parse HEAD)"
  next="$(in_app git rev-parse "origin/$BRANCH")"
  if [[ "$prev" == "$next" && "$force" == "no" ]]; then exit 0; fi
  mkdir -p "$STATE_DIR"
  if [[ "$force" == "no" && -f "$FAILED_FILE" && "$(cat "$FAILED_FILE")" == "$next" ]]; then
    exit 0 # already failed once; waiting for a new commit (or --force)
  fi

  if [[ -n "$(in_app git status --porcelain --untracked-files=no)" ]]; then
    log "ERROR: $APP_DIR has local edits to tracked files; not deploying. Fix with: sudo -u $APP_USER git -C $APP_DIR status"
    exit 1
  fi

  log "deploying ${prev:0:7} → ${next:0:7}"
  in_app git log --oneline "$prev..$next" | sed 's/^/[rts-update]   /' || true

  log "backup → $BACKUP_DIR"
  in_app npm run --silent backup -- "$BACKUP_DIR"

  local lock_changed="no"
  if ! in_app git diff --quiet "$prev" "$next" -- package-lock.json; then lock_changed="yes"; fi
  [[ ! -d "$APP_DIR/node_modules" ]] && lock_changed="yes"

  if ! in_app git merge --ff-only --quiet "origin/$BRANCH"; then
    log "ERROR: cannot fast-forward to origin/$BRANCH (server history diverged); not deploying."
    exit 1
  fi

  if build_and_restart "$lock_changed"; then
    rm -f "$FAILED_FILE"
    log "OK: running ${next:0:7}"
    exit 0
  fi

  echo "$next" >"$FAILED_FILE"
  log "FAILED on ${next:0:7}; rolling back to ${prev:0:7}"
  in_app git reset --hard --quiet "$prev"
  if build_and_restart "$lock_changed"; then
    log "rolled back; running ${prev:0:7}. Fix the problem on GitHub; the next push is tried again."
  else
    log "ROLLBACK FAILED: service is down. See journalctl -u $SERVICE and journalctl -u rts-update."
  fi
  exit 1
}

main "$@"
