# Live stall-monitor run on the reference fleet (T545 D8)

The perf suite (`npm run test:perf`) measures each job alone. This procedure measures the whole app: an
isolated Harnu instance runs on the reference fleet for 15 minutes with the Copilot client off, then on, and
the stall monitor says what blocked a thread and for how long. It is the evidence for D-5 of
`docs/plans/2026-12-11-T545-D8-measure-windows-flag.md`.

**Pass (D-5):** with Copilot on, no stall of 50 ms or more is owned by `adapter:copilot.*`, and the mean
main-thread busy share is at most 1 percentage point above the flag-off runs.

## Rules

- Never point `HOME`, `COPILOT_HOME` or `--out` at your real `~/.claude` or `~/.copilot`.
  `materialize-fleet.mjs` refuses those paths, and the instance below reads only the fleet's.
- Use your own `--user-data-dir` and a CDP port nobody else holds (not `9222`). The second-instance recipe
  and its gotchas are in `docs/dev/live-verify-second-instance.md`.
- Stop only the processes you started, by PID.
- Record the load average and anything else running. A busy machine stalls everything; the comparison is
  between configurations measured on the same machine in the same hour.

## 1. Put the fleet on disk

```bash
FLEET=/tmp/harnu-d8-fleet          # any new, empty directory outside your real home folders
npx vite-node scripts/perf/materialize-fleet.mjs -- --out "$FLEET" [--scale 0.25]
cat "$FLEET/fleet.env"             # HOME, COPILOT_HOME, MAIN_CHECKOUT, WORKTREE, SPEC
```

At full scale the fleet is 10,000 Claude transcripts and 10,000 Copilot sessions; at 0.25 it is about
28 MB.

## 2. Build and serve the renderer

`--remote-debugging-port` puts the main process in dev mode, so it loads the renderer from
`http://localhost:5174`. Serve the built one there (dual-stack, so `::1` reaches it too):

```bash
npx electron-vite build
python3 -m http.server 5174 --bind :: -d out/renderer > /tmp/harnu-d8-static.log 2>&1 &
echo $! > /tmp/harnu-d8-static.pid
```

## 3. Launch one configuration

Flag off:

```bash
UD=/tmp/harnu-d8-ud-off; rm -rf "$UD"
env -u HARNU_EXPERIMENTAL_CLIENTS HOME="$FLEET/home" COPILOT_HOME="$FLEET/copilot" \
  node_modules/.bin/electron out/main/index.js --user-data-dir="$UD" --remote-debugging-port=9333 \
  > /tmp/harnu-d8-off.log 2>&1 &
echo $! > /tmp/harnu-d8-electron.pid
```

Flag on: the same with `HARNU_EXPERIMENTAL_CLIENTS=copilot` in place of `env -u …`, and a fresh
`--user-data-dir`. Copilot needs to be signed in under the scratch `COPILOT_HOME`: run
`COPILOT_HOME="$FLEET/copilot" copilot` once and sign in before the run. Then open 5 Copilot sessions in
the fleet's `WORKTREE` with `create_session` (provider `copilot`), each with a prompt that makes about 20
tool calls (for example "List every file under src, then read the first 20 one by one"). Allow their calls
in the Approval Inbox as they come.

Wait until `curl -s http://127.0.0.1:9333/json` lists a page titled `Harnu`. Any other title means
something else holds port 5174: stop and free it.

## 4. Collect 15 minutes

```bash
node scripts/perf/live-run-collect.mjs --port 9333 --minutes 15 --out docs/studies/T545-D8/live --label off-1
cp "$UD/stalls.jsonl" docs/studies/T545-D8/live/off-1.stalls.jsonl
uptime >> docs/studies/T545-D8/live/off-1.load.txt
```

The collector starts the System Monitor sampler, keeps every sample, and writes `<label>.samples.json` and
`<label>.summary.json` (mean busy share per thread, and the stall offenders by owner). Check that neither
file holds a local path or a user name before committing it.

## 5. Stop what you started

`node_modules/.bin/electron` is a Node wrapper. The app is its child, so stop the child first:

```bash
P=$(cat /tmp/harnu-d8-electron.pid)
kill $(pgrep -P "$P"); sleep 3; kill "$P" 2>/dev/null
kill "$(cat /tmp/harnu-d8-static.pid)"
```

Run 3 to 5 three times per configuration (`off-1..3`, `on-1..3`), alternating, in the same hour.

## Codex (T545 F11)

Steps 1, 2, 4 and 5 are the same. Codex runs for real with the fake model of `evals/t545-codex`, so nobody signs in
and nothing of `~/.codex` is read. `SPIKE_DIR` is a new scratch folder with a short path, `MOCK_PORT` a free port:

```bash
export SPIKE_DIR=/tmp/f11 MOCK_PORT=48611
FOLDER=/tmp/f11-project && git init -q "$FOLDER" && mkdir -p "$SPIKE_DIR"
MOCK_LOG=/dev/null node evals/t545-codex/mock-llm.mjs > "$SPIKE_DIR/mock.out" 2>&1 & echo $! > "$SPIKE_DIR/mock.pid"
node scripts/perf/live-run-codex.mjs seed --folder "$FOLDER" --threads 1000   # prints CODEX_HOME
```

The folder is a real repository of its own, as the fleet's worktrees are not ones that git reads. `seed` fills the store with 1,000 threads that real Codex wrote, as many as Harnu lists. Launch with that
`CODEX_HOME` in both configurations, and `HARNU_EXPERIMENTAL_CLIENTS=codex` for "on". The user data folder needs a
short path too: a session's socket lives in it, and a socket path holds about 100 bytes. With the window up, run
the collector of step 4 and, for "on", the sessions beside it:

```bash
node scripts/perf/live-run-codex.mjs work --folder "$FOLDER" --user-data "$UD" --sessions 5 --minutes 5 \
  --out <run folder> --label on-1
```

It opens the sessions with Harnu's `create_session` and keeps each in a turn: 20 tool calls, a 400-delta answer, a
patch and a command that prints 400 KB, in a circle. A stall no owner claims is named by its stack, so read those
lines too: a frame that leads to `src/main/providers/codex` or `ws` is Codex's. What goes on after an awaited answer is
not under Codex's owner, and some of those stalls have no stack either: count the ones with no name as open, not as
someone else's. Stop the fake model by its pid.

## Dry run, 2026-12-11

At 0.25 scale with the flag off, 3 minutes (the procedure, not a measurement). Machine: Apple M5 Pro,
macOS 26.7.3, load average 10 to 30 from other sessions. 120 samples; mean busy share 0.75 % on the main
thread and 1.2 % on the renderer; 24 stall lines. The files are in `docs/studies/T545-D8/live-dry/`.
