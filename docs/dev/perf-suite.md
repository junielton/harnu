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
