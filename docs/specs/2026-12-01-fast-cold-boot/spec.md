---
status: approved
tier: large
---

# Fast cold boot: a lazy, streamed folder scan

## Problem

A cold start reads every transcript Claude Code ever wrote before the sidebar can show one folder.
Measured on the maintainer's machine (1,050 project slugs, 5,620 top-level transcripts, 7.28 GB, 2,387
sessions in 788 distinct cwds, only 166 of which still exist on disk; load average 17-30 from other
work, so times are approximate), through the real `scanFoldersUncached` under `nice -n 19`:

- **Cold run, 30.8 s wall.** The header scrape is 21.8 s and 4.89 GB read (the first 2 MB of each file
  plus a 512 KB tail on large ones, `JSON.parse` on every line), CPU-bound on the main thread: in
  Electron the event loop is pinned for about 22 s and every IPC call stalls. Git probes are 7.8 s
  (788 spawns in fixed chunks of 8, 622 of them on paths that no longer exist). Subagent attach is 1.2 s.
  The renderer side is negligible (a 4.9 MB structured clone takes 7 ms, `mergeFolders` 1 ms).
- **Warm run, 8.0 s.** With every header cached the scrape drops to 62 ms and git is still 7.8 s.
- **Where the bytes go.** 3.07 GB of the 4.80 GB read belongs to sessions whose cwd is gone. Those
  folders classify as `stale` in `folder-zones.ts` and never show in the active sidebar. Only 1,279
  files (1.09 GB) changed in the last 7 days.
- **A cwd-only pass over all 5,620 files (a 16-64 KB head read each) took 1.8 s niced.** So the
  identity of every session is cheap; the derivation is what costs.

Where the time goes today (`src/main/claude-reader.ts`): `scanFoldersUncached` (1666) fans out over every
slug, `readProjectFromJsonls` (1144) scrapes every `*.jsonl` through the 8-wide `withScrapeSlot` (509),
`attachSubagents` (1516) reads every subagent head, then git runs through `probeGitMetaBatch` (1707).
`runBootScan` in `fleet-model.ts` (112) awaits all of it before `booted` flips (118), and `folders:load`
(`src/main/index.ts`, around 1044) awaits `scanFolders()`, so the renderer sees zero folders until the
whole scan ends. The renderer's `foldersLoading` (`sessions.ts:761`) shows a spinner for that whole window.

**What is already handled elsewhere.** A third slice, dispatched separately (mission step stp-1), skips
git on folders that no longer exist and replaces the git chunk barrier with a sliding pool. This spec
does not plan it and builds on its result (about 6 of the 7.8 s of git).

**Why we cut work first and do not build the on-disk fleet index (T700).** T700's first parked row,
"Fleet index on disk", comes back when cold boot to an interactive sidebar exceeds 3 s or the stall
monitor blames the fleet rebuild; its trigger has fired. We still cut work first, for three reasons:
(1) the measurement says 3.07 GB of 4.80 GB is spent on sessions nobody sees and 97 % of a warm boot is
git, so most of the cost is avoidable without storing anything; (2) a persisted snapshot or header cache
makes a stale or corrupt entry drive destructive consumers (the blast radius is listed under Goals);
(3) every slice below can be reverted by deleting a predicate, while a persisted format cannot be taken
back from users' disks. After S-1, S-2 and stp-1 land, re-measure on the scale fixture; if the sidebar is
still not interactive within 3 s, T700's index row returns as its own card with that measurement.

**Consumers that read the model and must never act on partial data.** `getFleetFolders()` /
`scanFolders()` is read by: `reaper/scanner-shell.ts`, `gc/gc-guided-shell.ts`, `gc/gc-scan-shell.ts`,
`gc/opinion-shell.ts`, `manifest-drain-shell.ts`, `containers/containers-shell.ts`, `mcp/server.ts`,
`mcp/tool-handlers.ts`, `memory-ipc.ts`, `markdown-read.ts`, `memory-location-ipc.ts`,
`bundled-skills.ts`, `session-links.ts`, `user-projects.ts` (ghost reconcile counts) and `index.ts`. The
destructive ones decide "this worktree is in use" from a session's cwd, `sessionId` and git meta; the
others (fleet classifier, Your move, stall detect, digests, MCP `get_fleet`) read derived transcript
fields (`transcriptState`, `awaySummary`, `stagnation`, `ctxPct`).

**Early-sidebar hazards the review found (each is answered by an AC):**

1. Data-loss race: `init()` awaits `reloadModel()` before wiring subscriptions (`sessions.ts:5945`);
   `reloadModelOnce` snapshots synthetic rows before its await (5190-5208) and `commitFolders` (4890)
   rebuilds each folder from the merged disk list only. A "New session" clicked during the load loses its
   row while its PTY keeps running; selecting the real row later spawns a second `claude --resume` on the
   same transcript and corrupts it. Unreachable today only because the sidebar is empty during boot.
2. Seeding main's model early breaks the `booted` ordering guard (`fleet-model.ts:118,154`) and lets every
   consumer above act on a partial list.
3. `reconcileDrillStack()` after the first load clears a persisted drill stack whose node has not arrived
   (`sessions.ts:1019`, called at 5954); `missions.load()` over a partial list.
4. `scanFoldersUncached` returns `[]` when `readdir` fails (`claude-reader.ts:1671-1675`); a streamed list
   closed by that `[]` would wipe the sidebar.
5. The membership signature covers ids and git only (`fleet-model-core.ts:257`): appended or enriched
   fields do not fire `fleet:changed`, so titles, order and zones would jump when full data lands.
6. `Sidebar.vue:371` shows its loader only with zero folders, and `App.vue:465` shows onboarding when
   folders are empty and not loading: with folders arriving in pieces both gates need a third state.

Request atoms (the operator, 2026-12-01):

- R-1 Cold boot reads far too much: the sidebar should not wait for the whole `~/.claude/projects` tree.
- R-2 At boot, fully scrape only transcripts whose cwd exists on disk and/or changed in the last 7 days;
  give every other transcript a head read of at most 64 KB that yields cwd, sessionId and title; finish
  the full derivation later on idle without blocking the main event loop.
- R-3 The renderer gets its first folders (pinned and recent first) before the scan ends, and main yields
  the event loop between files so IPC stays responsive.
- R-4 Live sessions keep exactly the same status display in the sidebar.
- R-5 Every consumer of the model either sees only complete data or can tell partial from complete; a
  destructive consumer never acts on partial data.
- R-6 The "New session clicked during loading" race, and the drill-stack and missions-load ordering, are
  handled.
- R-7 The sidebar shows a "still loading" state while folders stream in; it replaces the full-screen
  spinner and never shows onboarding.
- R-8 A head read stays consistent with the full derivation: one source of truth, no second parser.
- R-9 Out of scope: a persisted snapshot of the folder list, a persisted header or git-meta cache, and
  moving services off the main thread.

## Goals

- G-1 The sidebar lists the operator's pinned and most recent folders within seconds of launch, then
  fills in the rest, instead of showing nothing for the length of a full scan (R-1, R-3).
- G-2 Boot reads about the full-tier bytes (cwd exists or changed in 7 days) plus at most 64 KB for each
  other transcript, instead of 4.8 GB, with the rest finished later at low priority (R-1, R-2).
- G-3 The main event loop stays responsive during boot and during the later completion, so IPC and
  typing do not stall (R-2, R-3).
- G-4 Nothing the operator relies on changes meaning: live sessions look the same, a click made during
  loading is never lost, and no destructive background job acts on a half-built list (R-4, R-5, R-6).

**The contract that makes G-4 true** (the spec's answer to R-4, R-5 and R-8):

- **C-1 Identity is complete after any scan.** For every transcript the model holds, `sessionId`,
  `projectPath` (cwd), `fullPath`, `fileMtime`, `created`, `modified` and the SDK-session filter
  (`entrypoint`) are exactly what a full scrape yields, and so is the set of folders and git meta. Every
  destructive consumer decides from these fields only (cwd, `sessionId`, membership, git meta), so none of
  them can act on partial data. Sort order comes from `stat`, never from the scrape.
- **C-2 Derived fields are authoritative only when the session is fully scraped.** A session whose
  derivation is unfinished carries `derivation: 'head'` and the neutral defaults `emptyHeader()` already
  uses (`transcriptState: 'unknown'`, empty `awaySummary`, no stagnation, `ctxPct: null`). Consumers of
  derived fields treat that as "no evidence", never as working or awaiting. The marker is absent on a fully
  scraped session.
- **C-3 The model is sealed during the boot stream.** Chunks go to the renderer on their own channel.
  `fleet-model.ts` replaces its state and flips `booted` once, when the tiered scan ends, so every main
  consumer that awaits `getFleetFolders()` still waits for a complete-identity list and never sees a chunk.
- **C-4 One parser.** The head read is the existing fold (`newFold` + `readInto`, `claude-reader.ts:594,700`)
  run over `[0, 64 KB)` with its head fields read from `foldHead` (613); finishing a session is a fresh run
  of the same `scrapeJsonlHeaderFresh` (810). No new line parser, no second copy of the title or prompt rules.
- **C-5 Live sessions are always fully scraped.** Their status comes from hook-driven runtime overlays the
  renderer already re-applies after every reload (`reloadModelOnce`, runtime overlays read after the
  await), plus the fully scraped transcript state; neither is touched by this spec.

**Non-goals:**

- NG-1 No persisted snapshot of the folder list (R-9, R-1). Rejected for blast radius: a stale entry would
  make cleanup, the manifest drain and MCP act on folders that changed while Harnu was closed.
- NG-2 No persisted header cache and no persisted git-meta cache (R-9, R-8). Rejected for the same reason,
  plus: a derivation-code change would be invisible without a build-hashed key that then forces a full scan
  on every near-daily update; the key needs the inode; and a 500 ms probe timeout that falls back silently
  would be written to disk. In-memory caches stay as they are.
- NG-3 No move of watchers, scanners or derivers to a `utilityProcess` (R-9, R-3). That is T696 and the
  mission "Typing path stays responsive at scale"; this spec only makes the work smaller and yields the loop.
- NG-4 Git skipping on gone folders and the sliding git pool are not planned here (R-1). Mission step stp-1
  owns them; S-2 consumes the result.
- NG-5 The streamed list never feeds `fleet:changed` or main's model (R-5). A chunk is a renderer-only view;
  the first emitted `fleet:changed` still follows the sealed boot as today.
- NG-6 No change to what a status badge means or to hook handling (R-4); the spec only guarantees live
  sessions are fully derived and overlays survive chunks.
- NG-7 No new on-disk format and no change to the 2 MB head cap or the 512 KB tail of a full scrape (R-8).

**Anti-goals:** a faster boot that shows a wrong title or "idle" for a session the operator is using; a
streamed sidebar in which a click can be lost; a cleanup, drain or MCP read that acts on a half-built list;
a "done" signal that wipes the sidebar after a failed scan; the main thread pinned during the late
completion as it is during boot today.

## Slices

### S-1 · Tiered scrape: full for what matters, a 64 KB head for the rest

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/claude-reader.ts`, `src/main/fleet-model.ts`, `src/main/fleet-model-core.ts`,
  `src/main/mcp/tool-handlers.ts`, `src/main/mcp/digest-*.ts`, `src/main/stall-detect.ts`,
  `src/main/your-move/**`, `src/main/pty.ts`, `src/shared/operator-input.ts`,
  `src/renderer/src/lib/operator-input.ts`, `docs/harnu-features.md`, `docs/user/agent-control.md`,
  `CHANGELOG.md`, `tests/claude-reader-tiered.test.ts`, `tests/fleet-derivation-head.test.ts`,
  `tests/fleet-model*.test.ts`, `tests/operator-typing-signal.test.ts`
- produces: tiered-scrape, operator-typing-signal
- consumes: existing:fleet-model-boot-guard
- gated-by: D-1, D-2, D-3
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-22

Design in brief. Every scan (boot, watcher-driven slug scan, full rescan) stats each transcript first. A
file is in the **full tier** when it changed within 7 days, or its cwd exists on disk (the default of D-3),
or the session is known live. A file in the full tier takes today's path unchanged. Any other file gets a
**head read**: one 64 KB `read()` (the fold's own chunk size, `SCRAPE_CHUNK_BYTES`) through the same fold,
yielding `sessionId`, `cwd`, `gitBranch`, `entrypoint`, `teamName`, `agentName`, a provisional title and the
first prompt when they sit inside the window. The cwd is needed to decide the tier, so a file that is
neither recent nor known live is head-read first and promoted if its cwd exists. A head result is accepted
only if it carries `cwd`, `sessionId` and either an `entrypoint` or a first user or assistant line; otherwise
the file escalates to a full scrape (bridge-session headers can run past 60 KB, and the SDK filter needs
the `entrypoint`). Head-only results live in the in-memory header cache flagged incomplete, under the same
generation and prune rules, and an entry only ever upgrades (head to full), never downgrades. After boot, a
completion job finishes head-only sessions one file per event-loop turn (with their subagents), cwd-exists
first and then newest first, applies the results to the model in coalesced batches and raises one
`fleet:changed` per batch window so the renderer refreshes provisional titles.

Pacing (D-2, resolved): the job runs **only while the operator is not typing**. It starts a file only when
no operator keystroke reached any PTY in the last 1.5 s (`OPERATOR_TYPING_WINDOW_MS`), pauses as soon as one
does (the file already running finishes, it is one bounded turn), and resumes after the quiet window.
Typing can starve it for as long as the operator keeps typing; that is acceptable because identity is
already complete (C-1) and the sessions it finishes are old ones whose cwd is gone. **There is no existing
signal to reuse, so S-1 produces `operator-typing-signal`.** What exists today does not fit: the renderer's
`createOperatorInputTracker` and `isOperatorKeystroke` (`src/renderer/src/lib/operator-input.ts`) are
per-terminal and live in the renderer; main's `terminalRegistry.noteOperatorWrite` stamps only registered
terminals; the stall monitor measures loop lateness, not typing; and no job wrapper or adaptive cadence has
landed (T700 keeps "adaptive cadence" parked). The new signal is a main-side timestamp stamped in the
`pty:write` handler (`src/main/pty.ts`) for every PTY, using the same `isOperatorKeystroke` predicate moved
to `src/shared/operator-input.ts` and re-exported by the renderer file, so there is one copy.

Audit note. The consumers S-1 may touch for derived fields (`digest-*`, `stall-detect`, `your-move/**`,
`tool-handlers.ts`) are the review's list. The audit behind AC-8 may find more readers of `transcriptState`,
`awaySummary`, `stagnation` or `ctxPct`; if so the executor widens files-may-touch and records an
Amendments row of kind `amendment` in the same PR, never silently.

### S-2 · Streamed folders: first folders early, loop yielded

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/claude-reader.ts`, `src/main/fleet-model.ts`, `src/main/index.ts`,
  `src/preload/index.ts`, `src/preload/index.d.ts`, `src/renderer/src/stores/sessions.ts`,
  `src/renderer/src/components/Sidebar.vue`, `src/renderer/src/App.vue`, `src/renderer/src/i18n/en.json`,
  `src/renderer/src/i18n/pt-BR.json`, `design.md`, `docs/user/folders-and-worktrees.md`, `CHANGELOG.md`,
  `tests/folders-stream.test.ts`, `tests/sessions-store-stream.test.ts`, `tests/sidebar-loading.test.ts`,
  `tests/perf/cold-boot.perf.ts`
- produces: streamed-folders
- consumes: tiered-scrape, existing:gone-folder-git-skip, existing:fleet-model-boot-guard
- gated-by: D-4, D-5
- acs: AC-11, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-18, AC-19, AC-20, AC-21, AC-23

Design in brief. Main orders the slugs (pinned paths first, through the path-to-slug encoding Claude Code
writes, every non-alphanumeric character becoming `-`; then newest slug first), scans them in batches,
probes git per batch and sends each batch as a `folders:chunk` event (`{ seq, folders }`) on the existing
window; `folders:load` keeps its contract and resolves with the complete list, which also arrives as the
closing `done` signal (`{ ok }`). The boot scan yields to the event loop between files. The renderer
commits chunks in an **additive** mode (union by folder path and session id, never a removal) and runs the
strict reconcile only on `done`. A chunk buffer in `fleet-model.ts` replays the chunks so far to a
`folders:load` that starts after the boot scan began. The sidebar gets a third state, "streaming", between
"loading" (no folders yet) and "loaded".

## Acceptance criteria

`proof` is typed as in the template. The perf proof runs through `npm run perf`; the file is created by the
slice that names it.

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                                                             | proof                                                                                            | refines/inherits | covers   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------- | -------- |
| AC-1  | On a fixture with a recent file, an old file whose cwd exists, and an old file whose cwd is gone, the first two take today's full scrape and the third reads at most 64 KB (`__jsonlBytesReadForTests`) and yields cwd, sessionId and a title.                                                                                                                                                                                                        | test:tests/claude-reader-tiered.test.ts::tiers by recency and cwd                                | —                | R-2      |
| AC-2  | The first-wins fields of a head read (`sessionId`, `cwd`, `gitBranch`, `entrypoint`, `teamName`, `agentName`, and `firstPrompt` when inside the window) equal those of a full scrape, over a corpus that includes a bridge-style header of about 60 KB; the head path calls `newFold`/`readInto`/`foldHead` and adds no parser.                                                                                                                       | test:tests/claude-reader-tiered.test.ts::head fold equals the full fold prefix                   | —                | R-8      |
| AC-3  | When 64 KB does not yield cwd, sessionId and an entrypoint or first turn, the file is fully scraped instead of kept head-only, and an SDK (`entrypoint !== 'cli'`) session is filtered exactly as today.                                                                                                                                                                                                                                              | test:tests/claude-reader-tiered.test.ts::escalates when the header is longer                     | AC-2             | R-8      |
| AC-4  | A tiered scan and a full scan of the same fixture return the same set of `(projectPath, sessionId, fullPath)` and the same folder order; no title or derived field takes part in the order.                                                                                                                                                                                                                                                           | test:tests/claude-reader-tiered.test.ts::membership and order match a full scan                  | —                | R-5, R-2 |
| AC-5  | After boot a completion job finishes every head-only session in the order (cwd exists now, then newest first), one file per event-loop turn and only while the operator-typing signal says quiet (no file starts within 1.5 s of an operator keystroke; it resumes after the quiet window), attaching its subagents; each result equals a fresh full scrape, a cache entry only upgrades, and the prune stamp of the scan in progress never drops it. | test:tests/claude-reader-tiered.test.ts::completion pauses while typing and equals a full scrape | AC-1             | R-2, R-8 |
| AC-6  | A watcher-driven slug scan fully scrapes only the files that changed or qualify for the full tier and does not re-read head-only files (bytes read stay under the changed files plus the head size of new ones).                                                                                                                                                                                                                                      | test:tests/claude-reader-tiered.test.ts::slug scan leaves head-only files alone                  | AC-1             | R-2      |
| AC-7  | A session known live (an open Harnu PTY, a hook event, or a `claude` process the monitor sees) is promoted to a full scrape the moment it is known, even when its cwd is gone and its file is old; its status display is unchanged.                                                                                                                                                                                                                   | test:tests/fleet-derivation-head.test.ts::a live session is promoted                             | —                | R-4      |
| AC-8  | A head-only session carries `derivation: 'head'` and the neutral derived fields; the fleet classifier, Your move, stall detect, the digests and MCP `get_fleet`/`get_session` treat it as no evidence (never working or awaiting) and report the marker; a fully scraped session has no marker.                                                                                                                                                       | test:tests/fleet-derivation-head.test.ts::consumers ignore head-only derived fields              | —                | R-5      |
| AC-9  | Completion results reach the renderer: a batch that changes titles raises at most one `fleet:changed` per 2 s and a final one at the end, with no change to the membership signature rule for other refreshes.                                                                                                                                                                                                                                        | test:tests/fleet-model.test.ts::completion raises one coalesced change                           | AC-5             | R-2      |
| AC-10 | The PR body records, on the maintainer's real tree, bytes read and wall time of the boot scan before and after S-1 with the full-tier bytes counted, and `docs/harnu-features.md` (marker bumped) tells sessions that `get_fleet` sessions may carry `derivation: 'head'`.                                                                                                                                                                            | record:measurement                                                                               | —                | R-1, R-5 |
| AC-11 | `folders:load` still resolves with the complete list, and a first `folders:chunk` carrying the pinned folders and the newest slugs reaches the renderer before the scan ends (a fixture with slow late slugs shows chunk 1 earlier than the final result).                                                                                                                                                                                            | test:tests/folders-stream.test.ts::first chunk before the scan ends                              | —                | R-3      |
| AC-12 | `getFleetFolders()` never resolves with a chunk or a partial list: a call made while chunks are flowing resolves only after the boot scan ends, `booted` flips once, and no `fleet:changed` is raised by a chunk.                                                                                                                                                                                                                                     | test:tests/fleet-model.test.ts::consumers wait for the sealed boot                               | AC-4             | R-5      |
| AC-13 | A `folders:load` that starts after the boot scan began is replayed the chunks emitted so far and then the live ones, in order.                                                                                                                                                                                                                                                                                                                        | test:tests/folders-stream.test.ts::late subscriber is replayed                                   | AC-11            | R-3      |
| AC-14 | A chunk commit in the renderer is additive: no folder and no session already shown is removed or reordered by a later chunk; only `done` runs the strict reconcile that drops what is gone.                                                                                                                                                                                                                                                           | test:tests/sessions-store-stream.test.ts::chunk commits are additive                             | —                | R-6      |
| AC-15 | A synthetic "New session" row (and a folder terminal) created while a load is in flight survives every chunk and the `done` commit: the snapshot of such rows is taken at commit time, in the same synchronous step as the commit, and no second `claude --resume` can start on its transcript.                                                                                                                                                       | test:tests/sessions-store-stream.test.ts::new session during streaming survives                  | AC-14            | R-6      |
| AC-16 | Subscriptions (project added, session added, `fleet:changed`) are wired before the stream starts; events that arrive while partial are coalesced and cause exactly one reload after `done`.                                                                                                                                                                                                                                                           | test:tests/sessions-store-stream.test.ts::events during streaming replay once                    | —                | R-6      |
| AC-17 | `reconcileDrillStack()`, `missions.load()` and the auto-organize hooks run after `done` only; a persisted drill stack whose node arrives in a later chunk is still resolved, and the sidebar does not mount the drill view while partial.                                                                                                                                                                                                             | test:tests/sessions-store-stream.test.ts::drill stack survives a late chunk                      | AC-14            | R-6      |
| AC-18 | A scan that fails (a `readdir` error other than ENOENT) ends with `done: { ok: false }`: the renderer keeps the streamed folders, skips the strict reconcile and offers a retry; ENOENT stays the empty list and the onboarding.                                                                                                                                                                                                                      | test:tests/folders-stream.test.ts::a failed scan never wipes the sidebar                         | —                | R-6, R-7 |
| AC-19 | While folders stream in, the sidebar tree shows the loading row of D-5 above its zones, the full-screen spinner shows only until the first non-empty chunk, and the onboarding never shows until `done` leaves zero folders.                                                                                                                                                                                                                          | test:tests/sidebar-loading.test.ts::no onboarding while streaming                                | —                | R-7      |
| AC-20 | The loading row is described in `design.md` §6 before the code uses it, every new string exists in `en.json` and `pt-BR.json`, and the row is captured in its state.                                                                                                                                                                                                                                                                                  | capture:/sidebar@streaming                                                                       | AC-19            | R-7      |
| AC-21 | A session with a runtime overlay (task state, AI summary, failure) keeps it across chunks and the `done` commit, and the main event loop stays responsive while boot and completion run, with simulated keystrokes arriving during the completion: on the scale fixture the p99 event-loop delay stays under 50 ms and a probe IPC answers within 100 ms.                                                                                             | script:npm run perf -- tests/perf/cold-boot.perf.ts                                              | AC-15            | R-3, R-4 |
| AC-22 | An operator keystroke arriving through `pty:write` on any PTY stamps a main-side typing timestamp; terminal query replies, focus reports and mouse reports do not; the predicate is the one the renderer already uses, moved to `src/shared/operator-input.ts` and imported by both sides (one copy).                                                                                                                                                 | test:tests/operator-typing-signal.test.ts::stamps keystrokes and ignores terminal replies        | AC-5             | R-2, R-3 |
| AC-23 | The path-to-slug encoding that puts pinned folders first is verified against real directory names (a fixture tree built from slugs of the shapes Claude Code writes, including dots, underscores and `.claude/worktrees`): a pinned path resolves to its slug directory, and one with no match falls back to newest-first.                                                                                                                            | test:tests/folders-stream.test.ts::pinned slug encoding matches Claude directory names           | AC-11            | R-3      |

## Open decisions

Resolve one at a time. A resolved row is also recorded as one line in project memory.

| id  | question                                                                               | options                                                                                                                                                                                                                          | default                                                                                                                                            | status                                                                    |
| --- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| D-1 | What do main-process consumers see of a session that has only had its head read (R-5)? | marked partial (`derivation: 'head'`, neutral derived fields, identity complete); hidden from the model until completion (membership incomplete); barrier (`booted` waits for the completion, so no partial session ever exists) | marked partial: identity is complete, so destructive consumers are safe, and the barrier would keep boot as slow for main as it is today           | resolved: marked partial (2026-12-01)                                     |
| D-2 | How does the completion of head-only sessions run (R-2)?                               | eager trickle (one file per event-loop turn, always); eager only while the operator is not typing; on demand only (open or promote a session to finish it, never in the background)                                              | eager trickle: it is what the operator asked for; on demand only is cheapest, since 3.07 GB belongs to folders nobody sees, and is the alternative | resolved: eager only while the operator is not typing (2026-12-01)        |
| D-3 | Which transcripts are in the full tier (R-2)?                                          | cwd exists OR changed in 7 days; changed in 7 days only (existing-cwd old sessions get a provisional title until completion)                                                                                                     | cwd exists OR changed in 7 days: an old session in a live folder is visible, so its title must be right from the first paint                       | resolved: cwd exists OR changed in 7 days (2026-12-01)                    |
| D-4 | How big is the first chunk, and how big are the next ones (R-3)?                       | pinned plus the 20 newest slugs, then 50 slugs per chunk; pinned plus everything in the full tier, then the rest; first chunk after 1.5 s of scanning, whatever it holds                                                         | pinned plus the 20 newest slugs, then 50 per chunk: bounded work before first paint and few IPC clones                                             | resolved: pinned plus the 20 newest slugs, then 50 per chunk (2026-12-01) |
| D-5 | What does the sidebar show while folders stream in (R-7)?                              | one "Loading folders…" row with the spinner above the tree, no count; the same row with a running count; a thin progress bar under the topbar                                                                                    | one row, no count: the T180 spinner pattern, nothing the operator has to read (minimalism first)                                                   | resolved: one row, no count (2026-12-01)                                  |

## Amendments · Deviations

| date       | kind          | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | by                                             |
| ---------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| 2026-12-01 | amendment     | D-1 resolved: marked partial (`derivation: 'head'`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | operator, in the leader session                |
| 2026-12-01 | amendment     | D-2 resolved: eager only while the operator is not typing (not the default eager trickle); no existing main-side typing signal fits, so S-1 produces `operator-typing-signal` (AC-22) and AC-5, AC-21 follow                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | operator, in the leader session                |
| 2026-12-01 | amendment     | D-3 resolved: cwd exists OR changed in 7 days                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | operator, in the leader session                |
| 2026-12-01 | amendment     | D-4 resolved: pinned plus the 20 newest slugs, then 50 per chunk                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | operator, in the leader session                |
| 2026-12-01 | amendment     | AC-7/AC-8 widen S-1 files-may-touch by `src/main/mcp/fleet-snapshot.ts` (the `derivation` marker on `get_fleet`/`get_session`), `src/main/hook-bridge.ts` (a hook event marks a session live) and `src/main/session-registry-watch.ts` (a `claude` process in `~/.claude/sessions` marks it live); `src/main/monitor/*` is not needed, the registry watcher is the process-sighting signal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | spec verification, applied by the S-1 executor |
| 2026-12-01 | amendment     | AC-4 clarified: a tiered scan also yields the same git meta (`repoId`, branch, `isMainWorktree`) per folder as a full scan; proved by `tests/claude-reader-tiered.test.ts` › `git meta per folder matches a full scan` (real repo + linked worktree + plain folder; fails if the tiered path skips git probing)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | spec verification, applied by the S-1 executor |
| 2026-12-01 | amendment     | S-1 files-may-touch also covers the five agent-doc marker pins (`tests/capacity-watcher-docs.test.ts`, `tests/containers-autopilot-actor.test.ts`, `tests/gc-shelve-docs.test.ts`, `tests/harnu-features-prefs.test.ts`, `tests/park-docs.test.ts`), which assert the first line of `docs/harnu-features.md` and had to follow the v162 → v163 bump                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-01 | amendment     | D-5 resolved: one "Loading folders…" row, no count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | operator, in the leader session                |
| 2026-12-01 | amendment     | S-2 files-may-touch widened by `tests/fleet-model*.test.ts`: AC-12's proof (`tests/fleet-model.test.ts` › `consumers wait for the sealed boot`) lives there and the list did not name it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | spec verification, applied by the S-2 executor |
| 2026-12-01 | amendment     | AC-21's overlay clause (task state, AI summary, failure survive chunks and the `done` commit) is also proved in CI by `tests/sessions-store-stream.test.ts` › `overlays survive a chunk sequence and the done commit`, because the perf run is outside CI and was the only proof of R-4; the perf run stays as extra evidence for the event-loop clause                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | spec verification, applied by the S-2 executor |
| 2026-12-01 | amendment     | AC-14 clarified: the proof also asserts that no folder or session already shown moves when the final list lands (the closing reconcile keeps the order of survivors and puts new rows after them); it is not read as allowing a reorder on `done`. The sidebar's own sort mode still orders what it displays                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | spec verification, applied by the S-2 executor |
| 2026-12-01 | clarification | AC-23 verified against real directory names, read-only, on the maintainer's `~/.claude/projects`: 757 of 757 directories whose first transcript names a cwd have `slug === cwd.replace(/[^a-zA-Z0-9]/g, '-')` (0 mismatches; 392 cwds with a dot directory, 387 under `.claude/worktrees`, 1 with an underscore, none with a space; 2 directories had no cwd in their first 32 KB). The fixture test restates the encoding independently of the code under test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | spec verification, applied by the S-2 executor |
| 2026-12-01 | clarification | AC-21's proof command: the repo has no `npm run perf`; the same runner is `npm run test:perf -- tests/perf/cold-boot.perf.ts` (`vitest.perf.config.mts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | spec verification, applied by the S-2 executor |
| 2026-12-01 | clarification | S-2 wire shape: the closing signal is a `folders:done` event `{ ok }` sent by `folders:load` and by `claude:rescan` just before they resolve; `folders:chunk` is `{ seq, folders }`. A full rescan that cannot read the root keeps main's model instead of replacing it with the empty fallback                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | spec verification, applied by the S-2 executor |
| 2026-12-01 | clarification | D-4's "newest" slugs means the slugs with the most recent transcript activity: a slug is ranked by the newest mtime of its top-level `*.jsonl` files (one `stat` per transcript, no reads), not by its directory's mtime, which only moves when a file is added or removed and would push a long-running session into a late chunk. The order is needed before the first batch is scanned, so it is its own stat pass (S-1's tiering stats a slug's files only when that slug is scanned); a slug with no transcript falls back to its directory's mtime. Proof: `tests/folders-stream.test.ts::first chunk ranks slugs by transcript activity, not directory mtime`                                                                                                                                                                                                                                                                                                                                                                                                                                                      | S-2 executor, finding 3                        |
| 2026-12-01 | amendment     | Renderer cost bound while streaming (AC-14, AC-21 widened): applying a chunk re-renders the sidebar, so one apply per chunk costs quadratic over a boot. The renderer applies a chunk at once while fewer than 100 folders are shown, and otherwise holds chunks until the pending folders are at least as many as the folders shown (never longer than 1.5 s), so applies are geometric and the total render work is linear in the list; `done` drops what is still held back because the complete list supersedes it. Bound: for 24 chunks of 50 folders at most 10 applies and at most 4 x 1,200 folder-renders. Main side (G-3): the scan takes one event-loop turn per scraped file, counted by a seam. Proofs: `tests/sessions-store-stream.test.ts::applying chunks costs the chunks, not the whole list each time`, `...::a pending chunk is applied after the staleness window even when it is small`, `tests/scan-yield.test.ts::takes one event-loop turn per scraped file`. Live (1,200 folders in 30 repos, `longtask`): base longest task 0.92 to 1.10 s, total the same; head longest 0.51 s, total 1.15 s | PR #410 verification                           |
