# Automations P5 stp-16: a notification is confirmed by one read Implementation Plan

**Goal:** a review-requested or reply notification starts nothing on its own. It is a hint that one
read through the shared reader confirms (R-12); each new reply is its own event, a re-request is a new
event, a failed read loses nothing, and a request or reply checks two people (D-6).

**Spec:** `docs/specs/2026-12-11-automations-p5-events/spec.md` (R-1, R-3, R-4, R-5, R-12, the Sources
and "Who caused it" rows for review-requested and reply, the D-6 paragraph, the 2026-12-13 Amendments).

**Criteria (stp-16):** ac-1 a re-request with no new commit starts a new run; ac-2 a bot comment after a
teammate's reply keeps the reply; ac-3 a failed confirm read loses no review request.

## Architecture

1. **The reader** (`github-reader.ts`) gains two reads, both through `deps.runGh` as consumer
   `automations`, resource `rest`:
   - `rest(apiPath, { maxAgeMs? })`: one `gh api -i` page, cached by path for the poll period (default:
     the current poll interval less a second), conditional with the cached ETag (a 304 serves the
     cached page), single flight per path. Answers `{ status, headers, body }`, never throws. Bounded
     cache (oldest out).
   - `teams()`: `user/teams?per_page=100`, cached a day, as `org/slug` lower-case.
   - `NotificationsRead` gains `since`: the cursor the read asked from (the hint's window).
2. **The pure rules** (new `github-confirm-core.ts`): `Link` page numbers, the issue-events, comments
   and reviews parsers, `notificationHints` (which notifications are hints, only for an `on` a live
   automation of that repo listens to), `newestRequestForMe` (the newest `review_requested` naming you
   or your team), `newReplies` (every comment or review body not yours, after the cursor by its own
   time: an inline comment by its review's `submitted_at`, an issue comment by `created_at`, a review
   by `submitted_at`; pending reviews and empty bodies skipped), and the event builders with
   `facts.login`, `facts.author` and `facts.viewer`.
3. **The confirm driver** (new `github-confirm.ts`, effects injected): the page walks of R-12. Events:
   page 1, then the `rel="last"` page, then back one page at a time while the page in hand names no
   request for you and its first entry is still after the cursor. Comments: every page by `next`.
   Reviews: walked back like the events. Any failed page fails the whole confirm.
4. **The sources** (`github-sources.ts`): a notifications read no longer emits. It merges its hints
   into the held list, then, in one serial chain per read (any status, so a 304 beat still retries):
   drops hints older than 24 h (one log line each) and hints nobody listens to any more, confirms each
   held hint, emits the confirmed events to every project of the repo that listens to that `on`, and
   removes the hint only when every event was kept. Then it stores the cursor **and** the held hints in
   one atomic write. A failed read, an unknown viewer or an event not kept keeps the hint.
5. **D-6** (`events-core.ts`, minimal): `ConditionContext` gains `author` (`string`, or `null` when the
   PR's author could not be read; absent for every other kind) and `viewer`. `people` passes only when
   `login` is on the list and, when `author` is present, the author is on the list or is the viewer.
   `notificationEvents` leaves `events-core.ts` (replaced by the hints); `prEvent` is exported for the
   builders.
6. **The state file** (`github-cursor-file.ts`): same `version: 1`, an optional `hints` array beside
   `notificationsCursor`, so an older Harnu still reads the cursor.

## Choices left open by the spec (recorded as mission decisions)

- **Where held hints live.** In the GitHub sources' own state file, written atomically with the
  notifications cursor, not per automation in `automations.json`. A hint is matched to automations
  only once it is an event, so the engine and the store do not change, and a cursor can never be
  stored without the hints its read left. A hint is still kept only while a live automation of that
  repo listens to its `on`.
- **Reply versions** carry the list they came from, `inline-<id>`, `comment-<id>`, `review-<id>`: the
  three lists have separate id spaces.
- **Hint identity** is repo, PR number and `on`. A new notification on a held hint keeps the earlier
  window (the older cursor) and the first arrival time, so the 24 h count is from the first hint.
- **A failed teams read** fails the confirm (the hint is held), rather than treating a team request
  as not yours.
- **The viewer unknown** (no `gh` login yet) holds the hint instead of guessing.

## Tasks (TDD: each test first, seen failing, then the code)

1. `github-confirm-core.ts`: Link pages, parsers, `notificationHints`, `newestRequestForMe` (a team or
   bot requested after you does not hide you), `newReplies` (inline by its review's `submitted_at`,
   edited old comment not new, pending review skipped, own items skipped).
2. D-6 in `evaluateConditions`: stranger author with a teammate actor fails; own PR with a teammate
   actor passes without the operator on the list; unreadable author fails; other kinds unchanged.
3. Reader `rest()` and `teams()`: cache by path, 304 serves the cache, failure classes, consumer
   `automations`; `NotificationsRead.since`.
4. `github-confirm.ts`: Link-header paging to the last page and back; replies from three lists; a
   failed page fails the confirm.
5. Sources: hints held and retried, 24 h drop alone, cursor and hints in one write, no read when nobody
   listens; ac-1 (re-request, same head: two keys, the engine admits both), ac-2 (bot after teammate,
   through `plan()`), ac-3 (a failed read then a good one emits the request; a restart in between
   restores it from the file).
6. State file `hints` round trip, an older file without them.
7. Spec: D-6 resolved, the paragraph's wording; an Amendments row for the held-hint location.
   `CHANGELOG.md` line. `docs/harnu-features.md` is unchanged: no verb, ACK or offer changes until S-5.

## Out of scope

R-10, the verbs and Needs you (S-5, stp-7), the form, dependency changes.
