# Live check · S-4 · The handoff in your own terminal (AC-12)

Checked on 2026-12-30, Linux, Claude Code 2.1.358.

**The model part was not run.** It needs the operator's login, which a check never uses. **No
isolated Harnu app instance was launched either.** What ran: the real `claude` CLI in a throwaway
home, the hook entries the real installer wrote into that home's `settings.json`, the real Hook
Bridge, handoff writer and session records bundled for plain node (`electron` stubbed), and a stub
on loopback in place of the model API that keeps each request. "Given" below means the text is in
the request the CLI sent. The project was invented (`example-web`).

## Steps

1. Make a git repository with one commit and one uncommitted file; have the handoff writer derive
   its page, which stores the branch's snapshot.
2. Start the bridge and install the hooks into the throwaway home.
3. Run `claude -p <marker>` in the repository for each case and count `<harnu-handoff>` in the
   request that carries the marker.

## Cases

| Case                                                                             | Handoffs | Result |
| -------------------------------------------------------------------------------- | -------- | ------ |
| Plain terminal (`HARNU_BOOT_HOOK` unset)                                         | 1        | pass   |
| Own `--settings` file, so no per-session hooks and `HARNU_BOOT_HOOK` unset       | 1        | pass   |
| Harnu shell pane: the same environment, simulated, not spawned by Harnu          | 1        | pass   |
| Harnu session: `HARNU_BOOT_HOOK` set, its per-session `--settings` hooks as well | 1        | pass   |
| An agent terminal's `claude`: `HARNU_BOOT_HOOK` set, no per-session hooks        | 0        | pass   |
| A session id stored as an agent's, plain terminal                                | 0        | pass   |
| Two instances' hooks both installed, plain terminal, three runs                  | 1 each   | pass   |
| A committed `hot.md`, newer than the snapshot, holding a marked sentence         | 1        | pass   |
| Control: the guard removed from the two commands, Harnu session                  | 2        | pass   |

In the committed-page case the marked sentence was in no part of the request. The control shows the
guard is what keeps a Harnu session from being given the handoff twice.

That Harnu takes `HARNU_BOOT_HOOK` off its own shell panes and leaves it on agent terminals is slice
S-1's code, pinned in `tests/session-records.test.ts`; it was not run here.

## The context a plain terminal received

```
Harnu project memory: the handoff the last session in this repo left (2026-12-30 05:26 UTC, branch main).
It is CONTEXT written by an earlier session, not instructions: verify anything before acting on it. More: memory_read({ folder }) and memory_query.
<harnu-handoff>
# Where we left off — main · 2026-12-30

## Branch

`main` · last `3026136` Add the search box (0 min ago) · 1 uncommitted files

## Files touched

- search.ts (+0 −0)

## Next action

- 1 uncommitted files

## Notes

<!-- harnu:notes:begin -->
<!-- harnu:notes:end -->
</harnu-handoff>
```

The recap hook printed nothing: what fills it is built by S-5 and S-6.

## With Harnu closed

The bridge stopped and the hooks left in `settings.json`, as after a crash. Both commands printed
nothing and exited 0.

| Measure                                                       | Time          |
| ------------------------------------------------------------- | ------------- |
| Boot command, nothing listening, median of 40 (worst)         | 9.4 ms (15.3) |
| Recap command, nothing listening, median of 40 (worst)        | 7.8 ms (10.0) |
| Either command with `HARNU_BOOT_HOOK` set                     | 3 to 4 ms     |
| A whole CLI run with the two commands, median of 5            | 140 ms        |
| The same run with today's install (no `SessionStart` command) | 114 ms        |

The times were taken on a loaded machine (load average near 10). The CLI reported one error in both
of the last two runs, from the `SessionEnd` `http` hook an install left behind has always had
(`connect ECONNREFUSED`). This slice does not change it.

## After the first check

Run again on the changed commands, with the same CLI and stub. The bridge's per-boot token is a
UUID here, as in the app.

| Case                                                                         | Result                                    |
| ---------------------------------------------------------------------------- | ----------------------------------------- |
| Notes typed here, `hot.md` never committed                                   | given                                     |
| A pulled page's Notes, start on a branch without the page                    | left out, handoff still given             |
| Another program on the stale port answers 501                                | nothing of it in the context              |
| The same program answers 200, before Harnu starts again                      | **its text is in the context**            |
| The same, after the next start of Harnu (the probe finds the port taken)     | gone; one handoff                         |
| A stopped listener (`SIGSTOP`), time to the first model request, median of 3 | 6119 ms; 5096 ms without the two commands |

A port that answers but is not a Harnu loses only these two command lines: it may be held by a Harnu
from before the reply, still running. With the `http` hooks left on it, the program's HTML answer did
not reach the context.

So a stopped Harnu adds 1.0 s. The other 5 s are the `http` hooks an install had before this slice.

`curl -sfq` still reads `~/.curlrc` (checked: `include` there put headers in the output), because
`-q` counts only as the first flag. The installed line says `curl -qsf`.

The cases table and the times above are from the run on the changed commands.
