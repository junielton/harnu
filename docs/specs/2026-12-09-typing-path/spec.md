---
status: approved
tier: complex
prd: docs/prds/T696-typing-path.md
adr: docs/adr/0029-pty-host-process.md
---

# Typing never waits for background work

## Problem

A keystroke and its echo cross two JavaScript threads: the renderer thread and the Electron main thread
(`docs/dev/performance-contract.md`). Every PTY lives on the main thread (`src/main/pty.ts`, 2,220 lines,
imported by 20 main modules), next to the transcript watcher, missions, Your move, cleanup, containers, the
scheduler and the MCP server. Any of them holding the main thread freezes typing in every session at once.
This has shipped six times (BUG-117, BUG-240, BUG-261, BUG-262, BUG-265, BUG-266); each fix removed one
offender, none removed the shared thread.

Measured on 2026-12-09 on the operator's machine (20 cores, i5-14600KF), or read in the code that day:

- **Main is the larger source of typing delay.** The stall monitor (T697) logged, over 5.6 h of real use,
  9,522 main-thread stalls of 50 ms or more, 1,461 s in all (7 % of the time; p50 100 ms, p99 917 ms,
  83 over 1 s), 87 % of them with no owner attributed. The renderer logged 7,498 (984 s, 5 %), led by
  `SidebarFolder` and `SidebarTreeFolder`. A keystroke that lands in a main stall waits for it to end.
- Main coalesces each PTY's output on a 16 ms timer (`COALESCE_MS`, `src/main/pty.ts`), so an echo can wait
  up to one extra frame. Keystroke-to-echo latency itself has not been measured.
- Main sends every session's output to the renderer, visible or not, and every detached terminal keeps a
  live xterm that parses it (`src/renderer/src/lib/session-host.ts`, scrollback 10,000). At the headless
  parser's measured 10 to 120 MB/s, 30 hidden terminals streaming 50 KiB/s each cost the renderer an
  estimated 12 to 146 ms of parsing per second.
- **A screen model per PTY is affordable off the renderer.** One Node process holding 30 headless xterms
  (`@xterm/headless` 6.0.0), 10 of them fed 200 KiB/s each, used 11 to 20 % of one core with event-loop
  delay p99 under 7 ms (worst 88 ms). Memory per model plateaus at about 4 MB with 2,000 lines of scrollback
  (SGR-heavy output 6 MB) and 9 to 14 MB with 5,000. The machine was in use during the run (load average 6
  to 8), so throughput varied from 23 to 125 MB/s between runs.
- **Replaying the 256 KiB ring is not enough to restore a hidden screen.** Replayed into a fresh xterm, the
  ring gave the same visible screen as a continuous terminal for shell output and for full-screen programs
  that repaint broadly, but lost 39 of 40 rows for a full-screen program that draws once and then updates
  one row, and every alternate-screen case came back in the normal buffer.
- **Agent CLIs query the terminal at startup and do not block on silence.** Claude Code 2.1.341, Codex 0.174
  and Antigravity (`agy`) each sent device-attribute, colour and keyboard-protocol queries in their first
  2 s (Codex also a cursor-position query), none after their UI was up, and all three drew their UI with
  nobody answering. `agy` was 1.3 s slower to draw without answers (one run each, not repeated). The
  headless xterm answered cursor position, device attributes and DECRQM, but not the colour (OSC 10, 11),
  keyboard-protocol (`CSI ? u`) or version (`CSI > q`) queries.
- Backpressure is per terminal and partial: the renderer pauses a session PTY at 1 MiB unacknowledged and
  resumes at 256 KiB (`HIGH_WATERMARK` / `LOW_WATERMARK`, `session-host.ts`). An agent terminal, which starts
  before any pane mounts (`createTerminalPty`, `src/main/pty.ts`), is paused only by its screen model's
  backlog (4 MiB, resumed at 1 MiB, T480). An operator's helper shell (`HelperPane.vue`) has no backpressure.
- `src/main/pty.ts` uses node-pty through a narrow surface: `spawn` (twice: the first spawn and the
  sideload retry), and on the handle `write`, `resize`, `kill`, `pause`, `resume`, `pid`, `onData` and
  `onExit`. The foreground process name is read from `/proc` by pid, in main.
- Already off the main thread: child processes, through the spawn runner and its `utilityProcess` helper
  (`src/main/spawn-runner.ts`, BUG-266); the usage scan and the stall watchdog, in `worker_threads`. Only an
  attached terminal holds a WebGL context (`src/renderer/src/lib/terminal-gpu-renderer.ts`, BUG-267).
- Main keeps a 256 KiB replay ring per PTY with byte offsets (`RING_CAP_BYTES`, `src/main/pty-ring-buffer.ts`)
  and a headless xterm per agent terminal with a single-answerer rule for terminal queries
  (`src/main/terminal-screen.ts`). `isOperatorKeystroke` (`src/shared/operator-input.ts`) already tells a
  typed key from xterm's automatic replies.

The design this spec builds on (a design study on 2026-12-09, no measurements): PTYs live in a separate
process with a headless emulator per PTY; hidden output is dropped only after that emulator has read it, a
snapshot is restored on reveal, and the emulator answers the terminal queries of a hidden pane, one answerer
per chunk decided when the chunk arrives. Echo is sent at once after a keystroke, output in flight is capped
with a reserve for interactive output, and a slow PTY process that still owns live sessions is never killed
on a timeout alone.

Request atoms, from the operator in this conversation and from the cards this spec unifies:

- R-1 Typing in a terminal must not freeze or lag, including with several panes visible.
- R-2 PTYs leave the main thread for a process of their own (T696, PTY host).
- R-3 Background services leave the main thread (T696, services host).
- R-4 Background terminals stop parsing continuously, and fleet classification moves off the renderer
  thread (T696, renderer).
- R-5 An event-loop guardrail with a budget that fails CI (T696, guardrail).
- R-6 The decision to stay on Electron is recorded in an ADR (T696).
- R-7 Hidden terminals get no output delivery, with an activity notice and a restore on reveal (T882).
- R-8 Small output right after a keystroke is sent at once instead of waiting for the coalesce (T883).
- R-9 A global output credit with an interactive reserve, so busy panes cannot starve the typed-in one
  (T884).
- R-10 The WebGL context budget is checked for multipanel (T885).
- R-11 Every change follows the performance contract.
- R-12 Take what applies from the design study: a versioned PTY-host protocol and operation-count perf cases.
- R-13 Harnu will soon run other agent CLIs in its PTYs (Codex, Antigravity): nothing here may assume
  Claude Code's terminal behaviour.
- R-14 Measure instead of guessing, and decide from the numbers.

Words used below:

- **PTY host**: the `utilityProcess` that S-3 creates. It runs node-pty, the output coalescing and the output
  byte offsets for every PTY; from S-5 it also keeps a screen model per PTY.
- **Remote PTY**: the handle `src/main/pty-host/client.ts` returns in main. It has node-pty's surface
  (`write`, `resize`, `kill`, `pause`, `resume`, `pid`, `onData`, `onExit`), so `src/main/pty.ts` keeps its
  logic and its exports and only changes where it gets its PTYs from.
- **Output copy**: every chunk the PTY host flushes, with its byte offset, sent to main. Main feeds it to what
  it feeds today (the replay ring, the agent-terminal screen models, the terminal registry, the activity
  stamp), so main keeps all its bookkeeping; only the keystroke and the renderer's copy stop going through it.
- **Data port**: the `MessagePort` between the renderer and the PTY host that S-4 adds.
- **Renderer channel**: how output reaches the renderer: the `pty:data` IPC through main until S-4, the data
  port after.
- **Operator key**: a write that comes from the operator's keyboard: what xterm hands to `onData` for a key
  or an IME commit, and what the terminal keymap (`src/renderer/src/lib/terminalKeymap.ts`) writes for a key
  chord; never a paste and never an automatic reply (S-2).
- **Fast path**: output sent at once after an operator key instead of waiting for the 16 ms coalesce (S-2).
- **Consumer**: a renderer xterm that writes a PTY's output: an attached or detached session host, a helper
  pane, or an adopted agent pane. The prompt-injection gate and submitter read output but are not consumers:
  they have no xterm of their own and answer no query.
- **Screen model**: a headless xterm (`@xterm/headless`). Main keeps one per agent terminal today
  (`src/main/terminal-screen.ts`, 2,000 lines of scrollback) and keeps it. From S-5 the PTY host keeps its
  own per PTY, for hidden terminals.
- **Delivery set / hidden**: the PTY ids the renderer needs output for, each with `answers`: true when a
  consumer is mounted and answers that PTY's queries. A PTY is in the set when it has a consumer on screen,
  when its prompt is being injected or submitted (from arming the injection gate until the submitter
  settles), or when it is in screen mode. A PTY outside the set is hidden. A PTY the renderer asked to create
  is delivered until the host applies a set whose `rev` is at least the `rev` the renderer stamped on its
  create, which main passes to the host inside `spawn`; a PTY main created on its own (an agent terminal, a
  background session) starts hidden.
- **On screen**: the session keys a session host shows, which the renderer already pushes to main over
  `pty:setOnScreen` (tabs shell S-2). Main keeps it: hibernation reads it.
- **Bytes in flight**: bytes sent to a consumer that acknowledges and not yet acknowledged (S-6).
- **P1, P3, P11**: rules of the performance contract (`docs/dev/performance-contract.md`).

## Goals

- G-1 Once S-4 ships, a keystroke's echo never waits for main-thread work, whatever runs in the background.
- G-2 Once S-5 ships, a terminal nobody sees costs the renderer nothing, and comes back on screen with the
  same visible rows, cursor and terminal modes a continuous terminal would show. Its scrollback is exact when
  the reveal is a suffix; after a snapshot it holds the model's last 10,000 lines, as many as the consumer
  keeps (D-7), so a shell, Codex or `agy`, which have no transcript, lose no more history than a visible
  terminal does.
- G-3 Every change is guarded in CI by a deterministic test or perf case. The real keystroke-to-echo time is
  measured on a packaged build before S-2, after S-4 and after S-5, and the S-4 run is gated under a loaded
  main thread (AC-22).
- G-4 Every rule holds for Claude Code, Codex and `agy`, and is tested against each (R-13).

**Non-goals:**

- NG-1 No Web Worker for fleet classification: BUG-265 already made the fleet computeds O(1) per session
  event (its perf cases in `tests/perf/store-cases.ts`); S-5 removes the background terminal parsing (R-4).
- NG-2 No new stall monitor: T697 already shipped it (`src/main/monitor/`,
  `src/renderer/src/lib/stall-observer.ts`) with its CI `perf` job; this spec adds cases to that job and
  reports the PTY host's own stalls into it (AC-15) (R-5).
- NG-3 No PTY daemon that survives an app quit. The protocol is versioned so that option stays open (R-12).
- NG-4 No rewrite in Rust or Tauri, and no other UI runtime (R-6).
- NG-5 No change to how a renderer crash is handled beyond what replay already does today.
- NG-6 No services host in this spec unless D-5 says otherwise (R-3). The sidebar's renderer stalls are a
  card of their own, not this spec.
- NG-7 Main's bookkeeping does not move: the replay ring, the agent-terminal screen models, the terminal
  registry, hibernation, the sideload retry, the exit observers and every MCP terminal verb stay in main,
  fed by the output copy. Moving them is a later spec if a profile asks for it.

**Anti-goals:** a hidden terminal whose program stalls on an unanswered query, or gets a reply a visible one
would not; a revealed terminal that shows a gap, a duplicate byte, a stale query reply or different rows,
cursor or modes than a continuous terminal; a terminal with no consumer that stops because nobody
acknowledges it; an MCP write reported as written to a PTY that had already exited when main posted it; a PTY host killed while it is alive and owns sessions; a PTY host or a shell left running
after Harnu quits or crashes; a PTY-host crash that freezes the window or loses a session without saying so.

## Slices

S-1 and S-2 are small and give the baseline. S-3 and S-4 take the PTYs and the keystroke path off the main
thread, the cause the stall log points at, without moving main's bookkeeping (NG-7). S-5 hides terminals
once the screen model it needs lives in the PTY host. S-6 runs only if the measurement after S-5 asks for it
(D-6). S-7 checks the WebGL budget on the build that hides terminals. Each piece of PTY logic is written
once: S-1 and S-2 in `src/main/pty-flush.ts`, which S-3 moves into the PTY host with its tests. Every new
interval timer under `src/main` gets its entry in `tests/perf/timer-coverage.perf.ts` in the same slice
(P3). Each slice adds its own `CHANGELOG.md` entry when a user can notice its effect. S-3, S-4 and
S-5 change the protocol between three processes and the code under them will have moved by the time they are
dispatched: before each of them is dispatched, a read-only Codex review of that slice against the code as it
is then returns no P1, or its findings are applied as an amendment first.

Who sends what to whom, per phase:

| message                                                      | S-1, S-2 (PTY in main) | S-3 (PTY host, renderer through main) | S-4 on (data port)                            |
| ------------------------------------------------------------ | ---------------------- | ------------------------------------- | --------------------------------------------- |
| output to the renderer, exit after the last output           | main → renderer        | host → main → renderer                | host → renderer                               |
| output copy (every chunk, with its offset)                   | —                      | host → main                           | host → main                                   |
| keystroke, resize, flow pause and resume                     | renderer → main        | renderer → main → host                | renderer → host, and a write note host → main |
| delivery set, reveal, theme, acknowledgement                 | —                      | —                                     | renderer → host (S-5, S-6)                    |
| on-screen set (hibernation)                                  | renderer → main        | renderer → main                       | renderer → main                               |
| spawn, write, resize, kill, pause, resume (main's own calls) | main                   | main → host                           | main → host                                   |

The messages this spec adds or changes. Until S-4 they are Electron IPC channels; from S-4 they travel on the
data port with the same names and payloads, plus `v`, the protocol version. `seq` is always the byte offset
just after the last byte of the chunk; the PTY host owns it from S-3.

| message                           | direction                  | payload                                                                                                          | slice |
| --------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----- |
| `pty:write` (changed)             | renderer → owner           | `id`, `data`, `operator`: true for an operator key                                                               | S-2   |
| `pty:data` (changed)              | owner → renderer           | `id`, `data`, `seq` (as today), `fast`: true when sent by the fast path                                          | S-2   |
| `pty:setDelivery`                 | renderer → host            | `entries`: `{ id, answers }` for the delivery set, sent whenever it changes; `rev`                               | S-5   |
| `pty:reveal` (request and answer) | renderer → host → renderer | request `id`, `fromSeq`, `rev`; answer `kind` (`suffix` or `snapshot`), `data`, `startSeq`, `endSeq`             | S-5   |
| `pty:theme`                       | renderer → host            | the consumer xterm's theme colours, sent on connect before the first `pty:setDelivery` and on every theme change | S-5   |
| `pty:ack`                         | renderer → host            | `id`, `written`: total bytes of that PTY's output the consumer has written                                       | S-6   |
| `pty:ackQuery`                    | host → renderer            | `id`; the renderer answers with `pty:ack`                                                                        | S-6   |

`rev` is one counter in the renderer, raised by every `pty:create`, `pty:setDelivery` and `pty:reveal`.
`pty:setDelivery` and `pty:reveal` travel on one channel in every phase; a create's `rev` reaches the host
inside main's `spawn`. The PTY host ignores a `pty:setDelivery` or a `pty:reveal` whose `rev` is lower than
the last one it applied. The preload adds `operator` as an optional third argument of
`window.api.ptyWrite`, and `window.api.ptySetDelivery`, `ptyReveal`, `ptyTheme`, `ptyAck` and
`onPtyAckQuery`.

### S-1 · Measure keystroke-to-echo latency

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/pty.ts`, `src/main/pty-flush.ts`, `src/renderer/src/lib/session-host.ts`, `tests/pty-flush.test.ts`, `tests/perf/echo-latency.perf.ts`, `tests/perf/support/fake-pty.ts`, `tests/perf/support/fake-clock.ts`, `tests/fixtures/stream-output.mjs`, `tests/fixtures/echo-token.mjs`, `tests/fixtures/cli-startup/claude.txt`, `tests/fixtures/cli-startup/codex.txt`, `tests/fixtures/cli-startup/agy.txt`, `tests/cli-startup-fixtures.test.ts`, `scripts/dev/echo-latency-live.mjs`, `scripts/dev/bench/headless-cost.mjs`, `scripts/dev/bench/cli-queries.mjs`, `scripts/dev/bench/ring-fidelity.mjs`, `scripts/dev/bench/record-cli-startup.mjs`, `docs/dev/perf-suite.md`
- produces: echo-latency-probe, pty-flusher
- consumes: existing:pty-coalescer
- acs: AC-1, AC-2, AC-3

S-1 moves the coalesce-and-flush code of `src/main/pty.ts` into `src/main/pty-flush.ts`, as
`createPtyFlusher(deps)`. `deps` gives `now()`, `setTimer(fn, ms)`, `clearTimer(handle)` and
`onFlush(id, data, seqEnd)`; `onFlush` is where `pty.ts` pushes the ring, stamps `lastActivityAt` and sends
`pty:data`, as `flushNow` does today. The flusher owns each PTY's pending buffer and its next `seq`, and
returns `push(id, data)`, `flush(id)` (synchronous, for the replay, park, destroy, exit and sideload-retry
call sites of `flushNow`), `inject(id, data)` (bytes main adds to the stream, such as the sideload-retry
line), `noteInput(id, at)` (a no-op until S-2) and `drop(id)` (forget a PTY without flushing). It changes no
behaviour: the existing PTY tests pass unchanged, and `tests/pty-flush.test.ts` checks the 16 ms coalesce, the
256 KB burst flush, and that a replay and an exit taken with a pending timer send the pending bytes first.

The echo probe: when the renderer is built with `VITE_HARNU_ECHO_PROBE=1`, `session-host.ts` calls
`performance.mark('harnu-key:<ptyId>:<n>')` on the n-th operator key, and in the write callback of each output
chunk it marks `harnu-echo:<ptyId>:<n>` for each echo token `ESC ] 7777 ; <n> BEL` the chunk contains;
without that variable the code is not compiled in. `tests/fixtures/echo-token.mjs` is the program the
measurement types into: it puts its terminal in raw mode and answers the n-th byte it reads with that token,
which xterm parses and ignores, so each echo is matched to its key by number, not by text. The `scripts/dev/bench/` scripts are the
measurements quoted in the Problem section, kept so they can be rerun. `record-cli-startup.mjs` records the
first 15 s of Claude Code's, Codex's and `agy`'s output in an empty folder, replaces the home path and the
folder name, and writes `tests/fixtures/cli-startup/{claude,codex,agy}.txt`; it needs the three CLIs installed
and signed in, so it runs on a developer machine, never in CI, and the fixtures are committed. Besides the home
path and the folder name it replaces the account email, the organization or workspace name, the host name and
the user name a signed-in banner can print, and it fails, writing nothing, when any line of
`.harnu/private-denylist.txt` (when the file exists) matches the output. `tests/no-client-identifiers.test.ts`
catches only identifier shapes, so a person reads the three files before they are committed, and the step's
report says so. `tests/cli-startup-fixtures.test.ts` fails on an email address, a home path or a host name in them.

The live scripts (`echo-latency-live.mjs`, `webgl-budget.mjs`, `capture-query-replies.mjs`) start the build
with `--inspect=<port>` and never with `--remote-debugging-port`: that flag makes `IS_DEV` true
(`src/main/index.ts`), and dev mode turns hardware acceleration off, so the numbers would come from the DOM
fallback instead of WebGL. They talk to main over the inspect protocol and reach the renderer from there
(`webContents.debugger.sendCommand` with `Input.dispatchKeyEvent` and `Runtime.evaluate`), as
`docs/dev/live-verify-second-instance.md` describes for GPU-sensitive runs. Every report records `is.dev=false`
and the live WebGL context count, which must be above 0 once a terminal is on screen; a run that records
neither is not a measurement.

### S-2 · Send echo at once after a keystroke

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/pty.ts`, `src/main/pty-flush.ts`, `src/main/terminal-ipc.ts`, `src/preload/index.ts`, `src/shared/operator-input.ts`, `src/renderer/src/lib/key-provenance.ts`, `src/renderer/src/lib/terminalKeymap.ts`, `src/renderer/src/lib/session-host.ts`, `src/renderer/src/lib/adopt-pty.ts`, `src/renderer/src/components/HelperPane.vue`, `scripts/dev/echo-latency-live.mjs`, `tests/pty-echo-fast-path.test.ts`, `tests/key-provenance.test.ts`, `tests/operator-input.test.ts`, `tests/perf/echo-latency.perf.ts`, `CHANGELOG.md`
- produces: echo-fast-path
- consumes: echo-latency-probe, pty-flusher
- acs: AC-4, AC-5

`src/renderer/src/lib/key-provenance.ts` decides what an operator key is, at the xterm input boundary. xterm
hands a paste to `onData` inside the `paste` event's own handler, so the module listens to `paste` on the
xterm's textarea (capture phase) and marks a write that arrives during that handler as a paste. The keymap's paste chord calls `term.paste()`
from a clipboard promise, outside that event, so it calls it inside `keyProvenance.pasting(() => term.paste(text))`,
which marks the writes of that call as a paste too. Every other
`onData` write for which `isOperatorKeystroke(data)` is true is an operator key, an IME commit included,
which xterm sends from a zero-delay timer after `compositionend`. The terminal keymap's own writes
(Shift+Enter, word and line deletes) are operator keys too. `isOperatorKeystroke`
(`src/shared/operator-input.ts`) also learns the replies it misses today: DECRQM (`ESC [ ? … $ y` and
`ESC [ … $ y`) and the kitty keyboard flags reply (`ESC [ ? … u`). The places that write to a PTY from the keyboard use it:
`session-host.ts`, `HelperPane.vue` for a plain shell, `adoptTerminal` in `adopt-pty.ts` for an adopted agent
pane, and the keymap's `write` hook.

The input window is a timestamp on the PTY, not a timer, so S-2 adds no timer. An operator key opens a 100 ms
window for its PTY. A key in the second half of an open window extends it once, to 100 ms after that key, so
an echo near the end of a window is not cut off; a window lasts at most 200 ms, so key repeat cannot keep it
open. While the window is open, each output chunk goes to `onFlush` at once instead of waiting for the
coalesce, the bytes already pending first, in order, up to 32 KiB and 16 sends per window; past either limit
the rest waits for the normal coalesce. When a chunk would pass 32 KiB, the cut falls at the last code point
boundary under the limit. S-5 supersedes this cut rule: from S-5 a chunk also ends only outside an unfinished escape sequence, and AC-4's code point assertion stays true under it.

### S-3 · Run every PTY in its own process

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/main/pty-host/core.ts`, `src/main/pty-host/entry.ts`, `src/main/pty-host/protocol.ts`, `src/main/pty-host/client.ts`, `src/main/pty-host/supervisor.ts`, `src/main/pty.ts`, `src/main/pty-flush.ts`, `src/main/index.ts`, `src/main/notifications.ts`, `src/main/monitor/stall-owner.ts`, `src/main/monitor/stall-registry.ts`, `src/renderer/src/stores/helpers.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `electron.vite.config.ts`, `scripts/dev/pty-host-smoke.mjs`, `tests/pty-host-boundary.test.ts`, `tests/pty-host-core.test.ts`, `tests/pty-host-protocol.test.ts`, `tests/pty-host-crash.test.ts`, `tests/pty-host-quit.test.ts`, `tests/pty-flush.test.ts`, `tests/perf/pty-host-load.perf.ts`, `tests/perf/timer-coverage.perf.ts`, `tests/cli/support/run-interactive-pty.ts`, `tests/launch-argv-characterization.test.ts`, `tests/mcp-read-terminal.test.ts`, `tests/mcp-send-terminal.test.ts`, `tests/mcp-send-terminal-wait.test.ts`, `tests/mcp-shelved-restore.test.ts`, `tests/mcp-terminal-kill-switch-disconnect.test.ts`, `tests/mcp-terminal-read-optin.test.ts`, `tests/mcp-terminals-handler.test.ts`, `tests/mcp-terminal-write-gate.test.ts`, `tests/mission-board-cache.test.ts`, `tests/mission-dispatch-attach.test.ts`, `tests/mission-handoff.test.ts`, `tests/mode-contract-immunity.test.ts`, `tests/operator-typing-signal.test.ts`, `tests/pty-create-pty.test.ts`, `tests/pty-on-screen-park.test.ts`, `tests/pty-rekey.test.ts`, `tests/pty-session-index.test.ts`, `tests/pty-shelved-restore.test.ts`, `tests/pty-spawn-argv-golden.test.ts`, `tests/pty-spawn-mcp-withholding.test.ts`, `tests/pty-terminal-close.test.ts`, `tests/pty-terminal-registry.test.ts`, `tests/pty-terminal-screen.test.ts`, `tests/pty-session-ended-routing.test.ts`, `src/main/adapter-router.ts`, `tests/spawn-kind-union.test.ts`, `tests/spawn-runner-no-direct-spawn.test.ts`, `tests/terminal-ipc-chip.test.ts`, `tests/terminal-ipc-disconnect.test.ts`, `docs/dev/pty-host.md`, `docs/adr/0029-pty-host-process.md`, `docs/user/sessions.md`, `docs/user/agent-control.md`, `docs/harnu-features.md`, `CHANGELOG.md`
- produces: pty-host
- consumes: echo-fast-path, pty-flusher, existing:spawn-runner
- gated-by: D-3
- acs: AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-16

S-3 changes where `src/main/pty.ts` gets its PTYs, not what it does with them (NG-7). Five files under
`src/main/pty-host/`:

- `protocol.ts`: the message types, the version constant and the version check, shared by both sides.
- `core.ts`: `createPtyHostCore(port)`, where `port` is `{ postMessage(msg), onMessage(fn) }`. It holds
  node-pty and the flusher of S-1 and S-2, and gives each PTY its `seq`.
- `entry.ts`: the `utilityProcess` entry; it wraps `process.parentPort` as a `port` and calls the core. Built
  as a second main entry in `electron.vite.config.ts`, `'pty-host': resolve('src/main/pty-host/entry.ts')`,
  beside the existing `spawn-helper` entry, to `out/main/pty-host.js`. node-pty is already in
  `electron-builder.yml`'s `asarUnpack`. `parentPort` has no close event, so main passes its own pid at fork
  and the entry checks once a second whether main is gone: on Linux and macOS when `process.ppid` is no longer
  that pid (a dead parent reparents its child, and a reused pid cannot fake it), on Windows, where `ppid` is not
  updated, when `process.kill(pid, 0)` fails. The check is one pure function, `isMainGone`, tested in
  `tests/pty-host-quit.test.ts` with a changed `ppid` and a reused pid. When main is gone the entry kills every PTY and
  exits. On Linux and macOS a kill is to the PTY's process group, so its children go too; on Windows it is
  node-pty's `kill`.
- `client.ts`: in main; exports `spawn(file, args, options)` with node-pty's signature, returning a remote
  PTY. `pid` is set when the host answers `spawned`; `whenSpawned` resolves with it or rejects with the spawn
  error node-pty would have thrown.
- `supervisor.ts`: in main; forks the host, watches its exit and heartbeat, restarts with the throttle.

`src/main/pty.ts` imports `spawn` and `IPty` from `./pty-host/client` instead of `node-pty`. What changes, and
how each keeps today's behaviour:

- **Spawn.** `createPty` reserves the session key in a pending map when it starts, before the shelved-restore
  and provider awaits, and moves it to the session index only once `whenSpawned` resolved; a second create for
  the same session key meanwhile awaits the first one's result instead of spawning again, and a failure clears
  the reservation. Pending sessions are not in the live index, so no read reports them live. The reservation map is separate from
  `launchingKeys` on purpose: `launchingKeys` counts the launches of one row that have announced `session.started`
  and stops an older process's exit from routing a `session.ended` that would release the new launch's
  binding (#479), and two launches of one row may overlap there, while the reservation makes the second create
  wait for the first. S-3 leaves `launchingKeys` and the exit routing in `pty.ts` as they are; a launch's wait
  for `whenSpawned` falls inside the span `launchingKeys` already covers. A host-restart exit goes through the
  same exit handler, so a Claude session still routes `session.ended` once, with reason `natural` and no exit
  code, and `adapter-router.ts` is in scope only if `tests/pty-session-ended-routing.test.ts` shows it must change. The remote PTY queues `data` and `exit` until its handlers are
  attached, so nothing arrives unseen. The sideload retry awaits the replacement's `whenSpawned` inside its
  `try`: a rejection takes the original exit path, and the retry wires the replacement only if the record is
  still current and was not parked or destroyed meanwhile; otherwise it kills that incarnation and releases it.
- **Incarnations.** Each spawn under an id gets the next incarnation number from main; every host message
  carries it, and main ignores a message of an incarnation that is not the record's current one. A new
  incarnation starts unpaused: main resets `rec.paused` when it wires it and applies `applyFlow` again.
- **The stream.** The host keeps a PTY id's stream (its pending buffer and its `seq`) from the first spawn
  until main sends `release`, so the sideload retry's line (`inject`) and the respawned process continue the
  same offsets.
- **Exit and the sideload retry.** The host's `exited` message carries the incarnation, the exit code and
  signal, and the process lifetime the host measured; the retry rule reads that lifetime instead of
  `Date.now() - launchedAt`, so a main stall cannot make a short-lived process look long-lived. `exited` comes
  after the last `data` of that incarnation, so it is the final drain: the ring tail main takes for the
  tombstone is complete.
- **The `flushNow` call sites**, named by the handler that holds them so the list does not drift with line
  numbers (read at the head on 2026-12-09, after #479): the coalesce timer and the burst flush in the data
  handler of `wire` (`createPtyUnguarded`) move into the host; the exit handler in `wire` needs none, since
  `exited` is the final drain; the sideload retry's line in `wire` becomes `inject`; the replay handlers
  `pty:replay` and `pty:replayForSession`, already async, await the host's `flush`, answered with `flushed`
  after the pending bytes, whose `data` main has applied by then. Hibernation (`hibernateSession`), the
  `pty:destroy` handler, `closeTerminalPty` (through `destroyPty`) and `ensureTerminalScreenModel` stay
  synchronous and drop the call. Hibernation and
  destroy post `kill` and drop main's state at once; the tail `destroyPty` returns for a tombstone can miss
  output main has not applied yet: the host's pending window (16 ms) plus copies queued behind a main stall,
  at most the 8 MiB copy limit. A deliberate deviation:
  a Claude session's transcript has them, and a destroyed shell's tombstone is a courtesy. A lazily built
  agent-terminal model is seeded from the ring and then fed by the next `data` messages, which continue the
  ring without a gap because main applies them in order; an MCP verb that reads the model (`read_terminal`, `send_terminal`'s
  mode reads in `prepareSend` and its wait), already async, awaits the host's `flush` before the model's
  barrier, so it sees what the PTY wrote before the call. The flush counts against the verb's own timeout; a
  pending flush settles on `flushed`, on that incarnation's `exited` or on a host exit, and the verb then checks
  that the record and its incarnation are unchanged before it goes on, and answers as for an exited terminal
  otherwise.
- **Writes and kills.** `writeTerminalPty`, `parkSessionByKey`, `destroyPty` and the MCP terminal verbs keep
  their synchronous checks and their return values, and post the operation in the same tick the check passed.
  The contract: authorization and visibility are decided in main when the operation is posted; a Disconnect
  or a change of the on-screen set applies to every operation posted after it, and an operation posted before
  it runs, as a node-pty call made before it ran today. "Written", in `send_terminal`'s answer, means posted
  to a live incarnation: a write to an incarnation that exited meanwhile is dropped by the host, as node-pty
  drops a write to a dead PTY, and a write lost in a PTY-host crash is covered by that crash's exit and notice.

- **Resizes.** Main's resizes go through the host, which flushes the pending output before it resizes and puts
  a `resized` (`cols`, `rows`) mark in the output copy at that point; main resizes its agent-terminal model when
  it reads the mark, and the model applies a resize only after the writes queued before it are parsed
  (`term.write('', …)`), so output is always parsed at the size it was written for.
- **The output copy stays bounded.** Main acknowledges the copy (`copyAck` with the last `seq` it applied, at
  least every 256 KiB or 100 ms). When a PTY's unacknowledged copy passes 8 MiB (a main stall), the host pauses
  that PTY with the source `mainCopy`. A keystroke window still resumes it (AC-29) for at most 1 MiB more of
  unacknowledged copy; past 9 MiB the pause holds even for echo until main acknowledges, so memory stays
  bounded and echo waits only after a main stall of that size.

Its exports and their signatures do not change, and the 20 importers of `pty.ts` need no change.

Main → host: `spawn` (the resolved spawn spec `createPty` builds today, after the argv, env and preamble
providers ran in main, plus the incarnation and, for a renderer create, its `rev`), `write`, `resize`, `kill`,
`pause` and `resume` (each with its source, `model` here), `flush`, `copyAck`, `inject`, `release`, `killAll`. Host → main: `spawned` (`pid` or the spawn error),
`data` (the output copy: `id`, incarnation, `data`, `seq`, `fast`), `resized`, `exited` (after the last `data`
of that incarnation), `flushed`,
`heartbeat` (every second, with the host's own event-loop delay since the last one), answers. Under vitest
and with `HARNU_PTY_HOST=0`, `client.ts` runs the same core in main through a port that delivers each message
synchronously, so the tests that mock node-pty (listed in `files-may-touch`) run against the same core; each
change to one of them keeps the behaviour it asserts.

A host that exits is restarted with the throttle of AC-11. A host that stops sending heartbeats is never killed
while it owns a live PTY (D-3): main records the silence as a stall owned by the PTY host and tells the
operator after 10 s; a silent host that owns no live PTY is replaced. The silence check yields once
(`setImmediate`) before it decides, so heartbeats queued during a main stall are read first, and it measures
the gap between heartbeat timestamps, not their arrival times. `HARNU_PTY_HOST=0` stays for one release so a
user can fall back without a new build.

The words the operator sees, in `en.json` and `pt-BR.json`:

- `terminal.hostRestarted`, written into a terminal that ended: "The terminal process restarted. This session ended."
- `notifications.ptyHost.restarted`: "The terminal process restarted. {count} sessions ended."
- `notifications.ptyHost.down`, after the fourth crash: "The terminal process keeps crashing. Restart Harnu to open terminals again."
- `notifications.ptyHost.silent`: "The terminal process stopped answering. Your terminals keep running; restart Harnu if they stay frozen."
- `pty.hostDown`, the error a new session or terminal gets while the host is down: "Terminals are unavailable until Harnu restarts."

A helper pane whose PTY ends through a host restart keeps its pane open with the `terminal.hostRestarted`
line instead of closing as on a normal exit (`src/renderer/src/stores/helpers.ts`). `pty.hostDown` is a refusal that `create_session` and `spawn_terminal` can now return, so it is agent-facing:
`docs/harnu-features.md` names it and the version marker is bumped, and `docs/user/agent-control.md` says it in
plain words. `docs/user/sessions.md` gets one paragraph on what the operator sees when the terminal process
restarts or stops answering. If D-3 is answered with its other
option, S-3 and its criteria are rewritten by an amendment before S-3 is dispatched.

### S-4 · Connect the renderer to the PTY process directly

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/main/pty-host/core.ts`, `src/main/pty-host/entry.ts`, `src/main/pty-host/protocol.ts`, `src/main/pty-host/client.ts`, `src/main/pty-host/supervisor.ts`, `src/main/pty.ts`, `src/main/terminal-ipc.ts`, `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/lib/session-host.ts`, `src/renderer/src/lib/adopt-pty.ts`, `src/renderer/src/components/HelperPane.vue`, `tests/pty-host-port.test.ts`, `tests/preload-pty-port.test.ts`, `tests/perf/echo-latency.perf.ts`, `scripts/dev/pty-host-smoke.mjs`, `scripts/dev/echo-latency-live.mjs`, `docs/dev/performance-contract.md`, `docs/dev/perf-suite.md`, `docs/dev/pty-host.md`, `docs/adr/0029-pty-host-process.md`, `CHANGELOG.md`
- produces: pty-data-port
- consumes: pty-host, echo-latency-probe
- gated-by: D-1
- acs: AC-17, AC-18, AC-19, AC-20, AC-21, AC-22

Main creates one `MessageChannelMain` per window: it sends one end to the host with a `connectWindow` control
message and the other to the window with `webContents.postMessage('pty:port', null, [port])`, when the window
loads, after every renderer reload (`did-finish-load`) and after every host restart. The preload listens on
`pty:port` with `ipcRenderer.on`; the port never crosses `contextBridge`.

The cutover from an old channel to a new port without a reload. The old channel is the old port, or, for a
window's first port, the IPC route through main that S-3 uses; the same messages travel on either, and main
relays them in order on the IPC route. The preload stops writing on the old channel, holds new writes, and
sends `cutover` as the last message on it. The host, when it reads `cutover`, stops
sending on the old channel and sends `ready` on the new port with each live PTY's `cutSeq`, the offset after
the last byte it sent on the old channel. After the last output on the old channel the host sends `closed`
there. The preload buffers what arrives on the new port until it has read `closed` on the old channel, so it never takes new
output before the old output up to `cutSeq`; then it sends the held writes in order on the new port, closes
the old one, and delivers the buffered messages. Each port is one connection with its own epoch, carried on
every message; `rev` counts within a connection and starts over on a new one. A
fresh renderer (a reload) has no old port: the host sends `ready` at once and every consumer catches up through today's replay: it subscribes first, queues live chunks, replays from
main's ring and drops or slices queued chunks by `seq` (`adoptPtyStream`), as a reload does today; S-5 replaces
the replay with a reveal. From S-4 every consumer keeps a receive cursor, the offset it has written up to, for
as long as it lives, not only during adoption: it drops a chunk that ends at or before the cursor, slices one
that overlaps it, and on a chunk that starts after it (a gap) asks for a replay from the cursor; when the ring
no longer holds the cursor it resets and replays the whole ring, as a reload whose ring wrapped does today.

The `window.api` functions keep their names and route through the port once one is ready: writes, resizes,
and the renderer's flow pause and resume (`ptyPauseFlow`, `ptyResumeFlow`, with the source `renderer`), so a stalled main cannot delay a
pause. The host keeps one flag per pause source and incarnation (`renderer`, `model`, `mainCopy`, and from S-5 `hostModel`) and pauses the
PTY while any is set, as `applyFlow` does today, so one source's resume never undoes another's pause. Main keeps its control channel and the output copy. For every renderer write and resize the host sends
main a write note, ordered with the output copy on the same channel: a write carries its `data`, and main runs
what the `pty:write` handler runs today except the write itself (`terminalRegistry.noteOperatorWrite`,
`operatorTyping.note`, `lastCtrlCAt`); a resize carries `cols` and `rows`, and main runs what `pty:resize` runs
today except the resize (`terminalRegistry.noteResize`, the agent model's resize), at the same point in the
stream the host resized. The end of a PTY on the port is main's decision, not the process's: the host sends
`exited` to main only; main decides (sideload retry, park or a natural exit) and sends `end` with the reason;
the host then sends `pty:exit` on the port, with the reason, after that PTY's last output. A parked session's
consumer is disposed on that `pty:exit` (reason `park`), not on the IPC `pty:hibernated`, which from S-4 only
updates the session list, so it never drops output still on the port. When the host itself exits, main
sends `pty:exit` over IPC for every PTY it held, as it does before S-4; the preload takes an exit from either
source, once per PTY id and incarnation. If D-1 is answered "through main",
S-4 and its criteria are rewritten by an amendment before S-4 is dispatched.

### S-5 · Stop delivering output to hidden terminals

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/main/pty-host/core.ts`, `src/main/pty-host/protocol.ts`, `src/main/pty-host/screen-model.ts`, `src/main/pty-host/entry.ts`, `src/main/pty.ts`, `src/main/terminal-screen.ts`, `src/preload/index.ts`, `src/renderer/src/lib/session-host.ts`, `src/renderer/src/lib/adopt-pty.ts`, `src/renderer/src/components/HelperPane.vue`, `src/renderer/src/components/prompt-inject.ts`, `src/renderer/src/stores/theme.ts`, `package.json`, `package-lock.json`, `scripts/dev/capture-query-replies.mjs`, `tests/fixtures/terminal-query-replies.json`, `tests/fixtures/static-tui.mjs`, `tests/fixtures/inline-viewport.mjs`, `tests/fixtures/pad-output.mjs`, `tests/pty-host-hidden-gate.test.ts`, `tests/pty-host-query-answer.test.ts`, `tests/pty-host-reveal.test.ts`, `tests/session-host-reveal.test.ts`, `tests/session-host-hidden-signals.test.ts`, `tests/perf/hidden-output.perf.ts`, `tests/perf/pty-host-load.perf.ts`, `docs/dev/perf-suite.md`, `CHANGELOG.md`
- produces: hidden-output-gate, host-screen-models
- consumes: pty-host, pty-data-port
- gated-by: D-2, D-4, D-7
- acs: AC-23, AC-24, AC-25, AC-26, AC-27, AC-28, AC-29, AC-30

The PTY host keeps a screen model per PTY (`src/main/pty-host/screen-model.ts`, 10,000 lines of scrollback, D-7),
fed every chunk before the gate looks at it. One answerer per chunk, decided when the chunk is flushed: when
the PTY is in the delivery set with `answers: true`, the consumer's xterm answers that chunk's queries;
otherwise the host's model does. Ownership changes only at an offset where the stream is outside any
sequence: a PTY that enters the set with `answers: true` stays answered by the host up to the reveal's
`endSeq` (or, with no reveal, up to the first such offset after the host applied the set), and the consumer
answers from there. A new window's blanket delivery after a reload has `answers: false` until a consumer
reveals. A consumer that leaves the set keeps its xterm parsing until it has written
everything up to the offset the host confirms with `deliveryApplied` (`rev`, `seq`), so a chunk already on its
way is still answered; a session host detached from the screen keeps its xterm anyway. Nobody answers a query inside a reveal answer. From S-5, main's agent-terminal
models stop answering (their `answer` flag is always false) and are read-only for the MCP verbs, so a query
never gets two replies.

The host's model answers exactly what the consumer's xterm would in the same state:
`scripts/dev/capture-query-replies.mjs` feeds each of the three CLI startup recordings to a consumer xterm in a
build from `npm run build:unpack`, at 120 x 40 with the default dark theme, driven by the live-script rule of S-1
(`--inspect` only), and records the reply bytes each query produced, or none, in
`tests/fixtures/terminal-query-replies.json`. A reply that depends on state (a cursor position, a mode, a
colour) is compared in that same state. The model registers handlers for what `@xterm/headless` does not
answer by itself and the renderer does: the colour queries, answered from the last `pty:theme` overlaid with
the colours the program itself set (OSC 4, 10, 11, 12 and their resets), which the model tracks per PTY as
the consumer's xterm does; silent before any `pty:theme`, as a consumer with no theme would be.

Reveal is one transaction per PTY in the host: resizes, delivery changes and an `end` for that PTY wait behind
it. It holds new output, flushes the pending bytes into the model and waits for the model to parse them, then
answers with the bytes after `fromSeq`, with every resize the PTY had in that range as a mark at its offset,
when the host's reveal buffer (1 MiB per PTY, D-7; cut by byte offset, not
by chunk) still holds them (`suffix`), or else a snapshot of the model
(`@xterm/addon-serialize` 0.14.0, a new MIT dependency, the release that pairs with `@xterm/headless` 6.0.0). Its
`endSeq` is the offset the model parsed up to, and it is always a point where the stream is outside any
escape sequence: from S-5 the flusher ends a chunk only there, keeping an unfinished ESC, CSI, OSC or DCS
sequence pending until it completes, for at most 100 ms or 64 KiB. A chunk flushed past that limit is marked
`open`. An open CSI or ESC sequence past the limit is malformed and the host treats its stream as outside any
sequence after it. An OSC or DCS string has no effect on the screen until it ends, so a snapshot taken while
one is open puts `endSeq` at the string's start, which the host records, and the consumer gets the string's
bytes from there with the rest of the output. So a snapshot always matches a point where the consumer's
parser starts clean, and no query is split across `endSeq`. A suffix needs no such point: the consumer's
parser simply continues; then put the PTY back in delivery and release the held output, which
follows the answer. The consumer applies a suffix's resize marks in order as it writes it, then refits to its pane, as a
continuous terminal would have been resized. The consumer writes the answer without forwarding its xterm's
automatic replies, resets
first for a snapshot, writes in pieces of at most 64 KiB, one per task (P1), and drops any live chunk at or
below `endSeq` and slices one that straddles it. A snapshot restores the visible rows, the cursor and the
modes the model tracks (alternate screen, bracketed paste, focus and mouse reporting, application cursor keys).
Neither xterm tracks kitty keyboard flags today, so there is nothing to restore for them.

A fresh window (a reload) starts with every existing PTY delivered until the host applies that window's first
`pty:setDelivery`, and a consumer adopting a PTY after a reload asks `pty:reveal` with `fromSeq` set to the
offset it has written (none for a new xterm), instead of S-4's ring replay. When the injection gate arms on a
hidden PTY, the renderer adds it to the delivery set with `answers: false`;
the gate then receives live output from that moment, with no reveal, and times only that output; the PTY
leaves the set when the submitter settles, unless a consumer took it. Needs-input and finished come from Claude Code's hooks in main and the pulse from the output copy, so
nothing else in the renderer needs a hidden PTY's output. A keystroke window (S-2) resumes its PTY from the renderer and host-model pauses, the model's backlog
included, within AC-29's limits; the other pause sources keep their own rules. If D-2 or D-4 is answered with its other option, S-5 and its
criteria are rewritten by an amendment before S-5 is dispatched.

### S-6 · Cap output in flight, with a reserve for echo

- depends-on: S-5
- substrate: worktree
- files-may-touch: `src/main/pty-host/core.ts`, `src/main/pty-host/protocol.ts`, `src/main/pty-flush.ts`, `src/preload/index.ts`, `src/renderer/src/lib/session-host.ts`, `src/renderer/src/components/HelperPane.vue`, `src/renderer/src/lib/adopt-pty.ts`, `tests/pty-output-credit.test.ts`, `tests/session-host-ack.test.ts`, `tests/perf/output-credit.perf.ts`, `tests/perf/timer-coverage.perf.ts`, `CHANGELOG.md`
- produces: output-credit
- consumes: hidden-output-gate, echo-fast-path
- gated-by: D-6
- acs: AC-31, AC-32, AC-33, AC-34

Every consumer acknowledges: it counts the bytes of a PTY's output it has written and sends that total. The
host counts, per PTY, bytes sent to the consumer minus the last acknowledged total, so a hidden gap or a reveal
never skews the count. Before each send the host checks the caps: a PTY whose own count would pass 512 KiB, or
any PTY while the total passes 8 MiB, is paused and its output waits; each `pty:ack` re-checks, and a PTY
resumes when its own count is under 512 KiB and the total under 8 MiB. A single chunk larger than the per-PTY cap is sent when that PTY's count is 0. Fast-path output may go over
the caps into a 256 KiB reserve shared by all PTYs, at most 32 KiB of it per PTY (one window); past that it
waits too. A PTY that becomes hidden, or whose
consumer detaches or exits, leaves the count and its bytes in flight are released; so does every PTY of a
window whose port closes or is replaced (`connectWindow`). A consumer that does not acknowledge for 2 s gets a
`pty:ackQuery`; its PTY stays counted and paused until an answer comes, however long, so nothing is buffered
without bound. The 2 s watch in the host and the renderer's 100 ms acknowledgement timer get their entries in
`tests/perf/timer-coverage.perf.ts`.

### S-7 · Check the WebGL context budget for multipanel

- depends-on: S-5
- substrate: session
- files-may-touch: `docs/dev/terminal-webgl-budget.md`, `scripts/dev/webgl-budget.mjs`
- produces: webgl-budget-report
- consumes: existing:terminal-gpu-renderer, hidden-output-gate
- acs: AC-35

`scripts/dev/webgl-budget.mjs` drives an unpacked build by the live-script rule of S-1 (`--inspect` only). It opens tab groups
with one shell each by evaluating the same store actions the tab strip's `+` and split commands call (it names
them in the report), until the layout refuses another or 16 terminals are on screen, and reads the live context
count from `terminal-gpu-renderer.ts`. It records the busiest single renderer task during a reveal (the longest
task the Long Tasks API reports between the terminal being shown and the first frame after its answer is
written), context-loss fallbacks, and compares an element screenshot of `vim` on a file, hidden then revealed,
with one of the same file in a fresh terminal: more than 0.1 % differing pixels is a difference. The report
names the commit it measured.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | proof                                                                                                                                                                                                                                                                          | refines/inherits | covers                |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------- | --------------------- |
| AC-1  | A perf case drives `createPtyFlusher` over a fake node-pty on a fake clock: one PTY receives operator keys while N others stream (N = 0, 10, 30). For each echo it reports whether the echo waited for the coalesce timer, how many bytes and sends left through the fast path, and how many sends reached `onFlush` per second. In S-1 it asserts only that every echo is reported; S-2 adds the assertions of AC-4 and AC-5. It runs in the CI `perf` job, which already runs every `tests/perf/**/*.perf.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | test:tests/perf/echo-latency.perf.ts::reports every echo and whether it waited for the coalesce timer                                                                                                                                                                          | —                | R-1, R-11, R-12, R-14 |
| AC-2  | `scripts/dev/echo-latency-live.mjs` drives a build made with `VITE_HARNU_ECHO_PROBE=1 npm run build:unpack` by the live-script rule of S-1 (`--inspect` only, `is.dev=false` and a live WebGL context count above 0 in its report). It opens 11 shells (`bash --norc`), runs `node tests/fixtures/stream-output.mjs` (4 KiB every 5 ms) in 10 of them, and in the 11th runs `node tests/fixtures/echo-token.mjs` and types 200 keys with `Input.dispatchKeyEvent`, at intervals drawn between 20 and 150 ms; the n-th key mark pairs with the n-th echo token's mark. From S-2 on, the script also checks that every typed key reached main with the operator flag. The p50 and p95 of the gap are written in `docs/dev/perf-suite.md` with the build version and the machine.                                                                                                                                                                                                                                                                                              | record:doc docs/dev/perf-suite.md, section "Keystroke-to-echo baseline"                                                                                                                                                                                                        | —                | R-1, R-11, R-14       |
| AC-3  | The three `scripts/dev/bench/` scripts reproduce the Problem section's measurements (headless-model cost at 1,000, 2,000 and 10,000 lines of scrollback; the queries Claude Code, Codex and `agy` send with and without answers; ring-replay fidelity), and their results are written in `docs/dev/perf-suite.md`, section "Terminal path measurements", with the date, the machine and its load.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | record:doc docs/dev/perf-suite.md, section "Terminal path measurements"; test:tests/cli-startup-fixtures.test.ts::the committed startup recordings carry no email, home path or host name                                                                                      | —                | R-13, R-14            |
| AC-4  | An operator key (`operator: true`) opens a 100 ms window for its PTY, by S-2's rule, and a write without the flag opens none. While the window is open, output goes to `onFlush` as it arrives, after the bytes already pending and in order, up to 32 KiB and 16 sends per window, cut at a code point boundary (S-5 narrows this to a point outside an escape sequence); past either limit the rest waits for the 16 ms coalesce. In AC-1's case no echo waits for the timer. The key-provenance test drives a real `@xterm/xterm` Terminal in jsdom (if xterm cannot run there, the same cases are driven in AC-2's packaged run) with a typed key, an IME composition committed after `compositionend`, a paste, a bracketed paste, a keymap Shift+Enter, a keymap paste chord, and a DECRQM, kitty flags and cursor-position reply, in a session host, a helper shell and an adopted agent pane: only the typed key, the composition and the keymap Shift+Enter carry the flag. A key in the second half of a window extends it once, and no window lasts past 200 ms. | test:tests/pty-echo-fast-path.test.ts::output inside the keystroke window skips the coalesce; test:tests/key-provenance.test.ts::only typed keys and compositions carry the operator flag; test:tests/operator-input.test.ts::decrqm and kitty flag replies are not keystrokes | AC-1             | R-8, R-1              |
| AC-5  | A flood after a keystroke (for example `cat` of a large file) sends at most 32 KiB and 16 sends through the fast path per window, and holding a key down opens at most 10 windows a second. AC-1's case asserts the same limits for N = 0, 10, 30.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | test:tests/pty-echo-fast-path.test.ts::a flood or a held key stays within the window limits; test:tests/perf/echo-latency.perf.ts::the fast path stays within its window limits                                                                                                | AC-4             | R-8                   |
| AC-6  | Every node-pty instance runs in the PTY host. In `src/main`, only `src/main/pty-host/core.ts` imports `node-pty`, and a test fails on any other import.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | test:tests/pty-host-boundary.test.ts::node-pty is imported only by the pty host core                                                                                                                                                                                           | —                | R-2                   |
| AC-7  | The core gives `src/main/pty.ts` what node-pty gave it: a spawn answered with a pid or with the spawn error, writes and resizes in the order they were posted, `pause` and `resume`, a `flush` answered after the pending bytes were sent, an `inject` that enters the stream with its own `seq`, `exit` after the last output, a respawn under the same id that continues the stream's offsets, messages of an old incarnation ignored, a new incarnation starting unpaused, the host's measured lifetime on `exited`, a write to an exited incarnation dropped, a PTY paused by two sources resumed only when both resume, two creates for one session key spawning once, a resize parsed after the output written before it, and a PTY paused by an unacknowledged output copy past 8 MiB. The tests that mock node-pty, listed in S-3, pass against the core.                                                                                                                                                                                                           | test:tests/pty-host-core.test.ts::the core keeps node-pty's contract for pty.ts                                                                                                                                                                                                | AC-6             | R-2                   |
| AC-8  | On quit, `before-quit` asks the host to kill every PTY's process group and waits for it at most 2 s. When main disappears without quitting, the host kills every PTY (its process group on Linux and macOS) and exits within 2 s.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | test:tests/pty-host-quit.test.ts::the host kills its process groups on quit and when its parent dies                                                                                                                                                                           | AC-6             | R-2                   |
| AC-9  | Every message between main and the PTY host carries the protocol version. A peer with another version is refused with an error that names both versions, and nothing is delivered.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | test:tests/pty-host-protocol.test.ts::a version mismatch on the control channel is refused                                                                                                                                                                                     | —                | R-12                  |
| AC-10 | `scripts/dev/pty-host-smoke.mjs` runs a build from `npm run build:unpack`: it opens a shell and a Claude session, types into the shell and reads the echo, reloads the window and types again; then it quits Harnu and, in a second run, kills main with SIGKILL. Each time it checks within 3 s that no PTY-host process, no shell and no child of a shell is left. It runs on Linux; the result, and a run by hand on macOS and Windows before release, are written in `docs/dev/pty-host.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | record:doc docs/dev/pty-host.md, section "Packaged smoke"                                                                                                                                                                                                                      | AC-8             | R-2                   |
| AC-11 | When the PTY host exits unexpectedly, main restarts it at most 3 times in 60 s. After a fourth exit the host stays down, `notifications.ptyHost.down` says so, and opening a session or terminal fails at once with `pty.hostDown`, which `docs/harnu-features.md` (marker bumped) and `docs/user/agent-control.md` describe, as review checks; once 60 s have passed since the first of those exits, the next open tries one restart. The window keeps responding throughout.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | test:tests/pty-host-crash.test.ts::an exit restarts with a throttle and a down host refuses spawns                                                                                                                                                                             | AC-6             | R-2                   |
| AC-12 | When the PTY host restarts, every PTY it held ends through the exit path a PTY exit uses today, without the sideload retry, so a Claude session still routes one `session.ended` (`tests/pty-session-ended-routing.test.ts` runs against the core): a Claude session shows its ended state with its resume action, a shell or agent terminal shows as exited with the `terminal.hostRestarted` line, and a helper pane stays open with that line. A hibernated session has no PTY and is not touched. One `notifications.ptyHost.restarted` notice names how many sessions ended, and `docs/user/sessions.md` explains it. From S-4, main sends those exits over IPC, since the host's port is gone, and the renderer shows each exit once.                                                                                                                                                                                                                                                                                                                                 | test:tests/pty-host-crash.test.ts::a restart ends every pty through the exit path                                                                                                                                                                                              | AC-11            | R-2                   |
| AC-13 | A host that sends no heartbeat is never killed while it owns a live PTY: main records the silence as a stall owned by the PTY host and raises `notifications.ptyHost.silent` once after 10 s. A host that owns no live PTY and stays silent 10 s is replaced. Tests: a silent host with live PTYs is kept and notified; a silent host with none is replaced; main stalled for 6 s and for 15 s with a healthy host does neither.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | test:tests/pty-host-crash.test.ts::silence keeps a host with live ptys and a main stall is not silence                                                                                                                                                                         | AC-11            | R-2                   |
| AC-14 | With `HARNU_PTY_HOST=0` the same core runs inside main through the synchronous port, and AC-7's test passes in that mode too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | test:tests/pty-host-core.test.ts::the core runs in main when the host is switched off                                                                                                                                                                                          | AC-7             | R-2                   |
| AC-15 | Main records a heartbeat delay of 50 ms or more as a stall owned by the PTY host in the stall monitor. A perf case runs the core in a Worker with 30 PTYs, 10 streaming 200 KiB/s, and one PTY receiving operator keys: every heartbeat arrives within 3 s of the last, and no echo waits for the coalesce timer. The heartbeat and the parent-pid check have their entries in `tests/perf/timer-coverage.perf.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | test:tests/perf/pty-host-load.perf.ts::a loaded host keeps its heartbeat and its echo                                                                                                                                                                                          | AC-6             | R-1, R-11, R-14       |
| AC-16 | ADR-0029 is marked accepted, and its Decision section matches the process layout that shipped with S-3: where the PTYs run, what main keeps, the output copy, the protocol version, the exit and silence rules. S-4 and S-5 update it when they land.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | record:adr docs/adr/0029-pty-host-process.md, status and Decision section                                                                                                                                                                                                      | —                | R-6                   |
| AC-17 | Keystrokes and output travel between the renderer and the PTY host over the data port, without passing through main. The test runs the host core in one Worker and a stand-in renderer in a second Worker, joined by a transferred `MessageChannel`; the test thread plays main and runs a 500 ms busy loop. The stand-in times a keystroke's echo with `performance.now()`: it arrives before the busy loop ends, under 250 ms. Main still gets the output copy and a write note for every write and resize.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | test:tests/pty-host-port.test.ts::echo does not wait for a busy main thread                                                                                                                                                                                                    | AC-6             | R-1, R-2              |
| AC-18 | A cutover follows S-4's order (`cutover` last on the old port, `ready` with `cutSeq` on the new one, held writes sent in order after it): no byte of output or input is lost, duplicated or reordered across the switch. After a host restart or a renderer reload the window gets a new port and every consumer catches up through the replay.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | test:tests/pty-host-port.test.ts::the port cutover loses and duplicates nothing; test:tests/preload-pty-port.test.ts::the preload holds writes until ready                                                                                                                     | AC-17            | R-2                   |
| AC-19 | Every message on the data port carries the protocol version; a mismatch is refused with an error that names both versions, and nothing is delivered.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | test:tests/pty-host-port.test.ts::a version mismatch on the data port is refused                                                                                                                                                                                               | AC-9             | R-12                  |
| AC-20 | Main's operator-typing signal, Ctrl+C bookkeeping and the registry's write and resize stamps follow the host's write notes, and give the same results as before S-4 for the same writes and resizes, at the same point in the stream. A process that ends is reported on the port only after main's `end`: a sideload retry shows no exit to the renderer. A renderer pause and a model pause of the same PTY combine: one source's resume leaves it paused. The renderer's flow pause reaches the host while main is in a busy loop.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | test:tests/pty-host-port.test.ts::write notes keep main's typing and registry bookkeeping; test:tests/pty-host-port.test.ts::the port reports an end only after main decides                                                                                                   | AC-17            | R-2                   |
| AC-21 | The performance contract names the PTY host and the data port, replaces P11's note that the PTY path is out of scope until the services host, and adds a rule with how it is checked: echo never waits for the coalesce timer (AC-1) or for main (AC-17).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | record:doc docs/dev/performance-contract.md                                                                                                                                                                                                                                    | AC-17            | R-11                  |
| AC-22 | AC-2's script runs again, under the same rule, on a build with S-4, a second time with main busy: the script makes main run a 500 ms busy loop every second while it types. Both runs are written next to the baseline in `docs/dev/perf-suite.md`. S-4 is done only when the busy run's p95 minus the quiet run's p95, each over 200 keys, is 20 ms or less; the step's verifier reads the two numbers from the doc.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | record:doc docs/dev/perf-suite.md, section "Keystroke-to-echo after the data port"                                                                                                                                                                                             | AC-2, AC-17      | R-1, R-11, R-14       |
| AC-23 | While a PTY is hidden, the host sends none of its output to the renderer. It still goes to the host's model and reveal buffer and to main's output copy, so the pulse keeps beating. A consumer that leaves the set keeps answering until it has written up to the host's `deliveryApplied` offset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | test:tests/pty-host-hidden-gate.test.ts::a hidden pty sends nothing and keeps its pulse; test:tests/session-host-hidden-signals.test.ts::a leaving consumer answers until delivery applied                                                                                     | —                | R-7, R-4              |
| AC-24 | Every query in a chunk gets exactly the reply bytes recorded in `tests/fixtures/terminal-query-replies.json` for it in the same state (120 x 40, the default dark theme, the same output before it), or none when the record has none, exactly once: from the host's model when the chunk is hidden or delivered without an answering consumer, from the consumer otherwise, and from nobody inside a reveal answer. A query split across two chunks is answered once; a colour the program set is reported as set; and main's agent-terminal model never answers. The inputs are `tests/fixtures/cli-startup/{claude,codex,agy}.txt`, the three CLIs' startup output recorded in S-1, with home paths and folder names replaced.                                                                                                                                                                                                                                                                                                                                           | test:tests/pty-host-query-answer.test.ts::each query gets the recorded reply exactly once                                                                                                                                                                                      | AC-23            | R-7, R-13             |
| AC-25 | Showing a hidden terminal is one `pty:reveal` and one host step: the answer is a `suffix` when the reveal buffer holds the bytes after `fromSeq`, otherwise a `snapshot` taken after the model parsed everything, at an `endSeq` outside any escape sequence (S-5's chunk rule). Resizes, delivery changes and an end for that PTY wait behind the reveal; a suffix carries the resizes of its range, which the consumer applies in order. An OSC string open at a snapshot starts at `endSeq`. Output arriving meanwhile is held and follows the answer; nothing is lost or sent twice, including chunks already in the port when the PTY was hidden. The consumer resets before a snapshot, forwards none of its xterm's replies while writing either answer, writes it in pieces of at most 64 KiB, one per task (P1), and drops or slices live chunks by `seq`. A `pty:reveal` or `pty:setDelivery` with a lower `rev` than the last applied is ignored.                                                                                                                | test:tests/pty-host-reveal.test.ts::reveal answers a suffix or a parsed snapshot without gap or duplicate; test:tests/session-host-reveal.test.ts::the consumer writes a reveal without replies and dedupes by seq                                                             | AC-23            | R-7                   |
| AC-26 | The renderer sends the delivery set with `answers` per PTY: PTYs with a mounted consumer on screen, PTYs whose prompt is being injected or submitted, and PTYs in screen mode. A PTY main created starts hidden; one the renderer created is delivered until a set whose `rev` is at least its create's; after a reload every PTY is delivered until the window's first set, and adoption is a reveal. When the injection gate arms on a hidden PTY it is added with `answers: false` and gets live output with no reveal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | test:tests/session-host-hidden-signals.test.ts::injection screen mode and new ptys keep delivery; test:tests/session-host-reveal.test.ts::adoption after a reload is a reveal without gap                                                                                      | AC-23            | R-7                   |
| AC-27 | A revealed terminal matches a continuous one in visible rows, cursor and modes (alternate screen, bracketed paste, focus and mouse reporting, application cursor keys). Inputs: `tests/fixtures/static-tui.mjs` (a full alternate screen drawn once, then one row updated), `tests/fixtures/inline-viewport.mjs` (a scroll region with redrawn bottom rows, as Codex draws), and the three CLI startups followed by `tests/fixtures/pad-output.mjs` (lines of plain output). Each is hidden partway and revealed, once inside the reveal buffer and once after more output than the buffer holds. When the answer was a suffix the scrollback matches too; after a snapshot the model's last 10,000 lines match.                                                                                                                                                                                                                                                                                                                                                            | test:tests/pty-host-reveal.test.ts::a revealed terminal matches a continuous one                                                                                                                                                                                               | AC-25            | R-7, R-13             |
| AC-28 | A perf case runs the real hidden gate and the real `onPtyData` path of `session-host.ts` with N hidden streaming PTYs (N = 1, 10, 30) and counts the renderer's `term.write` calls for hidden terminals: zero for every N. A second perf case runs the host core with 30 models of 10,000 lines, 10 of them streaming 200 KiB/s, for 10 s of real time with a 60 s timeout for the case, which CI's `perf` job can afford. It asserts only what a shared runner cannot fake: no heartbeat gap above 3 s, three times the 1 s period, and, on AC-1's fake clock, that no echo waits for the coalesce timer. It reports the host's memory and event-loop delay without asserting them.                                                                                                                                                                                                                                                                                                                                                                                        | test:tests/perf/hidden-output.perf.ts::hidden ptys cause no renderer writes; test:tests/perf/pty-host-load.perf.ts::thirty models keep the heartbeat and the echo                                                                                                              | AC-23            | R-1, R-4, R-7, R-12   |
| AC-29 | A keystroke window resumes its PTY from the `renderer` and `hostModel` pauses, the host model's backlog included, and the echo is delivered, within the window's own limits (32 KiB, 16 sends). The `mainCopy` pause yields only up to 9 MiB of unacknowledged copy (S-3), and from S-6 a PTY held by the credit cap is not resumed: its echo goes through the reserve (AC-32). A pause applies again when the window closes if its source is still set; the window clears no flag.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | test:tests/pty-host-hidden-gate.test.ts::a keystroke resumes a pty paused by its model                                                                                                                                                                                         | AC-23            | R-1                   |
| AC-30 | AC-2's script runs again, under the same rule, on a build with S-5, with the 10 streaming shells hidden and then with them visible side by side in tab groups. Both runs are written in `docs/dev/perf-suite.md`; the visible run is what D-6 decides from.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | record:doc docs/dev/perf-suite.md, section "Keystroke-to-echo after hiding"                                                                                                                                                                                                    | AC-22            | R-1, R-14             |
| AC-31 | The host counts bytes in flight per PTY as bytes sent minus the consumer's last acknowledged total, checks the caps before each send, and pauses and resumes by S-6's rule; nothing is buffered without bound. Every consumer acknowledges every 64 KiB written or every 100 ms, whichever comes first. This replaces the renderer's 1 MiB / 256 KiB `pty:flow:pause` and resume; the model's backlog pause stays. A hidden, detached or exited PTY leaves the count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | test:tests/pty-output-credit.test.ts::pauses and resumes by the per-pty and the total cap; test:tests/session-host-ack.test.ts::every consumer acknowledges and flow pause is gone                                                                                             | —                | R-9                   |
| AC-32 | Only fast-path output may use the 256 KiB reserve shared by all PTYs, above both caps. A keystroke on a capped PTY is echoed through the reserve; when the reserve is full, fast-path output waits like any other output.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | test:tests/pty-output-credit.test.ts::a keystroke on a paused pty is echoed through the reserve                                                                                                                                                                                | AC-31            | R-9, R-1              |
| AC-33 | A consumer that does not acknowledge for 2 s gets a `pty:ackQuery`, and its PTY stays counted and paused until it answers, however long. Tests: a consumer that stops acknowledging for 10 s and then resumes; nothing is lost and the host holds no more than the caps. A window whose port closes or is replaced releases its PTYs' counts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | test:tests/pty-output-credit.test.ts::a silent consumer keeps its pty paused and resumes it; test:tests/pty-output-credit.test.ts::a closed port releases its counts                                                                                                           | AC-31            | R-9                   |
| AC-34 | A perf case floods one delivered PTY with 50 MiB against a consumer that acknowledges after 50 ms: the PTY is never paused longer than two acknowledgement intervals (200 ms), and the host never holds more than the caps.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | test:tests/perf/output-credit.perf.ts::a flood against a slow consumer stays within the caps                                                                                                                                                                                   | AC-31            | R-9                   |
| AC-35 | A report, on a build that includes S-5 and is run with `npm run build:unpack` by S-1's live-script rule, gives: the most terminals the tab-group layout shows at once and the live WebGL context count then; context-loss fallbacks; the busiest single renderer task during a reveal; and the `vim` screenshot comparison. A follow-up card is required when a context-loss fallback happens at the layout's maximum, when a reveal's busiest task is 50 ms or more (P1), or when the screenshots differ; otherwise the verdict is "no action".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | record:doc docs/dev/terminal-webgl-budget.md, one verdict line per point                                                                                                                                                                                                       | —                | R-10                  |

## Open decisions

| id  | question                                                                                                                                                                                                                                                | options                                                                                                                                                                                                                                                                                  | default                                                | status                                                                                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-1 | How do keystrokes and output travel between the renderer and the PTY host (R-2, R-1)? Routing them through main works only while main stays light; Harnu's main stalled 7 % of the measured time.                                                       | a direct `MessagePort`, main keeps control and the output copy; through main                                                                                                                                                                                                             | a direct `MessagePort`                                 | resolved · a direct `MessagePort`, main keeps control and the output copy · 2026-12-09                                                                           |
| D-2 | Where does a hidden terminal's screen come from when it comes back on screen (R-7)? Measured: the ring alone lost 39 of 40 rows for a program that draws once.                                                                                          | the bytes after the consumer's offset when the host's 1 MiB reveal buffer holds them, otherwise a snapshot of the host's model (`@xterm/addon-serialize` 0.14.0, a new dependency); replay the buffer only, with a reset and a resize                                                    | suffix, else snapshot                                  | resolved · the bytes after the consumer's offset when the reveal buffer holds them, otherwise a snapshot of the host's model · 2026-12-09                        |
| D-3 | What happens when the PTY host stops answering (R-2)? A false hang verdict would end every live session.                                                                                                                                                | never kill a host that owns live PTYs on silence alone: record it and tell the operator; kill it after 5 s of silence and restart                                                                                                                                                        | never kill a host that owns live PTYs on silence alone | resolved · never kill a host that owns live PTYs on silence alone: record it and tell the operator · 2026-12-09                                                  |
| D-4 | Which PTYs get a screen model in the PTY host, for hiding (R-7)? Measured: 30 models cost 11 to 20 % of one core and about 4 MB each with 2,000 lines of scrollback.                                                                                    | every PTY, from its spawn; only Claude sessions and agent terminals, and other PTYs are never hidden                                                                                                                                                                                     | every PTY, from its spawn                              | resolved · every PTY, from its spawn · 2026-12-09                                                                                                                |
| D-5 | Gates no slice: it decides only whether a later spec exists. Do the background services also leave main in this spec, as T696 proposed (R-3)? Once S-4 ships they are no longer on the typing path; 87 % of main's stalls have no owner attributed yet. | a follow-up spec, written after the stall monitor attributes main's stalls and only if they still matter after S-4; a services-host slice in this spec                                                                                                                                   | a follow-up spec                                       | resolved · a follow-up spec, carded for now as T887 with a conventions doc on main-thread work · 2026-12-09                                                      |
| D-6 | Is the output cap of S-6 still needed once terminals are hidden (R-9)? It is decided from AC-30's run with 10 visible streaming panes.                                                                                                                  | dispatch S-6 when that run's echo p95 is 50 ms or more; dispatch S-6 regardless                                                                                                                                                                                                          | dispatch S-6 only when the run shows 50 ms or more     | resolved · dispatch S-6 only when AC-30's visible run shows an echo p95 of 50 ms or more · 2026-12-09                                                            |
| D-7 | How much does the PTY host keep per PTY so a hidden terminal comes back with its history (R-7, R-13)? A shell, Codex or `agy` has no transcript to fall back on. Measured: a model costs about 4 MB with 2,000 lines and 9 to 14 MB with 5,000.         | a 4 MiB reveal buffer and a 2,000-line model, about 8 MB a PTY by measurement, so up to 4 MiB of hidden output comes back exact and past it the last 2,000 lines do; a model with 10,000 lines, as the consumer has, estimated 25 MB a PTY, not measured, and history is never cut short | a 4 MiB reveal buffer and a 2,000-line model           | resolved · a model with 10,000 lines, as the consumer has, and a 1 MiB reveal buffer; revisited by amendment if AC-3 measures more than 40 MB a PTY · 2026-12-09 |

## Amendments · Deviations

`kind` is `amendment`, `card` or `deviation`.

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                | by       |
| ---------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 2026-12-10 | amendment | Wording only, applied before the first dispatch: the Problem section, R-12, D-1 and D-3, critics.md, the PRD and ADR 0029 no longer name an outside product; no slice, AC or decision changed.                                                                                                                                                                                                              | operator |
| 2026-12-10 | amendment | Review of PR #540, before the first dispatch: live scripts run with `--inspect` only so the renderer keeps WebGL (S-1); `pty.ts` references by handler name; S-3 scope gains the session-ended routing test, the `pty.hostDown` agent docs and a parent-gone check that survives pid reuse; AC-4, AC-28 and AC-29 restated; fixture scrubbing hardened; D-6 before D-7. No slice, decision or AC was added. | operator |
