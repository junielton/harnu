# The performance contract (T698)

A keystroke and its echo used to cross two JavaScript threads: the renderer thread and the Electron main thread.
Since the PTY host process and the data port (P14) the echo no longer crosses main, but the renderer thread
still handles every key, and main still serves everything around the terminals. Anything that holds the renderer
thread freezes typing in **every** session, not just the one doing the work, and a main thread that is held
still delays opening a session, hibernation and every UI fed by main. This has shipped several times (BUG-117, BUG-240, BUG-261, BUG-262, BUG-265, BUG-266), each time from a feature that was
correct, tested and reviewed, and whose cost only showed at real scale.

This page is the contract that keeps it from shipping again. Until now the contract existed only as rule
numbers (`P1`, `P3`, `P4`, `P8`, `P9`) cited in the stall monitor and the perf suite (T697). Every rule below
has a number, a one-line rule, the measurement that made it necessary, how it is checked, and what an agent
adapter (T545, spec `docs/specs/T545-agent-adapter-layer.md` §5.12, "Runtime cost") must do to comply. Section
numbers written "spec §5.x" below refer to that spec.

**Why it lives here.** `docs/dev/` already holds the two pages that implement it: [`perf-suite.md`](perf-suite.md)
(the stall monitor and the scale-fixture suite, T697) and [`spawn-runner.md`](spawn-runner.md) (BUG-266). A
spec under `docs/specs/` describes one change and is frozen once it lands; this contract binds every future
change, so it sits with the developer docs it is enforced by, and the specs link to it.

**Status words used below.**

- _Enforced_: a test, CI job or gate fails when the rule is broken.
- _Observed_: the app measures and names violations (the System Monitor), but nothing fails a build.
- _Not checked yet_: the rule stands, but no test or monitor catches a violation. Review is the only guard.

## The rules

### P1 · No task over 50 ms on the main thread or the renderer thread

**Rule.** No uninterrupted busy run of 50 ms or more on the Electron main thread or the renderer thread,
whether it is one long task or a flood of short ones that never lets the loop go idle.

**Why.** At 50 ms a held key visibly stutters. BUG-240 (2026-11-02, packaged AppImage, one waiting session):
the main thread was busy 8.3 s of 15.3 s, stalled 116 times over 16 ms and 20 times over 100 ms, and lost
about 27 % of key repeats, almost all of it inside the synchronous part of `child_process.spawn`. BUG-261:
a background reader probed every project directory per session (879 directories on the reporting machine)
and held the main thread for about 20 s of every minute, as tens of thousands of tiny `fs.access`
completions, none of them long on its own. BUG-117: Kokoro voice synthesis ran ONNX inference on the
renderer thread and froze every session's terminal for each utterance.

**Threshold.** `STALL_THRESHOLD_MS = 50` in `src/shared/stall-core.ts` (the System Monitor also buckets
stalls at 100 and 250 ms, `STALL_BUCKETS_MS`). The perf suite adds a second limit per job run,
`CPU_BUDGET_MS = 250` (`tests/perf/support/harness.ts`): a job that yields between every await never has a
50 ms task, yet can still burn seconds of the thread, which is the BUG-261 shape.

**How it is checked.**

- _Observed_ in the app: the stall monitor (`src/main/monitor/`, `src/renderer/src/lib/stall-observer.ts`)
  records every stall on both threads to `stalls.jsonl` and the System Monitor's Responsiveness section.
- _Enforced_ in CI: the `perf` job (`npm run test:perf`, `tests/perf/scale.perf.ts`) runs every periodic
  main-process job and fleet-wide renderer computed on the reference fleet (P8) with the same busy-run probe
  the app uses, and fails on a busy run over 50 ms or a run over 250 ms of CPU.
- _Enforced_ for boot: `tests/perf/cold-boot.perf.ts` keeps the p99 event-loop delay under 50 ms while the
  boot scan runs, and an IPC-shaped probe answers within 100 ms throughout.

**An adapter must** keep every synchronous segment of its own code (event parsing, discovery, hook handling,
protocol decoding) under the budget at reference scale, yield in long loops, and add a perf case for any job
whose cost grows with the fleet. Heavy computation goes to a worker, never onto either thread.

### P3 · Every periodic job has a perf decision

**Rule.** Every `setInterval` in `src/main` is either measured by a perf case or listed with the written reason
it is not measured yet.

**Why.** The jobs that froze typing (BUG-261's Your move gate tick and mid-turn sweep, BUG-262's renderer
fleet recomputes) were periodic background work that nobody had measured at scale. A list of measured jobs
that someone has to remember to update rots; a test that fails on a new timer does not.

**How it is checked.** _Enforced_: `tests/perf/timer-coverage.perf.ts` (in the `perf` job) counts the timers in
each file under `src/main`. A new timer, or a second one in a listed file, fails until the same diff either
adds a case to `tests/perf/cases.ts` (`COVERED`) or lists the file in `UNCOVERED` with a reason. Timers whose
cost cannot grow with the fleet are listed as such (`updater.ts`, `usage.ts`, `claude-status.ts` and others).
A per-job registry is planned to replace the file-level list; it does not exist yet.

**An adapter must** declare each periodic job it starts (a drift watcher, a discovery poll, a protocol
keep-alive) in the same diff, with a perf case if its cost depends on the number of sessions, folders or
transcripts. Prefer events to polling: an adapter that needs no timer needs no decision.

### P4 · A job's cost grows no faster than the fleet

**Rule.** Each job is measured by its filesystem calls and wall time, and its cost may not grow faster than the
data it works on: no loop inside a loop over the fleet.

**Why.** BUG-261 was a quadratic: one probe of every slug for every session. At the size of a small test
fixture it was invisible; at 879 directories it was 20 s a minute. A timing alone cannot catch this reliably
on a shared CI runner (an async job's timing swings by 4x between identical runs), but a call count is exact.

**Threshold.** `GROWTH_TOLERANCE = 1.5` (`tests/perf/support/harness.ts`): each case runs at 0.25x and 1x of the
reference fleet, and fails when its filesystem calls, its reads of fleet fields, or (when it has no counter)
its time grow more than 1.5x faster than the fixture. Time ratios are only read above `NOISE_FLOOR_MS = 8`;
filesystem ratios above `FS_FLOOR = 200` calls. These rules are pinned by `tests/perf/growth.test.ts`.

**How it is checked.** _Enforced_ in the `perf` job: `tests/perf/support/fs-counter.ts` counts every `fs` and
`fs.promises` call a job makes, and the harness compares the two sizes. Raising the floor or the tolerance is
not how to fix a failing case.

**An adapter must** keep discovery and lookups incremental (see P11 and P12), and give every job that touches
the filesystem a perf case so its call count is on record.

### P8 · Everything is measured on the reference fleet

**Rule.** Performance is judged against a fixed, generated reference fleet the size of a real heavy user's, not
against a toy fixture.

**Why.** Every bug in this contract passed its own tests on small fixtures. The reference scale is what the real
fleet measured on 2026-11-11 (the input-lag investigation behind BUG-261 and BUG-262).

**Threshold.** `REFERENCE_SCALE` in `tests/perf/support/scale-fixture.ts`: 1,000 slugs, 10,000 transcripts,
2,000 known sessions, 60 worktrees, 50 open missions, 15 live sessions. It is built in a temp dir,
deterministically, and never committed.

**How it is checked.** _Enforced_: every case in the `perf` job (`scale.perf.ts`, `fleet-store.perf.ts`,
`fleet-palette.perf.ts`, `cold-boot.perf.ts`) runs on this fixture. A case that sets
`fixture: { copilot: true }` also gets a Copilot CLI session store (T545 D8): 10,000 sessions under
`session-state/<id>/`, 15 of them holding a lock, spread over the worktrees. Every other case builds the
Claude fixture exactly as before. A case that sets `fixture: { antigravity: true }` gets Antigravity
conversations (T545 E10): 10,000 bound to Harnu, a `brain/<id>/` folder for all but every 10th, and 15 held by
a launched row. That is above what the app holds (it keeps at most 4,096 bound conversations per client,
`own-session-ledger.ts`). A case that sets `fixture: { codex: true }` gets Codex threads (T545 F11): 10,000 as
`thread/list` answers them, 15 of them live. They are not on disk: Codex reads its own store, and a scripted
app-server (`tests/fakes/codex-server.ts`) answers for it. `scripts/perf/reference-fleet.mjs` runs the suite at a pinned commit, folds
several runs into medians, and compares two folds (`--compare`).

**An adapter must** be measured on the reference fleet before its feature flag is lifted (spec §5.12, plan
item D8): its task times, how often it runs, and what its cost scales with. That needs the fixture to generate
the adapter's own session store as well; extending it is part of the adapter's work. The Claude adapter must
match today's numbers.

### P9 · A stall names its owner

**Rule.** When a task breaks P1, the app says what it was: an IPC channel, a timer, a store action, a
component, or a sampled stack.

**Why.** BUG-261 took a separate investigation (CPU profiles of the packaged app) to find, because the app
could only say "typing is slow". With an owner on every stall, the cost is found in minutes.

**How it is checked.** _Observed_: on the main thread, `withOwner` wraps every IPC handler (`ipc:<channel>`)
and interval callback (`timer:<name>`) at startup (`src/main/monitor/stall-owner.ts`), and a watchdog worker
samples the stack of a stall nobody owns (`stall-watchdog.ts`). On the renderer, Pinia actions
(`store:<id>.<action>`), component renders (`component:<Name>`) and preload IPC event callbacks
(`event:<channel>`) are owners (`stall-observer.ts`). The decisions are unit tested
(`src/shared/stall-core.ts` and its tests). The monitor's own cost is held under 1 % of each thread,
_enforced_ by `tests/perf/monitor-overhead.perf.ts`.

**An adapter must** run its work under an owner that names the adapter, so a stall from a second provider is
never reported as Claude's or as unowned. The scheme is `adapter:<provider>.<job>` with the owner kind `job`
(ADR-0028 §10): for Copilot, `list`, `boot-watch`, `hook:<event>` and `headless-parse`; for Antigravity,
`list`, `boot-watch`, `hook:<event>`, `launch` and, on Windows, `hook-check`
(`tests/stall-owner-adapter.test.ts`, `tests/antigravity-hook-check.test.ts`); the own-session ledger adds
`boot-check` and `ledger-save`; for Codex, `list`, `events`, `launch`, `boot-watch`, `hook:<event>` and
`headless-parse`. Each Antigravity job
has a perf case in `tests/perf/antigravity-cases.ts` (T545 E10):

| Case                                | Owner                              | Runs                 |
| ----------------------------------- | ---------------------------------- | -------------------- |
| `main/antigravity-sessions-refresh` | `adapter:antigravity.list`         | every 30 s           |
| `main/antigravity-first-listing`    | `adapter:antigravity.list`         | once at start        |
| `main/antigravity-boot-watch`       | `adapter:antigravity.boot-watch`   | once per launch      |
| `main/antigravity-hook-burst`       | `adapter:antigravity.hook:<event>` | once per hook event  |
| `main/antigravity-launch-prep`      | `adapter:antigravity.launch`       | once per launch      |
| `main/antigravity-hook-check`       | `adapter:antigravity.hook-check`   | once per app run     |
| `main/antigravity-ledger-load`      | `ledger:own-sessions.load`         | once at start        |
| `main/antigravity-boot-prune`       | `adapter:antigravity.boot-check`   | once at start        |
| `main/antigravity-ledger-note`      | `adapter:antigravity.ledger-save`  | per new conversation |

The first listing is boot work with its own file (`tests/perf/antigravity-first-listing.perf.ts`), judged by its
busy run only. The last three are the own-session ledger (`own-session-ledger.ts`, T545 E5), run at its cap of 4,096
conversations. Its file holds every client, so reading it names no adapter.

The Codex jobs are in `tests/perf/codex-cases.ts` (T545 F11):

| Case                          | Owner                          | Runs                                |
| ----------------------------- | ------------------------------ | ----------------------------------- |
| `main/codex-sessions-refresh` | `adapter:codex.list`, `events` | every 30 s                          |
| `main/codex-event-burst`      | `adapter:codex.events`         | once per chunk of a server's socket |
| `main/codex-launch`           | `adapter:codex.launch`         | once per launch                     |
| `main/codex-boot-watch`       | `adapter:codex.boot-watch`     | once per launch                     |
| `main/codex-guard-hook`       | `adapter:codex.hook:<event>`   | once per patch, where the hook runs |
| `main/codex-headless-parse`   | `adapter:codex.headless-parse` | no automation runs on Codex yet     |
| none (see below)              | `adapter:codex.events`         | every 5 s, in doubt only            |

`events` holds all that comes in on a session's socket: every frame's parsing, the deltas that are dropped, and
what the kept ones do before the handler returns. What goes on after an awaited answer runs later and has no Codex
owner: a stall there is named by its stack, or not at all. A page of the listing is parsed there and turned into rows under `list`. The owner is set
for a chunk of the socket, not for a frame: the monitor forgets spans under 1 ms, and a flood is many short frames.

The last row is a session's look for what its terminal opened while the connection was down (`lookForMissed` in
`providers/codex/session.ts`). It is repeated 5 s after a look that left something open, until Codex says all, takes
Harnu's settings, or the session moves on or closes. Each look asks that session's own server for its open threads, and for
one or two answers more on each thread Harnu does not know yet: a few small frames, parsed under `events`, which
`main/codex-event-burst` covers with thousands. It has no cap and no backoff on purpose. Until it ends, a model may answer in the
operator's place in a conversation there, and a longer wait makes that time longer.

An owner times the synchronous part of a segment only (`withOwner`): the `hooks.json` parse inside a launch or a
refresh sits after an `await` in the shared config reader, so a stall there is named by the sampled stack.

### Numbers not cited anywhere: P2, P5, P6, P7

The code cites P1, P3, P4, P8 and P9 only. No file in the repository, its project memory or the T697 pull
request (#272) records what P2, P5, P6 and P7 said. They are left unassigned rather than reconstructed; a
future rule may take one of them only with its own entry on this page.

### P10 · No synchronous I/O after boot

**Rule.** No synchronous `fs` call and no synchronous child-process call on the main thread outside boot and
quit.

**Why.** A synchronous call blocks the thread for as long as the disk or the child takes, which the thread
cannot bound. BUG-240 and BUG-266 measured the synchronous part of `child_process.spawn` alone at 7 to 14 ms
median and up to 374 ms in the live app (`spawn-runner.md`).

**How it is checked.** _Not checked yet_ as a rule of its own: no gate rejects a `readFileSync` added to a
runtime path. P1 catches the ones slow enough to stall at reference scale, and P11's gate removes the
synchronous child-process calls from `src/main` entirely.

**An adapter must** use `fs.promises` for every read and write after boot, including reading a provider's
config file (spec §5.13).

### P11 · One spawn runner

**Rule.** Every child process goes through the shared spawn runner (`src/main/spawn-runner.ts`: `runFile` and
`spawnChild`, with a concurrency limit per lane), which hands the fork to a helper process. Nothing else in
`src/main` imports `child_process`.

**Why.** BUG-266: `spawn()` is a `fork()` of the calling process, and its cost grows with the parent's memory.
In the packaged app one `claude -p` held the main thread for 374 ms and one git probe for 267 ms; handing the
call to a helper costs the main thread about 0.1 ms (`spawn-runner.md`). BUG-240 was the same cost multiplied
by a storm of git calls.

**How it is checked.** _Enforced_: `tests/spawn-runner-no-direct-spawn.test.ts` fails on any `child_process`
import in `src/main` outside `spawn-runner.ts` and `spawn-helper.ts`; `tests/gh-runner-no-direct-spawn.test.ts`
does the same for `gh` outside `gh-runner.ts`; `tests/perf/spawn-issue.perf.ts` (in the `perf` job) times
20 spawns at the main process's size and fails if forking from the calling thread comes back. The PTY path is
not part of the runner: `node-pty` runs in the PTY host process, a utility process of its own
([ADR-0029](../adr/0029-pty-host-process.md)), so its forks never block main; P14 is the rule for what a key
does on that path.

**An adapter must** never import `child_process`. A provider CLI probe, a `-p` run or a protocol client process
goes through `runFile` or `spawnChild`. `launch`, `resume` and `fork` return a process spec and do not own the
PTY (spec §5.12, "Ready to leave the main thread").

### P12 · Probes are cached per CLI version

**Rule.** A capability probe of a provider CLI (spec §5.11) runs once per installed CLI version, never per
session and never per tick, and its result is cached.

**Why.** A probe is a child process (P11) and usually a slow one. Run per session or per tick it repeats the
BUG-240 spawn storm, multiplied by the number of providers.

**How it is checked.** `tests/claude-probe.test.ts` (T545 C7) checks the Claude adapter's probe
(`src/main/providers/claude/probe.ts`): concurrent and repeated probes in one boot run the CLI once, a later boot
with the same binary and version reads `<userData>/provider-manifests.json` back and runs nothing, and a new
version probes again. The help runs go through the spawn runner and the file is read and written with async I/O.

**An adapter must** key its probe cache by the CLI's resolved path and version, refresh it only when the version
changes or on an explicit user request, and read "installed" from that cache (spec §5.14: opening the client
picker runs no process).

### P13 · Discovery is incremental, and lookups go through the fleet index

**Rule.** Listing sessions and discovering external sessions work from what changed, never a scan of the whole
session store on each call. Resolving a session by id uses the id-to-transcript index, never a directory probe.

**Why.** BUG-261 was a directory probe per lookup. Its fix is `createTranscriptLocator`
(`src/main/transcript-locator.ts`, shared through `src/main/fleet-index.ts`): the fleet model answers for
every session it lists, one listing of every slug builds an id-to-slug index for the rest, and found and missing
ids are remembered. Lookups are keyed `provider:nativeId`. The Copilot listing keeps an index per store root
(`src/main/providers/copilot/session-store.ts`, T545 D8): one directory listing per call, a full read only of a
new session, and a size-and-time check of the newest 1,000 plus a rotating tenth of the rest. Measured on the
reference fleet (10,000 Copilot sessions, 2026-12-11, medians of 3 runs, `docs/studies/T545-D8/copilot-index.folded.json`):
3,801 fs calls and 57 ms of CPU per 30 s tick, against 31,001 and 643 ms for the listing before the index
(`copilot-before-index.folded.json`, the same cases over the old `session-store.ts`). The first listing after
start still reads the whole store once: 51,001 fs calls and about 1 s of CPU (all threads) at 1×. Done in one
go, its worst busy run was 32 ms at 1× and 68 ms at 0.25×, over the 50 ms limit (`copilot-index-3.jsonl`, load
average 14). Every listing now works in batches (`runInBatches`): at most 200 sessions and 16 ms each, with an
8 ms pause so the loop goes idle in between. A listing that lands while one runs waits for it and for one
follow-up refresh, shared by every such call, so a session started during the first fill is in its answer.
Measured 2026-12-12 (medians of 3 runs, `copilot-fill.folded.json`): the first listing's worst busy run is
6.0 ms at 1× and 6.0 ms at 0.25×, with 51,001 fs calls, 1,021 ms of CPU and 730 ms of wall time at 1×, so the
sessions fill in under a second after start (`main/copilot-first-listing`, `tests/perf/copilot-first-listing.perf.ts`).
Those runs were taken at f41ad9cd, before the branch was rebased; b523f8de, merged in 8c8fc43a, holds the same
`session-store.ts`. The batches cost the 30 s tick some CPU and save it its busy runs: an A/B at c285872e, the
same cases with and without them (`copilot-tick-batched.folded.json` against `copilot-tick-one-go.folded.json`,
the latter with `session-store.ts` overlaid from 3c57e085, the last commit before the batches; medians of 3, run
one after the other), put the tick at 3,801 fs calls either way, 75 ms of CPU and a worst busy run of 3.8 ms
batched against 56 ms and 16 ms in one go. In the same A/B the first listing without batches reached 74 ms at
0.25× in one run (`copilot-tick-one-go-1.jsonl`). Every run's meta records `exitCode` 1 because
`cold-boot.perf.ts` fails on the measuring Mac in every run, at the baseline commit too, and passes on CI; no
Copilot case failed in a batched run. BUG-265 was the renderer form of the same mistake: one event for one session re-ran every
computed that reads the fleet.

**How it is checked.** _Enforced_ through P4 for every job that has a perf case (the locator is driven by
`tests/perf/cases.ts`), and for the renderer by `READS_PER_EVENT = 64` (`tests/perf/store-cases.ts`): one
session event may cost at most 64 reads of session fields, at both fixture sizes. A job with no perf case is
_not checked yet_.

**An adapter must** watch or tail its provider's session store instead of rescanning it, and resolve ids through
the fleet index with its provider-qualified key (spec §5.5). In the renderer, per-session verdicts use
`lib/keyed-computeds.ts`, one cached computed per session.

A server-shaped adapter subscribes only to the event types it maps (for OpenCode 2, `GET /api/event?types=…`),
so token streaming in another session on the same server never wakes the main thread (T543 spike,
[ADR-0028](../adr/0028-agent-adapter-seam.md) §10).

### P14 · A key's echo waits neither for the coalesce timer nor for main

**Rule.** An operator key's echo reaches the terminal without waiting for the output coalesce timer (within the
fast window the key opens, S-2) and without waiting for the Electron main thread. Every PTY runs in the PTY
host, a utility process (`src/main/pty-host/`, [ADR-0029](../adr/0029-pty-host-process.md)). Main hands each
window document a `MessagePort` to that host, the data port: the key goes from the renderer to the host, and
the output comes back, over that port. Main keeps the output copy and a note of each write, but nothing on the
echo's path.

**Why.** Before the host and the port, an echo waited for the 16 ms coalesce and for whatever main was doing:
on 2026-12-14, with ten streaming shells, the key-to-echo gap had a p95 of 72.4 ms and a floor of 16 ms
(`perf-suite.md`, "Keystroke-to-echo baseline"), and main was stalled 7 % of 5.6 h of real use (9,522 stalls of
50 ms or more). After the port, with main looping 500 ms every second, the p95 of the keys sent inside a stall
was 12 to 27 ms, and never above the quiet run's p95 of 58 to 71 ms (`perf-suite.md`, "Keystroke-to-echo after
the data port").

**Threshold.** Two limits, both part of the rule.

- The coalesce is skipped only inside the window an operator write opens for its PTY
  (`KEY_WINDOW_MS` = 100 ms, `KEY_WINDOW_BYTES` and `KEY_WINDOW_SENDS`, `src/main/pty-flush.ts`); a flood or a
  held key falls back to the timer.
- The echo does not wait for a busy main only while that PTY has less than `COPY_PAUSE_BYTES`
  (`src/main/pty-host/core.ts`, 8 MiB) of output copy that main has not acknowledged. Past it the host pauses
  that PTY until main catches up, as it is meant to.

The rule holds while the link is active. With `HARNU_PTY_PORT=0`, with `HARNU_PTY_HOST=0`, in the window before
a new document's link is active, and after a link was dropped (a cutover that did not finish in 10 s, a lost
host), keys and echo go through main as in S-3b-2.

**How it is checked.** _Enforced_ for the two halves in CI: `tests/pty-echo-fast-path.test.ts` and the
fake-clock case `tests/perf/echo-latency.perf.ts` (with 0, 10 and 30 other PTYs streaming, none of 200 echoes
waits for the coalesce timer), and `tests/pty-host-port.test.ts::echo does not wait for a busy main thread`
(the real host core and a real shell in a Worker, the test thread playing main and looping 500 ms after the
cutover: the echo arrives before the loop ends, in under 250 ms, and main still gets the output copy and a note
for every write). _Observed_, by hand, on a packaged build: `scripts/dev/echo-latency-live.mjs` fails unless the
link is active, then types 200 keys with main idle and 200 with main looping 500 ms every second, and the p95
of the keys sent inside a stall may exceed the quiet run's by at most 20 ms. It does so with ten streaming
terminals hidden and again with them on screen, and fails if a hidden one was sent to the window. Its numbers are
in `perf-suite.md`, "Keystroke-to-echo after the data port" and "after hiding". No CI job runs it: it needs a
packaged build, a window and a quiet machine.

**An adapter must** run its terminal through the PTY host and write to it through `window.api`, so the key
takes the port; it must not put work on the path between a key and `pty.write`, and anything main wants to
know about a write goes in the host's note after the fact (`applyWriteNote`).

## How to use this page

- **Adding a periodic job or a fleet-wide computed:** add a perf case (P3, P4) and run `npm run test:perf`.
- **A case fails:** fix the job. Do not raise a threshold. If the fix belongs to a separate card, list the
  case in `tests/perf/support/known-offenders.ts` with that card; the list is empty today.
- **Changing a rule or a threshold:** change this page in the same pull request as the code, and cite the
  measurement that justifies the new number.
- **Writing an adapter (T545):** every rule above applies from its first line of code, and its flag stays
  down until it has been measured on the reference fleet (P8).
