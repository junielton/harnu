# Automations P5 S-13: the reader reads every open PR Implementation Plan

**Goal:** `prs()` of the shared GitHub reader returns every open PR of a repo, not only the newest
100, and does not lose the merge or close of a PR that drops out of its lists.

**Spec:** `docs/specs/2026-12-11-automations-p5-events/spec.md` (slice S-13, R-1, ACs of step stp-15).

**Architecture:** `prs()` in `github-reader.ts` stays the one entry point, single flight per repo root.
A read becomes three parts, all through `deps.runGh` as consumer `automations`, GraphQL:

1. `gh pr list --state open --limit 200 --json <fields>` (every open PR).
2. `gh pr list --state all --limit 100 --json <fields>` (the newest, for opened and merged).
3. `gh pr view <n> --json <fields>` for each PR that was open in the last good read and is in neither
   list now.

The two lists are merged by PR number in a pure function (`mergePrLists`, in `github-reader-core.ts`),
and the by-number answers are added to the result. The snapshot shape (`PrSnapshot`, `PrRead`) does not
change, so `github-sources.ts` and `prDiffEvents` need no change: a PR that stays in the snapshot keeps
being diffed, and a PR that comes back by number as `MERGED` or `CLOSED` is diffed against its last
`OPEN` record and emits its merge.

## Global Constraints

- English only; no client identifiers. No dependency change.
- Every `gh` call goes through the shared reader (`deps.runGh`, consumer `automations`). No source
  calls `gh` itself.
- No change to R-12 (confirm reads, stp-16), to the S-4 engine or to S-12.
- A failed list fails the whole read (the last good snapshot stands): a half read would make PRs look
  gone and emit false merges.

## Choices left open by the spec (recorded as mission decisions)

- **Merge rule.** Same number in both lists: the record with the later `updatedAt` wins; a tie keeps
  the open list's. The lists are read open first, all second, so a PR merged between the two calls is
  seen as merged.
- **A failed by-number read** carries the PR's last record forward (still `OPEN`), so the next read
  tries it again and the merge is emitted then. It never fails the other PRs' read.
- **A PR is read by number at most `READER_VIEW_MAX` (20) times per read**, the rest wait for the next
  read, so a repo that closes many PRs at once cannot spend the budget in one beat.
- **Cost.** A read is now two `gh pr list` calls (and a `gh pr view` only on a drop). AC-3's claim is
  unchanged: the calls for 10 automations equal those for 1.

## Tasks

- [ ] **Task 1 (red).** `tests/automations/github-reader.test.ts`: an open PR outside the newest 100
      is in `current.prs` (AC-1); a PR that leaves both lists is read by number and arrives merged
      (AC-2). `tests/automations/github-sources.test.ts`: through a real reader and the sources, the
      old open PR emits `check-red`, and the dropped PR emits `merged`. Watch both fail.
- [ ] **Task 2 (green).** `github-reader-core.ts`: `READER_OPEN_PR_LIMIT = 200`, `READER_VIEW_MAX = 20`,
      `mergePrLists`, `parsePr` (one object, for `gh pr view`), `droppedOpenNumbers`. `github-reader.ts`:
      the three reads above.
- [ ] **Task 3.** Pure tests for the core helpers; update the S-1 tests that counted one list per read
      (AC-3: 22 `pr list` calls, not 11); tests for a failed list, a failed by-number read, the cap.
- [ ] **Task 4.** `CHANGELOG.md` (this entry also carries S-1's missing line for the shared reader),
      `docs/harnu-features.md` (the `automations` consumer of `github_budget`, marker bump),
      `docs/user/` only if something changes for the user.
- [ ] **Task 5.** Gates (`/local-ci`, at least typecheck, lint, test), push, PR into
      `feat/automations-phase-5`, `mission_link` on stp-15, `mission_log` decisions, settle the ACs.

## Review Focus

- A PR open in the last read that is absent from both lists and whose by-number read fails: it must
  not vanish from the snapshot (no silent lost merge).
- A merged PR that stays in the newest 100 is not read twice (it is in a list, so not "dropped").
- Single flight and the `maxAgeMs` cache are unchanged; the by-number reads happen inside the one
  in-flight read.
