# T545 F11: Codex measured

Measured 2027-01-01 with Codex CLI 0.180.0, a fake model (`evals/t545-codex`) and nobody signed in: each job alone in
the perf suite, and the whole app with five real Codex sessions. Contract: `docs/dev/performance-contract.md`.
Procedure of the live run: `scripts/perf/live-run.md`.

## Result

- **No stall of 50 ms or more came from Codex.** In three live runs of 5 minutes with five busy sessions, `adapter:codex.*`
  owned none, no stall's stack named Codex's code, and the main thread had no stall at all.
- **Every Codex job is inside both limits** of the perf suite (50 ms in one go, 250 ms of CPU).
- **Claude is as fast as before.** Its counters are the same with Codex's code in and its flag on (table below).
- **The app's second rule is not met, and this is for the operator to weigh.** The plan for Copilot (D-5) also asked that the
  main thread be at most 1 percentage point busier than with the flag off. With five Codex sessions at full work it was 9.0 %
  busy, against 1.5 % in a window where nothing ran. Codex's own code is 0.6 to 0.8 points of it.
- **Codex costs the main thread less than Claude Code does.** A second session measured the same work in both: 7.1 % with five
  Codex sessions, 15.9 % with five Claude Code sessions. See [Main thread](#main-thread).
- **Found: the sidebar stalls when one folder shows about 1,000 sessions, of any client.** They have to be from the last 48
  hours, or the sidebar set to show all. Each change of a session's state then held the window's thread for 120 to 165 ms
  (medians), at most 0.65 s in these runs. See [The window](#the-window). Not fixed here.
- **On Windows, Harnu cannot reach Codex as it is built today**, and since BUG-43 refuses it there. See [Windows](#windows).

## The live run

Five sessions opened through Harnu's `create_session` in one folder, each on its own `codex app-server` with its
terminal attached. Each was kept in a turn for 4 minutes 42 seconds, in a circle: 20 tool calls, an answer of 400 deltas, a
patch, and a command that prints 400 KB. Codex's store held 1,000 threads, as many as Harnu lists, all in that folder;
Claude's part of the fleet was the reference one, 10,000 transcripts. Off and on by turns, within 35 minutes.

| Run   | Turns | Main thread: stalls | owned by Codex | busy, mean (median) | Window's thread: stalls | worst  | busy, mean |
| ----- | ----- | ------------------- | -------------- | ------------------- | ----------------------- | ------ | ---------- |
| off-1 | -     | 0                   | -              | 1.55 % (0.3)        | 2                       | 57 ms  | 0.21 %     |
| on-1  | 1,087 | 0                   | 0              | 8.95 % (8.1)        | 765                     | 631 ms | 39.69 %    |
| off-2 | -     | 0                   | -              | 1.52 % (0.3)        | 3                       | 56 ms  | 0.23 %     |
| on-2  | 1,087 | 0                   | 0              | 9.34 % (8.6)        | 981                     | 646 ms | 41.57 %    |
| off-3 | -     | 0                   | -              | 1.51 % (0.3)        | 1                       | 50 ms  | 0.24 %     |
| on-3  | 1,088 | 0                   | 0              | 8.59 % (7.5)        | 846                     | 646 ms | 40.64 %    |

- Stalls are counted from the collector's start, 20 s after the window was up. Before it, every run has 3 to 5 main-thread
  stalls of Harnu's own start (worst 465 ms), with Codex off as well as on.
- Each "on" run made about 148,000 notifications, 109,000 of them deltas. All 3,262 turns completed and none asked anything.
- A session took 1.1 to 1.3 s to open, answer included. All servers were gone when the window closed.
- The runs are of `d90bae65b` (auto mode) with this branch. The branch was then rebased onto `2c812e7c3`, which changes what an
  agent's prompt the operator starts may do, and nothing that runs here.

### Main thread

An "off" window has no session at work, so the 7.4 points are the price of five busy sessions, not of Codex against
another client. **The second session that checked this unit measured that** (2027-01-01, head `779d9579d`, this Mac), with the
real programs on fake models and the same circle of work. One minute each, by turns; the share is that of 38 steady seconds:

| At work                              | Runs | Turns per session | Main thread busy, mean (range) | Main-thread stalls            |
| ------------------------------------ | ---- | ----------------- | ------------------------------ | ----------------------------- |
| nothing                              | 2    | -                 | 0.5 %                          | 0                             |
| five Codex sessions                  | 3    | 38                | 7.1 % (7.0 to 7.2)             | 0                             |
| five Claude Code sessions, Codex off | 3    | 35 to 36          | 15.9 % (14.8 to 16.6)          | 4, of at most 52 ms, no owner |

Two differences remain: each client had its own fake model, and Codex's folder showed about 1,000 rows against Claude's 50,
which does not favour Codex. Their raw files are not in this repository. D-5's rule compares with the flag off, which is an
idle window here and there, so it still fails. D-5 also asks for runs of 15 minutes; these are shorter.

- **Codex's JavaScript** is 0.6 to 0.8 points: a 15 s CPU profile has the sockets of all five sessions at 0.75 % with
  everything they cause (`live/on-prof.main-profile.txt`). All that it saw was 3 %.
- **The rest is not JavaScript.** A native sample of 10 s has the thread waiting 92 % of the time, and most of
  the other 8 % lies under Electron's event loop. That it is the number of wake-ups that costs, one for each chunk of a
  socket or a terminal, is a guess: the sample has few names below that (it is not among the raw files).
- It is not the listing: with 50 threads in the store in place of 1,000 the share was the same (10.8 %, 70 s).
- System notifications took 0.5 points: one is posted for each turn that ends, 3.9 a second here.

### The window

`component:SidebarFolder` owned nearly every stall: the folder that holds the sessions draws all its rows again on each
change. What changes with the number of rows, 70 s each:

| In the folder                                          | `SidebarFolder` stalls | worst  | other stalls | worst  | busy, mean |
| ------------------------------------------------------ | ---------------------- | ------ | ------------ | ------ | ---------- |
| 1,000 Codex threads, five sessions at work             | 108                    | 541 ms | 1            | 234 ms | 25.6 %     |
| 50 Codex threads, five sessions at work                | 0                      | -      | 92           | 213 ms | 9.8 %      |
| 1,000 Claude sessions, one growing twice a second, off | 22                     | 61 ms  | 48           | 81 ms  | 4.8 %      |

So the row count is the cause of the long ones, and Claude's rows cost too. The two clients are not compared like for like here:
five Codex sessions change state far more often than one growing transcript. The second session saw the same with Claude only and
Codex off: 61 such stalls in 41 s, median 215 ms, worst 2.4 s, a profiler running for part of it.

**It takes rows that are shown.** The sidebar shows the sessions of the last 48 hours unless **Show sessions within** is set to
something else. All sessions here were new. With 1,000 Claude sessions dated 12 days back the second session got 50 rows and no
such stall. So it needs about 1,000 recent sessions in one folder, or that setting on **All**.

The stalls that no owner has come with any
change on a fleet of 10,000 transcripts. Typing in a terminal waits behind these stalls, so a user with such a
folder would feel them. It needs a card of its own.

Raw files: [`T545-F11/`](T545-F11/). `live/on-trial.*`, `on-few-threads.*` and `off-claude-rows.*` are the three rows above,
`live/*.busy.json` the busy share every 1.5 s.

## The perf suite

The reference fleet of `docs/dev/performance-contract.md` with a Codex store of 10,000 threads and 15 live sessions, each over a
scripted app-server. Medians of five runs; within a run each figure is the best of up to 25 repeats. None broke a limit.

| Job                                       | What it holds                                         | Longest run, median (worst) | Cost, a quarter → all | Files touched |
| ----------------------------------------- | ----------------------------------------------------- | --------------------------- | --------------------- | ------------- |
| Listing, every 30 s                       | 1,000 rows in 10 pages, put into the fleet            | 2.2 ms (2.3)                | 2.4 → 2.3 ms          | 0             |
| Events: a turn of all 15 sessions at once | 7,665 frames, 7,500 of them deltas Harnu drops        | 5.3 ms (5.6)                | 1.5 → 5.2 ms          | 0             |
| Launch of all 15 at once                  | with Harnu's document; the scripted server's work too | 6.3 ms (6.5)                | 2.4 → 7.4 ms          | 5 → 16        |
| First-event watch                         | armed and stopped for 15                              | under 1 ms                  | 0.1 → 0.1 ms          | 0             |
| Guard hook                                | a 64 KB patch of each of 15                           | under 1 ms                  | 0.3 → 0.9 ms          | 0             |
| Headless output                           | 5 MB parsed once; no automation uses it yet           | 2.0 ms (2.2)                | 2.0 → 1.9 ms          | 0             |

- **Events per second:** 7,665 frames in 5.2 ms is about 1.5 million a second, WebSocket decoding not included. The five live sessions made about 520.
- The listing does not grow from a quarter to all, as Harnu stops at 1,000 rows.
- **One large patch**, measured apart: a guard call of 7.4 MB takes 4.1 ms to parse and 2.4 ms to judge (medians of 15), and the
  worst was 10.5 ms. Harnu takes calls of up to 8 MB.

Four of the six have their five runs from both configurations together (three with the flag off, two on): in the other five
those cases failed, as the suite's files share one process and another file had loaded the adapter first. That was a fault of
the new cases, which is fixed in this branch; nothing they measure changed.

## Claude with Codex's code in

Five runs each: `baseline` is `2c812e7c3`, the Codex branch without this unit; the other two are `a3df8cb80`, this unit, without and
with `HARNU_EXPERIMENTAL_CLIENTS=codex`. The rule is D-2's: equal counters, and a cost of at most 1.25 times the baseline
or 8 ms more. **All 24 cases match in both**, those of Copilot and Antigravity included. Claude's own:

| Case                              | Baseline | Flag off | Flag on | Files touched | Store reads |
| --------------------------------- | -------- | -------- | ------- | ------------- | ----------- |
| `main/hibernation-mission-owners` | 0.1 ms   | 0.1 ms   | 0.1 ms  | 2             | 0           |
| `main/main-checkout-root`         | 0.1 ms   | 0.1 ms   | 0.1 ms  | 0             | 0           |
| `main/your-move-gate-tick`        | 43.3 ms  | 43.5 ms  | 42.9 ms | 1001          | 0           |
| `main/your-move-mid-turn-sweep`   | 39.2 ms  | 38.2 ms  | 43.8 ms | 1001          | 0           |
| `renderer/nest-by-lineage`        | 0.2 ms   | 0.2 ms   | 0.2 ms  | 0             | 2363        |
| `renderer/palette-closed`         | 0.3 ms   | 0.3 ms   | 0.3 ms  | 0             | 11          |
| `renderer/partition-shelved`      | 1.2 ms   | 1.2 ms   | 1.2 ms  | 0             | 1121        |
| `renderer/store-attention`        | 0.1 ms   | 0.1 ms   | 0.1 ms  | 0             | 1           |
| `renderer/store-supervision-load` | 0.5 ms   | 0.5 ms   | 0.4 ms  | 0             | 4           |
| `renderer/zones-and-repo-groups`  | 0.4 ms   | 0.4 ms   | 0.4 ms  | 0             | 2864        |

- No case reads the flag, so "on" runs the same code as "off". It stands here as a second sample. The flag's effect on the
  running app is the live run above.
- The baseline is the Codex branch and not `main`: it says what this unit changed. Each earlier Codex unit had its own tests.
- **Two things fail on the baseline too, and are not from this unit.** `cold-boot.perf.ts` (297 ms against its limit of 50 ms, in
  all 15 runs; the contract says it fails on such a machine and passes on CI). And the file count of
  `main/antigravity-sessions-refresh` changes from run to run (1,703 to 1,878 on the baseline), so the folding script refuses it;
  it was left out of the folding, and its timings are in the raw files.

## Machine, commits, disturbance

- Apple M5 Pro, 18 cores, 64 GB, macOS 26.7.3 (arm64), node v24.21.0, Codex CLI 0.180.0 from npm.
- The perf suite ran under `caffeinate` with a throwaway `HOME`, one run at a time. Load stayed under 5.2 of 18 cores.
- The live runs used a throwaway `HOME` and `CODEX_HOME`; nobody was signed in and no request left the machine.
- **What else ran:** the operator's own Harnu and their Codex daemon (2 processes, idle) the whole time. Another session tested
  Codex on this machine until 03:30. A first set of fleet runs fell into that time and was thrown away; all runs here are later.
- A sampler wrote the load every 15 s in every run: `fleet/load-sampler.txt`, `live/*.load.txt`.

## Findings

1. **The sidebar draws every row of a folder on each change** (`SidebarFolder.vue`, no virtual list). Long stalls from about
   1,000 shown rows in one folder, of any client.
2. **Codex cannot run on Windows as Harnu is built** (next section). Since BUG-43 Harnu says so and starts nothing there.
3. **The main thread's share with five busy sessions** is over D-5's 1 point. Most of it is outside
   JavaScript, and five Claude Code sessions cost about twice as much.
4. **`main/antigravity-sessions-refresh` has an unsteady file count**, so `reference-fleet.mjs` ends with `COUNTERS_UNSTABLE`
   for every branch until that case is made steady.

## Windows

Nothing of this ran on Windows. "Known" was read in the code or in a source at the tag `rust-v0.180.0` of
`openai/codex`; "guess" follows from it; the last column only a machine can answer. The checklist for the operator is
[`docs/dev/windows-check-T545-codex.md`](../dev/windows-check-T545-codex.md).

**Harnu as it is cannot run a Codex session on Windows.** Two things stop it, each alone enough:

1. Codex listens only in a folder that is private in its own sense: one entry in the access list, for the user, not
   inherited. Harnu makes `<userData>\codex` itself, with Node's `mkdir`, whose mode means nothing on Windows. Codex
   then ends with "path is not private to the current user".
2. Codex's socket is a real Unix socket (`AF_UNIX`, through the `uds_windows` crate). Node's `net.connect({ path })`
   opens named pipes on Windows, and only those: its documentation says so, and libuv's Windows pipe code has no
   `AF_UNIX` in it (issue 2537 and pull request 5267 of libuv, both open on 2027-01-01).

So D-12's option (a), the Unix socket, fails for Harnu's own connection, though Codex supports it.

| Point                    | Known                                                                                                                                                                                                                                                               | Guess                                                                                                                  | Only a Windows machine shows                     |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Finding Codex            | Harnu takes only an `.exe` that `where.exe` names (`cli.ts`). npm's launcher is `codex.js`, which starts `vendor\<triple>\bin\codex.exe`. Codex's `install.ps1` puts a real `codex.exe` on `PATH`                                                                   | An npm install reads **Not installed**, as npm puts `codex.cmd` on `PATH`. Copilot's lookup solves the same            | with T144                                        |
| The probe's home         | Codex's home is `CODEX_HOME`, else the account's known folder; it reads neither `HOME` nor `USERPROFILE`. Harnu's probe sets `CODEX_HOME`, so it stays out of the real `.codex`                                                                                     |                                                                                                                        | with T144                                        |
| The socket, Codex's side | Listens on `unix://` and `codex resume --remote unix://` connects to it, both with `uds_windows`; a path may have 107 bytes                                                                                                                                         | The terminal would work where Harnu's own connection does not                                                          | W-3 (the listening part)                         |
| The socket, Harnu's side | Cannot connect (above). Harnu also joins the path with `/`                                                                                                                                                                                                          | The start waits 10 s, or ends at once when Codex refuses the folder                                                    | W-3                                              |
| Other ways in            | `codex app-server proxy --sock <path>` relays the socket over stdio. `--listen ws://127.0.0.1:<port>` takes a token (`--ws-auth capability-token`), and the terminal one too (`--remote-auth-token-env`). Codex calls that transport "experimental and unsupported" | The relay keeps the supported socket and needs one more process per session. Both answered Harnu's probe on this Mac   | W-3                                              |
| Stopping a server        | Harnu signals the server's process group, `process.kill(-pid)`, and passes over "no such process"                                                                                                                                                                   | Windows has no groups, so the signal reaches nothing and a server that did start keeps running                         | with T144                                        |
| Servers a crash left     | The sweep asks `ps`, which Windows lacks                                                                                                                                                                                                                            | It stops nothing                                                                                                       | not in the check: it needs a server that started |
| The guard hook           | Harnu sends none on Windows: its script is for `/bin/sh`. Codex has `commandWindows` beside `command`, which replaces it there, and the hash that the operator trusts covers the one in effect. It runs in the session's shell: `pwsh`, `powershell`, then `cmd`    | A PowerShell script like Copilot's would do: the call comes on stdin as UTF-8, and the trust is given once per machine | not in the check: there is no script yet         |
| A path in the guard      | `guard.ts` takes a path for absolute when it starts with `/`                                                                                                                                                                                                        | `C:\…` in a patch would read as a path inside the folder, so the PowerShell script needs that changed first            |                                                  |
| Codex's sandbox          | `windows.sandbox` is unset by default, which means off: Codex then holds a session to reading and asks before commands. `elevated` needs an administrator once and makes two local accounts; `unelevated` needs none                                                | The **Ask** posture would ask for much more than on a Mac                                                              | not in the check: it needs a session             |

**For the operator to decide, once the check has run:** the relay or the port with a token. The relay is the
smaller step from D-12, as it stays on the transport Codex supports. Until one is built, D-12's own rule holds: Codex
stays experimental. Since BUG-43 Harnu also refuses it on Windows with that reason (`unsupportedPlatforms`) and runs no
`codex` there. So the guesses in the table about a start, its leftovers and finding Codex describe what Harnu would do
without the refusal; the check looks at the way in (W-3) and at the refusal, and the rest waits for T144.
