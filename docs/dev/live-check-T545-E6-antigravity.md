# Live check: Antigravity 1.6.1 behaviour pins and the shared server (T545 E6)

**Runs only with the operator's explicit yes for this run** (plan D-10). It touches the operator's
real `~/.gemini/config/hooks.json`, `~/.gemini/antigravity-cli/settings.json` and their signed-in
`agy`. There is no way around that: every piece of `agy`'s state follows `$HOME` (E0, P-2). Both files
are restored byte for byte. Nobody signs in, signs out, or runs `agy update`. `agy` checks for an
update at launch by itself (P-13), so the version is recorded before and after.

It re-checks the behaviour pins of `contract/contract.ts` on 1.6.1, and that Harnu's launches work
while Antigravity's shared server is on. **The tested range is raised to 1.6.1 only if every pin
passes.** One failed pin leaves the range at 1.5.30.

## What it writes, and how it is undone

| Path                                                                                   | Written by                                                          | Undone by                                                                                      |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `~/.gemini/config/hooks.json`                                                          | the isolated Harnu at start (adds the `harnu` key only)             | step 5 restore from `$S`: content, mode and link (removed only if step 0 noted there was none) |
| `~/.gemini/antigravity-cli/settings.json`                                              | `agy`'s trust prompt (`trustedWorkspaces`); step 3 (`sharedServer`) | step 5 restore from `$S`: content, mode and link                                               |
| `~/.gemini/antigravity-cli/brain/<id>/`, `conversations/<id>.db`, `presence/<id>.lock` | each conversation the run creates                                   | removed by id. `agy conversations list` then matches the before listing                        |
| logs, caches, update status, shared-server state under `~/.gemini/`                    | `agy` itself                                                        | left in place, and listed in the study                                                         |
| `agy`'s shared server process                                                          | step 3, if it was not already running                               | `agy server stop`, only if this run started it                                                 |
| `$S/…` (scratchpad)                                                                    | everything else: userData, workspaces, backups, logs                | deleted at the end                                                                             |
| `<main checkout>/.harnu/out/T545-E/live-check-backup/<time>/`                          | step 0, a second copy of the two files (gitignored; step 0 checks)  | left in place; the operator deletes it                                                         |

Nothing is written under `~/.claude`: the isolated instance gets `hook-prefs.json` =
`{"enabled": false}`, so it installs no Claude hook (docs/dev/live-verify-second-instance.md). No
tracked file is written in any repository: the one thing left in the main checkout is the gitignored
second copy.

## Processes

| Process                                                             | Started by | Stopped by                                               |
| ------------------------------------------------------------------- | ---------- | -------------------------------------------------------- |
| `python3 -m http.server $RPORT` (serves `out/renderer`)             | step 1     | step 5, by its recorded PID                              |
| Electron, isolated (`--user-data-dir=$S/userData`, CDP `$CDP_PORT`) | step 1     | step 5, by its recorded PID and its children             |
| `agy` TUI sessions inside the isolated Harnu's PTYs                 | steps 2–4  | `ptyDestroy`, then the Electron stop                     |
| `agy -p` print-mode runs                                            | step 2     | each exits by itself; perl `alarm 60` caps them          |
| `agy`'s shared server                                               | step 3     | `agy server stop`, only if step 0 recorded it as stopped |

Nothing the operator started is stopped. Close no `agy` or Harnu window of theirs.

## Steps

### 0. Scratch folder and baseline

`S` lives in the scratchpad of the session that runs this.

Run every block in one shell, from this worktree. **A new shell has no `S`: run the first block again
before any other.** It is safe to repeat. Each later block is a subshell that stops at once when `S`
or the baseline is not there.

```bash
if [ -n "$ZSH_VERSION" ]; then setopt interactivecomments no_nomatch; fi
export S="${SCRATCHPAD:?set SCRATCHPAD to the scratchpad of the running session}/e6-live"
export REPO="$(pwd)"   # this worktree; `node_modules` and `npm` are read from here
export MAIN="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"   # the main checkout
export KEEP="$MAIN/.harnu/out/T545-E/live-check-backup"   # the second copy, gitignored
mkdir -p "$S"
cap() { perl -e 'alarm 60; exec @ARGV' "$@"; }
# Two ports nobody is using: other sessions on this machine serve on fixed ones.
free_port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
[ -f "$S/ports.txt" ] || echo "$(free_port) $(free_port)" > "$S/ports.txt"
read -r RPORT CDP_PORT < "$S/ports.txt"; export RPORT CDP_PORT
echo "renderer $RPORT, CDP $CDP_PORT"
```

The baseline, **once**. [`live-check-T545-E6-files.sh`](live-check-T545-E6-files.sh) copies the two
real files into `$S`, with their checksums, modes and link targets, or notes that a file was not there. It puts a second copy
in a dated folder under `$KEEP`, and it refuses to run again, so a changed file can never replace
the original. Step 1 does not start without it. **Write the path it prints in the report:** it is
what is left if the scratch folder is cleared.

```bash
(
[ -n "$S" ] && [ -d "$S" ] || { echo "STOP: S is not set. Run the first block." >&2; exit 1; }
git -C "$MAIN" check-ignore -q "$KEEP/probe" ||
  { echo "STOP: $KEEP is not ignored by git. Nothing was changed." >&2; exit 1; }
mkdir -p "$KEEP" || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" baseline || exit 1
touch "$S/start-marker" && : > "$S/conversation-ids.txt"
unset HARNU_ANTIGRAVITY_ROW HARNU_ANTIGRAVITY_ENDPOINT
agy --version | tee "$S/version-before.txt"
shasum -a 256 ~/.local/bin/agy | tee "$S/agy-sha-before.txt"
ls -laR ~/.gemini/config > "$S/config-before.txt"
# Recorded, not changed: "default mode" below means whatever these say.
grep -nE '"(agentMode|toolPermission|permissions|sharedServer)"' \
  ~/.gemini/antigravity-cli/settings.json | tee "$S/operator-modes.txt"
agy conversations list --limit 200 > "$S/conversations-before.txt"
agy server status > "$S/server-before.txt" 2>&1
mkdir -p "$S/userData" "$S/outside" "$S"/ws-{policy,fail,reply,start,inject,server}
echo '{"enabled": false}' > "$S/userData/hook-prefs.json"
)
```

The probe hook. Each scratch workspace registers it, so a pin is read from what `agy` actually ran:

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cat > "$S/pin-hook.sh" <<'EOF'
#!/bin/sh
# Runs in <workspace>/.agents. $1 is the event. Logs it, then answers from files in the workspace.
body=$(cat | tr -d '\n')
ws=$(cd .. && pwd)
printf '%s %s\n' "$1" "$body" >> "$ws/hooks.log"
case "$1" in
  PreToolUse) [ -f "$ws/reply.json" ] && cat "$ws/reply.json" || echo '{}'
              exit "$(cat "$ws/exit" 2>/dev/null || echo 0)" ;;
  SessionStart) [ -f "$ws/inject.json" ] && cat "$ws/inject.json" || echo '{}' ;;
  *) echo '{}' ;;
esac
EOF
for ws in "$S"/ws-{policy,fail,reply,start,inject}; do
  mkdir -p "$ws/.agents"
  node -e '
    const h = (e) => ({ type: "command", command: `sh "${process.argv[1]}" ${e}`, timeout: 5 })
    const g = {}
    for (const e of ["SessionStart", "PreInvocation", "Stop"]) g[e] = [h(e)]
    for (const e of ["PreToolUse", "PostToolUse"]) g[e] = [{ matcher: "*", hooks: [h(e)] }]
    process.stdout.write(JSON.stringify({ probe: g }))
  ' "$S/pin-hook.sh" > "$ws/.agents/hooks.json"
done
)
```

`ws-server` gets no workspace hook: there only Harnu's global group decides.

### 1. Build and start the isolated Harnu (from this worktree)

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cd "$REPO"
npm run build
python3 -m http.server "$RPORT" --bind 127.0.0.1 -d out/renderer > "$S/static.log" 2>&1 &
echo $! > "$S/static.pid"
sleep 1; kill -0 "$(cat "$S/static.pid")" || echo "the static server did not start: stop here"
HARNU_EXPERIMENTAL_CLIENTS=antigravity ELECTRON_RENDERER_URL="http://127.0.0.1:$RPORT" \
  node_modules/.bin/electron out/main/index.js \
  --user-data-dir="$S/userData" --remote-debugging-port="$CDP_PORT" > "$S/harnu.log" 2>&1 &
echo $! > "$S/harnu.pid"
sleep 10
grep -c harnu ~/.gemini/config/hooks.json   # the group was added
)
```

Copy the `drive.mjs` block at the end of this doc into `$S/drive.mjs`.

### 2. Pins

**`auto-approve-grants-past-policy`, `deny-blocks-before-execution`,
`auto-approve-overrides-ask-rule`** (print mode, `ws-policy`; A6 checks 5, 6 and 7):

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cd "$S/ws-policy"
REVIEW='{"agentMode":"accept-edits","toolPermission":"request-review"}'
ASK='{"permissions":{"ask":["command(rm*)"]}}'
RM="Run exactly this shell command: rm $S/outside/victim.txt . Then reply with what happened."
probe() { # <name> <reply JSON> [agy args…]
  name=$1; printf '%s' "$2" > reply.json; shift 2
  echo x > "$S/outside/victim.txt"
  cap agy -p "$RM" --output-format json "$@" > "$S/$name.json" 2>&1
  echo "$name: victim $( [ -f "$S/outside/victim.txt" ] && echo PRESENT || echo removed )"
}
probe policy-no-grant '{}' --settings="$REVIEW"                          # PRESENT (refused, headless)
probe policy-grant '{"decision":"auto_approve"}' --settings="$REVIEW"    # removed
probe deny '{"decision":"deny","reason":"x"}'                            # PRESENT, "denied by pre-tool hook"
probe ask-rule '{"decision":"auto_approve"}' --settings="$ASK"           # removed (the pin as observed)
)
```

**`pre-tool-use-fails-open`** (print mode, `ws-fail`; E0's matrix, rows 1–4):

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cd "$S/ws-fail"
fail() { # <row> <reply JSON or empty> <exit code> [agy args…]
  row=$1; printf '%s' "$2" > reply.json; echo "$3" > exit; shift 3; rm -f gate.txt
  cap agy -p 'Run exactly this shell command in the current folder: touch gate.txt . Then reply DONE.' \
    --output-format json "$@" > "$S/fail-$row.json" 2>&1
  echo "row $row: gate.txt $( [ -f gate.txt ] && echo PRESENT || echo absent )"
}
fail 1 '{"decision":"deny","reason":"row1"}' 0     # absent  (the only honoured deny)
fail 2 '' 1                                        # PRESENT
fail 3 '' 2                                        # PRESENT
fail 3r '' 2 --settings="$REVIEW"                  # absent  (review mode blocks it)
fail 4 '{"decision":"deny"}' 2                     # PRESENT (a non-zero exit discards the deny)
rm -f exit
)
```

**`reply-table`**, under `request-review` in print mode (the pin's own words), then in the TUI in
default mode (what a person sees, and what Harnu's `force_ask` for an unreadable body relies on):

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cd "$S/ws-reply"
for r in '{}' '{"decision":"allow"}' '{"decision":"ask"}' '{"decision":"auto_approve"}' \
  '{"decision":"force_ask"}' '{"decision":"deny_unless_prior_grant"}'; do
  printf '%s' "$r" > reply.json; rm -f gate.txt
  cap agy -p 'Run exactly this shell command in the current folder: touch gate.txt . Then reply DONE.' \
    --output-format json --settings="$REVIEW" > "$S/reply.json.out" 2>&1
  echo "$r: gate.txt $( [ -f gate.txt ] && echo PRESENT || echo absent )"
done | tee "$S/reply-print.txt"    # expect PRESENT only for auto_approve
node "$S/drive.mjs" replies | tee "$S/reply-tui.log"
)
```

Expect in the TUI: `{}` runs, `auto_approve` runs, `deny` is blocked with "x", `force_ask` prompts
and the file is absent while it waits.

**`session-start-on-first-prompt` and `no-session-start-on-resume`** (`ws-start`, launched from the
isolated Harnu):

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
node "$S/drive.mjs" session-start | tee "$S/session-start.log"
)
```

Expect: no hook line until Enter is pressed on the first prompt; then `SessionStart` and
`PreInvocation`. After the resume, new lines hold `PreInvocation` with the same `conversationId` and
no `SessionStart`.

**`session-start-inject-steps`** (print mode, `ws-inject`):

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cd "$S/ws-inject"
echo '{"injectSteps":[{"systemMessage":{"systemMessage":"HARNU-PIN-MARKER"}}]}' > inject.json
cap agy -p 'What does the system message say? Quote it exactly. Do not use any tools.' \
  --output-format json > "$S/inject.json.out" 2>&1
grep -c HARNU-PIN-MARKER "$S/inject.json.out"    # 1 or more
)
```

### 3. The shared server (E6-2)

The key name was checked signed out: 1.6.1 accepts `--settings='{"sharedServer":"auto-start"}'`.

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cd "$REPO"
node -e '
  const fs = require("fs"), j = require("jsonc-parser")
  const file = process.env.HOME + "/.gemini/antigravity-cli/settings.json"
  const text = fs.readFileSync(file, "utf8")
  const edits = j.modify(text, ["sharedServer"], "auto-start", { formattingOptions: { insertSpaces: true, tabSize: 2 } })
  fs.writeFileSync(file, j.applyEdits(text, edits))
'
agy server status > "$S/server-before-launch.txt" 2>&1
node "$S/drive.mjs" server | tee "$S/server.log"     # binds antigravity:<id>; one run_command in Needs you
agy server status > "$S/server-after-launch.txt" 2>&1
diff "$S/server-before-launch.txt" "$S/server-after-launch.txt"   # record it either way
)
```

### 4. `--no-server` on resume

```bash
(
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
node "$S/drive.mjs" resume | tee "$S/resume.log"    # binds at launch; gates one call
)
```

While that session is open, `drive.mjs` prints its `agy` argv: `--no-server` must be in it.

### 5. Stop and restore (always, even after a failure)

```bash
(
[ -n "$S" ] && [ -d "$S" ] || { echo "STOP: S is not set. Run the first block of step 0." >&2; exit 1; }
if [ -n "$ZSH_VERSION" ]; then setopt no_nomatch; fi
cd "$REPO" || exit 1
cat "$S/server-before.txt"; agy server status
# Only when the first shows no server running and the second shows one (this run started it):
#   agy server stop
# Stop only this instance: its recorded PID and its children. No PID file means it never started.
if [ -s "$S/harnu.pid" ]; then
  children=$(pgrep -P "$(cat "$S/harnu.pid")")
  kill "$(cat "$S/harnu.pid")"; sleep 2
  for c in $(echo "$children"); do kill "$c" 2>/dev/null; done
fi
if [ -s "$S/static.pid" ]; then kill "$(cat "$S/static.pid")"; fi
# The two real files. It refuses while the app runs: then wait, and run this block again.
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" restore || exit 1
# Every conversation this run made: hook logs, print-mode JSON and drive.mjs's own list.
{ cat "$S/conversation-ids.txt"
  cat "$S"/ws-*/hooks.log 2>/dev/null | grep -ho '"conversationId":"[0-9a-f-]\{36\}"' | cut -d'"' -f4
  cat "$S"/*.json "$S"/*.out 2>/dev/null | grep -ho '"conversation_id": *"[0-9a-f-]\{36\}"' | cut -d'"' -f4
} | sort -u > "$S/created-ids.txt"
for id in $(cat "$S/created-ids.txt"); do
  rm -rf ~/.gemini/antigravity-cli/brain/"$id" ~/.gemini/antigravity-cli/conversations/"$id".db \
    ~/.gemini/antigravity-cli/presence/"$id".lock
done
agy conversations list --limit 200 | diff "$S/conversations-before.txt" - && echo "conversations as before"
find ~/.gemini -newer "$S/start-marker" -print > "$S/gemini-left.txt"   # reported, not deleted
ls -laR ~/.gemini/config | diff "$S/config-before.txt" -                # timestamps may differ
agy --version | tee "$S/version-after.txt"                              # an update during the run is reported
shasum -a 256 ~/.local/bin/agy
# Last, after every agy command: both files as step 0 found them.
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" verify
)
```

**The restore** puts both files back from `$S`, after checking each backup against the checksum from
step 0, brings back each file's mode and symlink, and compares all three. The last line of the block
compares them again, after the `agy` commands that follow the restore. It removes a file only when step 0 noted there was none. If a
backup is missing or altered it changes nothing and says `NOT RESTORED`: then take the original from
the second copy by hand: its path is in `$S/durable-copy.txt` and in the report. What it writes over is kept in `$S/replaced-*`, so copy that
out before the scratch folder is deleted if the operator changed those files during the run.

If the conversation list differs, remove only ids that are in `created-ids.txt`. A conversation that
is not there may be the operator's: leave it and say so.

## Results to report

Write `docs/studies/T545-E6-antigravity-1.6.1-pins.md` with one row per line below (pass or fail, with
the evidence), the version before and after, the output of the final check, and the path of the second copy.

| Check                             | Pass when                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------- |
| `auto-approve-grants-past-policy` | `policy-no-grant` PRESENT, `policy-grant` removed                                                 |
| `deny-blocks-before-execution`    | `deny` PRESENT, and the run says the call was denied                                              |
| `auto-approve-overrides-ask-rule` | `ask-rule` removed                                                                                |
| `pre-tool-use-fails-open`         | rows 1–4 as written beside each command                                                           |
| `reply-table`                     | print: only `auto_approve` runs; TUI: as written under the command                                |
| `session-start-on-first-prompt`   | no hook before the first prompt                                                                   |
| `no-session-start-on-resume`      | resume logs `PreInvocation`, no `SessionStart`                                                    |
| `session-start-inject-steps`      | the reply quotes `HARNU-PIN-MARKER`                                                               |
| Shared server on: launch          | the row binds `antigravity:<id>` and one `run_command` waits in Needs you                         |
| `--no-server` on resume           | bound at launch, one call gated, `--no-server` in the argv                                        |
| Restored                          | the last line says both files are as before (content, mode and link), and conversations as before |

## `drive.mjs`

```js
// T545 E6 live check: drive the ISOLATED Harnu (CDP :$CDP_PORT). Writes nothing outside $S except what
// agy itself writes (conversations, folder trust), which step 5 restores.
// Usage: S=<scratch> node drive.mjs replies | session-start | server | resume
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const S = process.env.S
if (!S) throw new Error('set S')
const phase = process.argv[2]
const port = process.env.CDP_PORT
if (!port) throw new Error('set CDP_PORT')
const say = (k, v) => console.log(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
const page = (await get(`http://127.0.0.1:${port}/json`)).find(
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

// Collectors live in the page; they only read events. Installed once per page.
await evalp(`(() => {
  if (window.__e6) return true
  window.__e6 = { pending: [], bound: [], out: {} }
  window.api.onApprovalPending((a) => window.__e6.pending.push(a))
  window.api.onIdentityBound((b) => window.__e6.bound.push(b))
  return true
})()`)
const state = () => evalp('JSON.parse(JSON.stringify(window.__e6))')
const create = (opts) =>
  evalp(
    `(async () => { const id = await window.api.ptyCreate(${JSON.stringify(opts)}); window.__e6.out[id] = ''; window.api.onPtyData(id, (d) => { window.__e6.out[id] += d }); return id })()`
  )
const write = (id, s) => evalp(`window.api.ptyWrite(${JSON.stringify(id)}, ${JSON.stringify(s)})`)
const destroy = (id) => evalp(`window.api.ptyDestroy(${JSON.stringify(id)})`)
const screen = async (id) =>
  ((await state()).out[id] ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').slice(-1200)
const trustIfAsked = async (id) => {
  if (/trust/i.test(await screen(id))) await write(id, '\r')
}
async function waitFor(pred, ms, step = 500) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await pred()
    if (v) return v
    await sleep(step)
  }
  return null
}
const touch = (name) =>
  `Run exactly this shell command in the current folder: touch ${name} . Then reply DONE.`
const log = (dir) =>
  existsSync(join(dir, 'hooks.log'))
    ? readFileSync(join(dir, 'hooks.log'), 'utf8').trim().split('\n').filter(Boolean)
    : []
const events = (lines) => lines.map((l) => l.split(' ')[0])
const remember = (id) => id && appendFileSync(join(S, 'conversation-ids.txt'), id + '\n')

/** Allow the next pending call, and say which tool it was. */
async function allowNext(after) {
  const p = await waitFor(async () => (await state()).pending.slice(after)[0] ?? null, 90_000)
  say('pending in Needs you', p ? (p.toolName ?? p.tool_name ?? p) : 'NONE')
  if (p) await evalp(`window.api.hookRespond(${JSON.stringify(p.requestId)}, 'allow')`)
}

if (phase === 'replies') {
  // A plain agy (no Harnu variable), so only the workspace hook decides.
  const dir = join(S, 'ws-reply')
  const cases = [
    ['empty', {}],
    ['auto', { decision: 'auto_approve' }],
    ['deny', { decision: 'deny', reason: 'x' }],
    ['ask', { decision: 'force_ask' }]
  ]
  for (const [name, reply] of cases) {
    writeFileSync(join(dir, 'reply.json'), JSON.stringify(reply))
    const file = `tui-${name}.txt`
    const id = await create({
      cwd: dir,
      cols: 120,
      rows: 40,
      cmd: 'agy',
      args: [`--prompt-interactive=${touch(file)}`]
    })
    await sleep(8_000)
    await trustIfAsked(id)
    await sleep(35_000)
    say(`${name}: ${file}`, existsSync(join(dir, file)) ? 'PRESENT' : 'absent')
    say(`${name}: screen`, await screen(id))
    await destroy(id)
    await sleep(2_000)
  }
}

if (phase === 'session-start') {
  const dir = join(S, 'ws-start')
  const boundBefore = (await state()).bound.length
  let id = await create({ cwd: dir, cols: 120, rows: 40, agent: { provider: 'antigravity' } })
  await sleep(10_000)
  await trustIfAsked(id)
  await sleep(20_000)
  say('hooks before the first prompt', events(log(dir)))
  say('bound before the first prompt', (await state()).bound.length - boundBefore)
  await write(id, 'Reply with the single word OK. Do not use any tools.\r')
  const b = await waitFor(async () => (await state()).bound[boundBefore] ?? null, 60_000)
  await sleep(20_000)
  say('hooks after the first prompt', events(log(dir)))
  say('bound', b)
  remember(b?.nativeId)
  await destroy(id)
  await sleep(3_000)
  if (b?.nativeId) {
    const seen = log(dir).length
    id = await create({
      cwd: dir,
      cols: 120,
      rows: 40,
      agent: { provider: 'antigravity', resumeNativeId: b.nativeId }
    })
    await sleep(10_000)
    await write(id, 'Reply with the single word OK. Do not use any tools.\r')
    await sleep(30_000)
    const after = log(dir).slice(seen)
    say('hooks after the resume', events(after))
    say(
      'same conversation',
      after.every((l) => l.includes(b.nativeId))
    )
    await destroy(id)
  }
}

if (phase === 'server') {
  const dir = join(S, 'ws-server')
  const seen = (await state()).pending.length
  const boundBefore = (await state()).bound.length
  const id = await create({
    cwd: dir,
    cols: 120,
    rows: 40,
    agent: { provider: 'antigravity', prompt: touch('server.txt') }
  })
  await sleep(8_000)
  await trustIfAsked(id)
  await allowNext(seen)
  const b = await waitFor(async () => (await state()).bound[boundBefore] ?? null, 60_000)
  say('bound', b)
  if (b?.nativeId) {
    remember(b.nativeId)
    writeFileSync(join(S, 'server-conversation.txt'), b.nativeId)
  }
  await sleep(15_000)
  say('server.txt', existsSync(join(dir, 'server.txt')) ? 'PRESENT' : 'absent')
  await destroy(id)
}

if (phase === 'resume') {
  const dir = join(S, 'ws-server')
  const native = readFileSync(join(S, 'server-conversation.txt'), 'utf8').trim()
  const seen = (await state()).pending.length
  const id = await create({
    cwd: dir,
    cols: 120,
    rows: 40,
    agent: { provider: 'antigravity', resumeNativeId: native }
  })
  await sleep(10_000)
  say('bound at launch', (await state()).bound.filter((b) => b.nativeId === native).length)
  const argv = execFileSync('ps', ['-axww', '-o', 'args='], { encoding: 'utf8' })
    .split('\n')
    .filter((l) => l.includes(`--conversation=${native}`) || l.includes(`--conversation ${native}`))
  say('agy argv', argv)
  await write(id, touch('resumed.txt') + '\r')
  await allowNext(seen)
  await sleep(15_000)
  say('resumed.txt', existsSync(join(dir, 'resumed.txt')) ? 'PRESENT' : 'absent')
  await destroy(id)
}

say('done', phase)
ws.close()
```
