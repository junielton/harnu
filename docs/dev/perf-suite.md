# The scale-fixture perf suite and the stall monitor (T697)

A keystroke and its echo cross two JavaScript threads. Anything that holds either one for more than
50 ms freezes typing in every session, and the bugs that did it (BUG-117, BUG-240, BUG-261) were all
correct, tested features whose cost only showed at real scale. Two guards exist so the next one is
named by the app and stopped by CI. The rules they enforce (P1, P3, P4, P8, P9 and the rest) are written
down in [`performance-contract.md`](performance-contract.md).

## The in-app stall monitor

- **Main thread** (`src/main/monitor/stall-*.ts`, `loop-probe.ts`): a 50 ms heartbeat turns each slice into
  a busy time (the larger of the thread's own CPU time, `process.threadCpuUsage()`, and the tick's lateness),
  and a busy run of 50 ms or more is a stall (one long task, or a flood of short ones that never lets the loop
  idle). `performance.eventLoopUtilization()` is NOT usable: inside Electron's main process it reads 0 forever
  (verified live). A computing task is measured exactly; a task that only blocks (a sync wait on a child
  process) to within one period. Owners come from `withOwner` (every IPC handler and `setInterval` callback is
  wrapped at startup; the innermost owner wins), and a watchdog worker samples the stack of a stall nobody owns
  (inspector `Debugger.pause` from a worker thread, resumed at once, kept only if the same task is still
  running).
- **Renderer** (`src/renderer/src/lib/stall-observer.ts`): a `longtask` observer (exact) plus a 25 ms
  heartbeat. The heartbeat is needed because the Long Tasks API does not report tasks Electron starts from an
  IPC message (verified live: a 300 ms block inside an `ipcRenderer` callback never shows up), and those are
  the fleet updates pushed by main. A late tick that no observer entry covers is reported after 400 ms.
  Owners are Pinia actions (`store:<id>.<action>`, synchronous part), component render functions
  (`component:<Name>`, where a computed that reads the fleet is evaluated) and the preload's timed IPC event
  callbacks (`event:<channel>`, asked through `monitorOwnerHint`).
- One aggregate and one log (`stalls.jsonl`, 1 MiB + one previous generation, 24 h) live in main. The
  System Monitor's Responsiveness section reads the aggregate from `monitor:sample`.
- Pure decisions are in `src/shared/stall-core.ts` (shared by both threads and unit tested).
- `HARNU_STALL_MONITOR=off` disables everything. `HARNU_STALL_INJECT=1` lets `window.api.monitorInjectStall('main' | 'renderer', ms)` block a thread on purpose (used for the demo and for live verification).
- Overhead is measured in `tests/perf/monitor-overhead.perf.ts` (idle main thread, IPC wrapper per call,
  Pinia action wrapper per call) and live in Electron (see the T697 report: about +0.6% of the main thread and
  +0.6% of the renderer thread, idle). A wake-up of the loop is the cost, not the callback, which is why the
  heartbeats are slow.

## The suite

```bash
npm run test:perf                 # ~30 s, one fork, nothing else running in it
PERF_STRICT=1 npm run test:perf   # ignores KNOWN_OFFENDERS: the red run
```

`tests/perf/cases.ts` lists every periodic main-process job and fleet-wide renderer computed that is
measured. Each case runs the real function against a generated fleet (`support/scale-fixture.ts`: 1,000
slugs, 10,000 transcripts, 2,000 known sessions, 60 worktrees, 50 open missions, 15 live sessions, built in
a temp dir) at 0.25x and 1x, and fails on:

- a busy run over 50 ms (the probe above, the same definition as the app's);
- more than 250 ms of CPU in one run;
- a run that does not finish within the deadline;
- cost, filesystem calls (counted exactly, `support/fs-counter.ts`) or reads of fleet fields (counted exactly
  in a separate pass: a synchronous case builds its data with counting accessors when `ctx.counting` is set),
  growing more than 1.5x faster than the fixture between the two sizes (the loop-inside-a-loop shape, P4). The
  counts are exact on any machine; the timings of a few-millisecond computed are not, which is why the counts
  carry the verdict for them.

**How growth is judged.** The exact counters (filesystem calls, reads of fleet fields) are the same on every
machine, so a case that has them is judged on them. A time ratio (`cost(reference) / cost(small)`) is the
fallback for a case with no counter, and is only read when both costs are at least `NOISE_FLOOR_MS` (8 ms): a
run of 3 ms is mostly GC, JIT and scheduler noise, and as a denominator it made a linear job look 16x slower
while its filesystem calls grew exactly 4x. Even above the floor an async job's timing swings by 4x between
identical runs (19 ms vs 75 ms, same 251 -> 1001 calls), so it is not evidence when a counter exists. The 50 ms
task limit and the CPU budget still apply to every case. The rule lives in `assembleCaseResult` and
`violations` (`support/harness.ts`) and is pinned by `tests/perf/growth.test.ts`; raising the floor or a
budget is not how to fix a flaky case.

`tests/perf/timer-coverage.perf.ts` keeps the list honest: every `setInterval` in `src/main` is either
covered by a case or listed with the reason it is not yet. A new timer fails it until you decide.

### Adding a job

1. Add a `PerfCase` to `cases.ts` that runs the real function with fakes only for what is not its own
   cost. Take `ctx.expired()` into account in any injected function that does real I/O, so a regressed
   job is cut off instead of making CI slow.
2. If the job is a timer in `src/main`, move its file from `UNCOVERED` to `COVERED` in `timer-coverage.perf.ts`.

### Issuing a child process (BUG-266)

`tests/perf/spawn-issue.perf.ts` is a separate case: it holds the process at the main process's size (~460 MB RSS) and
times how long the calling thread is blocked while it issues 20 child processes through the product's git probe. A
`fork()` costs time proportional to the parent's memory, so this fails if anything starts forking from the main
thread again. See `docs/dev/spawn-runner.md`.

### A session's screen model (T545 D7)

A message-tool session (a Copilot session Harnu can message) carries a headless xterm fed every byte the client
prints, so main can read the client's prompt before it types a notice. That parse runs in a worker thread
(`src/main/session-screen-worker.ts`, one worker for every such session; `session-screens.ts` is main's side).
It first ran on the main thread, and GitHub's perf job measured one session's 5 MB burst keeping the loop busy for
91.7 ms in 16 KiB chunks and 69.2 ms written at once, over P1. Smaller chunks would not have helped: xterm yields
every ~12 ms with `setTimeout(0)` and resumes at once, so the loop never goes idle and the busy-run probe sees one
run for the whole parse.

`tests/perf/session-screen.perf.ts` measures what is left on main: posting a 5 MB burst of Ink-style redraws in
16 KiB chunks to a real `worker_threads` Worker and handling its acknowledgements (the worker in the case only
acknowledges; its parse is off this thread). It fails on a main-thread busy run of 50 ms or more (P1). GitHub's
perf job measured it at 17.4 ms longest busy run (5.5 ms of CPU per MB, all threads) on 2026-12-12; an Apple-silicon
laptop measures 2 to 5 ms.

Bytes posted and not yet acknowledged count against the 4 MB / 1 MB watermarks a terminal's model uses: past 4 MB
main pauses that PTY's reads until the worker catches up, which bounds the worker's memory and slows a session that
prints faster than it parses. Total worker CPU still grows with the number of busy Copilot sessions (about 13 to 15
ms per MB each); it no longer competes with the main thread. `@xterm/headless` and `@xterm/xterm` are pinned to the
same exact version (`tests/xterm-versions-pinned.test.ts`), so the worker parses bytes the way the pane the
operator sees does.

### One session event against the fleet (BUG-265)

A pure function that is fast at reference scale can still be the problem: in the renderer, a hook event or
a transcript append for ONE session used to re-run every computed that reads the fleet (`supervisionLoad`,
`boardBuckets`, the rail's `fleetCards`, the palette's lists), each one classifying every session again.
`tests/perf/store-cases.ts` and `palette-cases.ts` measure that directly:

- `support/fleet-world.ts` builds the REAL sessions store through `init()` (a stubbed `window.api` hands it
  the fleet and keeps the listeners), then fires events through the same listeners the preload would call
  (`onHook`, `onSessionUpdated`). Every field of every session is an accessor that counts reads while armed.
- A case fires one event, then evaluates ONE computed and reads the counter. It sets `readsBudget`
  (`READS_PER_EVENT`, 64): the most session-field reads one event may cost, at both fixture sizes. The
  growth check alone would not do, since it only fails a job that is worse than linear and an O(fleet)
  re-read is exactly linear.
- `fleet-store.perf.ts` runs in node; `fleet-palette.perf.ts` mounts `CommandPalette` and needs jsdom
  (`// @vitest-environment jsdom`), which is why they are separate files. Both register their cases through
  `support/run-cases.ts`, the same reporting as `scale.perf.ts`.

The fix pattern is `lib/keyed-computeds.ts`: one cached computed per session id, so an event wakes the
verdicts of the sessions it touched and an aggregate only folds the results. Return a primitive from a
verdict (a state string, a boolean): a computed that is unchanged wakes nothing.

### Known offenders

`tests/perf/support/known-offenders.ts` names the cases that violate the contract today and the bug that
fixes each. A listed case reports instead of failing, and fails the moment it stops violating: the fix PR
deletes its line. Run with `PERF_STRICT=1` to see them fail.

## Keystroke-to-echo baseline

The starting point of the typing-path work (`docs/specs/2026-12-09-typing-path/spec.md`, S-1), taken
before anything changed it. `scripts/dev/echo-latency-live.mjs` drives an unpacked build: ten shells each
print 4 KiB every 5 ms, and 200 keys are typed into an eleventh, at intervals drawn between 20 and
150 ms. The gap runs from the key reaching xterm's `onData` to xterm parsing the echo of that key.

```bash
VITE_HARNU_ECHO_PROBE=1 npm run build:unpack
node scripts/dev/echo-latency-live.mjs              # add --streams 0 for an idle fleet
```

Measured on 2026-12-14. Build: Harnu 0.3.47 at `4e0ebbeb9`, packaged, `is.dev=false`, one live WebGL
context. Machine: 20 x i5-14600KF, 63 GiB, Linux 7.0.0-48, in use by other work (load average below).
Script and app ran under `nice -n 19`.

| streaming shells | load average (1 min), before and after | p50 (ms) | p95 (ms) | min (ms) | max (ms) |
| ---------------- | -------------------------------------- | -------- | -------- | -------- | -------- |
| 10, run 1        | 7.6, 7.8                               | 19.1     | 56.5     | 15.6     | 81.9     |
| 10, run 2        | 7.9, 8.2                               | 20.4     | 72.4     | 15.5     | 127.0    |
| 10, run 3        | 7.8, 7.6                               | 34.3     | 131.4    | 16.0     | 227.3    |
| 0                | 7.6, 8.0                               | 18.6     | 19.8     | 16.0     | 22.1     |

**Baseline with ten streams, median of the three runs: p50 20.4 ms, p95 72.4 ms.** The tail varies by more
than twice between runs, so compare a later build over several runs, never one.

- Each streaming shell wrote 782 to 787 KiB/s of the nominal 800, so the app kept up and never paused them.
- With no stream the floor is the 16 ms coalesce timer. The script does not say which thread pays for the
  rest.
- The gap leaves out the time a key waits in the page before xterm handles it, and the paint after the
  echo. What the operator feels is higher than these numbers.

The CI case `tests/perf/echo-latency.perf.ts` drives the PTY flusher alone on a fake clock: with 0, 10 and
30 other PTYs streaming, none of 200 echoes waits for the coalesce timer, because the operator's key opens
the fast path.

## Keystroke-to-echo after the data port

The same script as the baseline, after S-4 made the data port the default (`HARNU_PTY_PORT` unset, spec
`docs/specs/2026-12-09-typing-path/spec.md`, S-4b, AC-22). One run of the script is three runs of 200 keys each,
at intervals drawn between 20 and 150 ms, with the same ten streaming shells running throughout:

1. **ac2**: the baseline run, keys sent with `Input.dispatchKeyEvent` from main (AC-2's own rule).
2. **quiet**: keys dispatched by the page, from a renderer timer, with main idle.
3. **busy**: the same page-driven keys while main loops 500 ms every second. Main only runs the loop and
   writes down each stall (`Date.now()` at its start and end); it types nothing.

```bash
VITE_HARNU_ECHO_PROBE=1 nice -n 19 npm run build:unpack
nice -n 19 node scripts/dev/echo-latency-live.mjs        # waits for a load average under 10 before each run
```

The script fails unless the link is active. Before each run an unmeasured key must leave a key mark, its echo
and a host note with the operator flag in main, with main relaying no `pty:data` for that PTY meanwhile (a probe
build keeps the notes and the relay count in main). The run then pairs exactly the 200 keys after it. After each
run it checks that main's notes hold all 200 keys with the operator flag and that main relayed no `pty:data` of
the echo PTY during it. Keys are put in stalls on one clock: main's `Date.now()` against the page's
`performance.timeOrigin + startTime` (`scripts/dev/echo-latency-stalls.mjs`, pinned by
`tests/echo-latency-stalls.test.ts`); a gap stays a difference on the page's clock. The rule: at least 60 keys sent
inside a stall, and the p95 of those keys minus the quiet run's p95 at most 20 ms.

Measured on 2026-12-15, three script runs one after the other. Build: Harnu 0.3.49 at `4873bc93b` (S-4b on the
merged S-4a head `9f3a4fda5`), packaged, `is.dev=false`, one live WebGL context. Machine: 20 x i5-14600KF, 63 GiB,
Linux 7.0.0-48, in use by other work. Script and app ran under `nice -n 19`. **The load average never fell under
10** while the runs waited for it (up to 25 minutes before the first): each started at about 11 to 13 (1 minute),
and the table gives the value at the start of each. Each streaming shell wrote 799 to 809 KiB/s of the nominal 800, so the
app kept up and never paused them.

| trial | load at start (1 min) | ac2 p50 / p95 (ms) | quiet p50 / p95 (ms) | stalls of main | keys sent in a stall | in-stall p50 / p95 (ms) | in-stall p95 minus quiet p95 (ms) |
| ----- | --------------------- | ------------------ | -------------------- | -------------- | -------------------- | ----------------------- | --------------------------------- |
| 1     | 11.2                  | 12.4 / 54.3        | 4.1 / 71.3           | 19 x 500 ms    | 114                  | 0.5 / 27.1              | -44.2                             |
| 2     | 11.3                  | 13.7 / 74.3        | 3.1 / 59.7           | 20 x 500 ms    | 103                  | 0.9 / 18.6              | -41.1                             |
| 3     | 11.3                  | 12.2 / 51.3        | 3.0 / 57.6           | 19 x 500 ms    | 106                  | 0.6 / 12.1              | -45.5                             |

Every run: 200 of 200 keys reached main's notes with the operator flag, 200 echoed, and the echo PTY had no
`pty:data` relayed by main. Whole-run gaps of the busy run, and the keys outside a stall:

| trial | busy run p50 / p95 / max (ms) | keys outside a stall | outside p50 / p95 (ms) | quiet max (ms) |
| ----- | ----------------------------- | -------------------- | ---------------------- | -------------- |
| 1     | 1.1 / 58.7 / 99.9             | 86                   | 10.8 / 79.1            | 93.0           |
| 2     | 1.7 / 67.6 / 108.8            | 97                   | 5.7 / 78.4             | 89.3           |
| 3     | 1.0 / 66.2 / 87.6             | 94                   | 4.5 / 81.6             | 91.0           |

**Result: the busy run's p95 minus the quiet run's, over the keys sent inside a stall, was -44.2, -41.1 and
-45.5 ms: within the 20 ms rule in all three runs, with 103 to 114 keys inside a stall (60 needed).** Keys sent
while main was held were not slower than keys sent while it was idle (in-stall p50 0.5 to 0.9 ms against the quiet
run's 3.0 to 4.1 ms), so main's stalls are out of the echo path.

What the numbers do not say:

- The quiet run's p95 (58 to 71 ms) is not main's: main is idle in that run, and its p50 is 3 to 4 ms. It is
  the same size as the baseline's (72.4 ms with ten streams, 19.8 ms with none), so it most likely comes from the
  renderer parsing the ten streams (about 8 MB/s) on a loaded machine. This slice did not separate the cause;
  hidden terminals (S-5) are where that work is meant to go. The p95 of the new ac2 run (51 to
  74 ms) is in the baseline's range for the same reason, and its p50 (12.2 to 13.7 ms) is below the baseline's
  20.4 ms. The ac2 run's p50 is 3 to 4 times the page-driven quiet run's, though both measure from
  the key reaching xterm to its echo being parsed. The two differ in how the key gets to xterm
  (`Input.dispatchKeyEvent` through the browser's input pipeline against a dispatched `keydown`). The cause was
  not looked into.
- **The delta alone is a lenient test.** The renderer is lighter while main is stalled. A second session re-ran
  the script three times on the same code (`91910f7ce`, load 13 to 16; "the re-run" below), and in one more,
  instrumented run the renderer saw 0 long tasks (50 ms or more) inside stalls against 24 outside. So a small
  dependence of the echo on main would be hidden behind the in-stall keys' advantage.
- **The direct proof that the echo does not wait for main** is the largest in-stall gap and a control. No key sent
  inside a stall waited anywhere near the 500 ms of main's loop: the largest in-stall gap was 99.9, 57.6 and 75.9 ms
  in the three runs above, and 4.0, 4.9 and 82.3 ms in the re-run. The same script on the IPC route (the script's
  link checks switched off) read an in-stall p50 of 413 ms, p95 604 ms, max 720 ms, and +533 ms over its quiet
  run: the rule fails when the echo does go through main.
- Keys sent **outside** a stall in the busy run were slower than the quiet run's in the three runs above (p95 78 to
  82 ms against 58 to 71 ms; p50 4.5 to 10.8 ms against 3.0 to 4.1 ms). In the re-run they were about equal to the
  quiet run in two runs of three (p95 3.6 against 4.5 ms and 3.9 against 4.3 ms) and slower in one (66.6 against
  59.4 ms). It is not a stable effect of the build. The rule does not look at those keys. They include the ones
  sent just after a stall, when main works off what queued up (the output copy of the ten streams). Why that
  would reach the typing path was not investigated.
- A run on a calm machine (load under 10) has not been taken, in either set.

## Keystroke-to-echo after hiding

The same script after S-5c turned hiding on by default (`HARNU_PTY_HIDE` unset; spec
`docs/specs/2026-12-09-typing-path/spec.md`, S-5c, AC-30). The echo terminal is the baseline's: a folder
terminal, which is screen mode and so always delivered. The ten streamers are now helper-shell tabs, because a
folder terminal is never hidden. One run of the script measures twice in one window:

- **hidden**: one tab group, the echo terminal in front and the ten streamers behind it.
- **shown**: a tab group each, in a grid of four columns, all eleven on screen.

It fails unless main's copy of the output shows that only the echo PTY's chunks reached the window in the hidden
layout and all eleven PTYs' in the shown layout, and that every streamer kept writing. In each layout it takes
the three runs described above (ac2, quiet, busy) of 200 keys each.

```bash
VITE_HARNU_ECHO_PROBE=1 nice -n 19 npm run build:unpack
nice -n 19 node scripts/dev/echo-latency-live.mjs        # on a display of at least 2560x1440
```

`--hide-off` runs the app with `HARNU_PTY_HIDE=0`, for a comparison: it then expects every PTY delivered in both
layouts. `--layout hidden|shown` measures one of the two.

Measured on 2026-12-16, three script runs one after the other. Build: Harnu 0.3.49 at `a779babde`, packaged,
`is.dev=false`. Machine: 20 x i5-14600KF, 63 GiB, Linux 7.0.0-48, in use by other work. Script and app ran under
`nice -n 19`. Display: a virtual KWin output, drawn by the real GPU (GL renderer: ANGLE on an NVIDIA GeForce
RTX 5070), so nothing appeared on the operator's screen:

```bash
dbus-run-session -- kwin_wayland --virtual --width 2560 --height 1440 --no-lockscreen --no-global-shortcuts \
  --socket wayland-probe --exit-with-session <a script that unsets DISPLAY and runs the command above>
```

Window 2560x1440 in both layouts. The echo terminal was 2230x1360 px in the hidden layout and 519x408 px in the
shown one, with one live WebGL context in each. Each streaming shell wrote 788 to 794 KiB/s of the nominal 800.
**The load was at or under 10 (1 minute) when every run started** (6.4 to 9.9), and reached 10.55 during one.

| run | layout | load before ac2 (1 min) | ac2 p50 / p95 / max (ms) | quiet p50 / p95 (ms) | keys sent in a stall | in-stall p95 (ms) | in-stall p95 minus quiet p95 (ms) |
| --- | ------ | ----------------------- | ------------------------ | -------------------- | -------------------- | ----------------- | --------------------------------- |
| 1   | hidden | 7.2                     | 0.9 / 3.6 / 14.1         | 1.4 / 2.3            | 107                  | 2.1               | -0.2                              |
| 1   | shown  | 8.7                     | 16.4 / 142.5 / 332.2     | 15.8 / 91.2          | 112                  | 35.5              | -55.7                             |
| 2   | hidden | 8.2                     | 1.5 / 3.9 / 18.2         | 1.5 / 2.9            | 107                  | 2.0               | -0.9                              |
| 2   | shown  | 9.9                     | 31.2 / 196.7 / 345.1     | 18.6 / 105.1         | 107                  | 36.7              | -68.4                             |
| 3   | hidden | 6.5                     | 1.4 / 5.9 / 24.4         | 1.4 / 2.3            | 106                  | 1.8               | -0.5                              |
| 3   | shown  | 7.3                     | 19.1 / 147.3 / 216.7     | 2.2 / 79.2           | 111                  | 25.4              | -53.8                             |

Delivery, over each layout's three runs, in chunks of output:

| run | hidden: streamers delivered / kept | shown: streamers delivered / kept | echo delivered, both layouts |
| --- | ---------------------------------- | --------------------------------- | ---------------------------- |
| 1   | 0 / 27201                          | 61030 / 0                         | 603, none kept               |
| 2   | 0 / 27601                          | 32698 / 0                         | 603, none kept               |
| 3   | 0 / 27344                          | 31845 / 0                         | 603, none kept               |

**Result for D-6: with ten streaming terminals on screen, the echo's p95 was 142.5, 196.7 and 147.3 ms (ac2;
median 147.3), against the 50 ms that dispatches S-6.** With the same ten behind other tabs it was 3.6, 3.9 and
5.9 ms (median 3.9).

### Hiding on and off, after the reading-place fix

One run of the script with hiding on and one with `HARNU_PTY_HIDE=0`, on 2026-12-16, on the same machine, virtual
display and window as above. Build: Harnu 0.3.49 at `ff495b7d8`, packaged, `is.dev=false`, which has the change
that puts a redrawn terminal back at the reader's place. The echo terminal now gets the focus by its PTY id.

| hiding | layout | load before ac2 (1 min) | ac2 p50 / p95 / max (ms) | quiet p50 / p95 (ms) | keys sent in a stall | in-stall p95 (ms) | in-stall p95 minus quiet p95 (ms) | streamers delivered / kept |
| ------ | ------ | ----------------------- | ------------------------ | -------------------- | -------------------- | ----------------- | --------------------------------- | -------------------------- |
| on     | hidden | 9.1                     | 1.2 / 4.0 / 16.7         | 1.4 / 2.3            | 110                  | 2.0               | -0.3                              | 0 / 27429                  |
| on     | shown  | 9.9                     | 13.9 / 81.8 / 182.8      | 11.5 / 91.8          | 120                  | 21.3              | -70.5                             | 38981 / 0                  |
| off    | shown  | 6.5                     | 65.7 / 295.7 / 538.6     | 10.2 / 56.2          | 98                   | 23.9              | -32.3                             | 31309 / 0                  |

With hiding off, the hidden layout did not finish: the run (`--hide-off --layout hidden`) was stopped after
570 s with no result. With hiding on the whole script, both layouts, takes under three minutes.

In the shown layout every streamer is on screen, so hiding keeps nothing from the window in either run. The two
shown rows are one run each, and the four shown runs with hiding on (the three above and this one) span 81.8 to
196.7 ms, so one run with hiding off is not evidence that hiding changes this layout. With hiding on, every run's
p95 is at 50 ms or more, so D-6 is unchanged: S-6 is dispatched.

What the numbers do not say:

- The runs above this section (before hiding) are not a before of this setup: they streamed into folder
  terminals that were off screen but still sent to the window and parsed there; here the streamers are helper
  shells, the window is a different size and the display is virtual.
- The cause of the shown layout's tail was not measured. The ten visible helper shells use xterm's DOM renderer,
  because `HelperPane.vue` never takes a WebGL context (only the echo terminal holds one), and its layouts block
  the renderer's thread (`src/renderer/src/lib/terminal-gpu-renderer.ts`). S-6 caps the bytes in flight, so it
  may not be enough if drawing is the cost.
- Ten visible terminals each printing 800 KiB/s is far above what a person can read, and is the load the spec
  names, not a typical screen.

## Visible side shells on WebGL

The same script, shown layout (`--layout shown`: the echo terminal and ten streaming helper shells, a tab group
each, all on screen), after S-6 let a visible helper shell draw with WebGL (AC-53, spec
`docs/specs/2026-12-09-typing-path/spec.md`). Build: Harnu 0.3.49 at `f3ef66f89`, packaged, `is.dev=false`,
built with `VITE_HARNU_ECHO_PROBE=1`. Machine, display and window as in the sections above (a virtual KWin
output, 2560x1440, drawn by the real GPU: ANGLE on an NVIDIA GeForce RTX 5070), so nothing appeared on the
operator's screen. Each run ran under `nice -n 19`, one after the other, on 2026-12-16. Every run had 11 live
WebGL contexts (the echo terminal and the ten shells), the echo terminal at 519x408 px, 200 of 200 keys typed
and echoed, every streamer on screen with none of its chunks kept from the window, and each shell writing 788
to 792 KiB/s of the nominal 800.

| run | load before ac2 (1 min) | ac2 p50 / p95 / max (ms) | quiet p50 / p95 (ms) | in-stall p95 (ms) | in-stall p95 minus quiet p95 (ms) |
| --- | ----------------------- | ------------------------ | -------------------- | ----------------- | --------------------------------- |
| 1   | 6.41                    | 12.9 / 27.7 / 39.2       | 3.6 / 21.7           | 4.9               | -16.8                             |
| 2   | 5.84                    | 13.0 / 25.9 / 43.9       | 4.2 / 18.5           | 4.0               | -14.5                             |
| 3   | -                       | did not start            | -                    | -                 | -                                 |
| 3b  | 6.19                    | 11.7 / 19.6 / 51.5       | 5.1 / 20.9           | 4.9               | -16.0                             |
| 4   | 7.67                    | 12.1 / 30.9 / 45.2       | 4.8 / 18.7           | 5.6               | -13.1                             |
| 5   | 6.04                    | 12.1 / 22.5 / 31.2       | 4.9 / 18.6           | 5.4               | -13.2                             |

**Result for AC-53: the echo's p95 (ac2) was 27.7, 25.9, 19.6, 30.9 and 22.5 ms in the five runs that
measured (median 25.9), under the 50 ms budget in each, with the load at 7.7 or less at the start of every
run.** Before S-6 the same layout gave 81.8 to 196.7 ms (sections above) with the helper shells on DOM.

Run 3 never started: the machine had hit D-Bus's limit of active connections for the user (other applications
were using them), the app could not open one and the script ended without a measurement. It is listed, not
dropped; run 3b is the same command taken straight after. Two earlier runs of the same shown layout, on
`3dc3cac18` (the commit before the fixes below), gave ac2 p95 of 19.4, 16.3, 17.1, 19.4 and 17.0 ms at loads of
8.5 to 9.9; they are not used for the result.

What the live runs found, and what changed because of it:

- On `3dc3cac18` a layout flip (`setLayout` hidden then shown) took 20 to 80 s, against about 1 s with the
  shells on DOM. Cause, from a CPU profile of the renderer: the DOM renderer xterm builds when a shell gives its
  context back drew every row off screen, where each cell measures 0 wide, is never cached and costs a forced
  layout (`WidthCache._measure`, 99% of the time). A shell that leaves the screen now pauses xterm's render
  service and mutes that renderer until it is shown again. A flip takes 1.0 to 2.7 s.
- `WebglAddon.dispose` removes the canvas but leaves the context to the garbage collector, and Chromium counts
  it: from the first flip on, the console showed "Too many active WebGL contexts. Oldest context will be lost" about
  once per new context. A released context is now handed back with `WEBGL_lose_context` right after the addon is
  disposed (a context the browser already took is not). Four flips now leave 11 live contexts and no warning.
- 16 streaming shells on screen (17 terminals) hold 14 live contexts, the cap, with no warning; the other three
  draw with DOM, and their grid is 63 columns against the WebGL shells' 71. Maximizing one pane hands 12 of them
  back (2 left) at once.
- Screenshots of the contained display: ten shells on WebGL, and 16 past the cap, where a WebGL tile and a DOM
  tile show the same text, cursor and colours; the grid fills each pane. A selection was checked on a WebGL
  terminal only (the highlight is cell-aligned); it was not compared with a DOM terminal's.

What the numbers do not say:

- The first terminals to ask get the contexts: past 14 terminals on screen, the one being typed in may be on
  DOM. The cap is a count of contexts, not a ranking by who is typing.
- The runs are at a load of 5.8 to 7.7; the before-S-6 runs above were at 6.5 to 9.9, so the two are close but
  not equal, and the machine was in use by other work in both.

### Delta 1: what hidden to shown costs (24 shells)

The verifier measured flipping 24 shells from hidden back to shown at 3.3 s against 1.7 s on the base build
(16 shells: 2.1 and 2.5 s). Measured again on the contained display, 24 streaming shells (14 on WebGL, 10 on
DOM), time from the show to every tab group drawn, the load between 4.2 and 6.4:

| build                                        | flips | show times (ms)                    | median |
| -------------------------------------------- | ----- | ---------------------------------- | ------ |
| base (no WebGL for side shells)              | 9     | 1047 to 2197                       | 1565   |
| before delta 1 (`f3ef66f89`)                 | 3     | 2017, 2040, 3906                   | 2040   |
| the resize flush only                        | 9     | 1522 to 4264                       | 2598   |
| delta 1 (flush and no probe for a GPU shell) | 6     | 1202, 1870, 2448, 2570, 2611, 2622 | 2509   |

The spread inside one build is as large as the gap between builds (the base alone runs 1.0 to 2.2 s), so the
samples support one reading: the flip costs about 0.9 s more than the base and the delta 1 change did not move it.
Where it goes, from a CPU profile of the show on the delta 1 build (2.5 s) against the base (2.2 s):

- About 1.0 s in `measureCells`, a span probe and a forced layout per DOM shell, on both builds. A GPU shell no
  longer pays it (`6d3b92e88`, `26a678e24`; a test pins that no probe is created), but the 10 shells past the cap
  still do, as on the base.
- About 0.4 s in `WidthCache._measure`, from the theme reassignment that makes a DOM renderer built off page
  measure its cells again on show. The base has none of it: its DOM renderer never left the page. It is the
  price of handing a context back, and a shell that gives one back needs it to draw a correct grid.
- About 0.1 s in `getContext`, creating the contexts of the shells that take one on show.

Not fixed in this slice. I found no way to skip the remeasure without building the DOM renderer with the cell size
of the one it replaces, and did not try to patch xterm for it; the order of the cap is card T948. Delta 1's slowest
show was 2.6 s in 6 flips (the earlier builds reached 3.9 and 4.3 s). It is a one-off at a layout change, not a
typing cost: the echo p95 of the five runs above is measured with the shells already shown. Profiles are one per
build, so the three shares above are an order of magnitude, not a split to the millisecond.

## Terminal path measurements

The measurements quoted in the typing-path spec's Problem section, kept so they can be rerun. Taken on
2026-12-14 on the machine above, node v22.23.3, each script under `nice -n 19`, with other work running.

### A screen model per PTY (`scripts/dev/bench/headless-cost.mjs`)

`@xterm/headless` at 120 x 40. Two runs, shown as run 1 / run 2: run 1 started at load average 11.0 and
ended at 11.6, run 2 started at 8.7 and ended at 4.8.

| scrollback | output    | MiB held per model | MiB RSS per model | parse MiB/s | CPU, 30 models (% of one core) | loop delay p99 (ms) | loop delay max (ms) |
| ---------- | --------- | ------------------ | ----------------- | ----------- | ------------------------------ | ------------------- | ------------------- |
| 1,000      | plain     | 2.4                | 2.6 / 2.8         | 27 / 18     | 14.0 / 16.1                    | 3.3 / 3.3           | 52 / 13             |
| 1,000      | SGR-heavy | 2.4                | 3.8 / 3.8         | 22 / 14     | 8.3 / 15.6                     | 1.9 / 3.9           | 11 / 48             |
| 2,000      | plain     | 4.1 / 4.2          | 5.0 / 5.1         | 18 / 15     | 6.7 / 17.5                     | 1.1 / 3.4           | 29 / 36             |
| 2,000      | SGR-heavy | 4.1                | 6.2 / 7.5         | 15 / 26     | 12.8 / 18.1                    | 3.3 / 4.0           | 13 / 19             |
| 10,000     | plain     | 17.8               | 21.5 / 20.8       | 18 / 33     | 11.4 / 19.9                    | 2.8 / 3.3           | 671 / 31            |
| 10,000     | SGR-heavy | 17.3               | 21.2 / 20.7       | 19 / 25     | 13.4 / 21.7                    | 6.9 / 3.9           | 163 / 41            |

The CPU and delay columns are 30 models in one process, 10 of them fed 200 KiB/s each for 30 s. Memory,
CPU and loop delay p99 are close to what the spec quotes; the 671 ms worst case of run 1 did not repeat.
Parser throughput is lower: 14 to 33 MiB/s here against the spec's 23 to 125, on a different corpus and a
busy machine.

### Startup queries of the agent CLIs (`scripts/dev/bench/cli-queries.mjs`)

Each CLI three times with the terminal's replies and three times without, in an empty folder, nothing
typed, 15 s per run, load average about 9. Claude Code ran with remote control off and Codex with its
update check off. "UI drawn" is the first moment with five non-blank rows, median of three.

| CLI                 | queries in every run                                      | only when answered                              | queries sent at | UI drawn, answered / unanswered |
| ------------------- | --------------------------------------------------------- | ----------------------------------------------- | --------------- | ------------------------------- |
| Claude Code 2.1.347 | `CSI c`, `OSC 11`, `CSI ? u`, `CSI > q`                   | DECRQM, `CSI t`, a graphics query (`APC G a=q`) | 610 to 845 ms   | 666 / 706 ms                    |
| Codex 0.174.0       | `CSI c`, `CSI 6 n`, DECRQM, `OSC 10`, `OSC 11`, `CSI ? u` | none                                            | 12 to 14 ms     | 24 / 273 ms                     |
| `agy` 1.5.30        | DECRQM, `OSC 11`, `CSI ? u`                               | none                                            | 140 to 180 ms   | 157 / 148 ms                    |

- All three drew with nobody answering. Codex draws about 250 ms later without answers.
- Claude Code's queries arrive in the 200 ms after its first five rows, not before them. No CLI sent a
  query after its first second.
- `agy` 1.5.27, measured the same day before it updated itself, also sent `CSI c`, `CSI > c` and `CSI > q`.
  The spec's "1.3 s slower without answers" did not reproduce.
- `agy` was measured up to its "Do you trust the contents of this project?" prompt, not its main screen.
- The table leaves out `OSC 7501 ; ?`: the run above did not look for it. The recordings below show that
  Claude Code and `agy` send it at startup.

The first 15 s of each CLI's output is committed in `tests/fixtures/cli-startup/`
(`scripts/dev/bench/record-cli-startup.mjs`).

### Replaying the ring (`scripts/dev/bench/ring-fidelity.mjs`)

The real `RingBuffer` (256 KiB) replayed into a fresh xterm, against an xterm that saw every byte, about
770 KiB of output per case. The result does not depend on the machine.

| case                                              | rows that differ (of 40) | cursor | buffer after replay             |
| ------------------------------------------------- | ------------------------ | ------ | ------------------------------- |
| shell output                                      | 0                        | same   | normal                          |
| full screen, repaints every row                   | 0                        | same   | normal                          |
| full screen, draws once then updates one row      | 39                       | same   | normal                          |
| alternate screen: shell output                    | 0                        | same   | **normal**, should be alternate |
| alternate screen: repaints every row              | 0                        | same   | **normal**, should be alternate |
| alternate screen: draws once then updates one row | 39                       | same   | **normal**, should be alternate |
