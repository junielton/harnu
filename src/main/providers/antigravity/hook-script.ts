/**
 * Harnu's Antigravity CLI hook script (T545 E4, plan D-1, D-5, D-6).
 *
 * `agy` runs it for every event of Harnu's `harnu` group in the global `hooks.json`
 * (`hook-file.ts`), as `bash '<script>' <Event>`, with the event's JSON on stdin. It forwards the JSON,
 * wrapped with the row id Harnu set at spawn (`{"harnuRow": <row>, "event": <stdin>}`), to the hook
 * bridge's provider route and prints Harnu's reply. The port and token come from the endpoint file
 * {@link HARNU_ANTIGRAVITY_ENDPOINT_ENV} names (`../../hook-endpoint-file.ts`), never from argv.
 *
 * **It never exits non-zero.** `agy`'s user and workspace hooks fail OPEN on every error: a non-zero
 * exit, a timeout, an empty or invalid reply all let the call run, and a non-zero exit discards even a
 * printed `deny` (vendor changelog 1.5.25; measured on 1.5.30 in the E0 study, P-4). So a gate Harnu
 * cannot answer prints an explicit `deny` and exits 0, within {@link HOOK_CURL_MAX_TIME_S}, well inside
 * the group's own {@link HOOK_GROUP_TIMEOUT_S}. Every other event gets `{}` (no effect).
 *
 * `SessionStart`'s reply is the one other reply `agy` acts on: it puts a system message in the
 * conversation (Harnu's environment doc, T545 E8). So it needs the same proof as a gate and a shape of
 * its own, or it is `{}`. The other events print `{}` whatever answered.
 *
 * The group is global, so it also runs in every `agy` Harnu did not start. Without both of Harnu's
 * variables it prints `{}` at once: no decision, so `agy` applies its own rules (changelog 1.5.30).
 *
 * Its working directory is the folder that holds `hooks.json` (E0), so it uses absolute paths only.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  AGENT_REPLY_NONCE_HEADER,
  AGENT_REPLY_PROOF_HEADER
} from '../../../shared/agent-reply-proof'
import { ANTIGRAVITY_DECLARED_HOOK_EVENTS } from './contract/contract'
import { ANTIGRAVITY_FORCE_ASK } from './hook-events'

/**
 * The variable that carries the row id into `agy`'s environment (T545 E3). Not a secret: the bridge
 * token stays in the endpoint file and never enters a spec.
 */
export const ANTIGRAVITY_ROW_ENV = 'HARNU_ANTIGRAVITY_ROW'

/** The variable that names the bridge's endpoint file; set only when Harnu's group is installed. */
export const HARNU_ANTIGRAVITY_ENDPOINT_ENV = 'HARNU_ANTIGRAVITY_ENDPOINT'

/** How long a gate's curl waits for Harnu. The bridge itself answers within 3.5 s. */
export const HOOK_CURL_MAX_TIME_S = 10

/** How long an observation event waits: it gates nothing, so a frozen Harnu costs it little. */
export const HOOK_OBSERVE_MAX_TIME_S = 2

/** How long `SessionStart` waits: its reply carries the environment doc, about 150 KB (T545 E8). */
export const HOOK_SESSION_START_MAX_TIME_S = 5

/** The `timeout` (seconds) of every entry in Harnu's group: above the script's own limit. */
export const HOOK_GROUP_TIMEOUT_S = 15

/** Every event Harnu's group subscribes to: the contract's declared hook events. */
export const ANTIGRAVITY_HOOK_EVENTS: readonly string[] = ANTIGRAVITY_DECLARED_HOOK_EVENTS.map(
  (h) => h.event
)

/** The events Harnu answers with a decision. */
export const ANTIGRAVITY_GATE_EVENTS: readonly string[] = ['PreToolUse']

/** The reply a gate gets when Harnu cannot answer (plan D-6). */
export const HARNU_UNREACHABLE_DENY = JSON.stringify({
  decision: 'deny',
  reason: 'Harnu could not answer this approval, so the call is denied.'
})

/** The events whose reply is never used: Harnu only hears them. */
const OBSERVED = ANTIGRAVITY_HOOK_EVENTS.filter(
  (e) => !ANTIGRAVITY_GATE_EVENTS.includes(e) && e !== 'SessionStart'
)

export const ANTIGRAVITY_HOOK_SCRIPT = `#!/usr/bin/env bash
# Harnu's Antigravity CLI hook (T545 E4). Harnu writes this file and rewrites it; do not edit it.
# agy runs it for each event of the "harnu" group in ~/.gemini/config/hooks.json, with the event's
# JSON on stdin. It forwards the JSON to Harnu's hook bridge and prints Harnu's reply. It NEVER exits
# non-zero: agy ignores a failed hook, so when Harnu cannot answer a gate (${ANTIGRAVITY_GATE_EVENTS.join(', ')})
# it prints an explicit deny. SessionStart's reply is printed only when it is proven to be Harnu's; every
# other event prints {}. In an agy session Harnu did not start, it prints {} and does nothing.
set -u
# Read all of stdin first: agy writes the event JSON there and must never write into a closed pipe.
body="$(cat 2>/dev/null)" || body=""
event="\${1:-}"
case "$event" in
  ${ANTIGRAVITY_GATE_EVENTS.join('|')}) gate=1; proven=1; max=${HOOK_CURL_MAX_TIME_S} ;;
  SessionStart) gate=0; proven=1; max=${HOOK_SESSION_START_MAX_TIME_S} ;;
  ${OBSERVED.join('|')}) gate=0; proven=0; max=${HOOK_OBSERVE_MAX_TIME_S} ;;
  *) printf '{}'; exit 0 ;;
esac
row="\${${ANTIGRAVITY_ROW_ENV}:-}"
endpoint="\${${HARNU_ANTIGRAVITY_ENDPOINT_ENV}:-}"
if [ -z "$row" ] || [ -z "$endpoint" ]; then
  printf '{}'
  exit 0
fi
fail() {
  if [ "$gate" = 1 ]; then
    printf '%s' '${HARNU_UNREACHABLE_DENY}'
  else
    printf '{}'
  fi
  exit 0
}
case "$row" in *[!A-Za-z0-9-]*) fail ;; esac
line=""
{ IFS= read -r line || [ -n "$line" ]; } < "$endpoint" 2>/dev/null || fail
port="\${line%% *}"
token="\${line#* }"
[ "$port" != "$line" ] || fail
case "$port" in ''|*[!0-9]*) fail ;; esac
case "$token" in ''|*[!A-Za-z0-9-]*) fail ;; esac
[ -n "$body" ] || body=null
url="http://127.0.0.1:\${port}/agent/antigravity/\${token}/\${event}"
if [ "$proven" = 0 ]; then
  printf '{"harnuRow":"%s","event":%s}' "$row" "$body" | curl -sS --noproxy '*' --fail --max-time "$max" \\
    -H 'content-type: application/json' --data-binary @- "$url" >/dev/null 2>&1
  printf '{}'
  exit 0
fi
# A reply agy acts on: a gate, or SessionStart's system message. agy reads an empty, non-JSON or
# unknown gate reply as "no hook" and runs the call (E0, P-4), so two guards stand between curl and
# agy. 1. The reply must echo the nonce sent here: only the bridge that checked the token echoes it,
# never a stranger that took the port after Harnu quit.
nonce="$(od -An -N16 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n')"
case "$nonce" in ''|*[!0-9a-f]*) fail ;; esac
[ "\${#nonce}" -eq 32 ] || fail
# -i puts the headers before the body. "Expect:" stops curl sending Expect: 100-continue, whose
# interim answer would come first. --noproxy: a configured http_proxy would get the URL, token and all.
resp="$(printf '{"harnuRow":"%s","event":%s}' "$row" "$body" | curl -sS --noproxy '*' --fail -i --max-time "$max" \\
  -H 'Expect:' -H 'content-type: application/json' -H "${AGENT_REPLY_NONCE_HEADER}: $nonce" \\
  --data-binary @- "$url" 2>/dev/null)" || fail
hdrs="\${resp%%$'\\r\\n\\r\\n'*}"
[ "$hdrs" != "$resp" ] || fail
out="\${resp#*$'\\r\\n\\r\\n'}"
case "$hdrs"$'\\r\\n' in *$'\\n'"${AGENT_REPLY_PROOF_HEADER}: $nonce"$'\\r\\n'*) ;; *) fail ;; esac
# 2. The body must be one Harnu writes, as the bridge writes it. For a gate, one of four answers (plan
# D-5, and E6's force_ask for a body it could not read).
out="\${out#"\${out%%[![:space:]]*}"}"
out="\${out%"\${out##*[![:space:]]}"}"
if [ "$gate" = 0 ]; then
  # SessionStart: {}, or one system message and nothing else.
  head='{"injectSteps":[{"systemMessage":{"systemMessage":"'
  tail='"}}]}'
  case "$out" in
    '{}') ;;
    "$head"*"$tail")
      # One JSON string, checked like the deny's reason below. With sed: the message is the whole
      # environment doc, and bash 3.2 (macOS) replaces in a string that long in quadratic time.
      message="\${out#"$head"}"
      message="\${message%"$tail"}"
      left="$(printf '%s' "$message" | LC_ALL=C sed -e 's/\\\\\\\\//g' -e 's/\\\\"//g')" || fail
      case "$left" in *'"'*) fail ;; esac
      ;;
    *) fail ;;
  esac
  printf '%s' "$out"
  exit 0
fi
case "$out" in
  '{}'|'{"decision":"auto_approve"}'|'${ANTIGRAVITY_FORCE_ASK}') ;;
  '{"decision":"deny","reason":"'*'"}')
    # One JSON string between the quotes, nothing after it: once its escaped backslashes and quotes
    # are gone, no quote may be left (a second object or key would need one).
    reason="\${out#'{"decision":"deny","reason":"'}"
    reason="\${reason%'"}'}"
    bs='\\'
    q='"'
    reason="\${reason//"$bs$bs"/}"
    reason="\${reason//"$bs$q"/}"
    case "$reason" in *"$q"*) fail ;; esac
    ;;
  *) fail ;;
esac
printf '%s' "$out"
exit 0
`

/**
 * Write the script as `harnu-hook.sh` under `dir`; returns its path. Idempotent: a file already right
 * is left alone, a changed one is replaced through a rename, so a running hook never reads half a file.
 */
export async function writeAntigravityHookScript(dir: string): Promise<string> {
  const target = join(dir, 'harnu-hook.sh')
  const current = await readFile(target, 'utf8').catch(() => null)
  if (current === ANTIGRAVITY_HOOK_SCRIPT) return target
  await mkdir(dir, { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  await writeFile(tmp, ANTIGRAVITY_HOOK_SCRIPT, { mode: 0o644 })
  await rename(tmp, target)
  return target
}
