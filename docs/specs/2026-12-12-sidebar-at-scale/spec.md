---
status: approved
tier: large
---

# Worktrees keep their repo group when a git lookup fails

## Problem

Terms used below:

- **Fleet model:** the main process's list of every session and of each folder's git meta
  (`src/main/fleet-model.ts`, pure core in `src/main/fleet-model-core.ts`).
- **Spawn helper:** a small child process that starts every `git`, `gh` and `docker` for the main
  process (`src/main/spawn-runner.ts`).
- **Worktree tracker:** lists each tracked repo's worktrees with `git worktree list` and sends them to
  the renderer.

On a machine with 824 project slugs and about 4,700 transcripts, every few hours most linked
worktrees show in the sidebar as loose top-level folders, sorted by name, instead of grouped under
their repo. Minutes later, or after the refresh button, they group again. Traced in code on
2026-12-12 and confirmed by two blind reviews:

- Grouping keys on `repoId` (`src/renderer/src/stores/folder-zones.ts`, `groupByRepo`).
- `repoId` comes from `src/main/git-probe.ts`, which runs `git rev-parse --abbrev-ref HEAD
--git-common-dir` once per folder through the spawn helper, with a 500 ms timeout, eight at a time.
- On any failure the probe answers `fallback()`: `{}` for most folders, or a `repoId` derived from
  the path for a folder under `.claude/worktrees/`. The answer is cached for 60 s as if it were true.
- The scan turns each folder's meta into a `FolderEntry` (`src/main/folder-model.ts`), and
  `flattenFolders` rebuilds the fleet model's git map from those entries, skipping a folder with no git
  fields. So "the lookup failed" and "not a repo" reach the fleet model as the same nothing.
- A full rescan (at boot, when the watcher is ready, on the refresh button, and every 45 s while the
  watcher is degraded) replaces the fleet model's whole git map (`replaceAllSessions`). A folder whose
  probe failed loses the `repoId` it had. A per-slug refresh (`mergeSlugSessions`) keeps prior meta
  for a path that came back empty, and so can never clear it either.
- The renderer fills a missing `repoId` from the worktree tracker (`applyGitListings` in
  `src/renderer/src/stores/merge-folders.ts`). It fills only a folder with no `repoId` and never
  replaces one. That is why only some repos go loose, and why a later listing or rescan regroups them.
- Nothing logs a probe failure, so the exact cause on this machine (a timeout under load, a spawn
  helper error) is inferred, not observed.

The sidebar's slowness with many worktrees, reported in the same conversation, is a separate problem
with its own spec, because its measurement method is still open.

Request atoms:

- R-1 Worktrees show up loose and out of their group, then go back to normal after a few minutes or
  a refresh.
- R-2 The fix must not be a patch: fix how it was built, if that is where the fault is.
- R-3 Handle this load in a way that is stable and scales.

## Goals

- G-1 While the app runs, a linked worktree stays in its repo group through any number of rescans,
  unless the files or git give a definite answer that it belongs to another repo or to none.
- G-2 Reading which repo a folder belongs to starts no process in the common layouts.

**Non-goals:**

- NG-1 No sidebar speed work here: attributing stalls, measuring and fixing them belong to the
  sidebar-speed spec (R-3).
- NG-2 No change to how the renderer groups folders. `groupByRepo` and `applyGitListings` stay as
  they are: the listing fills only a folder with no `repoId`, so the meta the main process holds
  always wins (R-1).
- NG-3 Held meta is not persisted across an app restart. After this change the boot scan reads
  identity from files, so a failure at boot needs a read error rather than a slow process (R-1).
- NG-4 How a folder that is gone from disk is shown stays as PR #571 (card T24) leaves it: it is
  classified stale and a worktree removed outside Harnu leaves the sidebar. This spec only keeps such
  a folder's identity until that rule removes it (R-1).

**Anti-goals:** a fix that makes the loose-worktree state rarer but still possible, such as a longer
timeout on its own. A worktree shown under the wrong repo because held meta beat a definite answer.
Real folder names, slugs or paths in a tracked file.

**Design note (R-2).** The fault is in how identity is built, not in a tuning value: a fact that
almost never changes (which repo a folder belongs to) is re-derived by starting a process on every
scan, and a failure to derive it is stored as an answer. Harnu discovers folders from transcripts of
sessions it did not create, so any folder may have been moved, deleted or unmounted since. That
favours reading the `.git` files first, treating a failed lookup as "unknown" rather than "not a repo",
and keeping the last known identity.

## Slices

### S-1 · Repo identity from git files, kept on a transient failure

Stacked on PR #571 (branch `card/T24-cleanup-should-hide-sessions-once-their-worktree-is-cleaned`,
not yet on `main`), which changes `fleet-model.ts`, `fleet-model-core.ts`, `folder-model.ts` and `merge-folders.ts`. The
slice forks from that branch and rebases onto `main` once #571 merges. The executor reads these files on
that branch, not on `main`.

**Where it lives and what it returns.** The file reader lives in `src/main/git-probe.ts`; no new
file under `src/main/`. It adds:

- `type GitState = 'known' | 'not-a-repo' | 'unknown'` and
  `interface GitProbe { state: GitState; meta: GitMeta; reason?: ProbeFailure }`, where
  `ProbeFailure = 'timeout' | 'path-missing' | 'gitdir-missing' | 'git-missing' | 'exit-128' | 'helper-error' | 'read-error'`.
- `probeGitIdentity(path): Promise<GitProbe>` and `probeGitIdentityBatch(paths): Promise<Map<string, GitProbe>>`.
  `meta` is `{}` unless the state is known (or the `.claude/worktrees/` fallback below applies).
- `probeGitMeta` and `probeGitMetaBatch` keep their signatures and return `probeGitIdentity(...).meta`,
  so their other callers (`index.ts`, `worktree-ipc.ts`, `memory-*.ts`, `usage-bi.ts`,
  `manifest-drain-shell.ts`) do not change.

**How the state reaches the merge.**

- `FolderEntry` (`src/main/folder-model.ts`) gains `gitState?: GitState`, set by
  `buildFolderEntry` / `buildFolderEntries` from a `gitStateByPath` argument. Omitted means known, so
  an older caller round-trips unchanged. The renderer receives the field over IPC and ignores it: no
  change in `src/preload/` or `src/renderer/`.
- The two scan sites in `src/main/claude-reader.ts` that call `probeGitMetaBatch` (the boot chunk and
  the full scan) call `probeGitIdentityBatch` and pass both maps on.
- `flattenFolders` returns `{ sessions, gitByPath, gitStateByPath: Map<string, GitState> }`.
- `replaceAllSessions(state, sessions, gitByPath, gitStateByPath)` and
  `mergeSlugSessions(..., gitStateByPath)` take the state map. The fleet model's stored
  `gitByPath: Map<string, GitMeta>` does not change shape: known sets the entry, not a repo deletes
  it, unknown leaves the prior entry. `fleet-model.ts` threads `gitStateByPath` from each scan into
  both calls.

**Two terms.** A **git-fallback case** is a folder the reader hands to `git rev-parse` instead of reading
files (the triggers below). A **claude-worktree path** is a folder under `.claude/worktrees/`.

**How the reader walks.** It is `readGitIdentity(folder)` in `git-probe.ts`, using the module's existing
`import { promises as fs } from 'node:fs'`, with the pure exported helper
`resolveGitdir(dotGitContent: string, dotGitDir: string, pathApi: typeof path.posix | typeof path.win32): string`
for the `gitdir:` line. From the folder up, one directory at a time, it checks for `.git`. It is a
git-fallback case when `GIT_DIR`, `GIT_CEILING_DIRECTORIES` or
`GIT_DISCOVERY_ACROSS_FILESYSTEM` is set, when a directory on the walk is itself a git directory (a
`HEAD` file plus `objects/` and `refs/`, which is a bare repo), or when the common dir's `config` sets
`core.worktree`. Like git, it stops at a filesystem boundary (the parent has another device id). It
reads identity only, so a repo git would refuse for dubious ownership still reads as known, on
purpose. `gitBranch` is the name after `refs/heads/` in `HEAD` (a `/` inside it is kept), `HEAD` for a
detached HEAD, and the branch named in `HEAD` for an unborn branch (an empty `git init`, which git's
`--abbrev-ref` cannot answer today). `isMainWorktree` keeps today's rule: `dirname(repoId)` equals the
folder's realpath, so a subfolder of a main checkout is false.

Which state each case lands in, and the reason logged:

| Case                                                                                | State      | Logged reason    |
| ----------------------------------------------------------------------------------- | ---------- | ---------------- |
| `.git` directory, or `.git` file whose gitdir exists                                | known      | —                |
| Folder exists, the walk ends at the root or at a filesystem boundary with no `.git` | not a repo | —                |
| Git-fallback case, git answers                                                      | known      | —                |
| Git-fallback case, git exits 128 and no `.git` was found                            | not a repo | —                |
| Git exit 128 with a `.git` found (corrupt repo, lock)                               | unknown    | `exit-128`       |
| `.git` file whose gitdir is missing (pruned or moved worktree)                      | unknown    | `gitdir-missing` |
| Folder path missing                                                                 | unknown    | `path-missing`   |
| Git timeout                                                                         | unknown    | `timeout`        |
| Spawn helper error                                                                  | unknown    | `helper-error`   |
| Git binary missing                                                                  | unknown    | `git-missing`    |
| Any other file-read error                                                           | unknown    | `read-error`     |

For an unknown claude-worktree path the probe always returns `meta` with the path-derived `repoId` it
uses today (`slugFallbackRepoId`); for any other unknown folder `meta` is `{}`. The merge rule for
unknown is: keep the prior entry if there is one, else set the incoming `meta` if it has a `repoId`,
else leave the path without an entry. So the fallback applies only when the fleet model holds nothing
for that path (at boot, or after the path was dropped).

**Probe counters.** Module-level in `git-probe.ts`, reset at the start of each `probeGitIdentityBatch`
call: `folders` (paths probed), `fileReads` (each `fs` call the reader makes), `gitFallbacks` (git-fallback cases met), `spawns` (each
`git rev-parse` started), `unknown` (answers in the unknown state). The full-scan site in
`claude-reader.ts` logs them once after its `probeGitIdentityBatch` call (AC-7); the boot chunk does not.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/git-probe.ts`, `src/main/folder-model.ts`, `src/main/fleet-model-core.ts`, `src/main/fleet-model.ts`, `src/main/claude-reader.ts`, `tests/git-probe.test.ts`, `tests/git-probe-files.test.ts`, `tests/fleet-model.test.ts`, `tests/fleet-model-core.test.ts`, `tests/folder-model.test.ts`, `CHANGELOG.md`
- produces: sticky-repo-identity
- consumes: existing:fleet-model
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9

## Acceptance criteria

| id   | statement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | proof                                                                                    | refines/inherits | covers   |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1 | `probeGitIdentity` reads `repoId`, `isMainWorktree` and `gitBranch` from the `.git` directory or file, `commondir` and `HEAD` without starting a process. `repoId` is the realpath of the common dir with no trailing separator, byte-identical to the realpath of what the test gets by running real `git rev-parse --git-common-dir` on the same temp repo. Each layout has its own test case on a temp repo, with its expected `repoId`, `isMainWorktree` and `gitBranch` as S-1 defines them: a main checkout, a linked worktree, a worktree added by `git worktree add` run from inside a linked worktree (expected: the main common dir, `isMainWorktree` false, its own branch), a subfolder of a worktree, a subfolder of a main checkout, a submodule, a symlinked path, a detached HEAD, an unborn branch, a branch name containing `/`. | test:tests/git-probe-files.test.ts::matches git rev-parse on every layout                | —                | R-2, R-3 |
| AC-2 | A relative `gitdir:` resolves against the directory holding the `.git` file, and a relative or absolute `commondir` against the gitdir. A gitdir with no `commondir` (a submodule) is its own common dir. Each fallback trigger of the S-1 walk (`GIT_DIR`, `GIT_CEILING_DIRECTORIES`, `GIT_DISCOVERY_ACROSS_FILESYSTEM`, a bare repo, `core.worktree`) and the filesystem-boundary stop has its own test case. `resolveGitdir` is also tested with `path.win32` as pure string cases: `gitdir: C:/r/.git/worktrees/w` resolves to `C:\r\.git\worktrees\w`, and `gitdir: ../.git/worktrees/w` from `C:\r\w` resolves to the same.                                                                                                                                                                                                                  | test:tests/git-probe-files.test.ts::edge layouts                                         | AC-1             | R-2      |
| AC-3 | `probeGitIdentity` answers the state and reason of the S-1 table, with one test case per row. Known and not a repo are cached for 60 s, as today. Unknown is never cached. `probeGitMeta` returns the same `meta` as `probeGitIdentity` for every row.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | test:tests/git-probe.test.ts::three states follow the table                              | —                | R-1, R-2 |
| AC-4 | `flattenFolders` returns `gitStateByPath`, and `replaceAllSessions` and `mergeSlugSessions` apply it per folder path: unknown keeps the prior entry of `gitByPath`, or with no prior entry sets the incoming `meta` when it has a `repoId`, not a repo deletes it, known replaces it, including when it names another repo than the one held. A per-slug refresh touches only the paths of the slugs it read, and its no-op check counts state-driven deletions and replacements: a slug refresh whose only change is a not-a-repo deletion is applied (its own test case). A path absent from a full rescan is dropped with its meta, as today. A `FolderEntry` with no `gitState` is treated as known.                                                                                                                                           | test:tests/fleet-model-core.test.ts::git meta merges by state on rescan and slug refresh | AC-3             | R-1      |
| AC-5 | Per D-1, unknown keeps the prior meta with no time limit, and the folder is probed again on every scan. A `.claude/worktrees/` folder that is unknown with no prior meta gets `slugFallbackRepoId`, as S-1 says.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | test:tests/fleet-model-core.test.ts::unknown keeps meta until a definite answer          | AC-4             | R-1      |
| AC-6 | Regression: a full rescan in which a linked worktree's lookup is unknown keeps its `repoId`. Two cases, both mocking `./spawn-runner` and `node:fs` with `vi.mock`: a git timeout on a git-fallback case, and a file-read error. The timeout case is run on the base commit first, where it fails; the PR body quotes that failing run. The file-read case exists only on the new code.                                                                                                                                                                                                                                                                                                                                                                                                                                                            | test:tests/fleet-model.test.ts::rescan keeps repoId when the probe is unknown            | AC-4             | R-1      |
| AC-7 | Every unknown answer logs `console.warn('[git-probe]', reason, path)` with the reason from the S-1 table, at most once per path and reason per app run; not a repo never logs. After 1,000 logged pairs it logs one `[git-probe] failure log full` line and logs no new pair. Each full rescan logs one `console.info` line: `[git-probe] scan folders=N fileReads=F gitFallbacks=G spawns=S unknown=U`.                                                                                                                                                                                                                                                                                                                                                                                                                                           | test:tests/git-probe.test.ts::logs failure reason once per path                          | —                | R-1      |
| AC-8 | Live check per `docs/dev/live-verify-second-instance.md`: a second instance with its own user-data directory, reading the operator's real `~/.claude/projects` without writing to it, its main-process output captured. Over CDP the renderer calls the preload `rescan()` (`src/preload/index.ts`, IPC `claude:rescan`) ten times, waiting for each to return. After boot and after each rescan it counts the entries of the Pinia `sessions` store's `folders` that have a `repoId`; that count never drops. The `[git-probe] scan` lines show `spawns` equal to `gitFallbacks`. The PR body gives the counts only: folders, folders with a `repoId` per rescan, spawns, failures by reason. No folder path or name.                                                                                                                             | capture:pr-body@ten-rescans                                                              | AC-4, AC-7       | R-1, R-3 |
| AC-9 | `CHANGELOG.md` has a Fixed entry, dated the day of the change, for worktrees leaving their repo group.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | record:changelog                                                                         | —                | R-1      |

## Open decisions

| id  | question                                                                         | options                                                                  | default   | status                                                            |
| --- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------- | ----------------------------------------------------------------- |
| D-1 | How long does an unknown probe result keep a folder's last known `repoId` (R-1)? | 5 minutes; three full rescans; until the next known or not-a-repo answer | 5 minutes | resolved · until the next known or not-a-repo answer · 2026-12-12 |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                          | by           |
| ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-12-14 | amendment | Split before the first dispatch: the sidebar-speed slices (stall owners, measurement, ranked fixes), D-2 and their ACs moved to the sidebar-speed spec, tracked on card T893. Applied to the body before any slice had a card.                                                                                                                                        | orchestrator |
| 2026-12-14 | amendment | S-1: the core.worktree fallback fires only when it points outside the folder holding `.git` (a submodule stays a file read, AC-1, AC-2); a detached HEAD keeps `gitBranch` out of the meta as today, the reader alone returns `HEAD` (AC-1); `tests/git-probe-gone-folders.test.ts` joins files-may-touch for a setup change only.                                    | orchestrator |
| 2026-12-14 | deviation | S-1: scan entries carry `gitState`, so three expectation-only edits outside files-may-touch: `tests/boot-first-chunk-head.test.ts` strips `gitState` beside `diskExists`, and the golden snapshots `src/main/providers/claude/contract/corpus/snapshots/scan-folders-{full,tiered}.json` each gain `"gitState": "unknown"` for their gone `.claude/worktrees/` entry. | orchestrator |
