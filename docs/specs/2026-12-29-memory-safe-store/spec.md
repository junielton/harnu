---
status: approved
tier: large
---

# Memory that cannot be lost, and says when it is old or contradicts itself

## Problem

Four rows of the comparison with ai-memory v3.8.1 (`6e63c512`), checked at `cc8d1f6b1`:

| Row                      | Today in Harnu                                                                                         | ai-memory                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| R31 history              | None. `.harnu/` is git-ignored, so a bad edit, a `git clean -xdf` or a deleted folder loses the memory | wiki auto-committed to git, plus `backup` / `restore`                                        |
| R13 page size            | `readMemoryPage` returns a named page whole; `decisions.md` here is 596,986 bytes, `index.md` 213 KB   | 12,000 characters by default, 64,000 at most                                                 |
| R21 contradiction, stale | Nothing, beyond a model superseding an entry                                                           | daily rule lint: declared clashes, similar-vector candidates, source file missing or changed |
| R22 expiry               | Nothing ages; you delete files by hand                                                                 | cold session pages evicted and `expires_at` honoured, on by default                          |

Measured on this repository's memory on 2026-12-29 (counts only): 3,700 Markdown files, 17.3 MB of text, 28.8 MB of assets, 501 digests in the last 30 days, 201 live addressable decision entries, 16 of which watch a path that the main checkout once had and no longer has.

Request atoms:

- R-1 The memory has a history and a backup, so it cannot be lost by an edit or a disk accident.
- R-2 Restoring is one action in the app.
- R-3 Reading a big page does not return all of it.
- R-4 Somebody is told that two pages disagree.
- R-5 Somebody is told that a page names code that is gone.
- R-6 Old things expire.
- R-7 Expiry never deletes by itself; a digest is never lost.
- R-8 The user or an agent sees all this without a new nag.
- R-9 A committed secret stays in history: that is stated and can be acted on.

### History: git against snapshots

One simulated year on invented text: 3,700 pages at the start, 17 digests, 4 decision appends, 25 card edits and 20 `hot.md` writes a day, 24,090 writes, with `decisions.md` growing from 0.6 to about 2 MB.

| Design                                                       | Disk after one year |
| ------------------------------------------------------------ | ------------------- |
| Git, one commit per write, after `git repack -adf`           | 39 MB               |
| gzip copy of the old version, first write of a file each day | 213 MB              |
| gzip copy of the old version on every write                  | 783 MB              |

Git on that tree: one-file add and commit 25 ms median (`hot.md`), 59 ms (`decisions.md`), in a child process; a first snapshot of 3,700 files 1.1 s; the whole log of one file 49 ms. So git.

### Where the history lives

The history is a git directory **outside** the memory folder, `~/.harnu/history/<folder>--<hash8 of the checkout>.git`, with the memory folder as its work tree. A repository inside `.harnu/memory/` dies with the folder it protects (`git clean -xdf` removes ignored folders), and a `.git` there would make the parent repository and Harnu's own worktree checks see a nested repository. Because the key is the main checkout, every worktree shares one history, and moving the memory between in-project and central storage keeps it. The global memory (`~/.harnu/memory/`) has one history of its own. The parent repository's git never sees either.

### What already exists

| Thing                                                        | Verdict                                                                                                       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `atomicWriteFile` (`src/main/mcp/atomic-write.ts`)           | reused by S-1 and by restore                                                                                  |
| `withPageFileLock` (`memory-store.ts`)                       | reused by restore                                                                                             |
| `markSuperseded`, `retractTypedPage`, `isLive`               | reused; expiry is one more way to stop being live                                                             |
| Weekly rollup (moves digests to `archive/`)                  | untouched                                                                                                     |
| BUG-377, atomic page writes                                  | absorbed by S-1                                                                                               |
| BUG-381, appends block ~90 ms                                | untouched; AC-7 forbids making it worse                                                                       |
| BUG-382, two instances roll up one digest                    | untouched; a committed digest becomes recoverable, the race stays on its card                                 |
| BUG-378, recovery writes into the wrong repo                 | untouched                                                                                                     |
| T193 and `2026-08-02-t193-memory-lifecycle.md`               | its salience score and `memory_feedback` stay unbuilt; expiry and cold digests here replace its decay         |
| `2026-08-02-t192*`, `t195*`, `t196*`                         | untouched                                                                                                     |
| PR #56, read cache                                           | does not apply: it dedupes Claude Code's `Read` of an unchanged file, not an MCP answer, and was a no-go      |
| PR #708, the memory integration                              | every slice forks from it, or from `main` once it merges                                                      |
| PRs #690, #528, #653 (`tool-catalog.ts`, `tool-handlers.ts`) | ours change only added fields there; our slice rebases on whichever lands first; no seam is provider-specific |

### Decisions reopened

| Decision                                                | Why it was made                                          | What changed                                                                                                 |
| ------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| U2 D-1: cap of 16,384 bytes on `memory_read`            | only the page-less answer was measured as too big        | a named page is now 584 KB; it gets its own window (S-5)                                                     |
| U3 NG-2 and U4 NG-3: no decay, pinning or time salience | salience needed a ranking consumer and a feedback signal | ranking exists. Only age of digests and an explicit date are used: no score, no feedback, no pinning         |
| U3 NG-6: nothing deletes a file or an entry             | a model must not destroy memory                          | still true here. The one removal is the operator's **Clear history**, which removes old versions and no page |

## Goals

- G-1 Any page can be brought back to an earlier version, and a lost memory folder comes back with one button. The history is on the same disk as the memory: a dead disk is covered only by a backup file the operator saved (D-6).
- G-2 A named page read costs an agent at most 64,000 characters, 12,000 by default.
- G-3 An agent reading or searching memory, and the operator in the Memory pane, see which entries are expired, name code that is gone, or may disagree.
- G-4 Old digests stop standing in front of newer pages, and nothing is deleted.

**Non-goals:**

- NG-1 No copy leaves the machine by itself: no remote, no push, no cloud backup. A backup file goes only where the operator saves it (R-1).
- NG-2 No `memory_feedback`, pinning or salience score (R-6).
- NG-3 No model in the checks, and no similarity by meaning (R-4).
- NG-4 No automatic deletion or eviction of any page (R-7).
- NG-5 Not the 90 ms append block (BUG-381) and not the two-instance rollup race (BUG-382) (R-1).
- NG-6 No history of the transcripts or of the prompt index (R-1).

**Anti-goals:** a history that slows a write the user waits for; a check list so noisy that people stop reading it; a badge, toast or Needs you row for any of this.

## Slices

Order of value: history and restore (S-1 to S-5), page window (S-6), expiry and checks (S-7 to S-11). S-1 and S-6 share no file and run in parallel. Waits across specs are in `docs/plans/2026-12-29-memory-chapter-6.md`. No slice edits `CHANGELOG.md`, `docs/harnu-features.md` or `docs/user/`: a slice with something to say there also adds `docs/plans/memory-chapter-6-fragments/D-S-<n>.md`, and the chapter's docs slice writes them.

The first-use spec of this chapter (`docs/specs/2026-12-29-memory-first-use/spec.md`) owns the layout of the Memory pane. S-4, S-5 and S-10 own the behaviour of what they add, in new components; where that spec places them differently, its placement wins. The order is: first-use S-1 to S-4, then S-4, S-5 and S-10 here, then first-use S-5, which places them. Their strings and `design.md` rules come from first-use S-1; a string it could not know is added by the slice that needs it and said in its report. Both locale files are then always allowed to it.

### S-1 · Page writes are atomic

`decisions.md`, session pages, typed pages and `index.md` are written with `fs.writeFile` today. All go through a temporary file and a rename (typed pages keep "never replace": write the temporary file, then hard-link it to the final name, exclusive copy where links are not supported). A symlinked page is resolved first, so the link stays. File mode and set file times are kept.

The same door tells a listener: `noteMemoryResolved(dir)` when a memory is first resolved and `noteMemoryWrite(dir)` after a write by the memory store, the card writer, the global store or the runner. Both do nothing until S-2 listens.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/mcp/memory-store.ts`, `src/main/mcp/atomic-write.ts`, `src/main/mcp/memory-write-note.ts`, `src/main/mcp/memory-global-store.ts`, `src/main/roadmap-ipc.ts`, `src/main/memory-runner/runtime.ts`, `tests/memory-atomic.test.ts`, `src/main/mcp/digest-io.ts`, `src/main/mcp/digest-state.ts`, `src/main/mcp/digest-import.ts`
- produces: atomic-pages
- consumes: existing:memory-store
- acs: AC-1, AC-2

### S-2 · History engine

A snapshot is `git add -A` plus a commit when something changed, in a child process.

- **When:** the first time Harnu resolves a memory; at app start for pinned folders and the global root; 2 s after a Harnu write (S-1's `noteMemoryWrite(dir)`); every 10 minutes; at quit (2 s at most). A hand edit or an agent's file-tool write is kept within 10 minutes.
- **Isolation:** system and global config off, `core.excludesFile` and `core.attributesFile` set to the null device (the XDG ignore file applies otherwise), hooks off, no signing, no line-ending conversion, inherited `GIT_*` removed.
- **Left out:** `.index/`, `index.md`, `*.tmp`, files over 20 MB and nested repositories (which would make `git add` fail). The last two are named in the status.
- **Held back:** removals are not committed (additions and changes still are) when the folder was found missing, when more than half of at least 3 pages would go, or when `hot.md` or `decisions.md` became its scaffold seed or lost more than half its bytes. A move with the same content is not a removal. **Accept removal** commits them.
- **Status:** `historyStatus(dir)` returns last snapshot time, last failure, held pages and left-out files. Without `git`, history is off and the status says so. Another instance's lock skips the run; one older than 5 minutes is removed. After a commit, `git gc --auto`.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/memory-history.ts`, `src/main/mcp/memory-history-core.ts`, `src/main/index.ts`, `tests/memory-history.test.ts`
- produces: memory-history
- consumes: atomic-pages
- gated-by: D-1
- acs: AC-3, AC-4, AC-5, AC-6, AC-7

### S-3 · Restore

Three calls, each taking the page lock and snapshotting first; if the snapshot fails, nothing is written.

- **Restore previous** `(commit, page)`: writes the page as it was before that change. When the change is not the page's newest, the call first returns how many lines of the current page would go, and needs a second, confirmed call.
- **Restore memory**: brings back every held page. A page that is missing is written; a page that is now the scaffold seed, or the seed plus new entries, becomes the old page followed by those new entries. Pages that are neither are left alone.
- **History list**: newest first, 100 a page, filtered by page on request; global or project.

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/main/memory-history-restore.ts`, `src/main/memory-history-ipc.ts`, `src/main/index.ts`, `src/preload/index.ts`, `tests/memory-history-restore.test.ts`
- produces: memory-restore
- consumes: memory-history
- acs: AC-8, AC-9

### S-4 · The history in the pane

A **History** view in the Memory pane: one row per change with time, page and "added", "changed" or "removed"; a page name filters the list; **Restore previous** on changed and removed rows (an added page has no earlier version). It opens from a history button in the pane's header, beside reload, and **Back** returns to the tab.
One click, except the confirmation of an older row. A line at the top gives the last snapshot time, or the failure, or what is held with **Restore memory** and **Accept removal**. The pane's empty state shows **Restore memory** with page count and date whenever history holds pages.

- depends-on: S-3
- substrate: worktree
- files-may-touch: `src/renderer/src/components/MemoryHistoryView.vue`, `src/renderer/src/components/MemoryPane.vue`
- produces: history-view
- consumes: memory-restore
- acs: AC-10

### S-5 · Backup file and Clear history

Three labelled buttons at the foot of the History view, acting on the list's scope. **Save backup…** snapshots, then writes one `git bundle` file where the operator chooses, and names any file left out. **Restore from backup…** (also in the empty state) imports the bundle beside the current history, never over it, and writes the pages that are missing. **Clear history…** confirms, naming what is lost, removes the history and takes a fresh snapshot; it is disabled while the folder is missing or anything is held, because history then holds the only copy.

- depends-on: S-4
- substrate: worktree
- files-may-touch: `src/main/memory-history-restore.ts`, `src/main/memory-history-ipc.ts`, `src/preload/index.ts`, `src/renderer/src/components/MemoryHistoryView.vue`, `src/renderer/src/components/MemoryPane.vue`, `tests/memory-backup.test.ts`
- produces: memory-backup
- consumes: history-view
- gated-by: D-2, D-6
- acs: AC-11, AC-12

### S-6 · A page read is a window

`memory_read` with a named page takes `max_chars` (500 to 64,000, default 12,000; JavaScript string length) and either `from_line` or `before_line`. The answer adds `startLine`, `endLine`, `totalLines`, `nextLine`, `previousLine` (null at an end) and `truncated`. Line cursors stay valid across appends and supersede marks, which add at the end or edit a line in place. A window holds whole lines; a single line longer than `max_chars` comes alone, in parts, with `column`. For `decisions` with neither cursor, the window holds the **newest** whole entries (an entry is the text up to its `> provenance:` line), because entries are appended at the end; every other page starts at the top. The app's own reads keep the whole page. `global/` pages follow the same rule.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/mcp/memory-window-core.ts`, `src/main/mcp/tool-handlers.ts`, `src/main/mcp/tool-catalog.ts`, `tests/memory-read-window.test.ts`
- produces: page-window
- consumes: existing:memory-read
- acs: AC-13, AC-14

### S-7 · Entry fields: `expires` and `contradicts`

`memory_append` takes `expires` (`YYYY-MM-DD`) and `contradicts` (an entry id) for `decisions` and typed pages; both are stored on the `> entry:` line or in the typed page's front matter, and a hand-written one counts. From the day after `expires` (local date, the formatter of `valid_from`), the entry is left out of recall and of the boot handoff's decisions, as a superseded one is: `isLive` takes today's date. It stays on the page and in search, and can still be superseded.

- depends-on: S-2, S-6
- substrate: worktree
- files-may-touch: `src/main/mcp/memory-entries.ts`, `src/main/mcp/memory-pages-core.ts`, `src/main/mcp/memory-store.ts`, `src/main/mcp/handoff-core.ts`, `src/main/memory-handoff.ts`, `src/main/mcp/tool-handlers.ts`, `src/main/mcp/tool-catalog.ts`, `tests/memory-expiry.test.ts`, `src/main/mcp/server.ts`
- produces: entry-fields
- consumes: page-window
- acs: AC-15, AC-16

### S-8 · The check rules

Pure rules over live, not expired decision entries and typed decision, gotcha, rule and concept pages. Digests and cards are never checked. `memoryChecks(memoryDir)` returns `{ entryId, page, startLine, endLine, kind, detail, other? }` without the flags listed in `checks-dismissed.json` (in the memory folder, keyed by entry, kind and detail), cached on `HEAD` plus the pages' count and newest modification time.

| Flag                    | Rule                                                                                                                                                                                                                                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `expired`               | `expires` is in the past                                                                                                                                                                                                                                                                                                            |
| `code-gone`             | a `watches` value with a `/` and no `*` is missing from the main checkout **and** `git log --diff-filter=DR --name-status HEAD`, run without a pathspec (with one, a rename reads as a removal), shows it was deleted or renamed; a rename names the new path. A directory counts when something under it was; no new path is named |
| `clash` (declared)      | a live entry `contradicts` another live one                                                                                                                                                                                                                                                                                         |
| `clash` (same decision) | two entries watch the same file under `docs/specs/` and their first lines carry the same `D-<n>`                                                                                                                                                                                                                                    |
| `clash` (same subject)  | two entries share a `watches` value and their first lines (heading marks removed, lower case) share at least half of their runs of 4 or more letters or digits (overlap over union)                                                                                                                                                 |

- depends-on: S-7
- substrate: worktree
- files-may-touch: `src/main/mcp/memory-checks-core.ts`, `src/main/memory-checks.ts`, `tests/memory-checks.test.ts`
- produces: memory-checks
- consumes: entry-fields
- gated-by: D-4
- acs: AC-17, AC-18

### S-9 · Agents see the flags where they take decisions up

A `memory_read` window, each `memory_query` match and each recalled entry inside a flagged entry carry `flags: [{ entryId, kind, detail, other? }]`; a decision line of the boot handoff and of the agent brief (every-session S-3) ends in `(check: <kind>)`. Added after the query returns, so `queryMemory` is not edited. No flag, no change. The `memory_read` description says what each means and that the fix is `memory_append` with `supersedes`. `memory_query`'s description is the search spec's: its S-1 writes this spec's sentence, verbatim: "`flags` on a match says its entry expired, names gone code or may clash; supersede it."

- depends-on: S-8
- substrate: worktree
- files-may-touch: `src/main/mcp/tool-handlers.ts`, `src/main/mcp/tool-catalog.ts`, `src/main/mcp/handoff-core.ts`, `src/main/memory-handoff.ts`, `tests/memory-flags-answer.test.ts`, `src/main/handoff-brief.ts`
- produces: flagged-answers
- consumes: memory-checks
- acs: AC-19

### S-10 · The review tab says it

One fixed-height line in the first-use spec's review tab (where its D-7 puts it; by default there,
not in the Decisions view): "No entry needs a look" or "3 entries need a look" (entries, not flags). Opening it lists each flag with **Open** (the entry) and **Dismiss**, which writes `checks-dismissed.json` and so hides the flag from agents too. A new detail shows again. No badge, toast or Needs you row. Without `git`, the line says that missing code is not checked. The list ends with "To fix one, ask a
session.", and **Dismiss** says in its tooltip that sessions stop seeing the flag.

- depends-on: S-4, S-8
- substrate: worktree
- files-may-touch: `src/main/memory-ipc.ts`, `src/main/memory-checks.ts`, `src/preload/index.ts`, `src/renderer/src/components/MemoryPane.vue`, `src/renderer/src/components/MemoryChecksLine.vue`, `tests/memory-checks-pane.test.ts`, `src/renderer/src/components/MemoryReview.vue`
- produces: checks-line
- consumes: memory-checks, history-view
- acs: AC-20, AC-21

### S-11 · Cold pages rank last

In `memory_query`, a digest dated more than 90 days ago (`sessions/` or `archive/`) and an expired typed page stand after every other page of the same match group (same standing of the query words). Nothing is filtered out: with no fresher match, the cold page is the answer. The merge of the search spec's `also` keeps them last as well. The ranking stays pure: the cut-off date is an input. These files belong to the query path of `docs/specs/2026-12-29-memory-search-by-meaning/spec.md`: S-11 starts after its S-4 merges and rebases on it.

- depends-on: S-7
- substrate: worktree
- files-may-touch: `src/main/mcp/memory-rank-core.ts`, `src/main/mcp/memory-store.ts`, `tests/memory-rank-cold.test.ts`, `src/main/mcp/memory-also-core.ts`
- produces: cold-ranking
- consumes: entry-fields
- gated-by: D-5
- acs: AC-22

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                      | proof                                                                           | refines/inherits | covers        |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------- | ------------- |
| AC-1  | A write of `decisions.md`, a session page, a typed page or `index.md` that fails half way leaves the old file whole, or no file; no `.tmp` shows in the pane, the index or a query.                                                                            | test:tests/memory-atomic.test.ts::a failed write keeps the old page             | —                | R-1           |
| AC-2  | A symlinked page stays a symlink after an append, mode is kept, two typed pages of one title never replace each other, and a 0-byte digest page does not count as a digest.                                                                                    | test:tests/memory-atomic.test.ts::links, modes and names survive                | BUG-377          | R-1           |
| AC-3  | The history holds a page 2 s after an append, a card field write, a card removal and a global page write, a hand edit after the 10-minute sweep, and an existing memory on first resolve; the parent repository's `git status` and object count do not change. | test:tests/memory-history.test.ts::every writer is kept                         | —                | R-1           |
| AC-4  | With a global git config that signs commits and sets hooks, an XDG ignore file holding `*.md`, `GIT_DIR` set, and a nested repository with no commit in the folder, a snapshot still records every page.                                                       | test:tests/memory-history.test.ts::the user git setup cannot reach it           | —                | R-1           |
| AC-5  | On a memory of 10 pages and on one of 200: after `rm -rf` of the folder or `git clean -xdf`, the scaffold that follows commits no removal; removing 40% of the pages one by one is committed, and each is still in history.                                    | test:tests/memory-history.test.ts::a lost folder does not empty the history     | —                | R-1, R-7      |
| AC-6  | Two processes snapshotting one memory 50 times each leave a history that passes `git fsck` and holds the final content of every file.                                                                                                                          | test:tests/memory-history.test.ts::two instances                                | —                | R-1           |
| AC-7  | On 1,300 cards and 2,500 digests, scheduling and running a snapshot adds no main-process stretch over 5 ms, and an append returns without waiting for git.                                                                                                     | test:tests/memory-history.test.ts::no stretch on the main process               | BUG-381          | R-1           |
| AC-8  | Restore previous keeps the bytes it replaces in history (a hand edit made a second before included), and on an older row it writes nothing until confirmed; a restore can itself be restored back.                                                             | test:tests/memory-history-restore.test.ts::restore never loses the current page | —                | R-2           |
| AC-9  | Delete the folder, then append one decision, then call Restore memory once: every page is back byte for byte, and `decisions.md` holds all old entries and the new one.                                                                                        | test:tests/memory-history-restore.test.ts::restore after a new write            | —                | R-1, R-2      |
| AC-10 | In the pane, a lost memory and a changed page are each restored with one click; hovering or loading a row shifts nothing; a snapshot failure is shown.                                                                                                         | capture:/memory@history                                                         | AC-9             | R-2, R-8      |
| AC-11 | A saved backup restores every page byte for byte on an empty home; loaded over a newer history, it removes no commit and overwrites no page.                                                                                                                   | test:tests/memory-backup.test.ts::backup never replaces history                 | —                | R-1, R-2      |
| AC-12 | After Clear history no earlier content can be read from the history directory and every current page is unchanged and snapshotted; with a page held or the folder missing it is refused.                                                                       | test:tests/memory-backup.test.ts::clear removes old versions only               | —                | R-9, R-7      |
| AC-13 | A `memory_read` of a 600,000-character `decisions` page with no cursor returns at most 12,000 characters holding the newest entry whole; no argument value returns more than 64,000, a 100,000-character line included.                                        | test:tests/memory-read-window.test.ts::the window is bounded and newest first   | U2 D-1           | R-3           |
| AC-14 | Walking `previousLine` from that answer, and `nextLine` from the top of any other page, returns every line exactly once, with an append and a supersede made in the middle of the walk.                                                                        | test:tests/memory-read-window.test.ts::paging loses no line                     | —                | R-3           |
| AC-15 | An entry with a past `expires` is absent from mission recall and the handoff's decisions, still found by `memory_query`, and its page's bytes are unchanged; one expiring today is still live.                                                                 | test:tests/memory-expiry.test.ts::expired is not live and not removed           | —                | R-6, R-7      |
| AC-16 | A bad `expires` or an unknown `contradicts` id is refused and nothing is written; a parser of today reading the new `> entry:` line still gets the id and the chain.                                                                                           | test:tests/memory-expiry.test.ts::the new fields are checked and ignorable      | —                | R-6           |
| AC-17 | On an invented repository: a deleted and a renamed watched path are flagged (the rename naming the new one); a path never created, a glob, a topic word and a path only missing on disk are not.                                                               | test:tests/memory-checks.test.ts::code gone, and not merely absent              | —                | R-5           |
| AC-18 | Each of the three clash rules flags its planted pair; ten follow-up entries on the same files with different subjects, and any superseded or expired entry, are not flagged.                                                                                   | test:tests/memory-checks.test.ts::clashes and follow-ups                        | —                | R-4           |
| AC-19 | A read, a query, a mission recall, a boot handoff and an agent brief over a flagged entry carry its flag; over clean memory each is byte for byte today's.                                                                                                     | test:tests/memory-flags-answer.test.ts::flags where decisions are taken up      | —                | R-4, R-5, R-8 |
| AC-20 | A dismissed flag leaves the pane and every agent answer until its detail changes.                                                                                                                                                                              | test:tests/memory-checks-pane.test.ts::dismiss reaches agents too               | —                | R-8           |
| AC-21 | The review tab shows the count line at the same height with 0 and 3 entries; no other surface changes.                                                                                                                                                         | capture:/memory@review-flags                                                    | —                | R-4, R-5, R-8 |
| AC-22 | Between two pages of one kind matching equally, a 91-day-old digest or an expired typed page ranks after the other; alone it is still returned; the existing rank tests stay green.                                                                            | test:tests/memory-rank-cold.test.ts::cold ranks last and is never hidden        | —                | R-6, R-7      |

Rows to criteria: R31 → AC-1 to AC-12, D-6 · R13 → AC-13, AC-14 · R21 → AC-17 to AC-21, D-4 · R22 → AC-15, AC-16, AC-22, D-5.

Not measured: how often the clash rules are wrong on real entries. On this memory, by count only, the same-decision rule finds 1 pair and the same-subject rule 2; nobody has judged them.

## Open decisions

| id  | question                                                                   | options                                                                                                                                                                                | default                                                                                                                                                                                                   | status                                       |
| --- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| D-1 | Where does the history live, and what does a secret in it mean (R-1, R-9)? | (a) git directory under `~/.harnu/history/`, holding exactly what the folder holds; (b) the same, but skip files with a secret-looking value; (c) a repository inside `.harnu/memory/` | (a): (b) leaves silent gaps in the backup, and (c) dies with the folder. A secret already sits in plain text in the folder; the history stays on this machine, and **Clear history** removes old versions | decided · chosen: (a) · operator, 2026-12-29 |
| D-2 | How is one secret removed from history (R-9)?                              | (a) clear the whole history of that memory; (b) rewrite history to drop one page's old versions                                                                                        | (a): one button and no rewriting code; a backup file saved earlier still holds it, and the confirmation says so                                                                                           | decided · chosen: (a) · operator, 2026-12-29 |
| D-3 | What is the default window of a page read (R-3)?                           | (a) 12,000 characters, up to 64,000; (b) keep U2's 16,384 bytes                                                                                                                        | (a): ai-memory's numbers, and characters are what a caller can count. It only picks S-6's numbers, so it holds no slice                                                                                   | decided · chosen: (a) · operator, 2026-12-29 |
| D-4 | Are rules enough for R21?                                                  | (a) the three clash rules and `code-gone`; (b) also flag a watched file changed since the entry; (c) also similarity by meaning, which needs embeddings                                | (a): (b) would flag 132 of 185 entries here. Accepted by choice: two pages that disagree in different words, with no shared watch, are not found, where ai-memory's similarity candidates may find them   | decided · chosen: (a) · operator, 2026-12-29 |
| D-5 | How much does anything expire (R-6)?                                       | (a) an explicit `expires`, and digests over 90 days ranked last in search; never hidden or deleted; (b) no sinking; (c) also evict old digests to `archive/`                           | (a). Accepted by choice: ai-memory removes cold pages by itself; here the pane, the lists and the folder keep growing until the operator or the weekly rollup moves them                                  | decided · chosen: (a) · operator, 2026-12-29 |
| D-6 | Is a manual backup enough against a dead disk (R-1)?                       | (a) Save backup by hand, as ai-memory's `backup` command; (b) also write a backup to a chosen folder on a schedule, off by default                                                     | (a): equal to what it is compared with; (b) can follow, and a synced folder would send memory off the machine                                                                                             | decided · chosen: (a) · operator, 2026-12-29 |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | by     |
| ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 2026-12-30 | deviation | Found by D-S-7. `expires` is a day on the computer's local calendar, while `valid_from` stays UTC.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | leader |
| 2026-12-30 | deviation | Found by D-S-7. A past `expires` is refused.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | leader |
| 2026-12-30 | deviation | Found by D-S-7. A page with an end date is not promoted to global memory.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | leader |
| 2026-12-30 | deviation | Found by D-S-7. When past sessions are consolidated, what had ended is judged on the digest's date, not on the day of the run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | leader |
| 2026-12-30 | deviation | Found by D-S-2. No link inside the memory is followed: a link is kept as a link.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | leader |
| 2026-12-30 | deviation | Found by D-S-2. A memory folder that is a link git tracks is not followed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | leader |
| 2026-12-30 | deviation | Found by D-S-2. The history of another project at the same path is set aside, never deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | leader |
| 2026-12-30 | deviation | Found by D-S-8. Two first lines whose identifiers differ, each naming one the other lacks, are not the same subject; a measure is no identifier.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | leader |
| 2026-12-30 | deviation | Found by D-S-8. A watch without a `/` is never checked.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | leader |
| 2026-12-30 | deviation | Found by D-S-8. A flag's detail gives the date of the commit.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | leader |
| 2026-12-30 | deviation | Found by D-S-8. An entry gets at most five flags of a kind.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | leader |
| 2026-12-30 | deviation | Found by D-S-8. The bar for few flags is two of three flagged entries worth a second look (13 of 19 on the real memory, one judge), not 5% of the entries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | leader |
| 2026-12-30 | deviation | Found by D-S-3. Restore memory brings back the union of the entries of every version kept since the page was whole, entries cut by hand included, and counts them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | leader |
| 2026-12-30 | deviation | Found by D-S-3. `hot.md` is never held for being shorter.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | leader |
| 2026-12-30 | deviation | Found by D-S-9. A read waits up to 150 ms for the checks, then answers without flags.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | leader |
| 2026-12-30 | deviation | Found by D-S-9. `hot.md` as `memory_read` returns it and a match's `supersededBy` are flagged too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | leader |
| 2026-12-30 | deviation | Found by D-S-9. One file outside the list is changed: `handoff-injection.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | leader |
| 2026-12-30 | deviation | Found by D-S-10. The global memory's own entries are not checked, only the project's decisions and typed pages.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | leader |
| 2026-12-30 | deviation | Found by D-S-5. A page that still holds only Harnu's starting text counts as missing when a backup is restored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | leader |
| 2026-12-30 | deviation | Found by D-S-5. Clear history keeps a history of another project that was set aside at the same path, and says so.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | leader |
| 2026-12-30 | deviation | Found by D-S-7, open and not fixed: an old session digest that words an ended rule differently can still replace it, and the new page carries no end date.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | leader |
| 2026-12-30 | deviation | Found by D-S-7, open and not fixed: with "Ask before agent actions" on, a bad `expires` is refused only after Allow, as a bad `supersedes` is.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | leader |
| 2026-12-31 | deviation | Found by D-S-11. **S-11, what a match group is.** Three standings are groups: the page's title or path is the query; the query stands on it as written; its best passage lacks no word. An ended decision stays in its standing, after the pages that hold and before the cold ones. Inside a group the fresh pages below a cold one come up ahead of it, and no page of another group moves ahead of the cold one. Among pages that lack a word, being cold is a part of the bounded factor (1.25) beside kind, links and "ended": a cold page stands after fresh pages of close weight and never after one that weighs less than 1/1.25 of it. A cold page a link added goes behind the fresh pages a link added. A replaced decision follows its successor, cold or not. | leader |
| 2026-12-31 | deviation | Found by D-S-11. **With `also`** the same pages are answered whatever their age. Among those that hold every word, the newer come first: those the query names, those that hold it as written and those that lack no word of it are each ordered apart. A replaced page moves with its successor, which can push a partial match one place down.                                                                                                                                                                                                                                                                                                                                                                                                                            | leader |
| 2026-12-31 | deviation | Found by D-S-11. **Cost.** At 3,600 pages with one page in five old, a query takes about 6 to 9 ms longer, over the 3 % that was asked; up to 12 ms was accepted as measured.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | leader |
| 2026-12-31 | deviation | Found by D-S-11. **What a digest is.** Any page of `sessions/` or `archive/` but a weekly rollup; its date is the last provenance stamp's, else the name's. The stamp is a UTC day and the cut-off counts from the local day, so a digest can turn cold up to a day early or late.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | leader |
