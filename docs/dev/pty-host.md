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
touches only the processes it started.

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

The macOS and Windows rows stay "pending, by hand" until someone runs the script's steps there
(`kill -9` on main, then look for the host, the shells and the job) and records the result here.
