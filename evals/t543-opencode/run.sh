#!/bin/sh
# T543 spike: start an isolated OpenCode 2 server with a scripted mock model, run the seven checks, stop it.
# Never touches the user's OpenCode config, data or background service: every path is under $SPIKE_DIR.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
export SPIKE_DIR="${SPIKE_DIR:-$HERE/.work}"
OC="${OC:-$HOME/.opencode/bin/opencode}"
mkdir -p "$SPIKE_DIR/oc-iso/config" "$SPIKE_DIR/oc-iso/data" "$SPIKE_DIR/oc-iso/cache" "$SPIKE_DIR/oc-iso/state" "$SPIKE_DIR/oc-proj"
export XDG_CONFIG_HOME="$SPIKE_DIR/oc-iso/config" XDG_DATA_HOME="$SPIKE_DIR/oc-iso/data"
export XDG_CACHE_HOME="$SPIKE_DIR/oc-iso/cache" XDG_STATE_HOME="$SPIKE_DIR/oc-iso/state"
export OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_CLAUDE_CODE=1
export OPENCODE_CONFIG="$HERE/oc-config.json" OPENCODE_SERVER_PASSWORD=spikepw
cd "$SPIKE_DIR/oc-proj"
[ -d .git ] || { git init -q; echo hello > notes.txt; git add -A; git -c user.email=spike@example.com -c user.name=spike commit -qm init; }
MOCK_LOG="$SPIKE_DIR/mock-llm.log" node "$HERE/mock-llm.mjs" & MOCK=$!
"$OC" serve --hostname 127.0.0.1 --port 47811 > "$SPIKE_DIR/oc-serve.log" 2>&1 & SRV=$!
trap 'kill $MOCK $SRV 2>/dev/null; tmux -L ocspike kill-server 2>/dev/null || true' EXIT
sleep 3
node "$HERE/scenarios.mjs"
