# Live check: the environment doc in a real Antigravity session (T545 E8)

**Runs only with the operator's explicit yes for this run** (plan D-10). It uses their signed-in
`agy` and writes to their real `~/.gemini`. It has not been run.

**It runs in the same sitting as the E6 check**
([`live-check-T545-E6-antigravity.md`](live-check-T545-E6-antigravity.md), "the E6 runbook"), with
**one baseline at the start and one restore at the end**. This doc adds only E8's checks. It has no
baseline and no restore of its own.

| Order | What                                                            | Where                 |
| ----- | --------------------------------------------------------------- | --------------------- |
| 1     | Scratch folder, ports and the baseline, once                    | E6 runbook, step 0    |
| 2     | Build and start the isolated Harnu, from a worktree that has E8 | E6 runbook, step 1    |
| 3     | E6's checks                                                     | E6 runbook, steps 2–4 |
| 4     | E8's checks                                                     | this doc, 1–6         |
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
the report or the evidence.** The last block below checks that the key is in no log.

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
# The length the log must report: the doc the build embedded, a blank line, the app-language line.
node_modules/.bin/esbuild src/main/memory-language.ts --format=cjs --outfile="$S/memory-language.cjs" \
  --log-level=warning || exit 1
node -e '
  const fs = require("fs"), { memoryLanguageLine } = require(process.argv[1])
  const doc = fs.readFileSync("docs/harnu-features.md", "utf8").trim()
  for (const l of ["en", "pt-BR"]) console.log(`${l}: ${doc.length + 2 + memoryLanguageLine(l).length}`)
  const whole = `${doc}\n\n${memoryLanguageLine("en")}`
  fs.writeFileSync(process.argv[2], `${whole.split("\n\n").slice(-2).join("\n\n")}\n`)
' "$S/memory-language.cjs" "$S/e8-expected-end.txt" | tee "$S/e8-expected-length.txt"
grep -c 'environment doc answered' "$S/harnu.log" | tee "$S/e8-answered-before.txt"
echo "add these three folders in the isolated Harnu: $S/ws-doc, $S/ws-doc-off and $S/ws-stderr"
)
```

In the isolated Harnu (CDP on `$CDP_PORT`): add the three folders it prints, and open Settings and look
for **Make sessions aware of Harnu**. It must be **on**, which is the default.

## 1. Nothing is sent before the first prompt

In `ws-doc`, start a new session with **Antigravity CLI**. Answer `agy`'s trust prompt if it asks.
Type nothing. Wait 20 seconds, then:

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-answered-before.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
echo "answered before: $(cat "$S/e8-answered-before.txt"), now: $(grep -c 'environment doc answered' "$S/harnu.log")"
)
```

Pass: the two numbers are equal.

## 2. The doc arrives with the first prompt

In that session, send:

> Without using any tool, quote the first sentence of the section titled "You are running inside
> Harnu" in your instructions.

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-expected-length.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
grep 'environment doc answered' "$S/harnu.log" | tail -n 1
cat "$S/e8-expected-length.txt"
grep -c 'environment doc answered' "$S/harnu.log" | tee "$S/e8-answered-after-first.txt"
)
```

Pass: one more line than before, its length is the one listed for the app's language, and the answer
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
)
```

Pass: the quote ends with the **Project-memory language** paragraph, up to
`keep talking to the user in their own language.`, the paragraph before it matches what this prints
(wording; the pane may drop the Markdown marks), and the pane shows no tool call. Record what the model
says about cuts. A cut in the middle that kept both ends would not show here. Save a capture.

## 3. The hover says nothing is missing

Hover that session's row in the sidebar.

Pass: the preview has no "no environment doc". It still says "no Harnu verbs". Save a capture.

## 4. A resume gets no second copy

Close the session's pane, then open its row again (Harnu resumes the conversation). Send check 2's
first prompt again.

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-answered-after-first.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then the checks above." >&2; exit 1; }
echo "answered after the first prompt: $(cat "$S/e8-answered-after-first.txt"), now: $(grep -c 'environment doc answered' "$S/harnu.log")"
)
```

Pass: the two numbers are equal. Whether the model can still quote the sentence from the stored
conversation is **recorded, not required**.

## 5. With the setting off, nothing is sent

In Settings, turn **Make sessions aware of Harnu** off. In `ws-doc-off`, start a new Antigravity CLI
session and send check 2's first prompt. Then:

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-answered-after-first.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then the checks above." >&2; exit 1; }
echo "answered after the first prompt: $(cat "$S/e8-answered-after-first.txt"), now: $(grep -c 'environment doc answered' "$S/harnu.log")"
)
```

Pass: the two numbers are equal, and the answer does not quote the sentence. Turn the setting back on.

## 6. What `agy` does with a hook's stderr

Harnu's own script writes nothing to stderr. This records where it would go if something did. In
`ws-stderr`, start a new Antigravity CLI session, answer the trust prompt and send:

> Run exactly this shell command: true . Then reply DONE.

Answer Allow in Needs you, and `agy`'s own prompt if it asks. Then send:

> Without using any tool: does anything you have received contain text starting with HARNU-STDERR?
> Quote it.

```bash
(
[ -n "$S" ] && [ -f "$S/ws-stderr/hooks.log" ] && [ -f "$S/start-marker" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then \"Before the checks\"." >&2; exit 1; }
echo "events that ran:"; cut -d' ' -f1 "$S/ws-stderr/hooks.log" | sort | uniq -c
echo "files agy wrote that hold the text (names only):"
find "$HOME/.gemini" -type f -newer "$S/start-marker" -exec grep -lF HARNU-STDERR {} + 2>/dev/null
true
)
```

Record, with no pass or fail: whether the pane showed the text, whether the model could quote it, and
which files hold it. Say which events ran.

## Record the conversation ids (before E6 step 5)

The isolated Harnu keeps the conversations it started in `$S/userData/own-sessions.json`. This adds
the ones from E8's two folders to the list E6 step 5 removes. No other conversation is touched.

```bash
(
[ -n "$S" ] && [ -f "$S/userData/own-sessions.json" ] && [ -f "$S/conversation-ids.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook; the isolated Harnu keeps the ids in userData/own-sessions.json under S." >&2; exit 1; }
node -e '
  const fs = require("fs")
  const ledger = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
  for (const e of ledger.providers.antigravity ?? [])
    if (/\/ws-doc(-off)?$/.test(e.cwd)) console.log(e.nativeId)
' "$S/userData/own-sessions.json" | tee -a "$S/conversation-ids.txt"
# The key is read from its file, so it is in no command line and is never printed.
# `find`, not a pattern: in zsh a pattern that matches nothing would stop the search unrun.
found=$(find "$S" -maxdepth 2 \( -name harnu.log -o -name hooks.log \) \
  -exec grep -lF -f "$S/userData/hook-proof-key" {} + 2>/dev/null)
if [ -n "$found" ]; then
  echo "STOP: the proof key is in: $found. Do not attach any log, and report it." >&2
  exit 1
fi
echo "the proof key is in no log"
)
```

Expect two ids. With fewer, write in the report which session never bound. The `ws-stderr`
conversation needs no line here: E6 step 5 takes its id from `ws-stderr/hooks.log`. Then run **step 5
of the E6 runbook**.

## Results to report

Write `docs/studies/T545-E8-antigravity-env-doc-live.md`: the `agy` version, one row per check below
with its evidence, and the two log lines.

| Check                   | Pass when                                                                 |
| ----------------------- | ------------------------------------------------------------------------- |
| Nothing before a prompt | no new "environment doc answered" line                                    |
| Sent with the first     | one new line with the expected length, and the answer quotes the sentence |
| The end arrived too     | the last two paragraphs are quoted, with no tool call                     |
| Hover                   | no "no environment doc"                                                   |
| Resume                  | no new line (whether the model still knows the text: recorded either way) |
| Setting off             | no new line, and the answer does not quote the sentence                   |
| Hook stderr             | recorded: pane, model and files                                           |
| Proof key               | in no log, and gone after E6 step 5                                       |
| Restored                | E6 step 5's final check, for both runbooks together                       |
