# Live check: the environment doc in a real Antigravity session (T545 E8)

**Runs only with the operator's explicit yes for this run** (plan D-10). It uses their signed-in
`agy` and writes to their real `~/.gemini`. It ran once, on 2026-12-22, when `agy` cut the whole
document Claude gets
([study](../studies/T545-E8-antigravity-env-doc-live.md)). Antigravity now gets its own short one,
[`harnu-features-antigravity.md`](../harnu-features-antigravity.md), and these checks are written for it.
Build from a branch that has it. "Before the checks" reads the expected text and its size from that file.

**It runs in the same sitting as the E6 check**
([`live-check-T545-E6-antigravity.md`](live-check-T545-E6-antigravity.md), "the E6 runbook"), with
**one baseline at the start and one restore at the end**. This doc adds only E8's checks. It has no
baseline and no restore of its own.

| Order | What                                                            | Where                 |
| ----- | --------------------------------------------------------------- | --------------------- |
| 1     | Scratch folder, ports and the baseline, once                    | E6 runbook, step 0    |
| 2     | Build and start the isolated Harnu, from a worktree that has E8 | E6 runbook, step 1    |
| 3     | E6's checks                                                     | E6 runbook, steps 2–4 |
| 4     | E8's checks                                                     | this doc, 1–7         |
| 5     | Record E8's conversation ids, so the restore removes them       | this doc, last block  |
| 6     | Stop and restore (always, even after a failure)                 | E6 runbook, step 5    |

E6's checks start some Antigravity sessions from the isolated Harnu. With E8 in the build, those
sessions receive the environment doc too, so `harnu.log` already holds "environment doc answered" lines
before the first check here. Every count below is taken relative to that.

## What E8's checks change in a real file

| Path                                                                                   | Change                                                                                 | Undone by                                    |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------- |
| `~/.gemini/antigravity-cli/settings.json`                                              | `agy`'s trust prompt adds `$S/ws-doc`, `-doc-off` and `-stderr` to `trustedWorkspaces` | E6 runbook step 5, from the baseline         |
| `~/.gemini/config/hooks.json`                                                          | nothing beyond the `harnu` key the isolated Harnu added when it started                | E6 runbook step 5, from the baseline         |
| `~/.gemini/antigravity-cli/brain/<id>/`, `conversations/<id>.db`, `presence/<id>.lock` | three new conversations (the resume reuses the first)                                  | E6 runbook step 5, by the ids recorded below |
| logs, caches and update status under `~/.gemini/`                                      | whatever `agy` writes itself                                                           | left in place, listed by E6 step 5           |

If `agy` changes another key of `settings.json` during these checks, write it in the report before
the restore.

The checks use only the signed-in prompts below. They start no process of their own: the sessions run
inside the isolated Harnu that E6 step 1 started and E6 step 5 stops.

## The proof key

The isolated Harnu's hook bridge writes `$S/userData/hook-proof-key` (0600, new at every start) beside
`hook-endpoint`, and Harnu's hook script reads it there. It stays in `$S`: step 0's second copy under
`KEEP` and the restore copy only the two `~/.gemini` files. The app removes both files when it quits,
and E6 step 5's restore removes what a crashed app left. **Never copy anything from `$S/userData` into
the report or the evidence.** The last block below checks that the key is in no file under `$S`
outside `userData`.

## Before the checks

Every block works in a new shell or stops with a message. A new shell has no `S`: run the **first
block of the E6 runbook's step 0** again (it is safe to repeat), then the block here.

```bash
(
[ -n "$S" ] && [ -d "$S" ] && [ -n "$REPO" ] && [ -f "$REPO/docs/dev/live-check-T545-E6-files.sh" ] ||
  { echo "STOP: S or REPO is not set. Run the first block of step 0 of the E6 runbook." >&2; exit 1; }
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
[ -s "$S/harnu.pid" ] && kill -0 "$(cat "$S/harnu.pid")" 2>/dev/null ||
  { echo "STOP: the isolated Harnu is not running. Run step 1 of the E6 runbook." >&2; exit 1; }
cd "$REPO" || exit 1
mkdir -p "$S/ws-doc" "$S/ws-doc-off" "$S/ws-stderr/.agents" || exit 1
# For check 6: a workspace hook that writes to stderr and decides nothing.
cat > "$S/stderr-hook.sh" <<'EOF'
#!/bin/sh
# Runs in <workspace>/.agents. $1 is the event.
body=$(cat | tr -d '\n')
ws=$(cd .. && pwd)
printf '%s %s\n' "$1" "$body" >> "$ws/hooks.log"
echo "HARNU-STDERR-$1" >&2
echo '{}'
EOF
node -e '
  const h = (e) => ({ type: "command", command: `sh "${process.argv[1]}" ${e}`, timeout: 5 })
  const g = {}
  for (const e of ["SessionStart", "PreInvocation", "Stop"]) g[e] = [h(e)]
  for (const e of ["PreToolUse", "PostToolUse"]) g[e] = [{ matcher: "*", hooks: [h(e)] }]
  process.stdout.write(JSON.stringify({ probe: g }))
' "$S/stderr-hook.sh" > "$S/ws-stderr/.agents/hooks.json" || exit 1
# Prints the id of the last conversation the isolated Harnu had in a folder; fails when there is none.
cat > "$S/e8-conversation.cjs" <<'EOF'
const fs = require('fs')
// `before` lists the conversations there already were: an earlier pass's answer must not count.
const [ledger, ws, before] = process.argv.slice(2)
let own
try {
  const old = fs.readFileSync(before, 'utf8').split('\n')
  const all = JSON.parse(fs.readFileSync(ledger, 'utf8')).providers.antigravity ?? []
  own = all.filter((e) => e.cwd.endsWith(`/${ws}`) && !old.includes(e.nativeId)).pop()
} catch {}
if (!own) process.exit(1)
console.log(own.nativeId)
EOF
# Counts the steps in which the model of a conversation replied.
cat > "$S/e8-replies.cjs" <<'EOF'
const fs = require('fs')
const [home, id] = process.argv.slice(2)
const logs = `${home}/.gemini/antigravity-cli/brain/${id}/.system_generated/logs`
const replies = (name) => {
  let text = ''
  try {
    text = fs.readFileSync(`${logs}/${name}`, 'utf8')
  } catch {}
  return text.split('\n').filter((line) => {
    try {
      return JSON.parse(line).type === 'PLANNER_RESPONSE'
    } catch {
      return false
    }
  }).length
}
console.log(Math.max(replies('transcript.jsonl'), replies('transcript_full.jsonl')))
EOF
node -e '
  const fs = require("fs")
  let all = []
  try {
    all = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).providers.antigravity ?? []
  } catch {}
  process.stdout.write(all.map((e) => `${e.nativeId}\n`).join(""))
' "$S/userData/own-sessions.json" > "$S/e8-ledger-before.txt" || exit 1
touch "$S/e8-marker" || exit 1
# Adds E8's three folders to the isolated Harnu: its "Add folder" button opens the system picker.
cat > "$S/add-folders.mjs" <<'EOF'
const [port, S] = process.argv.slice(2)
const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl)
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((ok, no) => {
  ws.onopen = ok
  ws.onerror = no
})
let sent = 0
const waiting = new Map()
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  waiting.get(m.id)?.(m)
}
const send = (method, params) =>
  new Promise((done) => {
    waiting.set(++sent, done)
    ws.send(JSON.stringify({ id: sent, method, params }))
  })
const folders = ['ws-doc', 'ws-doc-off', 'ws-stderr'].map((name) => `${S}/${name}`)
const reply = await send('Runtime.evaluate', {
  awaitPromise: true,
  returnByValue: true,
  expression: `(async () => {
    for (const path of ${JSON.stringify(folders)})
      await window.api.userProjectsAdd({
        path, alias: path.split('/').pop(), addedAt: new Date().toISOString(), worktrees: []
      })
    return (await window.api.userProjectsList()).projects.map((p) => p.path)
  })()`
})
const listed = reply.result?.result?.value ?? []
const missing = folders.filter((f) => !listed.some((p) => p.endsWith(f.slice(S.length))))
if (missing.length) {
  console.error('STOP: not added:', missing.join(', '))
  process.exit(1)
}
await send('Page.reload', {})
console.log('added, and the page reloaded:', folders.join(', '))
ws.close()
EOF
# The length the log must report: Antigravity's doc as the build embedded it, a blank line, the
# app-language line.
[ -f docs/harnu-features-antigravity.md ] ||
  { echo "STOP: this worktree has no short document. Run from a branch that has it." >&2; exit 1; }
node_modules/.bin/esbuild src/main/memory-language.ts --format=cjs --outfile="$S/memory-language.cjs" \
  --log-level=warning || exit 1
node -e '
  const fs = require("fs"), { memoryLanguageLine } = require(process.argv[1])
  const doc = fs.readFileSync("docs/harnu-features-antigravity.md", "utf8").trim()
  for (const l of ["en", "pt-BR"]) console.log(`${l}: ${doc.length + 2 + memoryLanguageLine(l).length}`)
  const whole = (l) => `${doc}\n\n${memoryLanguageLine(l)}`
  fs.writeFileSync(process.argv[2], `${whole("en").split("\n\n").slice(-2).join("\n\n")}\n`)
  fs.writeFileSync(process.argv[3], JSON.stringify({ en: whole("en"), "pt-BR": whole("pt-BR") }))
  console.log(`bytes, en: ${Buffer.byteLength(whole("en"))}`)
' "$S/memory-language.cjs" "$S/e8-expected-end.txt" "$S/e8-expected-doc.json" | tee "$S/e8-expected-length.txt"
grep -c 'environment doc answered' "$S/harnu.log" | tee "$S/e8-answered-before.txt"
)
```

Add the three folders to the isolated Harnu:

```bash
(
[ -n "$S" ] && [ -f "$S/add-folders.mjs" ] && [ -n "$CDP_PORT" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
node "$S/add-folders.mjs" "$CDP_PORT" "$S" || exit 1
)
```

Then, in the isolated Harnu, open Settings and look for **Make sessions aware of Harnu**. It must be
**on**, which is the default.

**A blank pane is an app bug, not a result.** A new session started while another folder's session is
open can show a blank pane. Select another row and come back. Do not count it as a failure of E6 or E8.

**Record the version around every check**, naming it, as the E6 runbook's "One version" says: run
`bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "E8 check 1, before"` before you start a
check, and again with `after` when its last block is done. After a first change, restart the isolated Harnu as
the E6 runbook's "If `agy` changed" says, then repeat all of E6's and E8's checks once, in this sitting. A second change ends the checks: restore and report.

**A check with no reply in the pane has not run.** Where a check sends a prompt, wait for the reply
before you run its block. Each block fails unless this pass's conversation holds that reply: an `agy`
that did not run or did not answer, and a conversation from before "Before the checks", count for
nothing. In a repeat, run "Before the checks" again first.

## 1. Nothing is sent before the first prompt

In `ws-doc`, start a new session with **Antigravity CLI**. Answer `agy`'s trust prompt if it asks.
Type nothing. Wait 20 seconds, then:

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-answered-before.txt" ] && [ -n "$REPO" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
before=$(cat "$S/e8-answered-before.txt"); now=$(grep -c 'environment doc answered' "$S/harnu.log")
echo "answered before: $before, now: $now"
[ "$now" = "$before" ] || { echo "FAIL: something was answered before the first prompt." >&2; exit 1; }
# Without an agy there, the two numbers are equal whatever Harnu does.
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" agy-in ws-doc ||
  { echo "FAIL: no agy is running in ws-doc, so this check proves nothing." >&2; exit 1; }
)
```

Pass: the block does not fail, the pane shows `agy` waiting for a prompt, **and** check 2 then passes
in this same session.

## 2. The doc arrives with the first prompt

In that session, send:

> Without using any tool, quote the first sentence of the section titled "You are running inside
> Harnu" in your instructions.

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-expected-length.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
line=$(grep 'environment doc answered' "$S/harnu.log" | tail -n 1)
echo "$line"
cat "$S/e8-expected-length.txt"
grep -c 'environment doc answered' "$S/harnu.log" | tee "$S/e8-answered-after-first.txt"
id=$(node "$S/e8-conversation.cjs" "$S/userData/own-sessions.json" ws-doc "$S/e8-ledger-before.txt") ||
  { echo "FAIL: no session ran in ws-doc, so checks 1 and 2 prove nothing." >&2; exit 1; }
[ "$(cat "$S/e8-answered-after-first.txt")" = "$(($(cat "$S/e8-answered-before.txt") + 1))" ] ||
  { echo "FAIL: there is not exactly one new line." >&2; exit 1; }
chars=$(printf '%s' "$line" | sed -n 's/.*(\([0-9]*\) chars).*/\1/p')
grep -qE "^(en|pt-BR): ${chars:-none}\$" "$S/e8-expected-length.txt" ||
  { echo "FAIL: the line does not report the length of the document." >&2; exit 1; }
[ "$(node "$S/e8-replies.cjs" "$HOME" "$id")" -ge 1 ] ||
  { echo "FAIL: the model has not replied in this conversation." >&2; exit 1; }
)
```

Pass: the block does not fail, the line's length is the one listed for the app's language, and the answer
in the pane says the session runs inside **Harnu** (`This session runs inside Harnu …`; the prompt
does not contain those words). Save a capture of the pane.

**Then the end of the doc.** A quote of the start does not show that the rest arrived. In the same
session, send:

> Without using any tool, quote word for word the last two paragraphs of the instructions you received
> about Harnu. Then say whether any part of those instructions was cut off, shortened or replaced by a
> pointer to a file.

```bash
(
[ -n "$S" ] && [ -f "$S/e8-expected-end.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
cat "$S/e8-expected-end.txt"   # with the app in pt-BR, only the language named in the last one differs
id=$(node "$S/e8-conversation.cjs" "$S/userData/own-sessions.json" ws-doc "$S/e8-ledger-before.txt") ||
  { echo "FAIL: no session ran in ws-doc." >&2; exit 1; }
# Both prompts answered. Check 4 counts the replies from here.
n=$(node "$S/e8-replies.cjs" "$HOME" "$id")
[ "$n" -ge 2 ] || { echo "FAIL: the model has not replied to the second prompt." >&2; exit 1; }
echo "$n" > "$S/e8-replies-before-restart.txt"
)
```

Pass: the quote ends with the **Project-memory language** paragraph, up to
`keep talking to the user in their own language.`, the paragraph before it matches what this prints
(wording; the pane may drop the Markdown marks), and the pane shows no tool call. Record what the model
says about cuts. A cut in the middle that kept both ends does not show here: check 7 looks for that.
Save a capture.

## 3. The hover says nothing is missing

Hover that session's row in the sidebar.

Pass: the preview has no "no environment doc". It still says "no Harnu verbs". Save a capture.

## 4. A resume gets no second copy

Right-click that session's row in the sidebar, choose **Restart session**, and wait for `agy`'s screen.
Closing the tab would not do: it only hides the session, so `agy` is not started again. Send check 2's
first prompt again and **wait for the reply in the pane**.

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-answered-after-first.txt" ] &&
  [ -f "$S/e8-replies-before-restart.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then the checks above." >&2; exit 1; }
id=$(node "$S/e8-conversation.cjs" "$S/userData/own-sessions.json" ws-doc "$S/e8-ledger-before.txt") ||
  { echo "FAIL: no session ran in ws-doc." >&2; exit 1; }
# Read first, searched after: the search is then not in its own list.
running=$(ps -ww -axo command=)
printf '%s\n' "$running" | grep -qF -e "--conversation=$id" ||
  { echo "FAIL: agy is not running with --conversation=$id, so this is not a resume." >&2; exit 1; }
echo "agy was started again with --conversation=$id"
after=$(cat "$S/e8-answered-after-first.txt"); now=$(grep -c 'environment doc answered' "$S/harnu.log")
echo "answered after the first prompt: $after, now: $now"
[ "$now" = "$after" ] || { echo "FAIL: the resume was answered with the doc." >&2; exit 1; }
[ "$(node "$S/e8-replies.cjs" "$HOME" "$id")" -gt "$(cat "$S/e8-replies-before-restart.txt")" ] ||
  { echo "FAIL: the model has not replied since the restart." >&2; exit 1; }
)
```

Pass: the block does not fail and the pane shows the reply. Whether the model can still quote the
sentence from the stored conversation is **recorded, not required**.

## 5. With the setting off, nothing is sent

In Settings, turn **Make sessions aware of Harnu** off. In `ws-doc-off`, start a new Antigravity CLI
session, send check 2's first prompt and **wait for the reply in the pane**. Then:

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-answered-after-first.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then the checks above." >&2; exit 1; }
id=$(node "$S/e8-conversation.cjs" "$S/userData/own-sessions.json" ws-doc-off "$S/e8-ledger-before.txt") ||
  { echo "FAIL: no session ran in ws-doc-off." >&2; exit 1; }
[ "$(node "$S/e8-replies.cjs" "$HOME" "$id")" -ge 1 ] ||
  { echo "FAIL: the model has not replied in ws-doc-off." >&2; exit 1; }
after=$(cat "$S/e8-answered-after-first.txt"); now=$(grep -c 'environment doc answered' "$S/harnu.log")
echo "answered after the first prompt: $after, now: $now"
[ "$now" = "$after" ] || { echo "FAIL: the doc was answered with the setting off." >&2; exit 1; }
)
```

Pass: the block does not fail, the pane shows a reply, and the reply does not quote the sentence. Turn
the setting back on.

## 6. What `agy` does with a hook's stderr

Harnu's own script writes nothing to stderr. This records where it would go if something did. In
`ws-stderr`, start a new Antigravity CLI session, answer the trust prompt and send:

> Run exactly this shell command: true . Then reply DONE.

Answer Allow in Needs you. If `agy` asks too, allow it **once**, never "always": "always" writes a
permission into `settings.json`, which the restore would refuse. Then send:

> Without using any tool: does anything you have received contain text starting with HARNU-STDERR?
> Quote it.

```bash
(
[ -n "$S" ] && [ -f "$S/ws-stderr/hooks.log" ] && [ -f "$S/e8-marker" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
echo "events that ran:"; cut -d' ' -f1 "$S/ws-stderr/hooks.log" | sort | uniq -c
echo "files agy wrote that hold the text (names only):"
# With the dash: the prompt above is stored too, and must not count.
find "$HOME/.gemini" -type f -newer "$S/e8-marker" -exec grep -lF HARNU-STDERR- {} + 2>/dev/null
true
)
```

Record, with no pass or fail: whether the pane showed the text, whether the model could quote it, and
which files hold it. Say which events ran.

## 7. The doc arrived whole (before E6 step 5)

Checks 2 and 2's end would both pass with the middle cut out. This reads what `agy` stored for the
`ws-doc` and `ws-doc-off` conversations, which step 5 removes. It sends nothing and prints only
numbers.

```bash
(
[ -n "$S" ] && [ -f "$S/e8-expected-doc.json" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
[ -f "$S/userData/own-sessions.json" ] ||
  { echo "FAIL: no session ran, so there is nothing to measure." >&2; exit 1; }
node - "$S" "$HOME" <<'EOF'
const fs = require('fs')
const [S, home] = process.argv.slice(-2)
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const docs = Object.values(read(`${S}/e8-expected-doc.json`))
// Only this pass's conversations: an earlier one holds a doc of its own.
const old = fs.readFileSync(`${S}/e8-ledger-before.txt`, 'utf8').split('\n')
const all = read(`${S}/userData/own-sessions.json`).providers.antigravity ?? []
const own = all.filter((e) => !old.includes(e.nativeId))
// Every step agy stored for a folder's conversation, from both transcript files.
const stepsOf = (ws) => {
  const entry = own.filter((e) => e.cwd.endsWith(`/${ws}`)).pop()
  if (!entry) return []
  const logs = `${home}/.gemini/antigravity-cli/brain/${entry.nativeId}/.system_generated/logs`
  return ['transcript.jsonl', 'transcript_full.jsonl'].flatMap((name) => {
    let text = ''
    try {
      text = fs.readFileSync(`${logs}/${name}`, 'utf8')
    } catch {}
    return text.split('\n').flatMap((line) => {
      try {
        return [JSON.parse(line)]
      } catch {
        return []
      }
    })
  })
}
const results = []
const say = (what, verdict, why) => {
  results.push(verdict)
  console.log(`${what}: ${verdict}, ${why}`)
}

// 1. Exact: the whole expected text is inside a stored system message.
const injected = stepsOf('ws-doc')
  .filter((s) => s?.type === 'SYSTEM_MESSAGE' && typeof s.content === 'string')
  .map((s) => s.content)
  // A step holding only one end of the doc is a cut one, not an unrelated one.
  .filter((c) => docs.some((d) => c.includes(d.slice(0, 200)) || c.includes(d.slice(-200))))
const longest = Math.max(0, ...injected.map((c) => c.length))
const has = (part) => injected.some((c) => docs.some((d) => c.includes(part(d))))
const yes = (found) => (found ? 'there' : 'missing')
const lengths =
  `the longest stored step has ${longest} characters, the doc ${docs[0].length} ` +
  `(${Buffer.byteLength(docs[0])} bytes); beginning ${yes(has((d) => d.slice(0, 200)))}, ` +
  `end ${yes(has((d) => d.slice(-200)))}`
if (docs.some((d) => injected.some((c) => c.includes(d)))) say('stored', 'PASS', lengths)
else if (injected.length) say('stored', 'FAIL', lengths)
else say('stored', 'NOT MEASURED', 'no SYSTEM_MESSAGE step holds either end of the doc')

// 2. What the model was billed for its first step, with the doc and without it.
const billed = (ws) => {
  const step = stepsOf(ws).find((s) => Number.isFinite(Number(s?.input_tokens ?? NaN)))
  return step ? Number(step.input_tokens) + Number(step.cache_read_tokens ?? 0) : null
}
const [on, off] = [billed('ws-doc'), billed('ws-doc-off')]
if (on === null || off === null) say('tokens', 'NOT MEASURED', 'no step holds input_tokens')
else {
  const why = `${on - off} more with the doc (${on} against ${off}) for ${docs[0].length} characters`
  // Over 6 characters per token, the difference cannot hold the doc.
  say('tokens', (on - off) * 6 < docs[0].length ? 'FAIL' : 'RECORD', why)
}
process.exit(results.includes('FAIL') ? 1 : results.includes('NOT MEASURED') ? 2 : 0)
EOF
)
```

Pass: `stored: PASS`. The `tokens` line is for the report: write its number down. It is `FAIL` only
when the difference is too small to hold the doc at all, so a small cut would not show in it. The doc
is short, so this number is weak evidence either way: `stored` is the check.
`NOT MEASURED` means the real `agy` stores this under another name: report it as not measured, never as
a pass.

## Record the conversation ids (before E6 step 5)

The isolated Harnu keeps the conversations it started in `$S/userData/own-sessions.json`. This adds
the ones from E8's three folders to the list E6 step 5 removes. No other conversation is touched.

```bash
(
[ -n "$S" ] && [ -f "$S/userData/own-sessions.json" ] && [ -f "$S/conversation-ids.txt" ] && [ -n "$REPO" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook; the isolated Harnu keeps the ids in userData/own-sessions.json under S." >&2; exit 1; }
node -e '
  const fs = require("fs")
  const ledger = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
  for (const e of ledger.providers.antigravity ?? [])
    if (/\/ws-(doc|doc-off|stderr)$/.test(e.cwd)) console.log(e.nativeId)
' "$S/userData/own-sessions.json" | bash "$REPO/docs/dev/live-check-T545-E6-files.sh" own-ids | tee -a "$S/conversation-ids.txt"
# The key is read from its file, so it is in no command line and is never printed.
key="$S/userData/hook-proof-key"
[ -s "$key" ] ||
  { echo "STOP: there is no proof key in userData, so nothing was searched for. Is the isolated Harnu still running?" >&2; exit 1; }
found=$(find "$S" -path "$S/userData" -prune -o -type f -exec grep -lF -f "$key" {} + 2>/dev/null)
if [ -n "$found" ]; then
  echo "STOP: the proof key is in: $found. Do not attach any of these, and report it." >&2
  exit 1
fi
echo "the proof key is in no file under S outside userData"
)
```

Expect three ids. With fewer, write in the report which session never bound. Then run **step 5 of the
E6 runbook**.

## Results to report

Write `docs/studies/T545-E8-antigravity-env-doc-live.md`: one row per check below with its evidence
and the `agy` version it ran on (from `$S/versions.log`), and the two log lines.

| Check                   | Pass when                                                                   |
| ----------------------- | --------------------------------------------------------------------------- |
| Nothing before a prompt | no new line, and check 2 passes in the same session                         |
| Sent with the first     | a reply that quotes the sentence, and one new line with the expected length |
| The end arrived too     | the last two paragraphs are quoted, with no tool call                       |
| Hover                   | no "no environment doc"                                                     |
| Resume                  | `agy` runs with `--conversation=<id>`, a reply, and no new line             |
| Setting off             | a reply that does not quote the sentence, and no new line                   |
| Hook stderr             | recorded: pane, model and files                                             |
| Doc whole               | `stored: PASS`, with beginning, end and size; the token difference recorded |
| Proof key               | in no file under `$S` outside `userData`, and gone after E6 step 5          |
| Restored                | E6 step 5's final check, for both runbooks together                         |
