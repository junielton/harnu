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
items 1 to 4, 6 and 7 are the layout that shipped (item 3 with S-4b); item 5 is decided but arrives later (S-5) and is marked so.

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
   version 3; the client acknowledges the output copy it has taken, and a mismatch refuses the connection. The host answers `ready` once, sends a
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
5. **Hidden terminals will get no output, and a screen model in the PTY host will stand in for them (arrives
   with S-5; not shipped)** (D-2, D-4). The host will keep a model per PTY; it will answer a hidden terminal's queries with the bytes the renderer's xterm
   would give, one answerer per chunk decided when the chunk is flushed, and give a snapshot on reveal when
   the host's reveal buffer no longer holds what the consumer missed. Main's agent-terminal models will stop
   answering and serve the MCP reads only. This amends ADR-0020 once it ships: its single query answerer,
   main's agent-terminal model until the adopting pane takes the replay snapshot, becomes the host's model
   answering per chunk, and the `pty:replay` attach path becomes `pty:reveal`. Until then ADR-0020 stands. Its resolved screen model for MCP reads,
   and spawning at the verb, stand.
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
- Once S-5 lands: about 25 MB of memory per live PTY in the PTY host, an estimate to confirm (a 10,000-line model, as a
  visible terminal keeps, and a 1 MiB reveal buffer, spec D-7; about 750 MB for 30 PTYs), and a visible agent terminal will be parsed
  three times (main's model, the host's model and the renderer's xterm).
- One new dependency, `@xterm/addon-serialize` (MIT), for snapshots (arrives with S-5).
- Live shells do not survive a PTY-host crash. Claude sessions resume from their transcripts.
- One more long-lived process: its memory and CPU show in the System Monitor like the spawn helper.
- S-5 updates this record (hidden terminals and the host's screen models).
