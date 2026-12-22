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
| 4     | E8's checks                                                     | this doc              |
| 5     | Record E8's conversation ids, so the restore removes them       | this doc, last block  |
| 6     | Stop and restore (always, even after a failure)                 | E6 runbook, step 5    |

E6's checks start some Antigravity sessions from the isolated Harnu. With E8 in the build, those
sessions receive the environment doc too, so `harnu.log` already holds "environment doc answered" lines
before the first check here. Every count below is taken relative to that.

## What E8's checks change in a real file

| Path                                                                                   | Change                                                                           | Undone by                                    |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------- |
| `~/.gemini/antigravity-cli/settings.json`                                              | `agy`'s trust prompt adds `$S/ws-doc` and `$S/ws-doc-off` to `trustedWorkspaces` | E6 runbook step 5, from the baseline         |
| `~/.gemini/config/hooks.json`                                                          | nothing beyond the `harnu` key the isolated Harnu added when it started          | E6 runbook step 5, from the baseline         |
| `~/.gemini/antigravity-cli/brain/<id>/`, `conversations/<id>.db`, `presence/<id>.lock` | two new conversations (the resume reuses the first)                              | E6 runbook step 5, by the ids recorded below |
| logs, caches and update status under `~/.gemini/`                                      | whatever `agy` writes itself                                                     | left in place, listed by E6 step 5           |

If `agy` changes another key of `settings.json` during these checks, write it in the report before
the restore.

The checks use the two signed-in prompts and one resumed prompt below. They start no process of their
own: the sessions run inside the isolated Harnu that E6 step 1 started and E6 step 5 stops.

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
mkdir -p "$S/ws-doc" "$S/ws-doc-off" || exit 1
# The length the log must report: the doc the build embedded, a blank line, the app-language line.
node_modules/.bin/esbuild src/main/memory-language.ts --format=cjs --outfile="$S/memory-language.cjs" \
  --log-level=warning || exit 1
node -e '
  const fs = require("fs"), { memoryLanguageLine } = require(process.argv[1])
  const doc = fs.readFileSync("docs/harnu-features.md", "utf8").trim()
  for (const l of ["en", "pt-BR"]) console.log(`${l}: ${doc.length + 2 + memoryLanguageLine(l).length}`)
' "$S/memory-language.cjs" | tee "$S/e8-expected-length.txt"
grep -c 'environment doc answered' "$S/harnu.log" | tee "$S/e8-answered-before.txt"
echo "add these two folders in the isolated Harnu: $S/ws-doc and $S/ws-doc-off"
)
```

In the isolated Harnu (CDP on `$CDP_PORT`): add the two folders it prints, and open Settings and look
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

## 3. The hover says nothing is missing

Hover that session's row in the sidebar.

Pass: the preview has no "no environment doc". It still says "no Harnu verbs". Save a capture.

## 4. A resume gets no second copy

Close the session's pane, then open its row again (Harnu resumes the conversation). Send the same
prompt.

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
session and send the same prompt. Then:

```bash
(
[ -n "$S" ] && [ -f "$S/harnu.log" ] && [ -f "$S/e8-answered-after-first.txt" ] ||
  { echo "STOP: run the first block of step 0 of the E6 runbook, then the checks above." >&2; exit 1; }
echo "answered after the first prompt: $(cat "$S/e8-answered-after-first.txt"), now: $(grep -c 'environment doc answered' "$S/harnu.log")"
)
```

Pass: the two numbers are equal, and the answer does not quote the sentence. Turn the setting back on.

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
)
```

Expect two ids. With fewer, write in the report which session never bound. Then run **step 5 of the
E6 runbook**.

## Results to report

Write `docs/studies/T545-E8-antigravity-env-doc-live.md`: the `agy` version, one row per check below
with its evidence, and the two log lines.

| Check                   | Pass when                                                                 |
| ----------------------- | ------------------------------------------------------------------------- |
| Nothing before a prompt | no new "environment doc answered" line                                    |
| Sent with the first     | one new line with the expected length, and the answer quotes the sentence |
| Hover                   | no "no environment doc"                                                   |
| Resume                  | no new line (whether the model still knows the text: recorded either way) |
| Setting off             | no new line, and the answer does not quote the sentence                   |
| Restored                | E6 step 5's final check, for both runbooks together                       |
