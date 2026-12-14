/**
 * Harnu's own Copilot CLI plugin (T545 D1, A4 study): a `plugin.json`, a `hooks/hooks.json` with a
 * `command` hook per declared event, and the hook script itself. Harnu writes it under its own
 * user-data directory and hands it to a session it launches with `--plugin-dir`, so it never touches
 * the operator's `~/.copilot` and never runs in a session Harnu did not start.
 *
 * The command is constant: `bash '<script>' <event>`. The port and token are not in it; the script
 * reads them from the file `HARNU_COPILOT_ENDPOINT` names, an env var Harnu sets only at launch (hooks
 * inherit the launch env, A4 check 13). Not an `http` hook: Copilot drops one to 127.0.0.1 unless
 * `COPILOT_HOOK_ALLOW_LOCALHOST` is set, and denies every call when its listener is down (A4).
 *
 * Windows (T545 D8, plan D-9): each hook entry also carries a `powershell` command, which Copilot
 * runs on Windows instead of `bash`. It starts `harnu-hook.ps1`, a line-for-line twin of the bash
 * script, in Windows PowerShell (present on every supported Windows), with `-ExecutionPolicy Bypass`
 * so a machine's script policy cannot turn the gate into a deny-everything. Unverified on a Windows
 * machine until the checklist runs (`docs/dev/windows-check-T545-copilot.md`).
 *
 * Fail-closed for the two gates: a `preToolUse` hook that exits non-zero denies the call, one that
 * times out lets it run (A4). So curl gives up after {@link HOOK_CURL_MAX_TIME_S}, far inside the
 * hook's {@link HOOK_TIMEOUT_SEC}, and the script exits 2. Any other event exits 0 and prints nothing:
 * a missing Harnu never disturbs a session.
 *
 * A gate trusts only Harnu's own answer (BUG-12, as Antigravity's script, T545 E4): the reply must
 * echo the script's nonce in a header (`../../../shared/agent-reply-proof.ts`), and its body must be
 * one of the shapes `serializeCopilotDecision` writes for that event. Anything else (a stranger on a
 * reused port, `{}` without the proof, HTML, an empty body) exits 2. No request goes through a proxy.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  AGENT_REPLY_NONCE_HEADER,
  AGENT_REPLY_PROOF_HEADER
} from '../../../shared/agent-reply-proof'
import { COPILOT_DECLARED_HOOK_EVENTS } from './contract/contract'

/** How long the script's curl waits for Harnu. The bridge itself answers within 3.5 s. */
export const HOOK_CURL_MAX_TIME_S = 10

/**
 * How long an observation event waits. Copilot waits for every hook, so a frozen Harnu would cost
 * each of them the full gate limit; these gate nothing, so they give up sooner.
 */
export const HOOK_OBSERVE_MAX_TIME_S = 2

/** Copilot's timeout for the hook; past it Copilot lets the call run, so it must never be reached. */
export const HOOK_TIMEOUT_SEC = 60

/** The events the plugin subscribes to: the contract's declared hook events. */
export const COPILOT_HOOK_EVENTS: readonly string[] = COPILOT_DECLARED_HOOK_EVENTS.map(
  (h) => h.event
)

const GATE_EVENTS = ['preToolUse', 'permissionRequest']

export const COPILOT_HOOK_SCRIPT = `#!/usr/bin/env bash
# Harnu's Copilot CLI hook (T545 D1). Harnu writes this file and rewrites it; do not edit it.
# Copilot runs it for each hook event with the event's JSON on stdin. It forwards the JSON to
# Harnu's hook bridge and prints Harnu's reply. When Harnu cannot be reached, or the reply is not
# Harnu's, a gate (${GATE_EVENTS.join(', ')}) exits 2, which makes Copilot deny the call; any other
# event exits 0 and prints nothing. In a Copilot session Harnu did not start, it does nothing.
set -u
# Byte-wise patterns: in a UTF-8 locale [[:cntrl:]] also matches characters JSON leaves raw (U+2028).
LC_ALL=C
# Every exit before curl reads stdin drains it first: Copilot writes the event JSON there, and a
# script that leaves without reading it makes Copilot write into a closed pipe.
quit() {
  cat >/dev/null 2>&1
  exit "$1"
}
event="\${1:-}"
case "$event" in
  ${GATE_EVENTS.join('|')}) gate=1; max=${HOOK_CURL_MAX_TIME_S} ;;
  ${COPILOT_HOOK_EVENTS.filter((e) => !GATE_EVENTS.includes(e)).join('|')}) gate=0; max=${HOOK_OBSERVE_MAX_TIME_S} ;;
  *) quit 0 ;;
esac
endpoint="\${HARNU_COPILOT_ENDPOINT:-}"
[ -n "$endpoint" ] || quit 0
fail() {
  if [ "$gate" = 1 ]; then
    echo "Harnu could not answer this approval, so the call is denied." >&2
    quit 2
  fi
  quit 0
}
line=""
{ IFS= read -r line || [ -n "$line" ]; } < "$endpoint" 2>/dev/null || fail
port="\${line%% *}"
token="\${line#* }"
[ "$port" != "$line" ] || fail
case "$port" in ''|*[!0-9]*) fail ;; esac
case "$token" in ''|*[!A-Za-z0-9-]*) fail ;; esac
url="http://127.0.0.1:\${port}/agent/copilot/\${token}/\${event}"
# --noproxy: a configured http_proxy would get the URL, token and all (curl proxies 127.0.0.1 too).
if [ "$gate" = 0 ]; then
  out="$(curl -sS --noproxy '*' --fail --max-time "$max" -H 'content-type: application/json' \\
    --data-binary @- "$url" 2>/dev/null)" || fail
  printf '%s' "$out"
  exit 0
fi
# A gate. Copilot's reading of an empty, non-JSON or unknown reply was never measured, so two guards
# stand between curl and Copilot (BUG-12, as Antigravity's script). 1. The reply must echo the nonce
# sent here: only the bridge that checked the token echoes it, never a stranger that took the port
# after Harnu quit.
nonce="$(od -An -N16 -tx1 /dev/urandom 2>/dev/null | tr -d ' \\n')"
case "$nonce" in ''|*[!0-9a-f]*) fail ;; esac
[ "\${#nonce}" -eq 32 ] || fail
# -i puts the headers before the body. "Expect:" stops curl sending Expect: 100-continue, whose
# interim answer would come first.
resp="$(curl -sS --noproxy '*' --fail -i --max-time "$max" -H 'Expect:' \\
  -H 'content-type: application/json' -H "${AGENT_REPLY_NONCE_HEADER}: $nonce" \\
  --data-binary @- "$url" 2>/dev/null)" || fail
hdrs="\${resp%%$'\\r\\n\\r\\n'*}"
[ "$hdrs" != "$resp" ] || fail
out="\${resp#*$'\\r\\n\\r\\n'}"
case "$hdrs"$'\\r\\n' in *$'\\n'"${AGENT_REPLY_PROOF_HEADER}: $nonce"$'\\r\\n'*) ;; *) fail ;; esac
# 2. The body must be one of Harnu's own answers for this event, as the bridge writes them.
out="\${out#"\${out%%[![:space:]]*}"}"
out="\${out%"\${out##*[![:space:]]}"}"
# One JSON string between the prefix $1 and the closing '"}', nothing after it: once its escaped
# backslashes and quotes are gone, no quote and no control character may be left.
one_string() {
  s="\${out#"$1"}"
  s="\${s%'"}'}"
  bs='\\'
  q='"'
  s="\${s//"$bs$bs"/}"
  s="\${s//"$bs$q"/}"
  case "$s" in *"$q"*|*[[:cntrl:]]*) fail ;; esac
}
case "$event:$out" in
  *':{}'|'preToolUse:{"permissionDecision":"allow"}'|'permissionRequest:{"behavior":"allow"}') ;;
  'preToolUse:{"permissionDecision":"allow","permissionDecisionReason":"'*'"}')
    one_string '{"permissionDecision":"allow","permissionDecisionReason":"' ;;
  'preToolUse:{"permissionDecision":"deny","permissionDecisionReason":"'*'"}')
    one_string '{"permissionDecision":"deny","permissionDecisionReason":"' ;;
  'permissionRequest:{"behavior":"deny","message":"'*'"}')
    one_string '{"behavior":"deny","message":"' ;;
  *) fail ;;
esac
printf '%s' "$out"
exit 0
`

/**
 * The Windows twin of {@link COPILOT_HOOK_SCRIPT} (T545 D8). Same contract: read all of stdin first,
 * read the endpoint file, POST the event's bytes unchanged to the bridge within the same limits,
 * never through a proxy, exit 2 for a gate Harnu could not answer or whose reply is not Harnu's
 * (no proof, or a body outside the event's shapes), exit 0 and print nothing otherwise. Windows
 * PowerShell 5.1 syntax, so it runs without PowerShell 7. The event and an observation reply are
 * copied as streams, never decoded; a gate's reply is checked as UTF-8 text and written back as
 * UTF-8, so no console code page can change the JSON.
 */
export const COPILOT_HOOK_PS1 = `# Harnu's Copilot CLI hook for Windows (T545 D8). Harnu writes this file and rewrites it; do not edit it.
# The twin of harnu-hook.sh: Copilot runs it for each hook event with the event's JSON on stdin. It
# forwards the JSON to Harnu's hook bridge and prints Harnu's reply. When Harnu cannot be reached, or
# the reply is not Harnu's, a gate (${GATE_EVENTS.join(', ')}) exits 2, which makes Copilot deny the
# call; any other event exits 0 and prints nothing. In a Copilot session Harnu did not start, it does nothing.
param([string]$HookEvent = '')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# Read all of stdin first: Copilot writes the event JSON there and must never write into a closed pipe.
$in = New-Object System.IO.MemoryStream
try { [Console]::OpenStandardInput().CopyTo($in) } catch { }
$gates = @(${GATE_EVENTS.map((e) => `'${e}'`).join(', ')})
$observed = @(${COPILOT_HOOK_EVENTS.filter((e) => !GATE_EVENTS.includes(e))
  .map((e) => `'${e}'`)
  .join(', ')})
if ($gates -ccontains $HookEvent) { $gate = $true; $max = ${HOOK_CURL_MAX_TIME_S} }
elseif ($observed -ccontains $HookEvent) { $gate = $false; $max = ${HOOK_OBSERVE_MAX_TIME_S} }
else { exit 0 }
function Stop-Hook {
  if ($gate) {
    [Console]::Error.WriteLine('Harnu could not answer this approval, so the call is denied.')
    exit 2
  }
  exit 0
}
$endpoint = $env:HARNU_COPILOT_ENDPOINT
if (-not $endpoint) { exit 0 }
$line = $null
try { $line = Get-Content -LiteralPath $endpoint -TotalCount 1 -ErrorAction Stop } catch { Stop-Hook }
if (-not $line) { Stop-Hook }
$at = $line.IndexOf(' ')
if ($at -lt 1) { Stop-Hook }
$port = $line.Substring(0, $at)
$token = $line.Substring($at + 1)
if ($port -notmatch '^[0-9]+$') { Stop-Hook }
if ($token -cnotmatch '^[A-Za-z0-9-]+$') { Stop-Hook }
# HttpWebRequest, not Invoke-WebRequest: Windows PowerShell 5.1 has no -NoProxy, and a configured
# proxy would get the URL, token and all. Proxy = null sends it straight to 127.0.0.1.
$nonce = ''
if ($gate) {
  # Copilot's reading of an empty, non-JSON or unknown reply was never measured, so two guards stand
  # between the bridge and Copilot (BUG-12, as Antigravity's script). 1. The reply must echo this
  # nonce: only the bridge that checked the token echoes it, never a stranger that took the port.
  $nb = New-Object byte[] 16
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($nb)
  $nonce = -join ($nb | ForEach-Object { $_.ToString('x2') })
}
try {
  [System.Net.ServicePointManager]::Expect100Continue = $false
  $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:" + $port + "/agent/copilot/" + $token + "/" + $HookEvent)
  $req.Method = 'POST'
  $req.Proxy = $null
  $req.Timeout = $max * 1000
  $req.ReadWriteTimeout = $max * 1000
  $req.ContentType = 'application/json'
  if ($gate) { $req.Headers.Add('${AGENT_REPLY_NONCE_HEADER}', $nonce) }
  $bytes = $in.ToArray()
  $req.ContentLength = $bytes.Length
  $rs = $req.GetRequestStream()
  $rs.Write($bytes, 0, $bytes.Length)
  $rs.Close()
  $resp = $req.GetResponse()
  $proof = $resp.Headers['${AGENT_REPLY_PROOF_HEADER}']
  $body = New-Object System.IO.MemoryStream
  $resp.GetResponseStream().CopyTo($body)
  $resp.Close()
} catch { Stop-Hook }
$out = [Console]::OpenStandardOutput()
if (-not $gate) {
  $body.WriteTo($out)
  $out.Flush()
  exit 0
}
if ($proof -cne $nonce) { Stop-Hook }
# 2. The body must be one of Harnu's own answers for this event, as the bridge writes them: one JSON
# string at most, with no raw control character, and nothing after the object.
$text = [System.Text.Encoding]::UTF8.GetString($body.ToArray()).Trim(" \`t\`r\`n".ToCharArray())
$str = '"(?:[^"\\\\\\x00-\\x1f]|\\\\["\\\\/bfnrt]|\\\\u[0-9a-fA-F]{4})*"'
$shapes = @('^\\{\\}\\z')
if ($HookEvent -ceq 'preToolUse') {
  $shapes += '^\\{"permissionDecision":"allow"\\}\\z'
  $shapes += '^\\{"permissionDecision":"(?:allow|deny)","permissionDecisionReason":' + $str + '\\}\\z'
} else {
  $shapes += '^\\{"behavior":"allow"\\}\\z'
  $shapes += '^\\{"behavior":"deny","message":' + $str + '\\}\\z'
}
$known = $false
foreach ($shape in $shapes) { if ($text -cmatch $shape) { $known = $true } }
if (-not $known) { Stop-Hook }
$ok = (New-Object System.Text.UTF8Encoding $false).GetBytes($text)
$out.Write($ok, 0, $ok.Length)
$out.Flush()
exit 0
`

/** Single-quote `s` for bash. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

export interface PluginFile {
  content: string
  mode: number
}

/** Single-quote `s` for PowerShell: a literal string, so no `$` or backtick in a path is read. */
function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}

type HookEntry = { type: 'command'; bash: string; powershell: string; timeoutSec: number }

/** The plugin's files, keyed by path relative to `pluginDir`. Pure. */
export function copilotPluginFiles(pluginDir: string): Record<string, PluginFile> {
  const script = shellQuote(join(pluginDir, 'harnu-hook.sh'))
  const ps1 = psQuote(join(pluginDir, 'harnu-hook.ps1'))
  const hooks: Record<string, HookEntry[]> = {}
  for (const event of COPILOT_HOOK_EVENTS) {
    hooks[event] = [
      {
        type: 'command',
        bash: `bash ${script} ${event}`,
        powershell: `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ${ps1} ${event}`,
        timeoutSec: HOOK_TIMEOUT_SEC
      }
    ]
  }
  return {
    'plugin.json': {
      content:
        JSON.stringify(
          {
            name: 'harnu',
            version: '1.0.0',
            description: 'Harnu: approvals and session state for sessions Harnu started.'
          },
          null,
          2
        ) + '\n',
      mode: 0o644
    },
    'hooks/hooks.json': {
      content: JSON.stringify({ version: 1, hooks }, null, 2) + '\n',
      mode: 0o644
    },
    'harnu-hook.sh': { content: COPILOT_HOOK_SCRIPT, mode: 0o644 },
    'harnu-hook.ps1': { content: COPILOT_HOOK_PS1, mode: 0o644 }
  }
}

/**
 * Write the plugin under `pluginDir`. Idempotent: a file whose content is already right is left
 * alone, and a changed one is replaced through a rename, so a running hook never reads half a file.
 */
export async function writeCopilotPlugin(pluginDir: string): Promise<void> {
  for (const [rel, file] of Object.entries(copilotPluginFiles(pluginDir))) {
    const target = join(pluginDir, rel)
    const current = await readFile(target, 'utf8').catch(() => null)
    if (current === file.content) continue
    await mkdir(dirname(target), { recursive: true })
    const tmp = `${target}.${process.pid}.tmp`
    await writeFile(tmp, file.content, { mode: file.mode })
    await rename(tmp, target)
  }
}
