# Live check for S-6 · What was happening before a compaction (AC-16)

Run on 2026-12-30, on the build of commit `290b46d79` (branch `card/ch6-a-s6`), CLI 2.1.358.

**A real compaction was not run.** It needs the operator's login, which the check does not use. The
route was proved with the hook commands the app really gave a session, run against an invented
transcript. What that leaves unproven: that Claude Code adds both hooks' answers to the context
after a real compaction (S-1 checked that two `SessionStart` hooks of 8,000 characters arrive whole).

## Setup

- A second, isolated instance: its own `--user-data-dir`, a fake `HOME`, a virtual X server, its own
  debug port (9316).
- `claude` was a stand-in script that records its argv and waits.
- An invented repository with a handoff page in `hot.md`.
- The session was started through the app's own `ptyCreate`. From its `--settings` argument the two
  `SessionStart` commands (boot and recap, role `inject`) were run as written, with a hook body of
  `source: compact` on stdin.
- The transcript: 6.8 MB, one earlier compaction boundary, then 400 replies and reads (two results of
  2 MB), ten edits, a failed command holding an invented token, and two typed prompts. As on a real
  run, this compaction's own boundary was not written yet.

## Results

Two sessions: the transcript above, and the same one with two hostile replies added (600 KB of the
prompts block's opening words and 600 KB of recap fence openings; 8.1 MB). The first check of this
slice had found that such a reply made both hooks answer nothing.

| Check, the same in both runs                           | Result |
| ------------------------------------------------------ | ------ |
| The context holds the handoff, with the typed prompts  | pass   |
| The context holds the recap: replies, files, command   | pass   |
| The header says the newest may still be above          | pass   |
| `memory_query` is named once, by the handoff           | pass   |
| No typed prompt in the recap                           | pass   |
| Nothing from before the previous boundary in the recap | pass   |
| The invented token is masked in both answers           | pass   |
| The recap is within 8,000 characters                   | pass   |
| The recap answered within 1,000 ms                     | pass   |

| Answer                  | Size             | Time, as the command saw it | Time, as the app logged it |
| ----------------------- | ---------------- | --------------------------- | -------------------------- |
| Boot hook               | 609 characters   | 37 ms                       | —                          |
| Recap                   | 1,707 characters | 35 ms                       | 24 ms                      |
| Boot hook, hostile file | 609 characters   | 21 ms                       | —                          |
| Recap, hostile file     | 4,595 characters | 46 ms                       | 36 ms                      |

## Time on larger transcripts

`compactRecap` alone, on invented files on a tmpfs, so disk reads are not in these numbers. Three
runs each.

| Transcript                                      | Recap       | Time (ms)       |
| ----------------------------------------------- | ----------- | --------------- |
| 4.1 MB                                          | 7,451 chars | 15 / 5 / 5      |
| 35.8 MB (the largest window seen on real files) | 7,468 chars | 39 / 31 / 29    |
| 200.4 MB, no boundary                           | 7,485 chars | 154 / 154 / 159 |
| 200 MB of results only: nothing to tell         | empty       | 501 / 471 / 500 |
| 5.6 MB with a 500 KB reply and a 1 MB command   | 7,171 chars | 197 / 184 / 184 |

Measured on `223aeb660`, which kept 8 replies at most and read a long reply whole. The code now keeps
up to 20 within the same 8,000 characters and looks only at the start of a long reply.

## What real transcripts showed (structure and counts only)

491 files with 1,193 compaction boundaries, CLI 2.1.311 to 2.1.358.

- **The hook runs before the boundary is written.** On compactions prepared ahead (830), the hook had
  finished before the boundary's own timestamp in more than 99% of cases. No reply was ever written
  between a boundary and the hook's record. So the last boundary on disk at hook time is normally the
  previous one, and one with no reply after it is this compaction's.
- 1,170 boundaries were automatic and 23 manual. The summary follows its boundary by 1 to 17 lines.
- No two boundaries of a conversation were under 10 seconds apart.
- **A compaction keeps a tail of messages** (`preservedMessages`, median 129). The newest replies of
  the window are often still in the context, and at hook time it is not yet written which ones.
