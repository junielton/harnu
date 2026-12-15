# The PTY host process

Every terminal's `node-pty` runs in one place, the **host core** (`src/main/pty-host/core.ts`). Where
that core runs depends on one environment variable, read once when main starts:

| `HARNU_PTY_HOST` | The core runs in                                |
| ---------------- | ----------------------------------------------- |
| unset or `0`     | main, over a synchronous in-memory port         |
| `1`              | an Electron utility process (opt-in, this page) |

Spec: `docs/specs/2026-12-09-typing-path/spec.md` (S-3 and S-3b). Making the process the default,
and cleaning up every process on quit, are the next slice (S-3b-2).

## Who does what

- `client.ts` is main's side: the only thing `pty.ts` talks to. It holds a new process's events until
  `pty.start()`, acknowledges the output copy and rejects what a lost host never answered.
- `supervisor.ts` forks the host, restarts it and decides when it is down or silent.
- `entry.ts` is the process itself: the core, `ready`, a heartbeat a second and a parent check every
  500 ms that kills its PTYs and exits when main is gone.
- `protocol.ts` is the messages, version 2. Main calls the utility process's own `postMessage` once, to
  hand over a `MessagePort`; everything else goes over that port.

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

## Known limits

- **A crashed host can leave a process alive.** The host has no orphan cleanup yet: when it dies, its
  terminals hang up, and a job-controlled process that ignores the hangup survives, as it does when
  main itself is killed.
- **A spawn that timed out can be left alive.** A spawn unanswered for 10 s is refused and a kill is
  posted for it. A host that is lost before reading that kill can leave the process behind.
- **Chunk size on macOS and Windows is not measured.** The output-copy cap assumes a `data` chunk
  under 256 KiB, which is measured on Linux only.

## Checks by hand

Run them on an isolated second instance (`live-verify-second-instance.md`) started with
`HARNU_PTY_HOST=1`. The host is the `--type=utility --utility-sub-type=node.mojom.NodeService`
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
