# 0029 · PTYs run in their own process, and the renderer talks to it directly

Date: 2026-12-09 · Status: accepted (2026-12-15) · Spec: `docs/specs/2026-12-09-typing-path/spec.md` · Amends: ADR-0020

## Context

A keystroke and its echo cross the renderer thread and the Electron main thread. Every PTY lives in main
(`src/main/pty.ts`), and so does every background service. Six shipped bugs froze typing from a service
that held main (BUG-117, BUG-240, BUG-261, BUG-262, BUG-265, BUG-266). The performance contract
(`docs/dev/performance-contract.md`, P1) catches such a service only after it ships.

The question came up whether Harnu should leave Electron for a Rust runtime. The profiles say the cost is
in where work runs, not in the runtime: the main-thread stalls were synchronous spawns, whole-fleet scans
and small I/O floods; the renderer stalls were whole-fleet computeds and xterm's DOM renderer. A
separate PTY process with a light main is a known working layout for Electron terminal apps.

Already in place: child processes fork from a `utilityProcess` helper (BUG-266); the stall monitor and a
CI perf job (T697); the WebGL terminal renderer (BUG-267).

Measured on 2026-12-09 (the spec's Problem section): main stalled 7 % of 5.6 h of real use (9,522 stalls of
50 ms or more, 87 % with no owner attributed); 30 headless terminal models in one process cost 11 to 20 % of
one core; replaying the 256 KiB ring alone lost 39 of 40 rows of a program that draws once; Claude Code,
Codex and `agy` query the terminal at startup and none blocks on silence.

## Decision

Items 3, 5 and 6 record the spec's decisions D-1, D-2, D-4 and D-3, which the operator resolved on 2026-12-09
(D-7 sizes the buffers cited in Consequences). The ADR was accepted when S-3b-2 made the process the default;
items 1 to 4, 6 and 7 are the layout that shipped (item 3 with S-4b). Item 5 shipped in part with S-5a: the
screen models and the single answerer. Hiding terminals arrives with the rest of S-5 and is marked so.

1. **Stay on Electron.** No Rust, Tauri or other UI runtime. Revisit only if, once the PTYs and their data
   path are off main, a profile shows the PTY process or the terminal renderer saturated by terminal work
   itself.
2. **Every PTY runs in one `utilityProcess`, the PTY host; main keeps its bookkeeping.** The host runs
   node-pty, the output coalescing and the byte offsets. Main gets a remote PTY with node-pty's own surface,
   and a copy of every flushed chunk, which it feeds to the replay ring, the agent-terminal screen models and
   the terminal registry as today. Hibernation, the sideload retry, the exit observers and the MCP terminal
   verbs stay in main, unchanged, and their checks stay synchronous. The process is the default; for one
   release `HARNU_PTY_HOST=0` runs the same core inside main. Main keeps a copy of every flushed chunk and,
   until a window has a data link (item 3), relays it to the renderer's `pty:data` channel. The protocol is
   version 4 (S-5a); the client acknowledges the output copy it has taken, and a mismatch refuses the connection. The host answers `ready` once, sends a
   heartbeat a second, and exits within 2 s of main going away (a parent check every 500 ms).
3. **Keystrokes and output bypass main (shipped with S-4a and S-4b, on by default)** (D-1). The renderer
   and the PTY host talk over a `MessagePort`, one _link_ per window document: main makes the channel and
   hands one end to the host and the other to the window when the document has loaded, again after a
   renderer reload or a host restart, and the preload and the host switch to it with a cutover that loses,
   duplicates and reorders no byte. Main stays on the control path and keeps the output copy: the host posts
   it a note for every write and resize (with the host's clock) so its bookkeeping is unchanged. The link
   ends with its document or a lost host; a cutover that stalls drops the link and never the host, and the
   PTYs stay on the IPC route until the next reload. `HARNU_PTY_PORT=0` keeps the IPC route for the whole
   run. The last output can be lost at a host crash or a link switch; that limit is accepted and stated in
   `docs/dev/pty-host.md`. A key's echo waits neither for main nor for the output coalesce within its fast
   window (performance contract P14).
4. **The protocol is versioned from its first message.** A mismatch refuses the connection. This keeps a
   later PTY daemon that survives an app quit possible without a new protocol.
5. **A screen model in the PTY host answers for every terminal (shipped with S-5a), and hidden terminals get
   no output (shipped with S-5b, on by default since S-5c)** (D-2, D-4). The host keeps a model per PTY, fed every chunk it
   flushes, and it is the only answerer of terminal queries, on screen or not: it replies with the bytes the
   renderer's xterm would give, from the theme's colours and the cell size the window publishes. The
   renderer's terminals drop their own replies, and main's agent-terminal models answer nothing; they serve
   the MCP reads. The host can build a reveal answer, the missed output or, when its reveal buffer no longer
   holds it or the grid changed, a serialized snapshot of the screen. That answer is how a hidden terminal
   comes back (below). This amends ADR-0020: its single query answerer, main's
   agent-terminal model until the adopting pane takes the replay snapshot, is now the host's model. Its
   `pty:replay` attach path is now `pty:reveal` (it remains with `HARNU_PTY_HIDE=0`), and its resolved screen model for
   MCP reads, and spawning at the verb, stand. With `HARNU_PTY_HOST=0` the host's core, and so its models,
   run in main.

   **The models run on a worker thread of the host (shipped with S-5a2).** Serializing one full model takes
   about 200 ms, and in the host thread every key typed meanwhile waited for it (BUG-346). One
   `node:worker_threads` worker now holds all the models; the host thread keeps node-pty, the flusher, every
   write to a process and a journal per PTY, which is the reveal buffer and what a replacement worker is
   replayed from. The worker writes to no process: it sends back the replies, and the host writes them. A
   worker that keeps dying never holds a terminal, and one that cannot start leaves the models in the host
   thread. The rules are in `docs/dev/pty-host.md`, "Screen models worker".

   **A terminal nobody is looking at is sent nothing (S-5b, on by default since S-5c).** The window names
   the PTYs it is hiding; the host stops posting their output to it, on the port and on the IPC route, while
   main's copy, the pulse and the model still get every byte. Showing one asks for a reveal, the only thing
   that turns it on again. Folder terminals (screen mode) are never hidden. A terminal resized while hidden,
   or one that printed more than the 1 MiB reveal buffer holds, comes back redrawn from a snapshot, with its
   text and 10,000 lines of history; an inline image's effect is lost (D-2, narrowed). `HARNU_PTY_HIDE=0`
   delivers every PTY. The rules are in `docs/dev/pty-host.md`, "Hidden terminals".

6. **An exit restarts the host with a throttle; silence never kills it while it owns sessions** (D-3). At
   most three restarts in 60 s; every PTY ends through today's exit path, so a Claude session offers its
   resume action. A host that stops sending heartbeats but owns live PTYs is recorded as stalled and the
   operator is told; only a silent host with no live PTY is replaced.
7. **Quitting leaves no PTY-host process and no shell behind, within stated limits.** Once the quit guard
   lets a quit through, main cancels `before-quit`, closes spawn admission, reads the working sessions and
   starts a 3 s deadline; the host's cleanup is posted first, and every other teardown starts with it. The
   host hangs up every process of each PTY's session and kills what is left 500 ms later; main takes the
   cleanup over when the host does not answer in 2 s. A killed main takes the host with it and the kernel
   hangs up the shells (no watchdog); what ignores SIGHUP survives, as today. macOS and Windows keep the
   limits recorded in `docs/dev/pty-host.md`.

## Consequences

- Main-thread stalls no longer delay echo (measured: `docs/dev/perf-suite.md`, "Keystroke-to-echo after the data
  port"). They can still delay control actions (opening a session,
  hibernation) and every other UI fed by main, which a services host would address (spec D-5).
- The 20 main modules that import `pty.ts` do not change. Main still parses every PTY's output for its
  bookkeeping, now off the keystroke path; moving that is a later decision (spec NG-7).
- About 19 MB of memory per live PTY in the PTY host, measured with a full 10,000-line model
  (`tests/perf/pty-host-load.perf.ts`; the estimate was 25 MB, spec D-7), and a visible agent terminal is
  parsed three times (main's model, the host's model and the renderer's xterm).
- Serializing a full model takes about 200 ms. On the models' worker no keystroke waits for it (S-5a2), but
  a reveal that needs a snapshot does.
- With ten streaming terminals behind other tabs, the echo's p95 was 3.6 to 5.9 ms; with all ten on screen it
  was 142.5 to 196.7 ms (`docs/dev/perf-suite.md`, "Keystroke-to-echo after hiding"). Hiding does nothing for
  terminals that are on screen.
- The models parse one at a time: a terminal gets its next chunks only when the one before it has parsed, so
  a key and its echo wait for one parse, not for one per printing PTY. A query's reply can wait behind the
  models in line. A turn is capped at 64 KiB per model.
- The models still share the host's thread and heap with the output path. Under heavy output some echoes take
  3 to 5 ms instead of about 1 ms, so a key typed just before a fast window closes can miss it and wait for
  the 16 ms coalesce.
- One new dependency, `@xterm/addon-serialize` (MIT), for snapshots.
- Live shells do not survive a PTY-host crash. Claude sessions resume from their transcripts.
- One more long-lived process: its memory and CPU show in the System Monitor like the spawn helper.
