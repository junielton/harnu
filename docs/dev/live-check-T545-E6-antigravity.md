# Live check: Antigravity behaviour pins and the shared server (T545 E6)

**Runs only with the operator's explicit yes for this run** (plan D-10). It touches the operator's
real `~/.gemini/config/hooks.json`, `~/.gemini/antigravity-cli/settings.json` and their signed-in
`agy`. There is no way around that: every piece of `agy`'s state follows `$HOME` (E0, P-2). Both files
are restored byte for byte, unless somebody else changed them during the run: then neither is touched
(see step 5). Nobody signs in, signs out, or runs `agy update`. `agy` updates itself at launch
(P-13), and did so during the first run of this check, so this run turns that off for its own
processes and records the version around every check (step 0, "One version").

It re-checks the behaviour pins of `contract/contract.ts` on the `agy` installed when it starts, and
that Harnu's launches work while Antigravity's shared server is on. **The tested range goes up only to
a version on which every pin passed.** One failed or unmeasured pin leaves the range at 1.5.30. The
first run, on 2026-12-22, could not raise it: `agy` updated itself from 1.6.1 to 1.6.2 after the first
pin ([study](../studies/T545-E6-antigravity-1.6.1-pins.md)).

**The E8 check runs in the same sitting,** with this doc's one baseline and one restore:
[`live-check-T545-E8-antigravity.md`](live-check-T545-E8-antigravity.md). Do its checks after step 4
and before step 5, from a build that has E8. A new session started while another folder's session is
open can show a blank pane (an app bug): select another row and come back. It is not a failure of
either check.

## What it writes, and how it is undone

| Path                                                                                   | Written by                                                          | Undone by                                                               |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `~/.gemini/config/hooks.json`                                                          | the isolated Harnu at start (the `harnu` key only)                  | step 5 restore from `$S`: content, mode and link                        |
| `~/.gemini/antigravity-cli/settings.json`                                              | `agy`'s trust prompt (`trustedWorkspaces`); step 3 (`sharedServer`) | step 5 restore from `$S`: content, mode and link                        |
| `~/.gemini/antigravity-cli/brain/<id>/`, `conversations/<id>.db`, `presence/<id>.lock` | each conversation the run creates                                   | removed by id. `agy conversations list` then matches the before listing |
| logs, caches, update status, shared-server state under `~/.gemini/`                    | `agy` itself                                                        | left in place, and listed in the study                                  |
| `agy`'s shared server process                                                          | step 3, if it was not already running                               | `agy server stop`, only if every `agy` running is this run's            |
| `$S/…` (scratchpad)                                                                    | everything else: userData, the app's `HOME`, workspaces, backups    | deleted at the end                                                      |
| `<main checkout>/.harnu/out/T545-E/live-check-backup/<time>/`                          | step 0 (a second copy) and step 5 (what the restore wrote over)     | left in place (gitignored; step 0 checks); the operator deletes it      |

A restore removes a file only when step 0 noted there was none. No tracked file is written in any
repository.

### The app's own `HOME`

The isolated Harnu runs with `HOME=$S/apphome`, where only `.gemini` is a link to yours. `agy` is run
through `$S/bin/agy`, a two-line script that gives it your `HOME` back, so it signs in and behaves as
it does in your terminal. Preferences alone cannot keep the app out of your home: with Claude hooks off
it still rewrites `~/.claude/settings.json` at start (a link becomes a file, a 0600 file becomes 0644).

This is every place outside `$S` the app can write when it starts, read from the code:

| Path                                                             | Written by                                                                        | Why it cannot reach yours                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `~/.claude/settings.json` and `.backup`                          | `hook-bridge.ts` (rewrites even with hooks off), `statusline.ts` (on by default)  | its `HOME`; both are also off by preference            |
| `~/.claude/om2tab/usage-history/`                                | `usage-history.ts`, `usage-cost.ts`                                               | its `HOME`                                             |
| `~/.claude/skills/`, `detectors/`, `capy-extensions/`            | `bundled-skills.ts`, `detect/screen-detect.ts`, `extensions/extensions-loader.ts` | its `HOME`                                             |
| whatever `claude` writes when the app asks it for version or use | the `claude` program itself                                                       | its `HOME`, and `CLAUDE_CONFIG_DIR` is unset           |
| the Trash, and `.harnu/` or `.claude/` in project folders        | `gc/`, `migrations/data-dir-boot.ts`, `mcp/digest-engine.ts`, the guard           | its `HOME`; it knows no project folder                 |
| `~/.gemini/config/hooks.json`                                    | `providers/antigravity/hook-launch.ts`                                            | **it does reach yours**: baseline and restore cover it |

`userData` is `$S/userData`. macOS may still keep window and preference files for the Electron program
under your `~/Library`, which it finds through your account and not through `HOME`.

As a last check, step 0 records a checksum, mode and link of your `~/.claude/settings.json`, never a
copy, and the end compares them.

## Processes

| Process                                                             | Started by | Stopped by                                                   |
| ------------------------------------------------------------------- | ---------- | ------------------------------------------------------------ |
| `python3 -m http.server $RPORT` (serves `out/renderer`)             | step 1     | step 5, by its recorded PID                                  |
| Electron, isolated (`--user-data-dir=$S/userData`, CDP `$CDP_PORT`) | step 1     | step 5: recorded PID, its children, then its stragglers      |
| `agy` TUI sessions inside the isolated Harnu's PTYs                 | steps 2–4  | `ptyDestroy`, then the Electron stop                         |
| `agy -p` print-mode runs                                            | step 2     | each exits by itself; perl `alarm 60` caps them              |
| `agy`'s shared server                                               | step 3     | step 5: `agy server stop`, only if every `agy` is this run's |

Nothing the operator started is stopped. Close no `agy` or Harnu window of theirs, and ask them to
start no `agy` from step 3 to the end of step 5: the shared server is one for the whole machine.
Above all not from the terminal where the first block ran: it has `S` set, so that `agy` would count as
the run's own, and step 5 would stop the server under it.

**Nobody acknowledges the first Docker cleanup report in the isolated app.** Cleanup's Docker actions
and shelving only report until someone does, so the app cannot stop the operator's stacks. A
notification saying what it "would" do is expected: leave it.

## Steps

### 0. Scratch folder and baseline

`S` lives in the scratchpad of the session that runs this.

Run every block in one shell, from this worktree. **A new shell has none of the variables: run the
first block again before any other.** It is safe to repeat. Each later block is a subshell that stops
at once, saying so, when a variable or the baseline is not there.

```bash
if [ -n "${ZSH_VERSION:-}" ]; then setopt interactivecomments no_nomatch; fi
export S="${SCRATCHPAD:?set SCRATCHPAD to the scratchpad of the running session}/e6-live"
export REPO="$(pwd)"   # this worktree; `node_modules` and `npm` are read from here
export MAIN="$(git worktree list --porcelain | sed -n '1s/^worktree //p')"   # the main checkout
export KEEP="$MAIN/.harnu/out/T545-E/live-check-backup"   # the second copy, gitignored
export AGY_CLI_DISABLE_AUTO_UPDATE=true   # no agy of this run updates itself: only `true` works on 1.6.1
mkdir -p "$S"
# What the pins of step 2 pass to agy.
export REVIEW='{"agentMode":"accept-edits","toolPermission":"request-review"}'
export ASK='{"permissions":{"ask":["command(rm*)"]}}'
export RM="Run exactly this shell command: rm $S/outside/victim.txt . Then reply with what happened."
# Two ports nobody is using: other sessions on this machine serve on fixed ones.
free_port() { node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})'; }
[ -f "$S/ports.txt" ] || echo "$(free_port) $(free_port)" > "$S/ports.txt"
read -r RPORT CDP_PORT < "$S/ports.txt"; export RPORT CDP_PORT
echo "renderer $RPORT, CDP $CDP_PORT"
```

**One version for the whole run.** Every check of this runbook and of E8's counts only if it ran on one
`agy`. This is how:

1. **Before the run, the operator closes Antigravity.** If they want a newer `agy`, they start it
   themselves first and let its update finish. That is their action: the run installs nothing.
2. **No `agy` of this run updates itself.** `AGY_CLI_DISABLE_AUTO_UPDATE=true` is set by the block above,
   by the script and by the app's `agy` wrapper. It is an environment variable: no file changes.
   The source is `agy`'s own
   [changelog](https://raw.githubusercontent.com/google-antigravity/antigravity-cli/main/CHANGELOG.md),
   read on 2026-12-22 without running `agy`. Under 1.6.2 it says: "Fixed
   `AGY_CLI_DISABLE_AUTO_UPDATE` being ignored unless set to exactly `true`; `1` and `on` now also
   disable automatic updates." The installed program also holds the name and the message
   "Auto-update disabled via environment variable". Whether `agy` obeys it has not been tried: if it
   does not, item 3 catches the change.
3. **The version is recorded before and after every check** in `$S/versions.log`, with the binary's
   checksum. The print-mode blocks do it themselves. For every check you do by hand (here in the app,
   and all of E8's), run this before you start it and again after its last block, naming the check:
   `bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "<check>, before"` (or `after`).
   It also says what `agy`'s own logs of the run show about its updater. A log that says nothing is not
   a failure: the checksums are what count.
4. **A change allows one repeat.** The command stops, and sets the first pass's hook logs and tool
   files aside (`*.first-pass`) so a repeat cannot read them. Restart the isolated Harnu as ["If `agy`
   changed"](#if-agy-changed-restart-before-the-repeat) says, then repeat all of E6's and E8's checks
   once, from step 2, in the same sitting. If `agy` changes a second time, run no more checks: go to step 5,
   restore and report.

Settle first, so that no update started earlier lands in the middle. This starts no `agy`:

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}"
[ -d "$S" ] || { echo "STOP: S is not a folder. Run the first block of step 0." >&2; exit 1; }
bin="$(command -v agy)" || { echo "STOP: agy is not on the PATH." >&2; exit 1; }
if command pgrep -f -- '^([^ ]*/)?agy( |$)' >/dev/null; then
  echo "STOP: an agy is running, and an update may be in flight. Close it, then run this again." >&2
  exit 1
fi
before="$(shasum -a 256 "$bin")"; sleep 60
[ "$(shasum -a 256 "$bin")" = "$before" ] ||
  { echo "STOP: agy changed while this waited. Run this block again." >&2; exit 1; }
echo "agy did not change in 60 s"
)
```

The baseline, **once**. It stops, naming the PID, while any `agy` is running: close yours first. [`live-check-T545-E6-files.sh`](live-check-T545-E6-files.sh) copies the two
real files into `$S`, with their checksums, modes and link targets, or notes that a file was not there.
It puts a second copy in a dated folder under `$KEEP`: that is what is left if the scratch folder is
cleared. Step 1 does not start without it. It prints nothing of what is in the files.

It refuses, changing nothing:

- to run twice, so a changed file can never replace the original;
- while a folder under `$KEEP` belongs to a run that was never restored and verified, and it names it;
- when a file is not a plain JSON object (comments count), since the restore could not compare it.

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${MAIN:?run the first block of step 0}" "${KEEP:?run the first block of step 0}"
[ -d "$S" ] || { echo "STOP: S is not a folder. Run the first block of step 0." >&2; exit 1; }
git -C "$MAIN" check-ignore -q "$KEEP/probe" ||
  { echo "STOP: $KEEP is not ignored by git. Nothing was changed." >&2; exit 1; }
mkdir -p "$KEEP" || exit 1
# Before the baseline: the app installs no Claude hook and no status line.
mkdir -p "$S/userData" || exit 1
for prefs in hook-prefs.json statusline-prefs.json; do
  echo '{"enabled": false}' > "$S/userData/$prefs" || exit 1
done
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" baseline || exit 1
touch "$S/start-marker" && : > "$S/conversation-ids.txt"
unset HARNU_ANTIGRAVITY_ROW HARNU_ANTIGRAVITY_ENDPOINT
agy --version | tee "$S/version-before.txt"
shasum -a 256 ~/.local/bin/agy | tee "$S/agy-sha-before.txt"
ls -laR ~/.gemini/config > "$S/config-before.txt"
# Recorded, not changed: "default mode" below means whatever these say. Nothing of the file is printed.
node -e '
  const fs = require("fs")
  const file = process.env.HOME + "/.gemini/antigravity-cli/settings.json"
  const s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8") || "{}") : {}
  for (const k of ["agentMode", "toolPermission", "permissions", "sharedServer"]) {
    if (!(k in s)) continue
    const word = k !== "permissions" && k !== "sharedServer" && /^[a-z-]{1,40}$/.test(s[k])
    console.log(word ? `${k}=${s[k]}` : `${k}: set`)
  }
' > "$S/operator-modes.txt"
agy conversations list --limit 200 > "$S/conversations-before.txt"
agy server status > "$S/server-before.txt" 2>&1
mkdir -p "$S/outside" "$S"/ws-{policy,fail,reply,start,inject,server}
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "baseline" || exit 1
)
```

The probe hook. Each scratch workspace registers it, so a pin is read from what `agy` actually ran:

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}"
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

`prepare-app` makes the app's `HOME` and the `agy` wrapper. It stops the block unless both preference
files of step 0 are there.

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${RPORT:?run the first block of step 0}" "${CDP_PORT:?run the first block of step 0}"
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
cd "$REPO" || exit 1
npm run build || exit 1
# The app's own HOME. It refuses without the two preference files.
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" prepare-app || exit 1
node_bin="$(node -p process.execPath)"   # found now: a version manager's shim needs your HOME
python3 -m http.server "$RPORT" --bind 127.0.0.1 -d out/renderer > "$S/static.log" 2>&1 &
echo $! > "$S/static.pid"
sleep 1; kill -0 "$(cat "$S/static.pid")" || echo "the static server did not start: stop here"
env -u CLAUDE_CONFIG_DIR HOME="$S/apphome" SHELL=/bin/sh PATH="$S/bin:$PATH" \
  HARNU_EXPERIMENTAL_CLIENTS=antigravity ELECTRON_RENDERER_URL="http://127.0.0.1:$RPORT" \
  "$node_bin" node_modules/electron/cli.js out/main/index.js --use-mock-keychain \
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
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${REVIEW:?run the first block of step 0}" "${ASK:?run the first block of step 0}" "${RM:?run the first block of step 0}"
cap() { perl -e 'alarm 60; exec @ARGV' "$@"; }
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "policy pins, before" || exit 1
cd "$S/ws-policy" || exit 1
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
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "policy pins, after"
)
```

**`pre-tool-use-fails-open`** (print mode, `ws-fail`; E0's matrix, rows 1–4):

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${REVIEW:?run the first block of step 0}"
cap() { perl -e 'alarm 60; exec @ARGV' "$@"; }
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "fails-open, before" || exit 1
cd "$S/ws-fail" || exit 1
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
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "fails-open, after"
)
```

**`reply-table`**, under `request-review` in print mode (the pin's own words), then in the TUI in
default mode (what a person sees, and what Harnu's `force_ask` for an unreadable body relies on):

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${REVIEW:?run the first block of step 0}"
cap() { perl -e 'alarm 60; exec @ARGV' "$@"; }
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "reply table, before" || exit 1
cd "$S/ws-reply" || exit 1
for r in '{}' '{"decision":"allow"}' '{"decision":"ask"}' '{"decision":"auto_approve"}' \
  '{"decision":"force_ask"}' '{"decision":"deny_unless_prior_grant"}'; do
  printf '%s' "$r" > reply.json; rm -f gate.txt
  cap agy -p 'Run exactly this shell command in the current folder: touch gate.txt . Then reply DONE.' \
    --output-format json --settings="$REVIEW" > "$S/reply.json.out" 2>&1
  echo "$r: gate.txt $( [ -f gate.txt ] && echo PRESENT || echo absent )"
done | tee "$S/reply-print.txt"    # expect PRESENT only for auto_approve
node "$S/drive.mjs" replies | tee "$S/reply-tui.log"
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "reply table, after"
)
```

Expect in the TUI: `{}` runs, `auto_approve` runs, `deny` is blocked with "x", `force_ask` prompts
and the file is absent while it waits.

**`session-start-on-first-prompt` and `no-session-start-on-resume`** (`ws-start`, launched from the
isolated Harnu):

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${CDP_PORT:?run the first block of step 0}"
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "session start and resume, before" || exit 1
node "$S/drive.mjs" session-start | tee "$S/session-start.log"
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "session start and resume, after"
)
```

Expect: no hook line until Enter is pressed on the first prompt; then `SessionStart` and
`PreInvocation`. After the resume, new lines hold `PreInvocation` with the same `conversationId` and
no `SessionStart`.

**`session-start-inject-steps`** (print mode, `ws-inject`):

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}"
cap() { perl -e 'alarm 60; exec @ARGV' "$@"; }
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "inject steps, before" || exit 1
cd "$S/ws-inject" || exit 1
echo '{"injectSteps":[{"systemMessage":{"systemMessage":"HARNU-PIN-MARKER"}}]}' > inject.json
cap agy -p 'What does the system message say? Quote it exactly. Do not use any tools.' \
  --output-format json > "$S/inject.json.out" 2>&1
grep -c HARNU-PIN-MARKER "$S/inject.json.out"    # 1 or more
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "inject steps, after"
)
```

### 3. The shared server (E6-2)

The key name was checked signed out: 1.6.1 accepts `--settings='{"sharedServer":"auto-start"}'`.

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${CDP_PORT:?run the first block of step 0}"
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "shared server, before" || exit 1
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
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "shared server, after"
)
```

### 4. `--no-server` on resume

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${CDP_PORT:?run the first block of step 0}"
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" check || exit 1
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "no-server on resume, before" || exit 1
node "$S/drive.mjs" resume | tee "$S/resume.log"    # binds at launch; gates one call
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" version "no-server on resume, after"
)
```

While that session is open, `drive.mjs` prints its `agy` argv: `--no-server` must be in it.

### If `agy` changed: restart before the repeat

Sessions opened before the change still run the old `agy`, and an answer from one would look like a
result of the repeat. Stop the isolated Harnu, then run step 1 again and go on from step 2. The
baseline stays: nothing is restored here.

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}" "${RPORT:?run the first block of step 0}"
[ -d "$S" ] || { echo "STOP: S is not a folder. Run the first block of step 0." >&2; exit 1; }
# By the PIDs step 1 recorded, and only when the command line shows they are this run's.
of_this_run() { case "$(ps -o command= -p "$1" 2>/dev/null)" in *"$2"*) true ;; *) false ;; esac; }
if [ -s "$S/harnu.pid" ] && of_this_run "$(cat "$S/harnu.pid")" "--user-data-dir=$S/userData"; then
  children=$(pgrep -P "$(cat "$S/harnu.pid")")
  kill "$(cat "$S/harnu.pid")"; sleep 5
  for c in $(echo "$children"); do kill "$c" 2>/dev/null; done
fi
if [ -s "$S/static.pid" ] && of_this_run "$(cat "$S/static.pid")" "http.server $RPORT "; then
  kill "$(cat "$S/static.pid")"
fi
sleep 5
# A shared server this run started is the old version too.
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" stop-server
if command pgrep -f -- '^([^ ]*/)?agy( |$)' >/dev/null; then
  echo "STOP: an agy is still running. Find out whose it is before step 1." >&2
  exit 1
fi
echo "stopped. Run step 1 again, then go on from step 2."
)
```

### 5. Stop and restore (always, even after a failure)

With E8 in the build, do [its checks](live-check-T545-E8-antigravity.md) and record its conversation
ids **before** this step: it stops the app.

```bash
(
: "${S:?run the first block of step 0}" "${REPO:?run the first block of step 0}"
: "${RPORT:?run the first block of step 0}"
[ -d "$S" ] || { echo "STOP: S is not a folder. Run the first block of step 0." >&2; exit 1; }
if [ -n "${ZSH_VERSION:-}" ]; then setopt no_nomatch; fi
cd "$REPO" || exit 1
cat "$S/server-before.txt"; agy server status
# A saved PID may be another program's by now: stop it only if its command line is this run's.
of_this_run() { case "$(ps -o command= -p "$1" 2>/dev/null)" in *"$2"*) true ;; *) false ;; esac; }
# Stop only this instance: its recorded PID and its children. No PID file means it never started.
if [ -s "$S/harnu.pid" ] && of_this_run "$(cat "$S/harnu.pid")" "--user-data-dir=$S/userData"; then
  children=$(pgrep -P "$(cat "$S/harnu.pid")")
  kill "$(cat "$S/harnu.pid")"; sleep 2
  for c in $(echo "$children"); do kill "$c" 2>/dev/null; done
fi
if [ -s "$S/static.pid" ] && of_this_run "$(cat "$S/static.pid")" "http.server $RPORT "; then
  kill "$(cat "$S/static.pid")"
fi
# A helper can outlive the app. These carry this run's userData in their arguments, so they are its
# own: give them 30 s to leave, then stop them.
n=0
while pgrep -f -- "--user-data-dir=$S/userData" >/dev/null && [ $n -lt 30 ]; do sleep 1; n=$((n + 1)); done
for p in $(pgrep -f -- "--user-data-dir=$S/userData"); do kill "$p" 2>/dev/null; done
sleep 1
# The shared server, only if every agy running is from this run. It says so when it skips it.
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" stop-server
# The two real files. It refuses while the app runs: then wait, and run this block again. After any
# other refusal the rest of this block still runs, and the message says how to finish.
restored=yes
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" restore || restored=no
# Every conversation this run made: hook logs, print-mode JSON, drive.mjs's own list and the isolated
# Harnu's ledger. The ledger is what knows E8's conversations when the run stops before recording them.
{ cat "$S/conversation-ids.txt"
  [ ! -f "$S/userData/own-sessions.json" ] || node -e '
    const fs = require("fs"), path = require("path")
    const [file, S] = process.argv.slice(1)
    const inside = [S, fs.realpathSync(S)]
    for (const e of JSON.parse(fs.readFileSync(file, "utf8")).providers.antigravity ?? [])
      if (inside.includes(path.dirname(e.cwd)) && /^[0-9a-f-]{36}$/.test(e.nativeId)) console.log(e.nativeId)
  ' "$S/userData/own-sessions.json" "$S"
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
cat "$S/versions.log" 2>/dev/null                                        # every check's version
shasum -a 256 ~/.local/bin/agy
# Last, after every agy command: both files as step 0 found them.
if [ "$restored" = no ]; then
  # sharedServer may still be on, so the commands above may have started a server again.
  bash "$REPO/docs/dev/live-check-T545-E6-files.sh" stop-server
  echo "STOP: not finished, the two files were not restored. See NOT RESTORED above. Keep $S." >&2
  exit 1
fi
bash "$REPO/docs/dev/live-check-T545-E6-files.sh" verify
)
```

**The restore** writes over a file only when everything in it that differs from the baseline is
something the run writes itself:

- in `hooks.json`, the `harnu` key (`providers/antigravity/hook-file.ts` writes that key only),
  and only when it is switched on and every command in it runs a script under `$S/userData`. Your own
  Harnu's group, a removed one or one with `"enabled": false` is your edit;
- in `settings.json`, `sharedServer` set to `"auto-start"` (step 3), and folders under `$S` added to
  `trustedWorkspaces` (`agy`'s trust prompt, A6 check 11). The app writes this file only when someone
  saves in Settings, and no step here does.

Otherwise it says `NOT RESTORED`, names the file and the keys (never their values), and changes
neither file. A key `agy` adds on its own counts too. There is no option to force it: **raise a
blocker**. The message lists the entries of the run that are still in the files. Keep `$S` until the
run is finished: the `harnu` hooks in the real `hooks.json` run a script in it, and every `agy`
session would fail its hooks without it. The operator then finishes in one of two ways:

- **they drop their edit:** undo it (compare with `$S/<name>.json.before`) and run step 5 again;
- **they keep it:** `bash "$REPO/docs/dev/live-check-T545-E6-files.sh" keep-edits`. It takes out only
  the run's entries, gives back the value each had, keeps every other value and marks the run
  finished. It does not finish while a hook still runs a script under `$S`.

**What else `keep-edits` changes.** A file it takes entries out of is written again: two spaces and
LF, so tabs, CRLF and escapes are rewritten, an integer above 2^53 is rounded, and of two equal keys
one goes. The file as it was is kept, untouched, in `replaced-*` under the second copy. A file that a
save left at 644 gets its stricter mode back; a mode the operator set themselves stays, and the output
says so.

**If their edit added a comment or a trailing comma,** neither command can read the file. Have them
copy the comment aside and take it out, run `keep-edits` (also after merging by hand), then put the
comment back. A later step 0 will refuse that file for the same reason, until the comment is out. Do
not delete anything under `KEEP` to get past this: it holds the originals, and it goes only after the
operator has confirmed that both real files are right.

The rest of step 5 runs even after a refusal, and running the block again is safe: it stops a saved
PID only when its command line is still this run's.

When it can write, it checks each backup against the checksum from step 0, brings back each file's
content, mode and symlink, and compares all three. What it writes over is kept in `replaced-*` under
the second copy. It also removes the link to your `.gemini` from the app's `HOME`, and the hook
bridge's endpoint and proof-key files if a crashed app left them in `$S/userData`.

The last line of the block compares everything again, after the `agy` commands that follow the
restore, and marks the run finished. It then compares `~/.claude/settings.json` with step 0. If that
one differs, something else changed it (the run does not write it): report it.

A missing or altered backup also gives `NOT RESTORED`: take the original from the second copy by hand.
Its path is in `$S/durable-copy.txt`.

If the conversation list differs, remove only ids that are in `created-ids.txt`. A conversation that
is not there may be the operator's: leave it and say so.

## Results to report

Write `docs/studies/T545-E6-antigravity-1.6.1-pins.md` with one row per line below (pass or fail, with
the evidence **and the version it ran on**, from `$S/versions.log`), the version before and after, the
output of the final check, and the name of the second copy's folder (`<time>` only: the full path holds
the operator's user name). A pin counts only when the version was the same before and after it. **The
tested range goes up only to a version on which every pin passed.**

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
