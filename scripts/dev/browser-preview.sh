#!/usr/bin/env bash
#
# Run Harnu's renderer ALONE in a plain browser, with a fake `window.api` and
# fake data, on the Vite dev server with HMR. For layout and visual work: there
# is no main process, so no PTYs, no sessions, no MCP and no disk. To check
# behavior, use scripts/dev/qa-parallel.sh (the real packaged app) instead.
#
# The pidfile + log are keyed off the WORKTREE, like qa-parallel.sh, so two
# worktrees never stop each other's server (give each one its own PORT).
#
# Usage:
#   scripts/dev/browser-preview.sh up       # start Vite in the background (default)
#   scripts/dev/browser-preview.sh status   # is a preview for THIS worktree running?
#   scripts/dev/browser-preview.sh down     # stop the server this script started
#
# PORT=5191 scripts/dev/browser-preview.sh up   # default port: 5190 (strict)

set -euo pipefail

REPO_ROOT=$(git rev-parse --show-toplevel)
cd "$REPO_ROOT"

RAW_NAME=$(basename "$REPO_ROOT")
INSTANCE_NAME="${RAW_NAME//[^a-zA-Z0-9_-]/-}"

PID_FILE="/tmp/harnu-preview-${INSTANCE_NAME}.pid" # "<pid> <port>"
LOG_FILE="/tmp/harnu-preview-${INSTANCE_NAME}.log"
CONFIG="$REPO_ROOT/scripts/dev/browser-preview/vite.config.mts"
VITE="$REPO_ROOT/node_modules/vite/bin/vite.js"
PORT="${PORT:-5190}"

CMD="${1:-up}"

preview_url() {
  echo "http://localhost:$1/"
}

running() {
  # Prints "<pid> <port>" for this worktree's live server, or nothing. The
  # command line check keeps a recycled PID from being mistaken for ours.
  [ -f "$PID_FILE" ] || return 1
  local pid port
  read -r pid port <"$PID_FILE" || return 1
  [ -n "$pid" ] || return 1
  case "$(ps -p "$pid" -o args= 2>/dev/null)" in
    *"$CONFIG"*) echo "$pid $port" ;;
    *) return 1 ;;
  esac
}

cmd_status() {
  local info
  if info=$(running); then
    echo "running: pid ${info% *}, url=$(preview_url "${info#* }"), log=$LOG_FILE"
  else
    echo "not running (worktree: $INSTANCE_NAME)"
  fi
}

cmd_down() {
  local info pid
  if info=$(running); then
    pid=${info% *}
    echo "stopping pid $pid..."
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.2
    done
    if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null || true; fi
  else
    echo "not running (worktree: $INSTANCE_NAME)"
  fi
  rm -f "$PID_FILE"
}

cmd_up() {
  local info
  if info=$(running); then
    echo "already running: pid ${info% *}, url=$(preview_url "${info#* }")"
    echo "run '$0 down' first to change the port."
    return 0
  fi

  if [ ! -f "$VITE" ]; then
    echo "error: vite not found; run 'npm install' first" >&2
    exit 1
  fi

  # setsid (Linux) keeps the server alive when the calling shell's process group
  # is signalled; macOS has no setsid, and nohup is enough there.
  local detach=nohup
  if command -v setsid >/dev/null 2>&1; then detach=setsid; fi

  NO_COLOR=1 PORT="$PORT" "$detach" nice -n 19 node "$VITE" --config "$CONFIG" \
    >"$LOG_FILE" 2>&1 </dev/null &
  local pid=$!
  disown
  echo "$pid $PORT" >"$PID_FILE"

  # "Local:" is printed once the server listens. A busy port makes Vite exit.
  for _ in $(seq 1 100); do
    if grep -q 'Local:' "$LOG_FILE" 2>/dev/null; then
      echo "up: $(preview_url "$PORT") (pid $pid, log=$LOG_FILE)"
      echo "when done: $0 down"
      return 0
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.2
  done

  echo "error: the preview server did not start, see $LOG_FILE" >&2
  tail -n 20 "$LOG_FILE" >&2 || true
  kill "$pid" 2>/dev/null || true
  rm -f "$PID_FILE"
  exit 1
}

case "$CMD" in
  up) cmd_up ;;
  down) cmd_down ;;
  status) cmd_status ;;
  -h | --help)
    sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'
    ;;
  *)
    echo "unknown command: $CMD (expected up|down|status)" >&2
    exit 1
    ;;
esac
