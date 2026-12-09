---
status: draft
tier: large
---

# Clean a worktree when its PR merges, without asking the model

## Problem

A worktree that shipped its PR lingers. Today three things have to line up before Cleanup
removes it, and the last one depends on the model remembering to do it:

1. Cleanup's autopilot judges a worktree `ready` only when its branch is strongly merged
   (`fate-core.ts`: `gh-merged` with the PR head equal to the local tip, `ancestor` or
   `squash-equivalent`), the tree is clean, nothing is unpushed and no session is open there.
2. Even then it waits out the grace window (`graceDays`, 2 by default, `gc-prefs.ts`).
3. The only way to skip the grace window is `release_worktree`, which an agent has to call
   after the merge. Some sessions call it, most never do, and the session that opened the PR
   is usually long gone (or still open, see below) by the time the PR merges.

On top of that, the session that opened the PR is usually still open in the worktree, idle.
`bundle-core.ts` sends such a worktree to **Needs review** (`open-idle-session`), so even a
merged, released worktree is not cleaned until the operator closes that session by hand.

Harnu already sees the moment a PR is opened, deterministically: every session it spawns
carries a `PostToolUse`/`Bash` hook tagged `pr_create` (`hook-settings-blob.ts`), and
`handlePrCreateHook` (`roadmap-pr-watch.ts`) reads the PR URL from it. Today that handler only
moves the session's roadmap card to Review, and does nothing when the session has no card.

The ask, from the operator: remove the worktree once its PR is done, enforced by Harnu rather than
left to the model's interpretation, and take it out of the sidebar afterwards.

Request atoms:

- R-1 When a session Harnu spawned opens a PR from a worktree, Harnu records which PR belongs to that worktree, card or no card.
- R-2 When that recorded PR merges, Harnu releases the worktree itself, exactly as `release_worktree` would, with no agent call.
- R-3 A released worktree whose only blocker is an idle session it opened gets that session archived, so the clean can proceed.
- R-4 The removal still goes through Cleanup's autopilot and every one of its safety rules; nothing new deletes anything.
- R-5 After the clean, the worktree and every folder under it leave the sidebar.
- R-6 The operator can turn the behavior off per repo, and sees in Activity what Harnu did and why.

**Non-goals:**

- NG-1 No removal when the PR is only opened: review fixes, CI fixes and rebases happen in that worktree (R-2). See D-1.
- NG-2 No new deletion path: the clean stays the autopilot's, in the OS trash, with its archive refs (R-4).
- NG-3 No change to the safety rules: dirty files, unpushed commits, a working session, a Keep mark, a shared Docker stack or a nested worktree still stop the clean (R-4).
- NG-4 No hook in the global `~/.claude/settings.json`: the record comes only from Harnu-spawned sessions, as T5 decided (R-1).
- NG-5 No merge, close or push by Harnu: it only reads the PR state (R-2).

### Proposed design

**Record (R-1).** `handlePrCreateHook` gains a second, independent step: after reading the PR URL
and matching it to the worktree's `origin` remote (the existing `matchPrLinkToRemote`), it writes
`{ bundleId, prNumber, headSha, sessionId, at }` to a new `prBindings` map in `gc-prefs.ts`. It runs
whether or not a card is bound, and only when `cwd` is a non-main worktree. A second PR from the same
worktree replaces the binding. The card move keeps its current behavior.

**Release (R-2).** The GC scan already resolves each bundle's PR state for its fate. When a bundle
has a binding, its fate is `merged` with signal `gh-merged` for the bound PR, and the local tip is
the PR's merged head, the scan calls the same function `release_worktree` uses (`gc-prefs.ts`,
`released[id]`), with actor `autopilot`. A release is tied to the tip, so a commit made after the
merge voids it, exactly as today.

**Archive the opener (R-3).** If, after the release, the bundle's only `review` reason is
`open-idle-session` and every open session in the worktree is idle (not working, no parked
approval, no open Your move card), the scan archives them through the `archive_session` path
(reversible, transcript kept). A working session, or one the operator typed in after the merge,
is left alone and the worktree stays in Needs review. See D-3.

**Clean and hide (R-4, R-5).** Nothing new: the next autopilot cycle cleans a `ready` bundle, and
every removal already ends in `detachFromSidebar` (`user-projects.ts`), which drops the folder and
every folder under it from the sidebar and records it as removed.

**Switch and notice (R-6).** A per-repo Cleanup setting, "Clean worktrees when their PR merges",
on by default when autopilot is on. It is inert while autopilot is in report-only mode. Each
release posts one Activity notice: "PR #N merged: released `branch` for cleanup." The archive, when
it happens, is named in the same notice.

## Open decisions

| id  | question                                                                                 | recommendation                                                                                       | status |
| --- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------ |
| D-1 | Trigger on PR merge, or on PR creation as first asked?                                   | Merge. Creation would delete the place review and CI fixes happen; shelving already covers idle PRs. | open   |
| D-2 | A bound PR closed without merging: do nothing, or shelve the worktree at once?           | Do nothing: shelving takes it after 3 idle days and keeps the work restorable.                       | open   |
| D-3 | May Harnu archive the idle session that opened the PR, or only flag it in Needs review?  | Archive: it is reversible and it is the one blocker that otherwise always needs a click.             | open   |
| D-4 | Should `list_cleanup` expose the binding (`prNumber`) and `release_worktree` mention it? | Yes, as a read-only `pr` field per bundle; no new verb.                                              | open   |

## Slices

### S-1 · Record the PR a worktree opened

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/roadmap-pr-watch.ts`, `src/main/gc/gc-prefs.ts`, `src/main/index.ts`, `tests/**`
- produces: pr-binding
- consumes: existing:pr-create-hook
- acs: AC-1, AC-2, AC-3

### S-2 · Release on merge and archive the idle opener

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/main/gc/gc-scan-shell.ts`, `src/main/gc/bundle-core.ts`, `src/main/gc/gc-prefs.ts`, `src/main/gc/gc-cycle.ts`, `src/main/gc/gc-sessions.ts`, `src/main/mcp/cleanup-listing.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`, `tests/**`
- produces: release-on-merge
- consumes: pr-binding
- acs: AC-4, AC-5, AC-6, AC-7, AC-8, AC-9

### S-3 · Per-repo switch, notice and docs

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/renderer/src/components/CleanupSettingsPane.vue`, `src/renderer/src/stores/gc.ts`, `src/main/gc/gc-ipc.ts`, `src/main/gc/gc-prefs.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CHANGELOG.md`, `docs/user/cleanup.md`, `tests/**`
- produces: release-on-merge-switch
- consumes: release-on-merge
- acs: AC-10, AC-11

## Acceptance criteria

| id    | statement                                                                                                                                         | proof                                                        | refines/inherits | covers |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ---------------- | ------ |
| AC-1  | A `gh pr create` in a Harnu-spawned session in a non-main worktree writes a binding with the PR number and head, with or without a bound card.    | test:tests/pr-binding.test.ts::records with and without card | —                | R-1    |
| AC-2  | A PR URL of another repo, a command that printed no PR URL, or a main checkout writes no binding.                                                 | test:tests/pr-binding.test.ts::ignores foreign and main      | —                | R-1    |
| AC-3  | A second PR from the same worktree replaces the binding; the card move to Review behaves as before.                                               | test:tests/pr-binding.test.ts::replaces and keeps card move  | —                | R-1    |
| AC-4  | A bundle whose bound PR is MERGED with its head equal to the local tip is released with actor `autopilot`, and becomes `ready` on the same scan.  | test:tests/release-on-merge.test.ts::releases merged binding | —                | R-2    |
| AC-5  | A bound PR that is open or closed unmerged, or a local tip with commits after the merge, causes no release.                                       | test:tests/release-on-merge.test.ts::no release otherwise    | —                | R-2    |
| AC-6  | A released bundle with a dirty tree, unpushed commits, a working session, a Keep mark or a nested worktree stays in `review` with today's reason. | test:tests/release-on-merge.test.ts::safety rules hold       | —                | R-4    |
| AC-7  | When `open-idle-session` is the only reason left, idle sessions in the worktree are archived and the bundle becomes `ready`.                      | test:tests/release-on-merge.test.ts::archives idle opener    | —                | R-3    |
| AC-8  | A session that is working, has a parked approval, an open Your move card, or was typed in after the merge is never archived.                      | test:tests/release-on-merge.test.ts::spares live sessions    | —                | R-3    |
| AC-9  | After the autopilot cleans a released bundle, neither the worktree folder nor any folder under it is in the sidebar model.                        | test:tests/release-on-merge.test.ts::detaches from sidebar   | —                | R-5    |
| AC-10 | With the per-repo switch off, or autopilot in report-only mode, no binding leads to a release or an archive.                                      | test:tests/release-on-merge.test.ts::switch off is inert     | —                | R-6    |
| AC-11 | Each release posts one Activity notice naming the PR, the branch and any archived session; every new string exists in en.json and pt-BR.json.     | test:tests/release-on-merge.test.ts::notice and i18n         | —                | R-6    |

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
