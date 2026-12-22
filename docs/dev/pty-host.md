# The PTY host process

Every terminal's `node-pty` runs in one place, the **host core** (`src/main/pty-host/core.ts`). Where
that core runs depends on one environment variable, read once when main starts:

| `HARNU_PTY_HOST` | The core runs in                          |
| ---------------- | ----------------------------------------- |
| unset or `1`     | an Electron utility process (the default) |
| `0`              | main, over a synchronous in-memory port   |

Under vitest (`VITEST` set) an unset switch keeps the core in main, so a test never forks a process;
`HARNU_PTY_HOST=1` still starts one there.

Spec: `docs/specs/2026-12-09-typing-path/spec.md` (S-3b-1 built the process, S-3b-2 made it the default
and made quit leave nothing behind). ADR: `docs/adr/0029-pty-host-process.md`.

## Who does what

- `client.ts` is main's side: the only thing `pty.ts` talks to. It holds a new process's events until
  `pty.start()`, acknowledges the output copy and rejects what a lost host never answered.
- `supervisor.ts` forks the host, restarts it and decides when it is down or silent.
- `entry.ts` is the process itself: the core, `ready`, a heartbeat a second and a parent check every
  500 ms (`watchMain`) that hangs up its PTYs and exits when main is gone.
- `quit.ts` is the quit transaction, with no Electron in it: `createHostCleanup`, `createShutdown` and
  `createQuitFlow`. `core.ts` holds the session sweep (`createSessionSweeper`) that does the killing.
- `screen-host.ts` is the host thread's side of the screen models: a journal per PTY, the reveal offsets,
  the replies it writes and the supervision of the model worker. `screen-model.ts` is one model and the
  server of many; `screen-worker.ts` is the thread they run in (see "Screen models worker").
- `protocol.ts` is the messages, version 6. Main calls the utility process's own `postMessage` once, to
  hand over a `MessagePort`; everything else goes over that port.

## The data port (on by default, `HARNU_PTY_PORT=0` turns it off)

Spec rows S-4a and S-4b. With the utility host, the window's document gets a direct `MessageChannel` to the
host, so keystrokes and output skip main's event loop. The link is made unless `HARNU_PTY_PORT=0`; with that
value, with `HARNU_PTY_HOST=0`, or in inline mode (tests), no port is made and everything is the IPC route of
S-3b-2. The variable is read once, when main starts. `window.api` does not change.

- **Who.** `src/main/pty-link.ts` (main: when a link is made, when it carries traffic, when it ends),
  `src/preload/pty-link.ts` (the page: holds input during the switch, orders exits after output) and the
  host core's link state (`core.ts`). Protocol version 3 adds `connectWindow`, `cutover`,
  `disconnectWindow`, `linkActive`, `wrote` and `resizeRequested`; `killAll.entries` and `killedAll` are as
  in version 2. Each side checks the other's `v` on the port: a mismatch logs both versions and closes
  that port only, never the host.
- **Making a link.** Main makes one when the document has loaded and a host is ready (and again after a
  reload or a host restart): one end goes to the host (`connectWindow`, in a transfer list), the other to
  the page (`pty:port`). The preload says `hello`, the host answers `welcome`; with no `welcome` in 10 s
  the preload closes the port and main disconnects the link.
- **The cutover.** After `welcome` the preload holds its input and sends `pty:cutover` (with the ids the
  renderer holds paused) as the last thing on IPC. Main forwards it; the host installs a link hold for each
  paused id, starts sending each chunk to the port as well as to main's copy, and answers `linkActive`
  ordered with the copy. Main relays `pty:data` over IPC for every chunk before `linkActive` and none
  after; the preload delivers the port output it buffered (by offset, so nothing is shown twice) and
  sends the held input on the port. Input for a PTY waits until `linkActive` names it or the host says
  `open` for it (a PTY spawned after the switch).
- **The deadline.** 10 s after `cutover` with no `linkActive`, main drops the link (it reads once more
  what is queued first). It sends `disconnectWindow` and `pty:linkDown`, ignores later messages of that
  link and keeps relaying over IPC. It never kills or restarts the host. The preload shows the port output it
  buffered only where that output continues what the page already has (main's copy, relayed over IPC,
  carries every byte in order and fills any gap, unless `HARNU_PTY_HIDE=1` is on: then a hidden PTY's chunks are skipped there too and its gap is made good only by a reveal (suffix or snapshot), and a chunk at or below the last offset shown is dropped),
  repeats its pauses on IPC (and a resume the page asked for while the link was cutting over, so main's own
  pause flag matches what the page wants), sends held input on IPC in order and stays on IPC until the next
  reload or host restart. A new link closing an old port shows what that port buffered the same way. Input it still held goes on IPC in order, since neither port can take it. A
  version mismatch after the handshake ends only that port: held input goes on IPC in order and the preload
  tells main (`pty:linkAbort`), so main relays output again. A lost host sends `pty:linkDown` first, and the preload delivers everything it buffered before
  the exits, since a lost host relays nothing more.
- **How long a link lives.** With its document: a main-frame, not same-document navigation to the
  renderer, a gone render process, a closed or destroyed window. A cancelled close, a blocked navigation or
  a same-document one keeps it. Its end clears the renderer's pauses in main and releases the host's holds.
- **What main still hears.** The host posts `wrote` (with the host's own clock) before it hands a port
  write to the PTY and `resizeRequested` before a port resize. Main runs the same bookkeeping the IPC
  handlers run (registry stamp, typing signal, Ctrl+C time, requested size). The applied size still comes
  only from the `resized` mark.
- **Flow control.** A PTY runs only when main's flag, the output copy's hold and the link's renderer pause
  are all off. The renderer's pause goes on the port and dies with the link.
- **Exits.** Every IPC `pty:exit` carries the last offset the window was sent (`seq`). Behind an active
  link the page shows an exit after the output through that offset (never waiting more than 1 s); a park is
  shown at once. Exits are kept until `ptyDestroy`, so a pane that mounts late still hears one.
  `pty:hibernated` names the `ptyId`, so a late park does not dispose a terminal woken since.
- **The replay floor.** The offset of a replay is a floor for the live stream: a chunk at or below it is
  dropped, queued or late, so a query in the replay gets one answer.

## Hidden terminals (on by default, `HARNU_PTY_HIDE=0` turns it off)

Spec S-5b, on by default since S-5c. The host stops sending a hidden terminal's output to the window, on
both routes. Main's copy, the pulse and the screen model still get every byte, and the model still answers
every query. With `HARNU_PTY_HIDE=0` the page sends no set and no reveal, and adoption is the S-4 replay.

- **Who is delivered.** A PTY whose terminal is attached, shown and not covered; one in screen mode; one
  whose prompt is being injected or submitted; one a pane is adopting. Everything else is hidden, a live PTY
  nothing shows after a reload included (the page lists them with `pty:ids`). A terminal Harnu starts for an
  agent is born hidden once the window has sent its first set (until then it is delivered). `src/renderer/src/lib/pty-delivery.ts` keeps this.
- **The set.** `pty:setDelivery` carries the document's whole hidden list with a revision, on the route in
  use. Only a reveal turns a PTY on again. A new document is sent everything until its first set.
- **A reveal.** The pane fits first, then asks for what came after the offset it has. The answer is a
  `suffix` of the journal, or a `snapshot` when the journal no longer reaches back that far or the grid
  changed. Live output waits for the answer, so nothing is written over a gap; an unanswered request is asked
  again every 2 s. The answer is written in pieces of at most 64 KiB, one per task, and no fit runs while it
  is written.
- **A PTY that ends hidden.** On `release` the host sends the whole screen unasked (`request: 0`) for a PTY
  some of whose output the document was not sent, and `pty:exit` says `catchUp`. The preload holds that exit
  until the screen has passed, 1 s at most. A lost host cannot answer, so main sends what its 256 KiB ring
  holds.
- **Limits.** A resize while hidden costs a snapshot, and an inline image's effect on the screen is lost. A
  pane first mounted after the exit shows the plain-text last lines of `terminal:status`. A crashed model
  worker is rebuilt from the journal only (see "Screen models worker").

## Restart, down, silent

- A host that exits, sends no `ready` within 10 s, or is replaced as silent is restarted at most 3
  times in 60 s. After a fourth failure it stays down: an open fails at once with `pty.hostDown`. Once
  60 s have passed since the first of those failures, or since a failed recovery, the next open tries
  one restart.
- When the host is lost, every PTY it held ends through the normal exit path with `hostRestart: true`.
- A host that says nothing for 10 s is **not** killed while it owns a PTY, running or still being
  spawned: main records a stall owned by the PTY host and tells the operator once. A host that owns
  none is replaced.
- A heartbeat that reports an event-loop delay of 50 ms or more is recorded in the stall log as the
  `pty-host` thread (`stalls.pty-host.jsonl`).

## Screen models worker

One `node:worker_threads` worker inside the host process holds every PTY's screen model: the headless
terminal, its serializer, the colours and the query replies (`screen-worker.js`, its own entry of the main
build). The host thread keeps node-pty, the flusher and every write to a process; it builds no terminal and
parses nothing while a worker runs. They talk only over the worker's port (`screen-protocol.ts`), in order.

**The journal.** For each model the host keeps, in the order it saw them, the chunks sent (with their
offsets), the resizes and theme changes between them and the snapshots asked and not yet answered. It is both
the reveal buffer and what a new worker is rebuilt from. A chunk leaves it once parsed and more than 1 MiB
behind the oldest owed snapshot, or the last offset, and only where no sequence is open (a sequence that
would keep more than another 1 MiB is cut anyway).

**Backlog.** Past 4 MiB sent and not parsed, the PTY is paused; below 1 MiB it resumes. A keystroke window
lifts that pause, up to 16 MiB unparsed.

**A lost worker.** The host listens for `error` and `exit`, and gives up a worker that says no `ready`
within 10 s, or owes work and says nothing for 10 s.

- One death after `ready`: a new worker replays every journal. A query already answered is not answered again.
- A second death within 60 s: the models start empty; queries not yet answered are not answered and owed
  snapshots are answered `gone`.
- After three restarts in 60 s, no worker until the window passes. Output flows, no PTY is held.
- Two deaths in a row before `ready`: the models run in the host thread for the rest of its life.

Main's log says what happened: `[pty-host] screen models up {"path":…}`, `restarted`, `stopped`, `inThread`
(with the PTYs and the chunks given up), and `answered` once per PTY and worker.

**Limits.** With `HARNU_PTY_HOST=0` the core, and so the models, run in main's thread. A rebuilt model knows
only what is in its journal: a mode, colour or screen set before that is gone until the program sets it
again. The open-sequence tracker ends a malformed CSI at a non-ASCII byte.

### Packaged build

`scripts/dev/pty-host-smoke.mjs` has the shell ask for the cursor position and reads main's log: the `up`
line must name a path inside the packaged app, `answered` must appear, and no `restarted`, `stopped` or
`inThread` line may. Linux, 2026-12-15, 20 cores, unpacked build, virtual display, both runs:

```
✓ the shell was told its cursor is at 30;1; main's log: up {"path":"<repo>/dist/linux-unpacked/resources/app.asar/out/main/screen-worker.js"} | answered {"id":"070af2ac-aaec-4ef0-8da7-c33ea4eaa47b"}
```

The worker starts from inside `app.asar`, so no `asarUnpack` entry is needed. With the real CLI in an
isolated `HOME` on the same build, the session started at its first screen with no stray reply text, and a
colour query typed in a shell (`printf '\e]11;?\a'`) got exactly one reply. macOS and Windows are by hand.

### Thirty runs of each perf case (AC-45)

**AC-45 is met.** On 2026-12-16, at `ff82e9793`, a blind verifier ran case 1 and case 2 30 of 30 each: no
key waited, load at start 5.3 to 10.0. The builder's batch below passed 29 of 30 on case 1 and 30 of 30 on
case 2.

Linux 7.0.0-48-generic, 20 cores, 2026-12-16, at `176880b9f`. One run at a time:

```
nice -n 19 npx vitest run --config vitest.perf.config.mts tests/perf/pty-host-load.perf.ts -t "<case>" --maxWorkers=5
```

Case 1 is `a loaded host keeps its heartbeat and its echo`, case 2 is
`thirty models keep the heartbeat and the echo`. The machine was not idle: other sessions ran tests, hence
the load column (one minute load average at the start of each run).

| Run | Case 1 keys | waited | over 3 ms |  load | Case 2 keys | waited | over 3 ms |  load |
| --: | ----------: | -----: | --------: | ----: | ----------: | -----: | --------: | ----: |
|   1 |          68 |      0 |         0 | 11.32 |          86 |      0 |         2 | 12.73 |
|   2 |          68 |      0 |         0 | 11.41 |          85 |      0 |         1 | 11.93 |
|   3 |          68 |      0 |         0 | 11.86 |          84 |      0 |         0 | 11.59 |
|   4 |          68 |      0 |         0 | 11.64 |          82 |      0 |         1 | 11.32 |
|   5 |          68 |      0 |         0 | 11.27 |          84 |      0 |         1 | 11.47 |
|   6 |          68 |      0 |         0 | 10.68 |          84 |      0 |         0 | 10.90 |
|   7 |          68 |      0 |         0 | 10.04 |          86 |      0 |         1 | 11.90 |
|   8 |          68 |      0 |         0 |  9.79 |          86 |      0 |         0 | 11.08 |
|   9 |          68 |      0 |         1 |  9.87 |          84 |      0 |         0 | 12.59 |
|  10 |          68 |      0 |         0 |  9.34 |          80 |      0 |         1 | 10.88 |
|  11 |          68 |      1 |         1 |  9.55 |          82 |      0 |         6 | 10.17 |
|  12 |          68 |      0 |         1 |  9.48 |          83 |      0 |         1 | 10.32 |
|  13 |          68 |      0 |         0 |  9.10 |          81 |      0 |         0 | 10.09 |
|  14 |          68 |      0 |         3 |  9.25 |          80 |      0 |         0 | 10.46 |
|  15 |          68 |      0 |         1 |  8.58 |          84 |      0 |         2 | 10.11 |
|  16 |          68 |      0 |         0 |  8.72 |          87 |      0 |         0 |  9.96 |
|  17 |          68 |      0 |         3 |  8.83 |          86 |      0 |         0 | 10.45 |
|  18 |          68 |      0 |         0 |  9.02 |          84 |      0 |         0 |  9.82 |
|  19 |          68 |      0 |         0 | 10.31 |          83 |      0 |         2 | 10.38 |
|  20 |          68 |      0 |         0 | 10.36 |          80 |      0 |         1 | 11.42 |
|  21 |          68 |      0 |         0 | 12.83 |          87 |      0 |         0 | 10.11 |
|  22 |          68 |      0 |         0 | 12.62 |          87 |      0 |         0 | 10.91 |
|  23 |          68 |      0 |         0 | 13.36 |          86 |      0 |         0 | 10.41 |
|  24 |          68 |      0 |         1 | 12.85 |          86 |      0 |         0 | 10.41 |
|  25 |          68 |      0 |         1 | 13.55 |          86 |      0 |         0 |  9.70 |
|  26 |          68 |      0 |         0 | 14.15 |          87 |      0 |         1 |  9.24 |
|  27 |          68 |      0 |         1 | 13.34 |          86 |      0 |         0 | 11.41 |
|  28 |          68 |      0 |         4 | 12.77 |          87 |      0 |         0 | 10.14 |
|  29 |          68 |      0 |         0 | 12.90 |          84 |      0 |         0 | 10.16 |
|  30 |          68 |      0 |         0 | 13.31 |          86 |      0 |         2 | 13.56 |

Case 1: 2040 keys, 1 waited, 17 echoes over 3 ms. Case 2: 2533 keys, 0 waited,
22 echoes over 3 ms. S-5a's figures for case 1, reported and not asserted: at most 4 of 816 echoes over 3 ms
before it, about 25 of 816 with it.

**The case 1 failure (run 11, load 9.55) is key `<44>`.** It normally arrives 10 to 11 ms before its
extended echo window closes, so it needed about that much delay to wait. The failing run's timings were not
recorded, and 52 timed runs right after it had no waiting key, so its cause is not proven. Case 1 is
unchanged.

**Case 2's `<5>` was moved.** The echo window extends only once (`src/main/pty-flush.ts`, unchanged by this
slice). At the cadence's 95 ms, `<5>` reached the host in the last 2 ms of the window `<4>` had extended, and
3 of 60 runs failed on it. The spec's amendment row of 2026-12-16 excludes that edge and the case now sends
`<5>` after 70 ms. With the old timing put back, the failure returned in the second run and was the only one:
`<5>` arrived 98.9 ms after `<4>` and its echo came 0.15 ms after the window closed.

Case 2: 19.3 to 19.4 MB a PTY, 1258 to 1491 MB process RSS, worst event-loop delay 7 to 45 ms in the host and
131 to 378 ms in the model worker, slowest serialize 89 to 289 ms, echo behind a serialization 1.2 to 1.7 ms at the
median and 1.4 to 4.4 ms at worst.

With the models in the host thread (`HARNU_PERF_MODELS_IN_HOST=1`), case 2 fails on the keys behind a
serialization: 182.7 ms at the median and 191.5 ms at worst.

## Quit

Once the quit guard lets a quit through, `before-quit` is cancelled on the spot and one transaction runs
(`shutdownTransaction` in `src/main/index.ts`, built from `createShutdown`):

1. Spawn admission closes: a terminal or session opened from here on is refused as if the host were down.
2. The sessions still `working` are read from memory (the cleanup prunes task state, so this comes first).
3. A 3 s deadline starts, and main posts the host's cleanup (`killAll`) before any other step.
4. Every other step then starts together and none waits for another: the shutdown-snapshot write (atomic),
   the tab-layout write (asynchronous, after each window drains the changes it had already sent, 300 ms at
   most), the synchronous service teardowns, the watcher and MCP closes.
5. When all have ended, main quits. At 3 s main exits with whatever asynchronous work is still pending
   (`app.exit(0)`); no timer can interrupt synchronous work.

On Linux and Windows the window's `close` becomes a quit first (`windowClose`), so the transaction runs with
every PTY live. macOS closing a window is not a quit. `updater:install` waits for the same transaction, calls
`quitAndInstall()` and then `app.quit()` whether or not it started a quit.

**The cleanup.** The host hangs up (SIGHUP) every process of each PTY's terminal session, job-controlled
children included, and 500 ms later kills (SIGKILL) those still alive, then answers `killedAll`. It sweeps
the PTYs it holds plus the list main froze at the quit: the pid and start time of every live PTY and of every
spawn not yet confirmed, timed-out ones included. A shell that has already exited is not in the list. The
sweep touches only processes whose session id is the shell's own pid; a shell that is not a session leader yet
is signalled by its pid alone and looked for again at the kill pass. A pid whose start time changed is skipped.

**When the host does not answer.** After 2 s main kills the host, reads what the port still held (100 ms at
most) and runs the same sweep itself from its frozen list.

**When main disappears without quitting** (SIGKILL, a crash): the host dies with it, and the kernel hangs up
every shell as its PTY closes. A host that outlives main exits within 2 s through the parent check, and
owes no session cleanup then.

## Known limits

- **The last output can be lost on a host crash or a link switch (F-349, accepted).** A chunk the host sent
  on the data port is in the page's hands only when it arrives; the host posts it to main's copy and the
  port in the same turn, but the two routes are separate. If the host dies, or the link ends (a deadline, a
  reload), after one route carried a chunk and before the other did, the page can miss the last chunk or two
  of that PTY. Main's copy is whole, so a re-adoption (`pty:replay`) shows the true screen. Nothing is
  shown twice: output is delivered once per offset.

- **A crashed host can leave a process alive.** When the host dies, its terminals hang up, and a
  job-controlled process that ignores the hangup survives, as it does when main itself is killed. No
  session lookup and no environment-token sweep runs after a crash (the operator accepted this as blk-1,
  and it holds on macOS too).
- **What ignores SIGHUP survives a killed main**, as it does today. A normal quit kills it (the sweep's
  SIGKILL pass); a killed main does not.
- **A PTY's master stays open in the shells started after it.** node-pty on Linux does not set
  `FD_CLOEXEC` on the master. A job that ignores SIGHUP in a later shell therefore keeps an earlier PTY open
  after main is killed, and that earlier session is not hung up until the job ends. Found by the packaged smoke
  with a Claude session started _before_ the shell; the smoke opens the shell first, as the spec orders it.
  A normal quit is not affected (the sweep hangs up each session directly).
- **The gap before `spawned` has no token sweep (blk-3, accepted).** A spawn whose `spawned` the host never
  posted, because it died within a few instructions of the fork, is covered only until its `exec`; after that
  the kernel hangup is all. The spawn environment carries no token: a process the shell detached inherits it,
  so a token cannot tell them apart.
- **macOS, normal quit (blk-4, accepted).** The members of a PTY are found by their controlling terminal, so
  a process that gave its terminal up (`TIOCNOTTY`) without starting a session of its own, or one whose shell
  exited while the quit was on its way to the host, is not found. Only a native session lookup would find it,
  and none was added.
- **Windows (F-312, accepted).** If the host does not answer within 2 s, main kills it and kills nothing by
  pid: the closing ConPTY is all the cleanup there, and `taskkill /T` does not reach a process whose parent had
  exited. There is no Job Object. When the host does answer, it runs `taskkill /PID <pid> /T /F` on each PTY
  (1 s at most) and then node-pty's own kill. A manual Windows run checks the quit.
- **A spawn that timed out can be left alive.** A spawn unanswered for 10 s is refused and a kill is
  posted for it. A host that is lost before reading that kill can leave the process behind (its pid joins
  the quit list if the host answered late).
- **Chunk size on macOS and Windows is not measured.** The output-copy cap assumes a `data` chunk
  under 256 KiB, which is measured on Linux only.

## Checks by hand

Run them on an isolated second instance (`live-verify-second-instance.md`). The host is the `--type=utility --utility-sub-type=node.mojom.NodeService`
child of that instance that is the parent of its shells.

1. **A shell goes through the process.** Open a terminal, type, resize, `exit 3`.
2. **Kill the host under a flood.** Run `yes` in a terminal, then `kill -9` the host. Main must stay
   up, the terminal must show "The terminal process restarted", and a new terminal must work.

### Last run

2026-12-14, Linux, unpacked build (`npm run build:unpack`), virtual display:

- A shell spawned, echoed, resized (24x80 to 30x100) and exited with code 3 through the process.
- `kill -9` on the host while one of two shells ran `yes`: main stayed up, both panes stayed open with
  "The terminal process restarted", the notice said 2 sessions ended, no process of the old host was
  left, and a new shell ran under a new host. In the flooded pane the line appeared after the output
  already queued had been drawn.

## Packaged smoke

`scripts/dev/pty-host-smoke.mjs` runs a `npm run build:unpack` build as an isolated second instance (own
`HOME`, own user data dir, `--inspect` only, so it stays out of dev mode) and drives it. Linux only; it
touches only the processes it started. Every run, passed or failed, ends all of them, found by the run's scratch
directory (their `HOME`, command line or working directory), and says which it had to end: a SIGKILL on main
leaves the app's own child processes alive (its `claude -p /usage` probe among them).

```bash
nice -n 19 npm run build:unpack
nice -n 19 node scripts/dev/pty-host-smoke.mjs
```

Each of its two runs opens a shell (an agent terminal, through the control server) and a Claude session (a
stub `claude` on `PATH`, so nothing is signed in or sent), checks that the PTY host process is the parent
of both, types into the shell and reads the echo, starts a background job that ignores SIGHUP, reloads the
window and types again (the same shell pid must answer: an agent terminal survives a reload). Then:

- **quit**: Harnu quits. Within 3 s no PTY host process, no shell and no process of the shell's session is
  left, the job included.
- **sigkill**: main gets SIGKILL. Within 3 s no PTY host process, no shell and no Claude process is left. The
  job may survive; the script ends it by its pid.

| Platform | Result                                                             |
| -------- | ------------------------------------------------------------------ |
| Linux    | passed, 2026-12-15 (below)                                         |
| macOS    | pending, by hand (the operator runs it; not run here, not claimed) |
| Windows  | pending, by hand (the operator runs it; not run here, not claimed) |

Linux, 2026-12-15, Linux 7.0.0-48-generic, 20 cores, unpacked build of this branch:

```
quit:
  ✓ typed into the shell and read the echo
  ✓ the PTY host holds the shell and the Claude session
  ✓ reloaded the window; the same shell answered
  ✓ quit: no PTY host, shell, Claude or session member left after 688 ms (limit 3000)
  ✓ the job that ignores SIGHUP was ended by the quit
sigkill:
  ✓ typed into the shell and read the echo
  ✓ the PTY host holds the shell and the Claude session
  ✓ reloaded the window; the same shell answered
  ✓ SIGKILL on main: no PTY host, shell or Claude left after 103 ms (limit 3000)
  - the background job ignored the hangup and survived; ended by pid
```

Since S-5c, hiding is on in these runs. 2026-12-16, same machine, unpacked probe build of `0a0d9a623`: `quit` and
`sigkill` passed, with the port and with `--no-port` (SIGKILL on main left no host, shell or Claude after 50 to
103 ms). `sigkill` also ended up to three leftovers of its own: the usage probe's stub `claude`, a `docker events`
watcher and a `sleep`.

The macOS and Windows rows stay "pending, by hand" until someone runs the script's steps there
(`kill -9` on main, then look for the host, the shells and the job) and records the result here.

## Data port smoke

`scripts/dev/pty-host-smoke.mjs --port-run` is the live check of the data port (AC-39). It needs a build made
with the echo probe, which also makes main keep what it heard of the port (`globalThis.__harnuPtyLinkProbe`:
the host's `wrote` notes and, per PTY, a count of `pty:data` relayed over IPC):

```bash
VITE_HARNU_ECHO_PROBE=1 nice -n 19 npm run build:unpack
nice -n 19 node scripts/dev/pty-host-smoke.mjs --port-run
```

It starts the build as an isolated second instance with `HARNU_PTY_PORT` unset (the default, S-4b) and selects
the project's earlier Claude session (the stub `claude`), which keeps it on screen: a terminal nobody is looking
at is sent nothing (S-5c), and after a reload the script selects it again. Three times, it writes through the page (`window.api.ptyWrite`, as the xterm does) and checks
three things: main holds a host `wrote` note for that write, the page received its echo, and main relayed no
`pty:data` for that PTY meanwhile. The three times: right after the attach, after a window reload, and after
the PTY host process was killed (`kill -9`) and a new PTY opened. A write that goes out before the link is
active takes the IPC route and leaves no note, so the script writes again until one does (each of the runs
below needed one write).

Linux, 2026-12-15, Linux 7.0.0-48-generic, 20 cores, unpacked probe build of `56a47737b`:

```
port:
  ✓ after attach: wrote note in main ("port-attach-1-1\r"), echo in the page, 0 pty:data relayed by main for e17b5b78 (write 1)
  ✓ after a window reload: wrote note in main ("port-reload-2-1\r"), echo in the page, 0 pty:data relayed by main for e17b5b78 (write 1)
  ✓ after the PTY host (pid 1737534) was killed and a new PTY opened: wrote note in main ("port-host-3-1\r"), echo in the page, 0 pty:data relayed by main for bf723092 (write 1)
```

The screenshots the run saves under `.harnu/out/` show the echo in the terminal pane, and after the host kill
the "terminal process restarted" notice beside it. The default runs (`quit` and `sigkill`, switch off) passed on
the same build: quit left nothing after 957 ms, SIGKILL on main after 102 ms.

Since S-4b the link is the default, so `quit` and `sigkill` end with it live; `--no-port` runs them with
`HARNU_PTY_PORT=0` on the IPC route. Before S-4b a `--with-port` flag did the first (Linux, same machine, same
probe build: quit left nothing after 769 ms, SIGKILL on main after 101 ms).

The first live run of this build failed and found a bug no unit test had: main posted `cutover` to the host
with an explicit `undefined` transfer list, which Electron's port refuses, so no link ever finished. The fix
is `a message without a data port is posted without a transfer list` in `tests/pty-host-port.test.ts`. macOS
and Windows stay pending, by hand, as for the host.

## Hidden output smoke

`scripts/dev/pty-host-smoke.mjs --hide-run` is the live check of hidden terminals (AC-44). It needs a probe
build, which also makes main count each PTY's copy chunks by what the host stamped them (delivered or
hidden), marks each reveal (`harnu-reveal:<ptyId>:request` and `:applied`) and lets the script read a
session terminal's text:

```bash
VITE_HARNU_ECHO_PROBE=1 nice -n 19 npm run build:unpack
nice -n 19 node scripts/dev/pty-host-smoke.mjs --hide-run
nice -n 19 node scripts/dev/pty-host-smoke.mjs --hide-run --no-port
```

It starts the build with `HARNU_PTY_HIDE` unset, so hiding is on. A session whose stub `claude` prints numbered lines is hidden by
selecting another one, shown, then hidden across a window reload, shown, hidden and shown again, written to,
and ended while hidden. Each hidden stretch needs the hidden count to rise and the delivered count not to;
each show needs both reveal marks and consecutive, advancing numbers.

2026-12-16, Linux 7.0.0-48-generic, 20 cores, unpacked probe build of `7e353c36e`, virtual display:

```
hide:                                                          (port on)
  ✓ hidden while printing: hidden count +20, delivered count +0
  ✓ shown with 52 consecutive lines up to tick 52, reveal marks present
  ✓ window reloaded, same PTY 67007a28, not shown: hidden count +20, delivered count +0
  ✓ after the reload, shown with 132 consecutive lines up to tick 132, reveal marks present
  ✓ hidden again in the new document: hidden count +20, delivered count +0
  ✓ shown with 177 consecutive lines up to tick 177, reveal marks present
  ✓ after the reload, a write left a wrote note in main and no pty:data was relayed for it
  ✓ ended while hidden, then shown: tick 188, the last line, then the exit line
hide:                                                          (--no-port)
  ✓ hidden while printing: hidden count +19, delivered count +0
  ✓ shown with 54 consecutive lines up to tick 54, reveal marks present
  ✓ window reloaded, same PTY d6e70c52, not shown: hidden count +21, delivered count +0
  ✓ after the reload, shown with 136 consecutive lines up to tick 136, reveal marks present
  ✓ hidden again in the new document: hidden count +20, delivered count +0
  ✓ shown with 184 consecutive lines up to tick 184, reveal marks present
  ✓ after the reload, main relayed pty:data for it (4 after one write)
  ✓ ended while hidden, then shown: tick 194, the last line, then the exit line
```

On the same build `quit`, `sigkill` and `--port-run` passed with the switch off. On S-5c's build
(`0a0d9a623`, 2026-12-16), with hiding on by default, `--hide-run` and `--hide-run --no-port` passed with the
same checks, and so did `--port-run`.

A shell (an agent terminal) was checked separately, on the build of `024591407`, by a throwaway script that
clicks its tab with real mouse events: born hidden (delivered +0), shown (delivered again, its numbered lines
consecutive on screen), hidden again, and the same across a window reload. macOS and Windows stay pending,
by hand.
