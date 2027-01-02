#!/bin/sh
# T545 F1 spike: run the ten checks against an isolated Codex app-server with a scripted mock model.
# SPIKE_DIR must be a scratch folder: every Codex process gets HOME and CODEX_HOME under it, so the
# user's ~/.codex is never read or written. Only processes and the tmux server (-L $TMUX_SOCK) this
# script starts are stopped.
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
: "${SPIKE_DIR:?set SPIKE_DIR to a scratch folder outside ~/.codex}"
export SPIKE_DIR
export MOCK_PORT="${MOCK_PORT:-47930}"
export TMUX_SOCK="${TMUX_SOCK:-t545f1}"
mkdir -p "$SPIKE_DIR"
MODE_FILE="$SPIKE_DIR/mode" MOCK_LOG="$SPIKE_DIR/mock-llm.log" node "$HERE/mock-llm.mjs" > "$SPIKE_DIR/mock-llm.out" 2>&1 & MOCK=$!
trap 'kill $MOCK 2>/dev/null; tmux -L "$TMUX_SOCK" kill-server 2>/dev/null || true' EXIT
sleep 0.5
node "$HERE/${SCENARIOS:-scenarios.mjs}"
