# PRD · Typing never waits for background work

Card: T696 (with T882, T883, T884, T885) · Spec: `docs/specs/2026-12-09-typing-path/spec.md` ·
ADR: `docs/adr/0029-pty-host-process.md`

## Who it is for

The operator runs many Claude Code sessions at once, often with several terminals visible side by side
in tab groups. They type into one while others stream output, missions tick, Your move judges turns and
cleanup scans the disk. Today any of that background work can freeze typing in every session for 100 ms
to several seconds (BUG-240, BUG-261, BUG-262, BUG-265, BUG-266). The operator reads that as "Harnu is
slow" and asks whether it should be rewritten in Rust.

## What the operator sees once it ships

- A key pressed in any terminal echoes at once, also while ten other sessions stream and a background
  job runs. No setting to turn on.
- Switching to a terminal that was hidden shows its screen exactly as it would have been, with no gap,
  duplicate or garbled line.
- A hidden session still shows its pulse, needs-input and finished states in the sidebar, as before.
- If the process that runs the terminals crashes, the window stays responsive, each affected session ends
  the way an exited session does (a Claude session offers Resume), and one notice says what happened. If it
  stops answering, Harnu keeps it and its sessions and says so, instead of ending them on a guess. Harnu restarts that process up to three times in a minute; after that it stays down and the
  notice says to restart Harnu. A minute later, opening a terminal tries once more.
- Nothing new to configure, and no visible change to the terminal's look.
- The same holds for Codex and Antigravity (`agy`) sessions, not only Claude Code.

## Edge cases

- **A flood after a keystroke** (`cat` of a large file): only the first 32 KiB skip the coalesce; the rest
  is batched as today, so the fast path cannot become a new flood.
- **A hidden terminal whose output passed the 1 MiB reveal buffer**: on reveal it gets a snapshot of its screen
  model, so the visible screen, cursor and modes are exact, and it keeps the same 10,000 lines of scrollback a
  visible terminal keeps (spec D-7), so a shell, Codex or `agy` loses no more history by being hidden.
- **A program that asks the terminal something while hidden** (cursor position, colours, keyboard
  protocol): the screen model answers, once. Measured: Claude Code, Codex and `agy` ask only at startup.
- **A session that is booting or a shell in screen mode** keeps receiving output while off screen, so prompt
  injection and screen snapshots behave as today.
- **An agent terminal or helper shell with no pane open** counts as hidden: it costs the renderer nothing and
  never waits on an acknowledgement.
- **Many visible panes at once**: each holds a WebGL context; the scout (S-7) checks the margin to
  Chromium's cap on the build that hides terminals (S-5).
- **A lost acknowledgement** from the renderer: after 2 s the host asks (`pty:ackQuery`), and the PTY stays paused until the consumer answers (S-6, AC-33), so nothing is buffered without bound.
- **Agent terminals** (`spawn_terminal`, `read_terminal`, `send_terminal`) keep their behaviour, their
  screen model and their scrubbing.
- **Hibernation, replay after a renderer reload and kill-on-quit** keep working with the PTYs in another
  process.
- **A version mismatch** between main and the PTY host (a half-applied update) refuses to connect and says
  so, instead of delivering garbled data.

## Alternatives considered

- **Rewrite in Rust (Tauri or native).** Rejected. The measured stalls came from design (work on the
  wrong thread, whole-fleet rescans, a fork of a large process), not from the runtime. Half of the load
  was in the renderer, which a native backend does not change. Tauri on Linux renders through
  webkit2gtk, a worse host for xterm.js than Chromium. A rewrite costs months and drops every shipped
  feature. Recorded in ADR-0029.
- **Keep the PTYs on main and only remove offenders one by one.** This is what the last six fixes did.
  Each new feature can bring the same class back; the contract (P1) catches it only after it ships.
- **Move the PTYs out but keep the data path through main.** Simpler, and it
  works when main is light. Harnu's main stalled 7 % of the measured time, so a busy main would still delay
  echo. Kept as the fallback option of D-1.
- **Hide terminals first, with the ring only, and move the PTYs later.** Cheaper to start, but measured: the
  ring alone lost 39 of 40 rows for a program that draws once, and main's stalls, the larger delay, would
  stay. Rejected; the screen model it needs lives in the PTY host.
- **A services host first, PTYs later.** Moves twenty modules that import `pty.ts` and the stores that
  hold state; larger and riskier than moving the PTYs, and it would not remove the renderer's cost of
  hidden terminals. Deferred to its own spec by default (D-5).
- **A PTY daemon that survives an app quit.** Valuable later, not needed for latency. The
  protocol is versioned so it stays possible (NG-3).
