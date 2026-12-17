---
status: approved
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
- R-7 When the recorded PR is closed without merging, Harnu shelves the worktree at once instead of waiting out the idle threshold (D-2).
- R-8 An agent can see which PR a worktree is waiting on, so it does not release by hand what will release itself (D-4).

**Non-goals:**

- NG-1 No removal when the PR is only opened: review fixes, CI fixes and rebases happen in that worktree (R-2). See D-1.
- NG-2 No new deletion path: the clean stays the autopilot's, in the OS trash, with its archive refs (R-4).
- NG-3 No change to the safety rules: dirty files, unpushed commits, a working session, a Keep mark, a shared Docker stack or a nested worktree still stop the clean (R-4).
- NG-4 No hook in the global `~/.claude/settings.json`: the record comes only from Harnu-spawned sessions, as T5 decided (R-1).
- NG-5 No merge, close or push by Harnu: it only reads the PR state (R-2).

### Proposed design

**Record (R-1).** `handlePrCreateHook` gains a second, independent step: after reading the PR URL
and matching it to the worktree's `origin` remote (the existing `matchPrLinkToRemote`), it writes
`{ path, branch, prNumber, sessionId, at }` to a new `prBindings` map in `gc-prefs.ts`, keyed by the
worktree path. The hook cannot compute a bundle id (`<repo>::<kind>::<branch>::<hash>`), so it records
the path and branch, and `gather()` resolves the binding to a bundle by path and branch. No head SHA is
stored: the head at creation is stale after the first review push, and the merge check reads the PR's
own `headRefOid` instead. It runs whether or not a card is bound, and only when `cwd` is a non-main
worktree. A second PR from the same worktree replaces the binding. The card move keeps its current
behavior. S-1 only records, with no user-visible effect, so its PR carries the `no-changelog` label.

A binding is dropped when its folder is gone after a scan of its repo (it was cleaned), or when a
scan of that repo that began after the binding was recorded shows another named branch there. A
detached HEAD (a rebase or a bisect in progress) keeps it, and nothing is done for it meanwhile. An older scan
proves nothing about a newer binding, and only the binding that was judged is dropped: one that
replaced it while the gather ran stays. A shelved worktree's folder is gone on purpose, so its binding
stays while the PR is open or its state is unknown, and goes once the PR is known to have merged or
closed. A PR that ended before the worktree was restored is never acted on afterwards.

**Release (R-2).** The GC scan already resolves each bundle's PR by branch name
(`BranchFacts.pr`). The binding matches when `BranchFacts.pr.number` equals the binding's
`prNumber`; it releases when, in addition, that PR's state is `MERGED`, the fate is `merged` with
signal `gh-merged` and strong, and `pr.headRefOid` equals the local tip. The release goes through the
same path `release_worktree` uses, `createAgentService.release` → `withReleased` (`gc-gatherer.ts`,
`gc-prefs.ts`), called from the persisting `gather()`, never from the read-only `peek()` behind
`list_cleanup`. A release carries no actor (`withActor` exists only on the clean path). It is tied to
the tip, so a commit made after the merge voids it, exactly as today.

**Archive the opener (R-3).** If, after the release, the bundle's only `review` reason is
`open-idle-session`, the only open session in the worktree is the binding's `sessionId`, and that
session is idle (not working, no parked approval, no open Your move card, and no transcript
activity after the merge), the scan archives it through the `archive_session` path (reversible,
transcript kept). Any other open session in the worktree keeps it in Needs review: Harnu archives
only the session that opened the PR. "Activity after the merge" is `lastActivityAt > pr.mergedAt`
on purpose: nothing in `src/main/gc` reads `lastOperatorWriteAt`, and any later activity, operator
or agent, is a reason to leave the session alone. See D-3. Harnu archives the opener at most once per PR: the
binding records that it did, so an opener the operator restores stays open, and the worktree follows
today's rules.

**Clean and hide (R-4, R-5).** Nothing new: the next autopilot cycle cleans a `ready` bundle, and
every removal already ends in `detachFromSidebar` (`user-projects.ts`), which drops the folder and
every folder under it from the sidebar and records it as removed.

**Switch and notice (R-6).** A per-repo setting, "Clean worktrees when their PR merges", stored in
`user-projects.ts` next to `reviewOnPrOpen` and resolved the same way (the folder's own value, then
its main checkout's). It is off by default, and it ships in S-2 with the release, so no build
releases or archives without it; S-3 adds the toggle in Cleanup settings. It is also inert while
autopilot is in report-only mode. Each release posts one Activity notice: "PR #N merged: released
`branch` for cleanup." The archive, when it happens, is named in the same notice. The same switch
governs the shelve on an unmerged close below, so S-3's label reads "Clean up worktrees when their
PR merges or closes".

**Show the binding to agents (R-8, D-4).** `list_cleanup` gains a read-only `pr` field on each
bundle that has a binding: `{ number, state }`, where `state` is the PR's last scanned state
(`OPEN`, `MERGED`, `CLOSED`) or `null` before the first scan reads it. A bundle with no binding has
no `pr` field. `release_worktree` is unchanged; its entry in `docs/harnu-features.md` and
`docs/user/agent-control.md` says that a worktree with a `pr` releases itself when that PR merges,
while the switch is on. No new verb. The field is agent-facing, so S-2 bumps the
`docs/harnu-features.md` marker.

**Shelve on an unmerged close (R-7, D-2).** Today shelving waits until a worktree whose branch is
not proven merged has been quiet for `shelve.thresholdDays` (`shelveVerdict`,
`shelve-eligibility-core.ts`). A bound PR closed without merging skips that wait: when the binding
matches `BranchFacts.pr.number`, the PR's state is `CLOSED`, and `pr.headRefOid` equals the local
tip, the shelving cycle treats the bundle as past the threshold. Only the `too-recent` refusal is
lifted; every other refusal in `shelveCandidate` and `shelveVerdict` still applies (Keep mark,
running stack, a git operation in progress, a nested worktree, drift, a delegated manifest, an open
session). A commit after the close (local tip differs from `headRefOid`) means someone kept
working, so the bundle falls back to the normal idle threshold.

Shelving refuses any bundle with an open session (`session`). So, exactly as for a merge, the
opener is archived first under R-3's rules, with "activity after the close" in place of "activity
after the merge". That needs the close time: the scanner's `gh pr list` / `gh pr view` field lists
(`reaper/scanner-shell.ts`) gain `closedAt`, and `PrFacts` (`reaper/reaper-core.ts`) carries it.
The work stays restorable as for any shelved worktree: branch and archive refs kept, and Restore
in Cleanup, `create_session` or `spawn_terminal` brings the folder back. Archiving the opener posts its
own Activity notice when it happens, since the shelve may come later or be refused: "PR #N closed
without merging: archived the session that opened it." Each shelve posts one
Activity notice: "PR #N closed without merging: shelved `branch`." It names the archived session
too, when there was one. It also obeys shelving's own switch and its report-only first cycle (D-5): with shelving off, or
before its first report is acknowledged, nothing is shelved early.

A shelved worktree is not a removed one: it stays in the sidebar under its repo group's Shelved
section (`SidebarShelvedSection.vue`), restorable, and its sessions are neither archived beyond the
opener nor dropped. The early shelve never calls `detachFromSidebar`.

## Open decisions

| id  | question                                                                                                                               | recommendation                                                                                                                                                  | status                                                                            |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| D-1 | Trigger on PR merge, or on PR creation as first asked?                                                                                 | Merge. Creation would delete the place review and CI fixes happen; shelving already covers idle PRs.                                                            | resolved · Merge · 2026-12-11                                                     |
| D-2 | A bound PR closed without merging: do nothing, or shelve the worktree at once?                                                         | Do nothing: shelving takes it after 3 idle days and keeps the work restorable.                                                                                  | resolved · Shelve at once · 2026-12-11                                            |
| D-3 | May Harnu archive the idle session that opened the PR, or only flag it in Needs review?                                                | Archive: it is reversible and it is the one blocker that otherwise always needs a click.                                                                        | resolved · Archive · 2026-12-11                                                   |
| D-4 | Should `list_cleanup` expose the binding (`prNumber`) and `release_worktree` mention it?                                               | Yes, as a read-only `pr` field per bundle; no new verb.                                                                                                         | resolved · Yes, read-only pr field; release_worktree docs mention it · 2026-12-11 |
| D-5 | Does the shelve on an unmerged close also obey shelving's own switch and report-only first cycle, or only this spec's per-repo switch? | Both: with shelving off, or before its first report is acknowledged, nothing is shelved, so a fresh install never shelves without the operator seeing a report. | resolved · Obey both · 2026-12-11                                                 |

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
- gated-by: D-1, D-3, D-4
- files-may-touch: `src/main/gc/gc-scan-shell.ts`, `src/main/gc/gc-gatherer.ts`, `src/main/gc/bundle-core.ts`, `src/main/gc/gc-prefs.ts`, `src/main/gc/gc-cycle.ts`, `src/main/gc/gc-sessions.ts`, `src/main/user-projects.ts`, `src/main/mcp/cleanup-listing.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`, `CHANGELOG.md`, `docs/user/cleanup.md`, `docs/user/agent-control.md`, `src/main/fleet-model-core.ts`, `src/main/folder-model.ts`, `src/main/fleet-model.ts`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/stores/folder-zones.ts`, `tests/**`
- produces: release-on-merge
- consumes: pr-binding
- acs: AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-13

### S-3 · Cleanup settings toggle for the switch

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/renderer/src/components/CleanupSettingsPane.vue`, `src/renderer/src/stores/gc.ts`, `src/main/gc/gc-ipc.ts`, `src/main/user-projects.ts`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CHANGELOG.md`, `docs/user/cleanup.md`, `tests/**`
- produces: release-on-merge-switch
- consumes: release-on-merge
- acs: AC-12

### S-4 · Shelve the worktree of a PR closed without merging

- depends-on: S-2
- substrate: worktree
- gated-by: D-5
- files-may-touch: `src/main/reaper/scanner-shell.ts`, `src/main/reaper/reaper-core.ts`, `src/main/reaper/scan-core.ts`, `src/main/gc/shelve-eligibility-core.ts`, `src/main/gc/shelve-cycle.ts`, `src/main/gc/gc-sessions.ts`, `src/main/gc/bundle-core.ts`, `CHANGELOG.md`, `docs/user/cleanup.md`, `tests/**`
- produces: shelve-on-close
- consumes: pr-binding, release-on-merge
- acs: AC-14, AC-15, AC-16, AC-17

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                       | proof                                                                | refines/inherits | covers   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | A `gh pr create` in a Harnu-spawned session in a non-main worktree writes a binding with the path, branch, PR number and session id, with or without a bound card.                                                                              | test:tests/pr-binding.test.ts::records with and without card         | —                | R-1      |
| AC-2  | A PR URL of another repo, a command that printed no PR URL, or a main checkout writes no binding.                                                                                                                                               | test:tests/pr-binding.test.ts::ignores foreign and main              | —                | R-1      |
| AC-3  | A second PR from the same worktree replaces the binding, a cleaned folder or a changed branch drops it, and the card move to Review behaves as before.                                                                                          | test:tests/pr-binding.test.ts::replaces, drops and keeps card move   | —                | R-1      |
| AC-4  | A bundle whose bound PR is MERGED, strongly merged, with `headRefOid` equal to the local tip is released by `gather()`, never by `peek()`, and becomes `ready` on the same scan.                                                                | test:tests/release-on-merge.test.ts::releases merged binding         | —                | R-2      |
| AC-5  | A bound PR that is open or closed unmerged, or a local tip with commits after the merge, causes no release.                                                                                                                                     | test:tests/release-on-merge.test.ts::no release otherwise            | —                | R-2      |
| AC-6  | A released bundle with a dirty tree, unpushed commits, a working session, a Keep mark or a nested worktree stays in `review` with today's reason.                                                                                               | test:tests/release-on-merge.test.ts::safety rules hold               | —                | R-4      |
| AC-7  | When `open-idle-session` is the only reason left and the only open session is the one that opened the PR, that session is archived and the bundle becomes `ready`.                                                                              | test:tests/release-on-merge.test.ts::archives idle opener            | —                | R-3      |
| AC-8  | Another open session in the worktree, or an opener that is working, has a parked approval, an open Your move card or activity after `mergedAt`, is never archived.                                                                              | test:tests/release-on-merge.test.ts::spares live sessions            | —                | R-3      |
| AC-9  | After the autopilot cleans a released bundle, neither the worktree folder nor any folder under it is in the sidebar model.                                                                                                                      | test:tests/release-on-merge.test.ts::detaches from sidebar           | —                | R-5      |
| AC-10 | The per-repo switch is off by default; with it off, or autopilot in report-only mode, no binding leads to a release or an archive.                                                                                                              | test:tests/release-on-merge.test.ts::switch off is inert             | —                | R-6      |
| AC-11 | Each release posts one Activity notice naming the PR, the branch and any archived session.                                                                                                                                                      | test:tests/release-on-merge.test.ts::notice                          | —                | R-6      |
| AC-12 | Cleanup settings shows the per-repo switch, its state survives a restart, and every new string exists in en.json and pt-BR.json.                                                                                                                | test:tests/release-on-merge-switch.test.ts::toggle, persist and i18n | —                | R-6      |
| AC-13 | `list_cleanup` shows `pr: { number, state }` on a bundle with a binding and no `pr` field on one without, and `peek()` never writes while building it.                                                                                          | test:tests/release-on-merge.test.ts::lists the binding               | —                | R-8      |
| AC-14 | A bundle whose bound PR is CLOSED unmerged, with `headRefOid` equal to the local tip, is shelved on the next shelving cycle however recently it was active; the archived opener follows R-3's rules with `closedAt` in place of `mergedAt`.     | test:tests/shelve-on-close.test.ts::shelves at once                  | —                | R-7      |
| AC-15 | A commit after the close, an open or merged PR, or any shelving refusal other than `too-recent` (Keep mark, running stack, git operation, nested worktree, drift, delegated manifest, another open session) leaves the bundle on today's rules. | test:tests/shelve-on-close.test.ts::refusals hold                    | —                | R-7      |
| AC-16 | With the per-repo switch off, shelving off, or shelving still in its report-only first cycle, nothing is shelved early, and each early shelve posts one Activity notice naming the PR, the branch and any archived session.                     | test:tests/shelve-on-close.test.ts::switch and notice                | —                | R-6, R-7 |
| AC-17 | After an early shelve the worktree is listed in its repo group's Shelved section, no `detachFromSidebar` runs for it, and only the opener session is archived.                                                                                  | test:tests/shelve-on-close.test.ts::stays in shelved section         | —                | R-7      |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | by       |
| ---------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 2026-12-11 | decision  | D-4: `list_cleanup` gains a read-only `pr` field per bundle and the `release_worktree` docs say a bound PR releases its worktree on merge. "Proposed design" and the AC table do not cover this yet; S-2 needs an AC for the field.                                                                                                                                                                                                                                                            | operator |
| 2026-12-11 | decision  | D-2: a bound PR closed without merging shelves its worktree at once instead of waiting out the idle threshold. "Proposed design", the slices and the AC table do not cover this yet (AC-5 still holds: no release); a slice and an AC are owed, including how it interacts with shelving's own switch and report-only cycle.                                                                                                                                                                   | operator |
| 2026-12-11 | amendment | D-2 and D-4 written into the spec: R-7, R-8, "Show the binding to agents", "Shelve on an unmerged close", AC-13 on S-2, new slice S-4 with AC-14 to AC-16, and the S-3 label now names merge or close. D-5 opened for the shelving switch question; it gates S-4 only.                                                                                                                                                                                                                         | leader   |
| 2026-12-11 | decision  | D-5: the shelve on an unmerged close obeys both the per-repo switch and shelving's own switch and report-only first cycle; written into "Shelve on an unmerged close" and AC-16.                                                                                                                                                                                                                                                                                                               | operator |
| 2026-12-11 | amendment | S-4 states that an early-shelved worktree stays in the sidebar's Shelved section and is never detached (AC-17), split from card T24.                                                                                                                                                                                                                                                                                                                                                           | leader   |
| 2026-12-11 | decision  | Removed worktrees reappear in the sidebar on main (T24 reproduction); the fix ships in S-2 and AC-9 covers it end to end, renderer reload included.                                                                                                                                                                                                                                                                                                                                            | operator |
| 2026-12-11 | deviation | The T24 fix filters the lists the sidebar loads (`folders:load`, its chunks, `claude:rescan`) in `src/main/index.ts` through a new `src/main/gc/gc-removed-folders.ts` helper and pure `src/main/gc/removed-folders-core.ts`, instead of the files the decision row named; the fleet model itself is unchanged, so `get_fleet` and the orphan-transcript listing read as before.                                                                                                               | leader   |
| 2026-12-11 | deviation | New files outside the files-may-touch lists: `src/main/gc/pr-binding-core.ts` (the pure planner for S-2 and S-4) and `src/main/your-move/guard.ts` (the Your move guard, moved out of `mcp/tool-handlers.ts` so the opener archive reuses `archive_session`'s refusals). S-1 also touches `src/main/gc/gc-ipc.ts` (the recorder) and S-2 `src/main/session-archive-ipc.ts` (the archive executor) and `src/main/gc/shelve-cycle.ts`. S-3 adds two IPC channels to `src/preload/index.ts`.      | leader   |
| 2026-12-11 | deviation | Release and archive are also inert while the autopilot is off or paused, not only in report-only mode, and the opener is archived only when its last activity is not after the merge (or close) time. A binding is recorded whatever the switches say, and also stores `repoPath`.                                                                                                                                                                                                             | leader   |
| 2026-12-11 | decision  | The operator approved the spec, with D-1 to D-5 and the amendments above; header set to `status: approved`.                                                                                                                                                                                                                                                                                                                                                                                    | operator |
| 2026-12-13 | deviation | Rebased onto main after native permission interception was removed (`approval-resolver.ts` is gone, and `archive_session` no longer refuses `PENDING_APPROVAL`). AC-8's "parked approval" now means a session waiting on a permission prompt, which reports `needs-input` and already counts as busy; the separate `pendingApproval` input is dropped.                                                                                                                                         | leader   |
| 2026-12-17 | amendment | PR #555 review: shelving no longer drops the binding of a worktree whose PR is still open (or of unknown state), so a restored worktree still releases on merge. The binding goes once the PR is known to have merged or closed, and stays while the shelved list cannot be read. A restore is recorded on the binding (`restoredAt`): a PR that ended before it neither releases nor shelves the worktree again. The stale-binding text in "Record" was rewritten to match.                   | leader   |
| 2026-12-17 | decision  | PR #555 review: the opener is archived at most once per PR, for a merge and for a close (`openerArchivedAt` on the binding, written only when the archive happened). An opener the operator restores stays open and the bundle stays on today's rules; a new PR from the worktree starts fresh.                                                                                                                                                                                                | operator |
| 2026-12-17 | amendment | PR #555 review: archiving the opener of a closed PR posts its own Activity notice, since the shelve can be refused, deferred or happen on a later gather. AC-16's one notice per early shelve is unchanged. No opener is archived, and nothing is marked for an early shelve, in a repo whose WORKTREE.md delegates create or remove (archive only) or while the transcripts folder cannot be read.                                                                                            | leader   |
| 2026-12-17 | amendment | AC-17 also holds in two cases found after #571 merged. A shelved worktree is recognised in every spelling of its path and of the row, so one reached through a symlink is not reconciled as a ghost. Removing a worktree (by Harnu or outside it) leaves the rows of a worktree shelved inside it, and the folder list filter hides the removed parent's rows but not those. While the shelved list cannot be read only the removed folder itself is reconciled. `remove_folder` is unchanged. | operator |
| 2026-12-17 | amendment | PR #555 review: a detached worktree keeps its binding (git lists one in the middle of a rebase or a bisect as detached). Only another named branch, shown by a scan newer than the binding, drops it. While detached the bundle is untouched: no release, no archive. AC-3's "changed branch" means another named branch.                                                                                                                                                                      | operator |
| 2026-12-17 | amendment | The folder list filter treats a removed root that is back as still gone while it has no `.git` and holds nothing except the way down to linked worktrees, which is what restoring a worktree nested in it leaves. A folder that exists under it stays listed, and so does any folder with a session used since the root was made again. Any doubt shows the rows.                                                                                                                              | operator |
