/**
 * Harnu's one hook for Codex (T545 F6, plan §5.2): the `PreToolUse` entry every thread gets in its
 * config, the script the entry runs, and whether the operator trusts it.
 *
 * Codex runs a hook only once the operator trusted it in `/hooks`, and keeps the trust by a hash of the
 * entry: the event, the matcher, the command string, the timeout. So the entry is the same for every
 * session, boot and version of one Harnu data folder. The script is not part of the hash and may change
 * with Harnu. Harnu reads the trust and never writes it.
 *
 * The script denies by exiting 2 with the reason on stderr, never by printing: the operator's shell
 * runs it, and when a profile file prints something first, Codex cannot read a printed deny and lets
 * the call run. `onFailure = "block"` turns a crash, a timeout and a missing script into a deny. The
 * script prints nothing in any case, so it can never allow what Codex would ask about.
 *
 * The matcher is `apply_patch`, Codex's edit tool: Codex runs the hook for no other call, so a stopped
 * Harnu or a broken script holds back no shell command and no MCP tool. A patch run from a shell in a
 * form Codex knows is an `apply_patch` call to it as well.
 */
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, posix } from 'node:path'
import {
  AGENT_REPLY_NONCE_HEADER,
  AGENT_REPLY_PROOF_HEADER
} from '../../../shared/agent-reply-proof'
import { TOOL_GUARD_MAX_BYTES } from '../../hook-source'
import { CODEX_PROVIDER_ID } from './provider-id'

/** Codex's limit for the hook. Part of what the operator trusts: never change it. */
export const GUARD_HOOK_TIMEOUT_S = 30
/** How long the script waits for Harnu, which answers at once. */
export const GUARD_CURL_MAX_TIME_S = 5

/** Nobody can say whether a session is an orchestrator, so its patch is denied. */
export const LIST_DAMAGED =
  'Harnu cannot read its list of orchestrator sessions, so this patch is denied in case this session is one. Delete orchestrator-guard/armed.json in Harnu’s data folder, then promote your orchestrators again.'

export const CODEX_GUARD_SCRIPT = `#!/bin/sh
# Harnu's Codex hook (T545 F6). Harnu writes this file and rewrites it; do not edit it.
# Codex runs it before each patch of a session Harnu started, with the call as JSON on stdin.
# It holds an orchestrator session to its contract. It exits 0 and says nothing when Harnu has no
# objection, and exits 2 with the reason on stderr to deny. It never allows a patch by itself, and
# when Harnu does not answer, the patch of an orchestrator session is denied.
set -u
LC_ALL=C
PATH="/usr/bin:/bin:\${PATH:-}"
deny() {
  printf '%s\\n' "$1" >&2
  exit 2
}
silent='Harnu did not answer, so this patch of an orchestrator session is denied. Is Harnu running?'
data="\${0%/*}/.."
call="$(cat)"

# A session that is not an orchestrator goes on as if this hook were not there, with Harnu running or
# not. When who is one cannot be read, Harnu decides and says so.
armed="$data/orchestrator-guard/armed.json"
[ -e "$armed" ] || exit 0
map="$(cat "$armed" 2>/dev/null)" || map=''
case "$map" in
  '{'*'}')
    ask=0
    for id in $(printf '%s\\n' "$map" | tr '"' '\\n' | sed -n 's/^${CODEX_PROVIDER_ID}:\\([A-Za-z0-9._-]*\\)$/\\1/p'); do
      case "$call" in
        *"\\"$id\\""*) ask=1 ;;
        *'"session_id"'*) ;;
        *) ask=1 ;;
      esac
    done
    [ "$ask" = 1 ] || exit 0
    ;;
  *) silent='${LIST_DAMAGED}' ;;
esac
# A subagent works, with Harnu running or not. Codex names it in the fields before the tool's input,
# which holds the model's own text. A quote inside a field is always written with a backslash before
# it, so no text can fake this.
case "$(printf '%s\\n' "$call" | sed 's/"tool_input".*//;q')" in
  *'"agent_id":""'*) ;;
  *'"agent_id":"'*) exit 0 ;;
esac
[ "\${#call}" -le ${TOOL_GUARD_MAX_BYTES} ] ||
  deny 'This patch is too large for Harnu to check (more than ${TOOL_GUARD_MAX_BYTES >> 20} MB), so it is denied in an orchestrator session. Split it, or delegate it.'

line=''
{ IFS= read -r line || [ -n "$line" ]; } 2>/dev/null < "$data/hook-endpoint" || deny "$silent"
port="\${line%% *}"
token="\${line#* }"
case "$port" in '' | *[!0-9]*) deny "$silent" ;; esac
case "$token" in '' | *[!A-Za-z0-9-]*) deny "$silent" ;; esac
nonce="$(od -An -N16 -tx1 /dev/urandom 2>/dev/null | tr -d ' \\n')"
[ "\${#nonce}" -eq 32 ] || deny "$silent"
# The address has Harnu's token, so curl reads it from a pipe: any program can read curl's arguments.
# No .curlrc may change the answer (-q comes first), no proxy may see the address, and "Expect:" keeps
# an interim answer from coming first.
url="http://127.0.0.1:$port/agent/${CODEX_PROVIDER_ID}/$token/preToolUse"
answer="$(printf '%s' "$call" | { printf 'url = "%s"\\n' "$url" | curl -q -K /dev/fd/3 -sS --noproxy '*' --fail -i --max-time ${GUARD_CURL_MAX_TIME_S} \\
  -H 'Expect:' -H 'content-type: application/json' -H "${AGENT_REPLY_NONCE_HEADER}: $nonce" \\
  --data-binary @- 3<&0 0<&4 2>/dev/null; } 4<&0)" || deny "$silent"
eol="$(printf '\\r')
"
head="\${answer%%"$eol$eol"*}"
[ "$head" != "$answer" ] || deny "$silent"
body="\${answer#*"$eol$eol"}"
# Only Harnu sends the nonce back; another program may have its port by now.
case "$head$eol" in *"
${AGENT_REPLY_PROOF_HEADER}: $nonce$eol"*) ;; *) deny "$silent" ;; esac
case "$body" in
  '{}') exit 0 ;;
  '{"deny":"'*'"}')
    reason="\${body#'{"deny":"'}"
    deny "\${reason%'"}'}"
    ;;
esac
deny "$silent"
`

/** Beside the sockets, in the folder only the operator can enter. */
export const codexGuardScriptPath = (dataDir: string): string =>
  posix.join(dataDir, 'codex', 'harnu-hook.sh')

/**
 * `/bin/sh` reads the script, which is never run as a program: macOS holds the first run of a new file
 * while it checks it, up to 25 s in the T545 F6 run, and Harnu writes the script at each start.
 */
const command = (dataDir: string): string =>
  `/bin/sh '${codexGuardScriptPath(dataDir).replace(/'/g, `'\\''`)}' preToolUse`

export interface CodexHookGroup {
  matcher: string
  hooks: Array<{ type: 'command'; command: string; timeout: number; onFailure: 'block' }>
}

/** The value of `hooks.PreToolUse` in a thread's config. The operator trusts exactly this. */
export function codexGuardEntry(dataDir: string): CodexHookGroup[] {
  return [
    {
      matcher: 'apply_patch',
      hooks: [
        {
          type: 'command',
          command: command(dataDir),
          timeout: GUARD_HOOK_TIMEOUT_S,
          onFailure: 'block'
        }
      ]
    }
  ]
}

let writes = 0

/**
 * Write the script. By rename, so a hook that runs now reads the old file or the new one whole. Each
 * write has a name of its own: two sessions can open at once.
 */
export async function writeCodexGuardScript(dataDir: string): Promise<void> {
  const target = codexGuardScriptPath(dataDir)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const tmp = `${target}.${process.pid}.${++writes}.tmp`
  try {
    await writeFile(tmp, CODEX_GUARD_SCRIPT, { mode: 0o600 })
    await chmod(tmp, 0o600)
    await rename(tmp, target)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

/** `absent`: Codex lists no such hook, as in a thread of `/new` or with its hooks feature off. */
export type GuardTrust = 'trusted' | 'untrusted' | 'modified' | 'disabled' | 'absent'

interface ListedHook {
  source?: unknown
  command?: unknown
  enabled?: unknown
  trustStatus?: unknown
}

const TRUST_IT =
  'In the session type /hooks, open PreToolUse, select the hook whose command has harnu-hook.sh and press t. The hook only denies calls.'

/** Why a session cannot be held to the guard, and what the operator can do about it. */
export const GUARD_OFF: Record<Exclude<GuardTrust, 'trusted'> | 'unknown' | 'closed', string> = {
  untrusted: `Codex CLI does not trust Harnu’s hook yet. ${TRUST_IT}`,
  modified: `Codex CLI trusted another version of Harnu’s hook. ${TRUST_IT}`,
  disabled:
    'Harnu’s hook is switched off in Codex CLI. In the session type /hooks, open PreToolUse, select the hook whose command has harnu-hook.sh and press Space.',
  absent: 'This session runs without Harnu’s hook. Restart the session, then try again.',
  unknown: 'Codex CLI did not say whether it trusts Harnu’s hook. Try again in a moment.',
  closed: 'Codex CLI is not running this session. Open the session, then try again.'
}

/** What the answer to `hooks/list` for one thread says of Harnu's hook. */
export function readGuardTrust(answer: unknown, dataDir: string): GuardTrust {
  const data = (answer as { data?: Array<{ hooks?: ListedHook[] }> } | null)?.data ?? []
  const own = data
    .flatMap((d) => d.hooks ?? [])
    .find((h) => h.source === 'sessionFlags' && h.command === command(dataDir))
  if (!own) return 'absent'
  if (own.trustStatus === 'modified') return 'modified'
  if (own.trustStatus !== 'trusted') return 'untrusted'
  // The operator can switch a trusted hook off in `/hooks`: Codex then lets every call run.
  return own.enabled === true ? 'trusted' : 'disabled'
}
