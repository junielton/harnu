/**
 * Harnu's Antigravity CLI hook script (T545 E4, plan D-1, D-5, D-6).
 *
 * `agy` runs it for every event of Harnu's `harnu` group in the global `hooks.json`
 * (`hook-file.ts`), as `bash '<script>' <Event>`, with the event's JSON on stdin. It forwards the JSON,
 * wrapped with the row id Harnu set at spawn (`{"harnuRow": <row>, "event": <stdin>}`), to the hook
 * bridge's provider route and prints Harnu's reply. The port and token come from the endpoint file
 * {@link HARNU_ANTIGRAVITY_ENDPOINT_ENV} names (`../../hook-endpoint-file.ts`), never from argv.
 *
 * A reply `agy` acts on is printed only with proof that it is Harnu's: the HMAC-SHA256 of the nonce the
 * script sent, made with the proof key it reads beside the endpoint file
 * (`../../../shared/agent-reply-proof.ts`). The key stays in the script's memory: the hash is computed
 * with shell built-ins and `openssl`, `sha256sum` or `shasum` reading their standard input, so the key
 * is in no argument, variable of the environment or request. With no key or no such tool the gate
 * denies and `SessionStart` prints `{}`, and nothing is sent.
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
 *
 * On Windows `agy` runs a hook command through `cmd.exe` (vendor changelog 1.5.8), which cannot run a
 * `.sh`: {@link ANTIGRAVITY_HOOK_PS1} is the same contract for PowerShell (T545 E10). It has not run
 * under `agy` on Windows (`docs/dev/windows-check-T545-antigravity.md`).
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HOOK_PROOF_KEY_FILE } from '../../hook-endpoint-file'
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

/** The PowerShell script's deny when it cannot work at all: under 80 characters, so it never wraps. */
export const HARNU_LAST_RESORT_DENY = JSON.stringify({
  decision: 'deny',
  reason: 'Harnu could not run its hook.'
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
# First, so an inherited xtrace never writes the proof key to stderr.
set +x
# Nor may the key, or anything made from it, reach a child's environment. bash keeps the export mark
# of a variable the caller exported, and an inherited allexport marks every new one: turn that off,
# and drop the names that will hold such a value.
set +a
unset -v key ipad opad esc byte inner bytes expected digest resp hdrs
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
# agy. 1. The reply must carry the HMAC-SHA256 of the nonce sent here, made with the proof key Harnu
# keeps in a file only this user can read. The key is never sent, so a program that took the port and
# read the token and the nonce cannot make it. One that runs as this user can read the file.
nonce="$(od -An -N16 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n')"
case "$nonce" in ''|*[!0-9a-f]*) fail ;; esac
[ "\${#nonce}" -eq 32 ] || fail
# The expected proof, worked out before anything is sent: with no key or no hash tool, nothing is.
# The key is read with a built-in and reaches the hash tool through a pipe, never as an argument.
key=""
{ IFS= read -r key || [ -n "$key" ]; } < "\${endpoint%[/\\\\]*}/${HOOK_PROOF_KEY_FILE}" 2>/dev/null || fail
case "$key" in ''|*[!0-9a-f]*) fail ;; esac
[ "\${#key}" -eq 64 ] || fail
hasher=""
for tool in openssl sha256sum shasum; do
  if command -v "$tool" >/dev/null 2>&1; then hasher="$tool"; break; fi
done
[ -n "$hasher" ] || fail
# The sha256 of stdin, as 64 hex characters.
sha256() {
  case "$hasher" in
    openssl) digest="$(openssl dgst -sha256 2>/dev/null)" || return 1; digest="\${digest##* }" ;;
    sha256sum) digest="$(sha256sum 2>/dev/null)" || return 1; digest="\${digest%% *}" ;;
    *) digest="$(shasum -a 256 2>/dev/null)" || return 1; digest="\${digest%% *}" ;;
  esac
  case "$digest" in ''|*[!0-9a-f]*) return 1 ;; esac
  [ "\${#digest}" -eq 64 ] || return 1
  printf '%s' "$digest"
}
# HMAC (RFC 2104): the key padded to 64 bytes and XORed with 0x36 and 0x5c, as printf escapes.
ipad=""
opad=""
i=0
while [ "$i" -lt 64 ]; do
  byte=0
  [ "$i" -ge 32 ] || byte=$((16#\${key:$((i * 2)):2}))
  # A backslash, x and two hex digits: an escape for the printf that hashes.
  printf -v esc '\\\\x%02x' $((byte ^ 0x36))
  ipad="$ipad$esc"
  printf -v esc '\\\\x%02x' $((byte ^ 0x5c))
  opad="$opad$esc"
  i=$((i + 1))
done
inner="$({ printf "$ipad"; printf '%s' "$nonce"; } | sha256)" || fail
bytes=""
i=0
while [ "$i" -lt 64 ]; do
  bytes="$bytes\\x\${inner:$i:2}"
  i=$((i + 2))
done
expected="$({ printf "$opad"; printf "$bytes"; } | sha256)" || fail
# -i puts the headers before the body. "Expect:" stops curl sending Expect: 100-continue, whose
# interim answer would come first. --noproxy: a configured http_proxy would get the URL, token and all.
resp="$(printf '{"harnuRow":"%s","event":%s}' "$row" "$body" | curl -sS --noproxy '*' --fail -i --max-time "$max" \\
  -H 'Expect:' -H 'content-type: application/json' -H "${AGENT_REPLY_NONCE_HEADER}: $nonce" \\
  --data-binary @- "$url" 2>/dev/null)" || fail
hdrs="\${resp%%$'\\r\\n\\r\\n'*}"
[ "$hdrs" != "$resp" ] || fail
out="\${resp#*$'\\r\\n\\r\\n'}"
case "$hdrs"$'\\r\\n' in *$'\\n'"${AGENT_REPLY_PROOF_HEADER}: $expected"$'\\r\\n'*) ;; *) fail ;; esac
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
 * The Windows twin of {@link ANTIGRAVITY_HOOK_SCRIPT}, for Windows PowerShell 5.1 (and `pwsh`). Plain
 * ASCII: 5.1 reads a script with no BOM as ANSI. Stdin and stdout are raw bytes, so the console code
 * page never touches the event or the reply. The proof key is handed to .NET method calls only, never
 * to a cmdlet or a pipeline, whose arguments module logging can record.
 */
export const ANTIGRAVITY_HOOK_PS1 = `# Harnu's Antigravity CLI hook for Windows (T545 E10). Harnu writes this file and rewrites it; do not
# edit it. The twin of harnu-hook.sh: agy runs it for each event of the "harnu" group in
# ~/.gemini/config/hooks.json, with the event's JSON on stdin. It forwards the JSON to Harnu's hook
# bridge and prints Harnu's reply. It NEVER exits non-zero: agy ignores a failed hook, so when Harnu
# cannot answer a gate (${ANTIGRAVITY_GATE_EVENTS.join(', ')}) it prints an explicit deny. SessionStart's reply is printed only when it is
# proven to be Harnu's; every other event prints {}. In an agy session Harnu did not start, it prints {}.
param([string]$HookEvent = '')
# Everything is inside this try: whatever throws, something is still printed and the exit is 0.
try {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  $replied = $false
  $gate = $false
  function Write-Reply([string]$text) {
    $bytes = [System.Text.UTF8Encoding]::new($false).GetBytes($text)
    $out = [Console]::OpenStandardOutput()
    # Once a byte may be out, nothing else is printed: two replies are not JSON.
    $script:replied = $true
    $out.Write($bytes, 0, $bytes.Length)
    $out.Flush()
  }
  function Stop-Hook {
    if ($gate) {
      Write-Reply '${HARNU_UNREACHABLE_DENY}'
    } else {
      Write-Reply '{}'
    }
    exit 0
  }
  # Read all of stdin first: agy writes the event JSON there and must never write into a closed pipe.
  $stdin = [System.IO.MemoryStream]::new()
  try { [Console]::OpenStandardInput().CopyTo($stdin) } catch { }
  # Names and replies are compared byte for byte: -ceq compares by culture, which skips U+200B, U+FEFF,
  # U+00AD and NUL.
  function Test-Name([string]$name) {
    [string]::Equals($HookEvent, $name, [System.StringComparison]::Ordinal)
  }
  $proven = $false
  $max = ${HOOK_OBSERVE_MAX_TIME_S}
  if (${ANTIGRAVITY_GATE_EVENTS.map((e) => `(Test-Name '${e}')`).join(' -or ')}) {
    $gate = $true
    $proven = $true
    $max = ${HOOK_CURL_MAX_TIME_S}
  } elseif (Test-Name 'SessionStart') {
    $proven = $true
    $max = ${HOOK_SESSION_START_MAX_TIME_S}
  } elseif (-not (${OBSERVED.map((e) => `(Test-Name '${e}')`).join(' -or ')})) {
    Write-Reply '{}'
    exit 0
  }
    $row = $env:${ANTIGRAVITY_ROW_ENV}
    $endpoint = $env:${HARNU_ANTIGRAVITY_ENDPOINT_ENV}
    if (-not $row -or -not $endpoint) {
      Write-Reply '{}'
      exit 0
    }
    if ($row -cnotmatch '^[A-Za-z0-9-]+\\z') { Stop-Hook }
    $lines = [System.IO.File]::ReadAllLines($endpoint)
    if ($lines.Count -lt 1) { Stop-Hook }
    $at = $lines[0].IndexOf(' ')
    if ($at -lt 1) { Stop-Hook }
    $port = $lines[0].Substring(0, $at)
    $token = $lines[0].Substring($at + 1)
    if ($port -cnotmatch '^[0-9]+\\z') { Stop-Hook }
    if ($token -cnotmatch '^[A-Za-z0-9-]+\\z') { Stop-Hook }
    $nonce = ''
    $expected = ''
    if ($proven) {
      # A reply agy acts on. It must carry the HMAC-SHA256 of this nonce, made with the proof key Harnu
      # keeps beside the endpoint file. The key is never sent, so a program that took the port and read
      # the token and the nonce cannot make it. With no key, nothing is sent.
      $random = [byte[]]::new(16)
      [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($random)
      $nonce = [System.BitConverter]::ToString($random).Replace('-', '').ToLowerInvariant()
      $keyPath = [System.IO.Path]::Combine([System.IO.Path]::GetDirectoryName($endpoint), '${HOOK_PROOF_KEY_FILE}')
      $keyLines = [System.IO.File]::ReadAllLines($keyPath)
      if ($keyLines.Count -lt 1) {
        Stop-Hook
      }
      $key = $keyLines[0]
      if ($key -cnotmatch '^[0-9a-f]{64}\\z') {
        Stop-Hook
      }
      $keyBytes = [byte[]]::new(32)
      for ($i = 0; $i -lt 32; $i++) { $keyBytes[$i] = [System.Convert]::ToByte($key.Substring($i * 2, 2), 16) }
      $hmac = [System.Security.Cryptography.HMACSHA256]::new($keyBytes)
      $hash = $hmac.ComputeHash([System.Text.Encoding]::ASCII.GetBytes($nonce))
      $expected = [System.BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()
    }
    $body = [System.IO.MemoryStream]::new()
    $head = [System.Text.Encoding]::ASCII.GetBytes('{"harnuRow":"' + $row + '","event":')
    $body.Write($head, 0, $head.Length)
    if ($stdin.Length -eq 0) {
      $none = [System.Text.Encoding]::ASCII.GetBytes('null')
      $body.Write($none, 0, $none.Length)
    } else {
      $stdin.WriteTo($body)
    }
    $body.WriteByte(125)
    # HttpWebRequest, not Invoke-WebRequest: Windows PowerShell 5.1 has no -NoProxy, and a configured
    # proxy would get the URL, token and all. Proxy = null sends it straight to 127.0.0.1.
    [System.Net.ServicePointManager]::Expect100Continue = $false
    $clock = [System.Diagnostics.Stopwatch]::StartNew()
    $req = [System.Net.HttpWebRequest]::Create('http://127.0.0.1:' + $port + '/agent/antigravity/' + $token + '/' + $HookEvent)
    $req.Method = 'POST'
    $req.Proxy = $null
    $req.AllowAutoRedirect = $false
    $req.Timeout = $max * 1000
    $req.ReadWriteTimeout = $max * 1000
    $req.ContentType = 'application/json'
    if ($proven) { $req.Headers.Add('${AGENT_REPLY_NONCE_HEADER}', $nonce) }
    $req.ContentLength = $body.Length
    $sending = $req.GetRequestStream()
    $body.WriteTo($sending)
    $sending.Close()
    $resp = $req.GetResponse()
    if (-not $proven) {
      Write-Reply '{}'
      exit 0
    }
    if ([int]$resp.StatusCode -ne 200) { Stop-Hook }
    $proof = $resp.Headers['${AGENT_REPLY_PROOF_HEADER}']
    if (-not [string]::Equals($proof, $expected, [System.StringComparison]::Ordinal)) { Stop-Hook }
    # The whole exchange has one limit, as curl --max-time does: the timeouts above are per operation,
    # so a reply sent a byte at a time would outlast them and agy would let the call run.
    $stream = $resp.GetResponseStream()
    $got = [System.IO.MemoryStream]::new()
    $buffer = [byte[]]::new(65536)
    while ($true) {
      $left = [int]($max * 1000 - $clock.ElapsedMilliseconds)
      if ($left -le 0) { Stop-Hook }
      $read = $stream.ReadAsync($buffer, 0, $buffer.Length)
      if (-not $read.Wait($left)) { Stop-Hook }
      if ($read.Result -le 0) { break }
      $got.Write($buffer, 0, $read.Result)
    }
    $text = [System.Text.Encoding]::UTF8.GetString($got.ToArray()).Trim(" \`t\`r\`n\`f\`v".ToCharArray())
    # The body must be one Harnu writes, as the bridge writes it. For a gate, one of four answers; for
    # SessionStart, {} or one system message and nothing else.
    if ($gate) {
      $whole = @('{}', '{"decision":"auto_approve"}', '${ANTIGRAVITY_FORCE_ASK}')
      $open = '{"decision":"deny","reason":"'
      $close = '"}'
    } else {
      $whole = @('{}')
      $open = '{"injectSteps":[{"systemMessage":{"systemMessage":"'
      $close = '"}}]}'
    }
    # A fixed reply is printed from this script's own text, never from what came in.
    foreach ($answer in $whole) {
      if ([string]::Equals($text, $answer, [System.StringComparison]::Ordinal)) {
        Write-Reply $answer
        exit 0
      }
    }
    if ($text.Length -lt $open.Length + $close.Length) { Stop-Hook }
    if (-not $text.StartsWith($open, [System.StringComparison]::Ordinal)) { Stop-Hook }
    if (-not $text.EndsWith($close, [System.StringComparison]::Ordinal)) { Stop-Hook }
    # One JSON string between them, nothing after it: once its escaped backslashes and quotes are gone,
    # no quote may be left (a second object or key would need one). A raw control character is not JSON
    # either, and agy lets a call run on a reply it cannot read.
    $inside = $text.Substring($open.Length, $text.Length - $open.Length - $close.Length)
    if ($inside -cmatch '[\\x00-\\x1f]') { Stop-Hook }
    if ($inside.Replace('\\\\', '').Replace('\\"', '').Contains('"')) { Stop-Hook }
    Write-Reply $text
    exit 0
} catch {
  if (-not $replied) {
    try { Stop-Hook } catch { }
  }
  # Stop-Hook could not print (.NET is refused in Constrained Language Mode): a cmdlet can. Only a
  # session Harnu started is denied, in a reply short enough that no console width wraps it. Elsewhere
  # it prints { } and never {}, which Harnu's self-check takes for healthy. A culture comparison is
  # enough here, since it only matches more names, and a match denies.
  if (-not $replied) {
    $ours = $env:${ANTIGRAVITY_ROW_ENV} -and $env:${HARNU_ANTIGRAVITY_ENDPOINT_ENV}
    if ($ours -and @(${ANTIGRAVITY_GATE_EVENTS.map((e) => `'${e}'`).join(', ')}) -ccontains $HookEvent) {
      Write-Output '${HARNU_LAST_RESORT_DENY}'
    } else {
      Write-Output '{ }'
    }
  }
  exit 0
}
`

async function writeIfChanged(dir: string, name: string, content: string): Promise<string> {
  const target = join(dir, name)
  const current = await readFile(target, 'utf8').catch(() => null)
  if (current === content) return target
  await mkdir(dir, { recursive: true })
  const tmp = `${target}.${process.pid}.tmp`
  await writeFile(tmp, content, { mode: 0o644 })
  await rename(tmp, target)
  return target
}

/**
 * Write the script as `harnu-hook.sh` under `dir`, and on Windows its twin `harnu-hook.ps1`; returns
 * the paths. Idempotent: a file already right is left alone, a changed one is replaced through a
 * rename, so a running hook never reads half a file.
 */
export async function writeAntigravityHookScript(
  dir: string,
  platform: NodeJS.Platform = process.platform
): Promise<{ sh: string; ps1: string | null }> {
  const sh = await writeIfChanged(dir, 'harnu-hook.sh', ANTIGRAVITY_HOOK_SCRIPT)
  const ps1 =
    platform === 'win32' ? await writeIfChanged(dir, 'harnu-hook.ps1', ANTIGRAVITY_HOOK_PS1) : null
  return { sh, ps1 }
}
