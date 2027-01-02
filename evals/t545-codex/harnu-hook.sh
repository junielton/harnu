#!/bin/sh
# Harnu's constant Codex hook, spike version (plan §5.2). The command string Codex hashes is
# fixed per install ("<userData>/codex/harnu-hook.sh" preToolUse): nothing per boot, session or
# folder goes into it. Port and token come from an endpoint file, found through
# HARNU_CODEX_ENDPOINT (set on the app-server Harnu starts) or, failing that, next to this script.
# On any failure to reach Harnu it prints an explicit deny, as the Copilot script does.
#
# Spike-only: the listener's first reply line is a MODE that makes the script misbehave on purpose
# (exit 1, print nothing, sleep past the timeout, print invalid JSON, exit 2), so S5 can record what
# Codex does with each outcome while the entry, and so its trust, stays the same.
deny() {
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\n' "$1"
  exit 0
}
if [ -n "$HARNU_CODEX_ENDPOINT" ]; then EP="$HARNU_CODEX_ENDPOINT"; SRC=env; else EP="$(dirname "$0")/endpoint"; SRC=file; fi
[ -r "$EP" ] || deny "Harnu endpoint file not readable"
read -r PORT TOKEN < "$EP"
RESP=$(curl -s --max-time 3 -X POST --data-binary @- "http://127.0.0.1:$PORT/agent/codex/$TOKEN/$1?src=$SRC") || deny "Harnu did not answer"
MODE=$(printf '%s\n' "$RESP" | head -n 1)
BODY=$(printf '%s\n' "$RESP" | tail -n +2)
case "$MODE" in
  exit1) exit 1 ;;
  exit2) echo "blocked by Harnu (exit 2)" >&2; exit 2 ;;
  empty) exit 0 ;;
  sleep) sleep 30; exit 0 ;;
  badjson) echo '{"hookSpecificOutput": not json'; exit 0 ;;
  *) printf '%s\n' "$BODY" ;;
esac
