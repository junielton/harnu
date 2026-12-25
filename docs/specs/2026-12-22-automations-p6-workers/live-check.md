# Live check of workers (S-9)

Run on 2026-12-24 (times are UTC) with Claude Code 2.1.358 on macOS, in a separate Harnu built from this
branch, with its own home, data folder and ports. The repository was a private one made for this check: a
cart with two functions, their tests and one GitHub Actions job. The reader polled at its default 60 s.

## AC-33: a real PR

| Part                                      | Result                               | Evidence                                                                                                                                                                                                                              |
| ----------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A red check wakes it within 2 minutes     | Pass, 3 of 3                         | Red at 22:01:41, 22:04:02 and 22:09:27; its turn began at 22:02:14, 22:05:17 and 22:10:13: 33 s, 75 s and 46 s.                                                                                                                       |
| It fixes the cause                        | Pass, 3 of 3                         | `0e0096c`, `28a3d12` and `a929da3`, one file each, tests untouched. CI was green on each.                                                                                                                                             |
| Its own fix does not wake it              | Pass, 3 of 3                         | No turn began after any of its pushes; the wake count stayed at 1, 2 and 3 until the next commit that broke the check.                                                                                                                |
| Asleep, it has no process                 | Pass, at the time read               | At 22:06:12, 33 s after its turn, no `claude` process ran for its session and Claude Code's own list of sessions did not hold it.                                                                                                     |
| 24 hours asleep, no process and no tokens | Not proven, accepted by the operator | Asleep with no process and an unchanged transcript in every sample from 22:44 to 23:44 on 2026-12-24, one every 10 minutes. The Mac restarted on 2026-12-25 and the log and the worker's record were lost, so nothing later is known. |
| A merge ends it                           | Pass                                 | On 2026-12-25, on `590d0ee1e`, a new worker was asleep with no process from 23:17:28. The operator merged its PR at 23:30:39 and the worker was finished at 23:30:59, 20 s later, with no wake and no process.                        |

## AC-34: a folder shared with an operator session

Pass. The operator session `845a81ea` had added a line to `src/notes.js` and been told to leave it uncommitted.

| Time     | What happened                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| 22:16:13 | The worker woke with `uncommitted changes · session 845a81ea-…`.                                             |
| 22:16:19 | It asked that session whether it would commit the change, wants it left alone or is done with it, and slept. |
| 22:16:23 | The session answered: leave it alone, the user is not done with that file.                                   |
| 22:16:27 | The answer woke the worker. It changed nothing.                                                              |

None of the worker's commits (`14f87fe`, `README.md` only) holds the change, which was still uncommitted at the
end. The first worker met the same change twice and committed only its own file both times.

## What the check found

Each of these is fixed in this branch, with a test that failed first; the spec's Amendments say what changed.

1. `message_session` reached no session on macOS, on `main` too: Harnu looked for the inbox in the wrong folder.
   At 22:05:26 the worker's question failed with `PEER_NO_SOCKET`; after the fix it was delivered.
2. A worker in a folder the window did not know never started.
3. A worker whose session waited at "Trust this folder?" read as working and told nobody.
4. A worker cut off before its first turn tried to resume a conversation that did not exist.

Items 2 to 4 were seen working after the fix, in one run at 22:28 to 22:43: a worker started in a folder the
window did not know, asked for the operator while the trust prompt waited, started a new session after a quit and
again after a forced stop, and finished once the prompt was answered.

A review of these fixes then found that Stop at the prompt left the same unusable session behind. With that
fixed too, at 23:03 a worker stopped at the prompt forgot the session, started a new one on **Wake now** and asked
for the operator again.

On 2026-12-25 the new worker first stopped at another prompt of that kind ("Allow external CLAUDE.md file
imports?") and asked for the operator, as intended.
