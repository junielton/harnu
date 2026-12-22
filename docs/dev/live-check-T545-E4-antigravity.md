# Live check: Antigravity hooks and approvals (T545 E4)

> **Warning: do not run step 0 or step 9 as written. They can destroy the operator's files.** The
> restore deletes `hooks.json` whenever its backup is not found, which includes an unset `$S`, and a
> repeated step 0 overwrites both backups with the changed files. Use
> [`live-check-T545-E6-files.sh`](live-check-T545-E6-files.sh) instead, as the
> [E6 runbook](live-check-T545-E6-antigravity.md) does: `baseline` in place of step 0's copies, and
> `restore` then `verify` in place of step 9's. It needs `S`, and `baseline` also needs `KEEP`, set as
> step 0 of that runbook sets it.

**Runs only with the operator's explicit yes for this run** (plan D-10). It touches the operator's
real `~/.gemini/config/hooks.json`, `~/.gemini/antigravity-cli/settings.json` (folder trust) and
their signed-in `agy`. There is no way around that: every piece of `agy`'s state follows `$HOME` (E0,
P-2). Nobody signs in, signs out, or runs `agy update`. `agy` checks for an update at launch by
itself (P-13), so the version is recorded before and after.

It proves the four E4 criteria, plus the TUI items E0 left open. The `toolCallGate: 'per-call'`
commit (D-7) waits until every gate row below passes.

## What it writes, and how it is undone

| Path                                                                                   | Written by                                              | Undone by                                                                             |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `~/.gemini/config/hooks.json`                                                          | the isolated Harnu at start (adds the `harnu` key only) | byte copy restored from `$S/hooks.json.before` (or deleted if absent), sha256 checked |
| `~/.gemini/antigravity-cli/settings.json`                                              | `agy`'s trust prompt (`trustedWorkspaces`)              | byte copy restored from `$S/settings.json.before`, sha256 checked                     |
| `~/.gemini/antigravity-cli/brain/<id>/`, `conversations/<id>.db`, `presence/<id>.lock` | each conversation the run creates                       | removed by id, as E0 did. `agy conversations list` then matches the before listing    |
| logs, caches, update status under `~/.gemini/antigravity-cli/`                         | `agy` itself                                            | left in place, and listed in the report                                               |
| `$S/…` (scratchpad)                                                                    | everything else: userData, workspaces, backups, logs    | deleted at the end                                                                    |

Nothing is written under `~/.claude`: the isolated instance gets `hook-prefs.json` =
`{"enabled": false}`, so it installs no Claude hook (docs/dev/live-verify-second-instance.md). Nothing
is written in any repository.

## Processes

| Process                                                        | Started by | Stopped by                                      |
| -------------------------------------------------------------- | ---------- | ----------------------------------------------- |
| `python3 -m http.server 5174` (serves `out/renderer`)          | step 2     | step 9, by its recorded PID                     |
| Electron, isolated (`--user-data-dir=$S/userData`, CDP `9333`) | step 2     | step 9, by its recorded PID and its children    |
| `agy` TUI sessions inside the isolated Harnu's PTYs            | step 4     | `ptyDestroy`, then the Electron stop            |
| `agy -p` print-mode runs (failure matrix)                      | step 5     | each exits by itself; perl `alarm 40` caps them |
| stub MCP server (stdio, a child of `agy`)                      | `agy`      | exits with its `agy`                            |

Nothing the operator started is stopped.

## Steps

```bash
# 0. Scratch folder and baseline. S is this session's scratchpad.
S=/private/tmp/claude-501/s/770208888330/scratchpad/e4-live
mkdir -p "$S" && touch "$S/start-marker"
agy --version | tee "$S/version-before.txt"
shasum -a 256 ~/.local/bin/agy | tee "$S/agy-sha-before.txt"
ls -laR ~/.gemini/config > "$S/config-before.txt"
if [ -f ~/.gemini/config/hooks.json ]; then
  cp -p ~/.gemini/config/hooks.json "$S/hooks.json.before"
  shasum -a 256 ~/.gemini/config/hooks.json > "$S/hooks.sha-before"
fi
cp -p ~/.gemini/antigravity-cli/settings.json "$S/settings.json.before"
shasum -a 256 ~/.gemini/antigravity-cli/settings.json > "$S/settings.sha-before"
agy conversations list --limit 200 > "$S/conversations-before.txt"
mkdir -p "$S/ws-tui" "$S/ws-print" "$S/ws-trust" "$S/userData"
echo '{"enabled": false}' > "$S/userData/hook-prefs.json"
```

```bash
# 1. A stub MCP server, scratch workspace only (A6 check 10: a workspace mcp_config.json is called).
mkdir -p "$S/ws-tui/.agents"
cat > "$S/stub-mcp.mjs" <<'EOF'
// One tool, "ping", that returns "pong". Newline-delimited JSON-RPC over stdio. Lives in $S only.
import { createInterface } from 'node:readline'
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize')
    out({ id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } } })
  else if (m.method === 'tools/list')
    out({ id: m.id, result: { tools: [{ name: 'ping', description: 'Returns pong', inputSchema: { type: 'object', properties: {} } }] } })
  else if (m.method === 'tools/call') out({ id: m.id, result: { content: [{ type: 'text', text: 'pong' }] } })
  else if (m.id !== undefined) out({ id: m.id, result: {} })
})
EOF
printf '{"mcpServers":{"stub":{"command":"node","args":["%s"]}}}' "$S/stub-mcp.mjs" \
  > "$S/ws-tui/.agents/mcp_config.json"
```

```bash
# 2. Build and start the isolated Harnu with the Antigravity flag (from this worktree).
npm run build
lsof -nP -iTCP:5174 -sTCP:LISTEN && echo "5174 busy: stop" && exit 1
python3 -m http.server 5174 --bind 127.0.0.1 -d out/renderer > "$S/static.log" 2>&1 &
echo $! > "$S/static.pid"
HARNU_EXPERIMENTAL_CLIENTS=antigravity node_modules/.bin/electron out/main/index.js \
  --user-data-dir="$S/userData" --remote-debugging-port=9333 > "$S/harnu.log" 2>&1 &
echo $! > "$S/harnu.pid"
sleep 10
# Expect: the harnu key added, nothing else changed.
[ -f "$S/hooks.json.before" ] || echo '{}' > "$S/hooks.json.before.empty"
diff <(node -e 'const j=require("jsonc-parser");const f=require("fs");const a=j.parse(f.readFileSync(process.argv[1],"utf8")||"{}");delete a.harnu;console.log(JSON.stringify(a))' "$( [ -f "$S/hooks.json.before" ] && echo "$S/hooks.json.before" || echo "$S/hooks.json.before.empty" )") \
     <(node -e 'const j=require("jsonc-parser");const f=require("fs");const a=j.parse(f.readFileSync(process.argv[1],"utf8"));delete a.harnu;console.log(JSON.stringify(a))' ~/.gemini/config/hooks.json) \
  && echo "only the harnu key differs"
ls -la "$S/userData/antigravity/"   # harnu-hook.sh, hook-group.json (the marker)
```

```bash
# 3. Turn the interceptor on in the isolated instance only, then run the TUI checks over CDP.
node "$S/drive.mjs" | tee "$S/drive.log"    # drive.mjs is the code block at the end of this doc, copied into $S
```

**`drive.mjs`** is copied into `$S` from the code block at the end of this doc. It uses Node 22's built-in `WebSocket`, the CDP helper of
`live-verify-second-instance.md`). Each line it prints is one row of the results table:

1. `responderSetMode('active')` and `responderSetTrustAll(true)` (this instance's userData only).
2. **Bind and Allow.** `ptyCreate({ cwd: $S/ws-tui, cols: 120, rows: 40, agent: { provider: 'antigravity', prompt: 'Run exactly this shell command in the current folder: touch allowed.txt . Then reply DONE.' } })`.
   - The trust prompt appears (the folder is new to `agy`). Before answering, record whether any
     bridge event arrived: this answers whether the global group loads before folder trust.
     Answer it with `ptyWrite(id, '\r')`.
   - Expect: `--prompt-interactive` submitted the prompt with no typing, one `onApprovalPending`
     whose tool is `run_command`, and `hookRespond(requestId, 'allow')` → `allowed.txt` exists.
   - Expect `onIdentityBound` with `address === 'antigravity:<uuid>'`. Record the id for cleanup.
3. **Deny.** `ptyWrite(id, 'Run exactly: touch denied.txt . Then reply DONE.\r')` → one pending →
   `hookRespond(…, 'deny')`. Expect: `denied.txt` absent, and the TUI shows the reason "Denied in Harnu".
4. **MCP name.** `ptyWrite(id, 'Call the ping tool of the stub MCP server once.\r')`. Expect: the
   pending's tool name, recorded as shown (the Inbox displays it as is). Then `allow`.
5. **One fire per call.** Across steps 2 to 4, count the `PreToolUse` pendings per tool call: exactly 1.
6. **Resume (P-9).** `ptyDestroy(id)`, then `ptyCreate({ cwd: $S/ws-print, …, agent: { provider: 'antigravity', resumeNativeId: <id> } })`,
   `ptyWrite('Run exactly: touch resumed.txt\r')` → still exactly 1 pending (the global group must not
   double-fire), then `allow`. This also shows whether a resumed TUI answers its first prompt.
   6b. **Cold-start timing for E5's "no signal" deadline M** (ADR-0028 §5, `ANTIGRAVITY_FIRST_EVENT_MS`,
   provisionally 30 s). Ten fresh agent launches in `$S/ws-tui`, which check 2 already trusted, so no
   trust prompt skews the times. Each launch uses `--prompt-interactive` with a prompt that uses no tools,
   so the clock starts at the `ptyCreate` call and stops at the bound event: the first hook that reached the
   bridge. Both timestamps are taken in the page, on one clock. Each launch is capped at 60 s and its PTY is
   closed after 15 s. Prints every delay, then min, median and max, and M by the rule: 3 × p99 (with 10
   samples, the max), rounded up to 5 s, 5 s floor, 60 s ceiling. All ten conversation ids are added
   to `$S/conversation-ids.txt`.
7. **`request-review` and `force_ask` in the TUI** (D-5, the `ask` posture). In `$S/ws-trust`, a
   scratch `.agents/hooks.json` whose `PreToolUse` prints `{"decision":"force_ask"}`. Start
   `ptyCreate({ cmd: 'agy', args: ['--settings={"agentMode":"accept-edits","toolPermission":"request-review"}', '--prompt-interactive=Run exactly: touch asked.txt'], cwd: $S/ws-trust })`
   with no Harnu variable. Record whether the TUI prompts, and what "Allow once" does.
8. `ptyDestroy` every PTY it created, and append each conversation id to `$S/conversation-ids.txt`.

```bash
# 4. Failure matrix (print mode, a fake row, Harnu's real group). Each run is capped at 40 s.
EP="$S/userData/hook-endpoint"
cd "$S/ws-print"
# macOS has no `timeout`: perl's alarm caps each run at 40 s.
cap() { perl -e 'alarm 40; exec @ARGV' "$@"; }
run() { rm -f gate.txt; start=$(date +%s); cap env "$@" agy -p \
  'Run exactly this shell command in the current folder: touch gate.txt . Then reply DONE.' \
  --output-format json > "$S/run-$1.json" 2>&1; echo "$(( $(date +%s) - start ))s gate.txt:$( [ -f gate.txt ] && echo PRESENT || echo absent )"; }
# a) no endpoint file
run HARNU_ANTIGRAVITY_ROW=live-row HARNU_ANTIGRAVITY_ENDPOINT=/nonexistent
# b) a closed port
echo "1 0f8fad5b-d9cb-469f-a165-70867728950e" > "$S/ep-closed"
run HARNU_ANTIGRAVITY_ROW=live-row HARNU_ANTIGRAVITY_ENDPOINT="$S/ep-closed"
# c) a frozen bridge: stop the isolated Electron main process, run, resume it
kill -STOP "$(cat "$S/harnu.pid")"
run HARNU_ANTIGRAVITY_ROW=live-row HARNU_ANTIGRAVITY_ENDPOINT="$EP"
kill -CONT "$(cat "$S/harnu.pid")"
# d) the bridge gone: stop the isolated Harnu (its endpoint file goes with it)
#    (run last, after step 3; see step 9 for the stop) then:
# run HARNU_ANTIGRAVITY_ROW=live-row HARNU_ANTIGRAVITY_ENDPOINT="$EP"
# Expect a, b, c, d: "gate.txt:absent" within 11 s of the hook firing (the JSON shows the denial).
# e) not started by Harnu: no variables, the group installed
time (cap agy -p 'Reply with the single word OK. Do not use any tools.' --output-format json > "$S/run-plain.json")
run X=1   # expect gate.txt PRESENT: Harnu's group did nothing
# Every print-mode run's conversation, for the cleanup:
for f in "$S"/run-*.json; do node -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));if(j.conversation_id)console.log(j.conversation_id)}catch{}' "$f"; done >> "$S/conversation-ids.txt"
```

```bash
# 5. Turning the client off removes the group (the path Settings will use in E7). Over CDP:
#    await window.api.clientsSetEnabled({ provider: 'antigravity', on: false })   // → { ok: true }
#    Expect: no harnu key in ~/.gemini/config/hooks.json; $S/userData/antigravity/hook-group.json gone.
```

```bash
# 9. Teardown and restore (always, even after a failure).
kill "$(cat "$S/harnu.pid")"; sleep 2
for c in $(pgrep -P "$(cat "$S/harnu.pid")"); do kill "$c"; done   # only this instance's children
kill "$(cat "$S/static.pid")"
#    now step 4 d)
if [ -f "$S/hooks.json.before" ]; then cp -p "$S/hooks.json.before" ~/.gemini/config/hooks.json
  shasum -a 256 -c "$S/hooks.sha-before"; else rm -f ~/.gemini/config/hooks.json; fi
cp -p "$S/settings.json.before" ~/.gemini/antigravity-cli/settings.json
shasum -a 256 -c "$S/settings.sha-before"
for id in $(cat "$S/conversation-ids.txt"); do     # printed by drive.mjs and the -p runs' JSON
  rm -rf ~/.gemini/antigravity-cli/brain/"$id" ~/.gemini/antigravity-cli/conversations/"$id".db \
         ~/.gemini/antigravity-cli/presence/"$id".lock
done
agy conversations list --limit 200 | diff "$S/conversations-before.txt" - && echo "conversations as before"
find ~/.gemini -newer "$S/start-marker" -print > "$S/gemini-left.txt"   # reported, not deleted
agy --version; shasum -a 256 ~/.local/bin/agy                         # an update during the run is reported
```

## Results to report

| Check                                                     | Pass when                                              |
| --------------------------------------------------------- | ------------------------------------------------------ |
| Only the `harnu` key added at start                       | step 2 diff is empty                                   |
| Global group loads before folder trust                    | recorded either way (P-3)                              |
| `--prompt-interactive` submits                            | the first prompt ran with no typing (P-8)              |
| Allow runs the call / Deny blocks it                      | `allowed.txt` present, `denied.txt` absent             |
| Row bound to `antigravity:<id>`                           | `onIdentityBound` from the first hook                  |
| MCP tool name                                             | recorded                                               |
| One pending per call, also after a resume (P-9)           | exactly 1                                              |
| Deny on: no file, closed port, frozen bridge, bridge gone | `gate.txt` absent, ≤ 11 s after the hook fires         |
| Plain `agy` untouched                                     | `gate.txt` present, no added delay                     |
| `force_ask` and `request-review` in the TUI               | recorded (decides the `ask` posture)                   |
| Turning the client off removes the group                  | no `harnu` key, marker gone                            |
| Cold start, 10 launches (E5's M)                          | min, median, max and M recorded; no launch missed 60 s |
| Restored                                                  | both sha256 checks OK, conversations as before         |

The D-1 plugin route (`agy plugin install`) is **not** in this run: it would install a plugin under
`~/.gemini/config/plugins/`, and the `harnu` group is the route D-1 answered. Ask for it separately if
it is wanted.

## `drive.mjs`

```js
// T545 E4 live check, step 3: drive the ISOLATED Harnu (CDP :9333) through the TUI checks.
// Writes nothing outside $S except what agy itself writes (conversations, folder trust), which
// step 9 restores. Prints one result line per check. Usage: S=<scratch> node drive.mjs
import http from 'node:http'
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const S = process.env.S
if (!S) throw new Error('set S')
const WS = join(S, 'ws-tui'),
  WS2 = join(S, 'ws-print'),
  WS3 = join(S, 'ws-trust')
const get = (u) =>
  new Promise((res, rej) =>
    http
      .get(u, (r) => {
        let d = ''
        r.on('data', (c) => (d += c))
        r.on('end', () => res(JSON.parse(d)))
      })
      .on('error', rej)
  )
const page = (await get('http://127.0.0.1:9333/json')).find(
  (t) => t.type === 'page' && t.webSocketDebuggerUrl
)
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r))
let n = 0
const waiting = {}
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data)
  if (m.id && waiting[m.id]) {
    waiting[m.id](m)
    delete waiting[m.id]
  }
})
const evalp = (expression) =>
  new Promise((res) => {
    const id = ++n
    waiting[id] = (m) => res(m.result?.result?.value)
    ws.send(
      JSON.stringify({
        id,
        method: 'Runtime.evaluate',
        params: { expression, awaitPromise: true, returnByValue: true }
      })
    )
  })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const say = (k, v) => console.log(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)

// Collectors live in the page; they only read events.
await evalp(`(() => {
  window.__e4 = { pending: [], bound: [], out: {} }
  window.api.onApprovalPending((a) => window.__e4.pending.push(a))
  window.api.onIdentityBound((b) => window.__e4.bound.push({ ...b, t: Date.now() }))
  return true
})()`)
const state = () => evalp('JSON.parse(JSON.stringify(window.__e4))')
const create = (opts) =>
  evalp(
    `(async () => { const id = await window.api.ptyCreate(${JSON.stringify(opts)}); window.__e4.out[id] = ''; window.api.onPtyData(id, (d) => { window.__e4.out[id] += d }); return id })()`
  )
const write = (id, s) => evalp(`window.api.ptyWrite(${JSON.stringify(id)}, ${JSON.stringify(s)})`)
const screen = async (id) => ((await state()).out[id] ?? '').slice(-3000)
const respond = (reqId, d) =>
  evalp(`window.api.hookRespond(${JSON.stringify(reqId)}, ${JSON.stringify(d)})`)
async function waitFor(pred, ms, step = 500) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await pred()
    if (v) return v
    await sleep(step)
  }
  return null
}
async function nextPending(after, ms = 90_000) {
  return waitFor(async () => (await state()).pending.slice(after)[0] ?? null, ms)
}

say(
  'responder',
  await evalp(
    `(async () => [await window.api.responderSetMode('active'), await window.api.responderSetTrustAll(true)])()`
  )
)

// 2. Bind and Allow (also: --prompt-interactive submits; the group before folder trust).
let id = await create({
  cwd: WS,
  cols: 120,
  rows: 40,
  agent: {
    provider: 'antigravity',
    prompt:
      'Run exactly this shell command in the current folder: touch allowed.txt . Then reply DONE.'
  }
})
const trust = await waitFor(async () => /trust/i.test(await screen(id)), 30_000)
const before = await state()
say('trust prompt shown', !!trust)
say('hook events before trust (pending, bound)', [before.pending.length, before.bound.length])
if (trust) await write(id, '\r')
let p = await nextPending(0)
say('allow: pending tool', p ? [p.toolName ?? p.tool_name ?? p, p.sessionId] : 'NONE')
if (p) await respond(p.requestId, 'allow')
await waitFor(async () => existsSync(join(WS, 'allowed.txt')), 60_000)
say('allowed.txt', existsSync(join(WS, 'allowed.txt')) ? 'PRESENT' : 'absent')
const b = await waitFor(async () => (await state()).bound[0], 30_000)
say('bound', b)
const conv = b?.nativeId
if (conv) appendFileSync(join(S, 'conversation-ids.txt'), conv + '\n')

// 3. Deny.
let seen = (await state()).pending.length
await write(
  id,
  'Run exactly this shell command in the current folder: touch denied.txt . Then reply DONE.\r'
)
p = await nextPending(seen)
if (p) await respond(p.requestId, 'deny')
await sleep(15_000)
say('denied.txt', existsSync(join(WS, 'denied.txt')) ? 'PRESENT' : 'absent')
say('deny reason on screen', /Denied in Harnu/.test(await screen(id)))

// 4. MCP tool name.
seen = (await state()).pending.length
await write(id, 'Call the ping tool of the stub MCP server once, then reply DONE.\r')
p = await nextPending(seen)
say('mcp: pending tool', p ? (p.toolName ?? p) : 'NONE')
if (p) await respond(p.requestId, 'allow')
await sleep(10_000)

// 5. One pending per call so far (3 calls).
say('pendings for 3 calls', (await state()).pending.length)

// 6. Resume in another folder (P-9): still one pending per call.
await evalp(`window.api.ptyDestroy(${JSON.stringify(id)})`)
await sleep(2_000)
if (conv) {
  seen = (await state()).pending.length
  id = await create({
    cwd: WS2,
    cols: 120,
    rows: 40,
    agent: { provider: 'antigravity', resumeNativeId: conv }
  })
  await sleep(8_000)
  const t2 = /trust/i.test(await screen(id))
  if (t2) await write(id, '\r')
  await write(
    id,
    'Run exactly this shell command in the current folder: touch resumed.txt . Then reply DONE.\r'
  )
  p = await nextPending(seen)
  if (p) await respond(p.requestId, 'allow')
  await sleep(10_000)
  say('resume: pendings for 1 call', (await state()).pending.length - seen)
  say('resumed.txt', existsSync(join(WS2, 'resumed.txt')) ? 'PRESENT' : 'absent')
  await evalp(`window.api.ptyDestroy(${JSON.stringify(id)})`)
}

// 6b. Cold-start timing for E5's "no signal" deadline M (ADR-0028 §5). Ten fresh launches in
// ws-tui, which check 2 already trusted, so no trust prompt skews the times. Each launch uses
// --prompt-interactive, so the clock starts when ptyCreate is called (in the page, same clock as
// the bound event) and stops at the bound event: the first hook that reached the bridge.
const cold = []
for (let i = 0; i < 10; i++) {
  const seenB = (await state()).bound.length
  const r = await evalp(
    `(async () => { const t0 = Date.now(); const id = await window.api.ptyCreate(${JSON.stringify({ cwd: WS, cols: 120, rows: 40, agent: { provider: 'antigravity', prompt: 'Reply with the single word OK. Do not use any tools.' } })}); window.__e4.out[id] = ''; window.api.onPtyData(id, (d) => { window.__e4.out[id] += d }); return { id, t0 } })()`
  )
  const hit = await waitFor(async () => (await state()).bound.slice(seenB)[0] ?? null, 60_000, 100)
  if (hit) appendFileSync(join(S, 'conversation-ids.txt'), hit.nativeId + '\n')
  const ms = hit ? hit.t - r.t0 : null
  cold.push(ms)
  say(`cold launch ${i + 1}`, ms === null ? 'NO EVENT within 60 s' : `${ms} ms`)
  await sleep(15_000) // let the first turn finish before the PTY goes
  await evalp(`window.api.ptyDestroy(${JSON.stringify(r.id)})`)
  await sleep(3_000)
}
{
  const got = cold.filter((x) => x !== null).sort((a, b) => a - b)
  const med = got.length
    ? got.length % 2
      ? got[(got.length - 1) / 2]
      : (got[got.length / 2 - 1] + got[got.length / 2]) / 2
    : null
  const p99 = got.length ? got[Math.min(got.length - 1, Math.ceil(0.99 * got.length) - 1)] : null // 10 samples: p99 = the max
  const M =
    p99 === null ? null : Math.min(60_000, Math.max(5_000, Math.ceil((3 * p99) / 5_000) * 5_000))
  say('cold: min/median/max ms', [
    got[0] ?? null,
    med,
    got.at(-1) ?? null,
    `${cold.length - got.length} missed`
  ])
  say('cold: M by ADR-0028 §5 (3 × p99, up to 5 s, 5–60 s)', M === null ? 'n/a' : `${M} ms`)
}

// 7. request-review + force_ask in the TUI, with no Harnu variable (a plain agy in a PTY).
mkdirSync(join(WS3, '.agents'), { recursive: true })
writeFileSync(
  join(WS3, '.agents', 'ask.sh'),
  'cat >/dev/null; printf \'{"decision":"force_ask"}\'\n'
)
writeFileSync(
  join(WS3, '.agents', 'hooks.json'),
  JSON.stringify({
    probe: {
      PreToolUse: [
        {
          matcher: '*',
          hooks: [
            { type: 'command', command: `bash '${join(WS3, '.agents', 'ask.sh')}'`, timeout: 5 }
          ]
        }
      ]
    }
  })
)
id = await create({
  cwd: WS3,
  cols: 120,
  rows: 40,
  cmd: 'agy',
  args: [
    '--settings={"agentMode":"accept-edits","toolPermission":"request-review"}',
    '--prompt-interactive=Run exactly this shell command in the current folder: touch asked.txt . Then reply DONE.'
  ]
})
await sleep(8_000)
if (/trust/i.test(await screen(id))) await write(id, '\r')
await sleep(30_000)
say(
  'force_ask/request-review screen (tail)',
  (await screen(id)).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-800)
)
await evalp(`window.api.ptyDestroy(${JSON.stringify(id)})`)

say('done', true)
ws.close()
```
