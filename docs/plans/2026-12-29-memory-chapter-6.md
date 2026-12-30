# Memory chapter 6: build plan

Six specs, 44 slices, 10 waves, at most 6 sessions at once. Mission `mnt-3804f3ee`. The specs are
`docs/specs/2026-12-29-memory-<name>/spec.md`; all are `status: approved` (operator, 2026-12-29), every decision at its default.

| prefix | spec              | prefix | spec         |
| ------ | ----------------- | ------ | ------------ |
| A      | every-session     | D      | safe-store   |
| B      | search-by-meaning | E      | parity-proof |
| C      | capture-gaps      | F      | first-use    |

`A-S-1` is slice S-1 of spec A.

## How to run it

- The chapter branch is `docs/memory-chapter-6` (pull request #720). Every slice forks from it, and
  the chapter reaches `main` as that one pull request. By the operator's word, the build started
  before pull request #708 is on `main`.
- A slice comes into the chapter branch after a second session checked it, by rebase, never by a
  merge commit.
- A slice may start as soon as what it waits for is merged and no running slice holds one of its
  files. The waves are the shortest full schedule, not a gate.
- No two slices of a wave share a file (checked against each slice's `files-may-touch`). "Pushed later
  by" says which shared file, or the limit of 6, held a slice back.
- Hand `E-S-6` the comparison of 2026-12-24 (the main checkout's
  `.harnu/out/memory-vs-ai-memory-final.md`); it commits it.
- "Decisions first" names the decisions a slice builds on (`B D-4` is decision D-4 of spec B). All
  are answered, at the default.
- **Shared docs.** No slice edits `CHANGELOG.md`, `docs/harnu-features.md` or `docs/user/`. A slice
  with something to say there adds `docs/plans/memory-chapter-6-fragments/<slice id>.md`, one heading
  per target file. The fragments are tracked; `F-S-6` writes the three targets once and removes them.
- **Gates.** Each slice passes typecheck, lint, tests, format, the English gate, the spec gate and the
  identifier test. The changelog, awareness and user-docs gates judge the one final pull request,
  which `F-S-6` makes pass.
- `E-S-7` and `E-S-8` run as sessions, not worktrees. `E-S-7` is the first run of both tools. If it
  shows ai-memory ahead beyond the margin on reworded questions, in either track, spec B gains a
  slice for an embedding model, built before `F-S-6`; the chapter does not close without it.

## Slices

| wave | slice  | what it builds                                    | waits for                                | pushed later by a shared         | decisions first                                               |
| ---- | ------ | ------------------------------------------------- | ---------------------------------------- | -------------------------------- | ------------------------------------------------------------- |
| 1    | A-S-1  | Shared seam: roles, session records, recap route  | —                                        | —                                | —                                                             |
| 1    | C-S-1  | One mask on every copy                            | —                                        | —                                | —                                                             |
| 1    | D-S-1  | Page writes are atomic                            | —                                        | —                                | —                                                             |
| 1    | D-S-6  | A page read is a window                           | —                                        | —                                | —                                                             |
| 1    | E-S-1  | Corpus format, loader, validator, seed set        | —                                        | —                                | —                                                             |
| 1    | E-S-6  | Rows and verdict                                  | —                                        | —                                | —                                                             |
| 2    | A-S-2  | Read verbs for agent-started sessions             | A-S-1                                    | —                                | A D-2, A D-3                                                  |
| 2    | A-S-5  | What a session that died was doing                | A-S-1, C-S-1                             | —                                | A D-6                                                         |
| 2    | B-S-1  | Ask again with other words                        | —                                        | —                                | C D-5, C D-6, D D-4                                           |
| 2    | C-S-2  | A short session leaves a brief digest             | C-S-1                                    | —                                | C D-1, C D-2                                                  |
| 2    | D-S-2  | History engine                                    | D-S-1                                    | —                                | D D-1                                                         |
| 2    | F-S-1  | Words and design for every state                  | —                                        | —                                | F D-1, F D-2, F D-4, F D-5, F D-7, C D-4, C D-9, D D-2, D D-6 |
| 3    | C-S-3  | Prompts outlive their transcript                  | C-S-1                                    | room (6 a wave)                  | C D-3, C D-4, B D-4                                           |
| 3    | C-S-5  | A new repository gets its past sessions           | C-S-2                                    | —                                | C D-7                                                         |
| 3    | D-S-3  | Restore                                           | D-S-2                                    | —                                | —                                                             |
| 3    | D-S-7  | Entry fields: `expires` and `contradicts`         | D-S-2, D-S-6                             | —                                | —                                                             |
| 3    | F-S-2  | Memory is two clicks away                         | F-S-1                                    | —                                | F D-1, F D-2                                                  |
| 3    | F-S-3  | The first day                                     | F-S-1                                    | —                                | F D-6                                                         |
| 4    | A-S-3  | The brief for an agent-started session            | A-S-1, C-S-1, D-S-7                      | —                                | A D-1                                                         |
| 4    | A-S-4  | The handoff in your own terminal                  | A-S-1                                    | memory-handoff.ts                | A D-5                                                         |
| 4    | B-S-2  | A page is cut into words once                     | —                                        | room (6 a wave)                  | —                                                             |
| 4    | C-S-4  | What a command printed                            | A-S-2, C-S-3                             | —                                | C D-5, C D-6                                                  |
| 4    | D-S-8  | The check rules                                   | D-S-7                                    | —                                | D D-4                                                         |
| 4    | F-S-4  | One "review" tab                                  | F-S-3                                    | —                                | F D-4                                                         |
| 5    | A-S-6  | What was happening before a compaction            | A-S-1, C-S-1                             | room (6 a wave)                  | A D-7                                                         |
| 5    | B-S-3  | Keep it, and reuse it                             | B-S-2                                    | —                                | B D-2, B D-3                                                  |
| 5    | C-S-8  | The kept-sessions row                             | C-S-3, F-S-1                             | memory-ipc.ts                    | —                                                             |
| 5    | D-S-4  | The history in the pane                           | D-S-3, F-S-4                             | —                                | —                                                             |
| 5    | D-S-9  | Agents see the flags where they take decisions up | A-S-3, D-S-8                             | —                                | —                                                             |
| 5    | E-S-2  | The public set and the filler generator           | E-S-1                                    | room (6 a wave)                  | —                                                             |
| 6    | B-S-4  | Other words in one call                           | B-S-1, B-S-3, E-S-1, E-S-2               | —                                | —                                                             |
| 6    | C-S-7  | Paths left out                                    | C-S-4, C-S-5                             | memory-handoff.ts                | C D-10                                                        |
| 6    | D-S-10 | The review tab says it                            | D-S-4, D-S-8, F-S-4                      | —                                | —                                                             |
| 6    | E-S-3  | Runner and scoring                                | E-S-1                                    | room (6 a wave)                  | —                                                             |
| 6    | E-S-4  | Harnu adapter                                     | A-S-5, A-S-6, C-S-4, C-S-5, D-S-8, E-S-1 | —                                | —                                                             |
| 6    | E-S-5  | ai-memory adapter                                 | E-S-1                                    | room (6 a wave)                  | —                                                             |
| 7    | B-S-5  | Past sessions: answers and command output         | B-S-4, C-S-3, C-S-4                      | —                                | B D-4                                                         |
| 7    | D-S-5  | Backup file and Clear history                     | D-S-4                                    | MemoryPane.vue, preload/index.ts | D D-2, D D-6                                                  |
| 8    | C-S-6  | Capture only where turned on                      | C-S-4, F-S-1                             | memory-ipc.ts, preload/index.ts  | C D-9                                                         |
| 8    | D-S-11 | Cold pages rank last                              | B-S-4, D-S-7                             | memory-store.ts                  | D D-5                                                         |
| 8    | E-S-7  | First run of both tools, baseline and floor       | B-S-4, B-S-5, E-S-2, E-S-3, E-S-4, E-S-5 | —                                | E D-1                                                         |
| 8    | F-S-5  | The safe store's pieces sit where drawn           | C-S-8, D-S-4, D-S-5, D-S-10, F-S-4       | —                                | F D-3, F D-7                                                  |
| 9    | F-S-6  | The chapter's docs, and a first read              | all of waves 1 to 8                      | —                                | —                                                             |
| 10   | E-S-8  | The comparison, made again                        | F-S-6, and A to D merged                 | —                                | E D-1, E D-3                                                  |

## The last two steps

1. `F-S-6`, the docs slice.
2. `E-S-8`, the comparison made again. The chapter passes only when its verdict command exits 0.

## Rows

The 17 worse and 2 unknown rows of the comparison, and the rows that differ by choice.

| row  | was       | closed by                         | or accepted by |
| ---- | --------- | --------------------------------- | -------------- |
| R02  | worse     | A AC-14                           | A D-6          |
| R04  | worse     | C AC-5 to AC-8                    | C D-1          |
| R05  | worse     | C AC-9 to AC-15, AC-20            | C D-5          |
| R07  | worse     | C AC-16, F AC-4 to AC-8           | C D-7          |
| R11  | worse     | A AC-16                           | A D-7          |
| R13  | worse     | D AC-13, AC-14                    | D D-3          |
| R14  | worse     | B AC-6, AC-7, AC-10               | B D-1          |
| R15  | worse     | B AC-11 to AC-13, C AC-14, AC-20  | B D-4          |
| R21  | worse     | D AC-17 to AC-21, F AC-18, AC-19  | D D-4          |
| R22  | worse     | D AC-15, AC-16, AC-22             | D D-5          |
| R27  | worse     | C AC-1 to AC-4                    | C D-8          |
| R28  | worse     | C AC-17 to AC-19                  | C D-9, D-10    |
| R31  | worse     | D AC-1 to AC-12, F AC-15 to AC-17 | D D-6          |
| R32  | worse     | E AC-3, AC-6, AC-9, AC-11         |                |
| N1   | worse     | A AC-7, AC-9                      | A D-1, D-3     |
| N2   | worse     | A AC-12                           | A D-5          |
| N4   | worse     | B AC-4, AC-5, AC-8                |                |
| R19b | unknown   | E AC-10                           |                |
| N3   | unknown   | E AC-9, AC-12, B AC-7             | B D-1          |
| R18  | by choice |                                   | B D-1          |
| R19  | by choice |                                   | E D-3          |
| R24  | by choice |                                   | E D-3          |
| R25  | by choice |                                   | E D-3          |
| R26  | by choice |                                   | E D-3          |
