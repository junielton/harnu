---
status: draft
tier: standard
card: T5
---

# Move a dispatched card to Review when its PR opens

## Problem

A card dispatched from the Roadmap board stays **In Progress** after its session opens a PR. The
operator has to drag it to Review by hand, and until they do it holds a WIP slot, so the manifest
drain pauses on a ceiling that is no longer real.

Checked in the code on 2026-12-06:

- The dispatch boot prompt's closure (`src/renderer/src/i18n/en.json`, `boot.closure`, line 2812)
  says "Leave evidence (commits / PR / green gates) and stop — the operator moves it Review → Done".
  It never tells the session to move the card to Review, and it assumes something already did.
- The only automatic route to Review is the board's merge-evidence reconciliation
  (`roadmap:mergeEvidence`, `src/main/roadmap-ipc.ts:1001`). It fires after the branch landed on
  main, and only as a suggestion the operator accepts through `roadmap:moveToReview`
  (`roadmap-ipc.ts:1012`).
- So the move depends on the agent remembering `move_card review`. That is true for every
  dispatched session; a worktree session only makes it more visible because its PR exists long
  before the merge.

## Goals

- G-1. A card whose `executedIn` branch has an open PR is in Review, with `pr:#N` evidence, without
  anyone moving it.
- G-2. It works for any agent and for a PR opened by hand: the source of truth is GitHub, not the
  session.
- G-3. A Claude Code session that runs `gh pr create` sees its card move within seconds.
- G-4. The move never reaches `done`, is idempotent and frees the WIP slot.

## Non-goals

- Moving a card to `done`. Close stays the operator's (rule of gold §3.5).
- Moving a card backwards (Review → In Progress) when a PR is closed. See Assumptions A-3.
- Cards with no `executedIn` (never dispatched, or dispatched before the field existed). They keep
  today's behavior.
- A new MCP verb. Agents keep `move_card`; this adds no surface they call.

## Design

### One writer

Extract the body of the `roadmap:moveToReview` handler (`roadmap-ipc.ts:1011-1047`) into an
exported function in the main process:

```ts
moveCardToReview(folder: string, slug: string, evidence: string[], opts: { onlyFrom: 'in-progress' | 'any' })
  : Promise<{ ok: true; moved: boolean } | { ok: false; code: RoadmapWriteCode }>
```

- It keeps the current semantics: read and write under `withPageFileLock`, set `status: review`,
  merge and dedupe `evidence`, and call `pokeManifestDrain(folder)` after a real move.
- `onlyFrom: 'in-progress'` (what both automatic sources pass) re-reads the status under the lock
  and returns `{ ok: true, moved: false }` unless the card is `in-progress`. That makes a card in
  `review`, `done`, `ready` or `backlog` a no-op, and makes a race between the two sources harmless.
- A no-op still merges new evidence into a card already in `review` (a second PR number, for
  example), but never changes its status and never pokes the drain.
- The IPC handler becomes a thin wrapper with `onlyFrom: 'any'`, so the operator's approval path is
  unchanged.

Every automatic move writes one Activity entry ("Moved T5 to Review — PR #48 opened") so the
operator can see why a card moved without them.

### Source 1: the PR poll (source of truth)

A new main-process module, `src/main/roadmap-pr-watch.ts`, run on an interval per repo that has at
least one `in-progress` card with an `executedIn` branch.

1. Collect the candidate cards from the roadmap dir (status `in-progress`, `executedIn` set,
   substrate `worktree`; see A-13). No candidates: no `gh` call at all.
2. Ask `findPrsForWorktrees(repoPath, { worktrees: [], branches, numbers: [] })`
   (`src/main/pr-stack.ts:609`). It reuses the PR Stack's cached `gh pr list` fetch
   (`fetchPrsCached`, `PR_LIST_LIMIT = 100`) and its budget wrapper, so a repo with the PR Stack
   open costs no extra call.
3. For each card, pick the PRs whose `branch === executedIn` and whose `state` is open. If one
   qualifies (see D-2 / A-2 on drafts), call `moveCardToReview(..., ['pr:#N'], { onlyFrom:
'in-progress' })`. With several open PRs on one branch, the lowest number wins and every number
   is added as evidence.
4. `ghAvailable: false` (missing, signed out, failed, or over the wait) skips the pass silently.

Cadence follows the GitHub budget the same way the PR Stack does:

| `throttle.state` | Poll interval                        |
| ---------------- | ------------------------------------ |
| `normal`         | 2 minutes                            |
| `low`            | 10 minutes                           |
| `exhausted`      | none until `resetAt`                 |
| `pausedUntil`    | none until then (secondary limit)    |
| `unavailable`    | none; retry when the budget recovers |

Calls are attributed to the `pr-stack` consumer, since they are the PR Stack's fetch. A new consumer
id is not worth the extra row in the budget popover.

### Source 2: the hook fast path (Claude Code only)

Add one event to `EVENT_SPECS` in `src/main/hook-installer.ts`:

```ts
{ event: 'PostToolUse', settingsMatcher: 'Bash', tag: 'pr_create' }
```

and the matching entry in `hook-settings-blob.ts`. Update the comment above `EVENT_SPECS`, which
today says PostToolUse is deliberately omitted: this one is an exception because it is narrow
(Bash only) and the bridge drops everything else at once.

In `src/main/hook-bridge.ts`, the `pr_create` tag:

1. Returns early unless `tool_input.command` matches `^\s*gh\s+pr\s+create\b` (after an optional
   `cd … &&` or `rtk ` prefix) and `tool_response` holds a GitHub PR URL
   (`https://github.com/<owner>/<repo>/pull/<n>`). No match: respond and do nothing; the hook never
   blocks or alters the tool result.
2. Resolves the card from `session_id`: the card whose `session:` is that id, following the
   `synthetic-… → real id` re-key the dispatch already performs. No card: nothing.
3. Checks the PR URL's `owner/repo` against the card folder's `origin` remote (`github-remote.ts`),
   so a PR opened in another repo from the same session never moves this card.
4. Calls `moveCardToReview(folder, slug, ['pr:#N'], { onlyFrom: 'in-progress' })`.

It does not check `executedIn` against the PR's head: the session opened the PR, so the hook trusts
that. The next poll would reconcile a mismatch anyway, since it only adds evidence to a card already
in review.

Existing installs pick the new hook up the next time Harnu reinstalls its hook set (app start), as
for every earlier hook addition.

### Source 3: GitHub event forwarding (opt-in, experimental)

An alternative to waiting for the next poll: Harnu subscribes to the repo's `pull_request` events
through `gh webhook forward` (the `cli/gh-webhook` extension). It is **off by default** and sits
under the same repo switch as an "Experimental: listen for PR events instead of waiting for the
poll" option. It never replaces the poll.

Why it can only be an option (GitHub's docs, read 2026-12-06): forwarding "is only designed for
use during testing and development" and "is not supported for use in production environments";
"only one person can use webhook forwarding at a time for each repository and organization" (a
second forwarder gets `Hook already exists`); it needs the extension installed and rights to
create a webhook on the repo; and the docs describe no signing secret.

How it works when on:

1. Harnu starts one child process per repo:
   `gh webhook forward --repo=<owner/repo> --events=pull_request --url=http://127.0.0.1:<port>/gh-events/<token>`.
   The endpoint listens on loopback only, and `<token>` is a random path segment minted per run,
   standing in for the missing signing secret.
2. The endpoint acts on `action` `opened`, `reopened` and `ready_for_review`. It matches
   `pull_request.head.ref` to a card's `executedIn` and requires `head.repo.full_name` to be the
   repo itself. Then it calls `moveCardToReview(..., ['pr:#N'], { onlyFrom: 'in-progress' })`,
   the same writer and guard as the other two sources.
3. While the forwarder is healthy, the poll's `normal` cadence relaxes from 2 to 10 minutes. It
   stays on as the safety net, because events sent while Harnu was closed or the forwarder was
   down are never redelivered.
4. Failure falls back to the poll and tells the operator once in Activity: the extension is
   missing ("Install it with `gh extension install cli/gh-webhook`"), `Hook already exists`
   (someone else is forwarding this repo), a permission error, or the process exits. Harnu restarts
   it with backoff (1, 5, then 15 minutes) and stops after the third failure until the operator
   turns the option on again.
5. Harnu stops the child when the app quits or the option is turned off. The forwarder runs only
   while a repo has a candidate card (step 1 of Source 1), so it does not hold the repo's single
   forwarding slot when nothing is waiting.

### The boot prompt

Rewrite `boot.closure` in `en.json` and `pt-BR.json`:

> When you finish: open a PR for your branch. Harnu moves this card to Review when the PR opens; do
> not mark it done. Leave evidence (commits / PR / green gates) and stop — the operator closes it.
> Record decisions in .harnu/memory/ (decisions.md).

The line `boot.closure` at 2824 belongs to the Generate prompt and is not touched.

### The switch (D-1)

A per-repo setting **Move cards to Review when a PR opens**, on by default, stored beside the WIP
limit and shown next to it (`RoadmapWipChip.vue`'s popover). Off: the poll skips the repo and the
hook returns early for it. The operator's own `moveToReview` path ignores the switch.

## Slices

### S-1 · One writer

Extract `moveCardToReview` with `onlyFrom`, keep the IPC handler as a wrapper, add the Activity
entry. Unit tests: in-progress → review with deduped evidence and one drain poke; review + new
evidence → evidence merged, no poke; done/backlog/ready → no-op; two concurrent calls → one move.

### S-2 · The PR poll

`roadmap-pr-watch.ts`, wired from `src/main/index.ts`, with the budget-aware cadence and the
per-repo switch. Tests with a stubbed `findPrsForWorktrees` and budget: open PR moves the card;
draft follows A-2; closed or merged PR does nothing; no candidates means no fetch; `exhausted`
means no fetch until reset.

### S-3 · The hook fast path

The `PostToolUse` / `Bash` entry, the bridge's `pr_create` handler, the remote check. Tests: a
`gh pr create` payload with a URL moves the bound card; another Bash command does nothing; no URL
does nothing; another repo's URL does nothing; a synthetic-id session resolves through the re-key.

### S-4 · Prompt, switch, docs

The boot closure in both locales, the switch in the WIP chip popover (`design.md` §6 row first if a
new control shape is needed), `CHANGELOG.md`, `docs/user/roadmap-board.md`. `docs/harnu-features.md`
gets one sentence under the Roadmap board paragraph ("a dispatched card moves to Review by itself
when its PR opens; you do not need `move_card review`") and a version bump, since it changes what an
agent should do.

### S-5 · Event forwarding (optional, after S-1 to S-4)

The opt-in forwarder: child-process supervisor, loopback endpoint with a per-run path token, the
fallback notices, the relaxed poll cadence. Tests with a fake `gh` binary: an `opened` payload moves
the card; a fork's PR (`head.repo` differs) does nothing; `Hook already exists` falls back to the
poll and raises one notice; a wrong path token gets a 404 and changes nothing. Ships only if S-2 is
in. Skipping it changes no other slice.

## Acceptance criteria

- AC-1. A board-dispatched session in a worktree that runs `gh pr create` has its card in Review
  within 5 seconds, with `pr:#N` in `evidence`.
- AC-2. A PR opened outside any session (browser, Codex) for a card's `executedIn` branch moves the
  card on the next poll (at most 2 minutes at `normal` budget).
- AC-3. No path in this change writes `status: done`.
- AC-4. Running either source twice on the same card leaves the file byte-identical after the first
  run.
- AC-5. A card already in Review, Done, Ready or Backlog is never moved by either source.
- AC-6. With the repo switch off, neither source moves a card; the operator's own move to Review
  still works.
- AC-7. A repo with no `in-progress` card that has `executedIn` makes no `gh` call from this module.
- AC-8. At `exhausted`, the module makes no `gh` call until `resetAt`.
- AC-9. Moving a card frees its WIP slot: a manifest paused at the ceiling resumes draining.
- AC-10. With event forwarding on and healthy, a PR opened in the browser moves its card within
  10 seconds. With forwarding failing, the card still moves on the next poll and the operator sees
  one notice saying why.
- AC-11. `CHANGELOG.md`, `docs/user/roadmap-board.md` and `docs/harnu-features.md` (with its marker
  bumped) describe the behavior.

## Open decisions

- D-1. Per-repo switch, on by default? Drafted as yes (A-1).
- D-2. Does a draft PR count? Drafted as yes (A-2).
- D-3. Does a PR closed without merging move the card back to In Progress? Drafted as no (A-3).

## Assumptions

- A-1. **Switch on by default, per repo (D-1).** The behavior matches what the boot prompt already
  implies, so default-on surprises nobody; a per-repo switch costs one row next to the WIP limit
  and covers repos where a PR is opened early as a scratchpad.
- A-2. **A draft PR counts (D-2).** The card's work is handed off once a PR exists; a draft still
  frees the session and should free the WIP slot. Evidence is the same `pr:#N`. If the operator
  wants drafts excluded, the predicate is one `isDraft` check in S-2 and one in S-3 (the hook would
  then have to read `--draft` from the command).
- A-3. **No backward move (D-3).** A closed PR may be replaced by a new one, or the work may be
  abandoned; Harnu cannot tell which. Review is where the operator looks next, so the card waits
  there. Moving backwards would also need a new writer that re-enters In Progress, which today only a
  real dispatch does.
- A-4. **The hook trusts the session.** It does not compare the PR head with `executedIn`; the poll
  is the reconciler. The `owner/repo` check is the one guard, because one session can open a PR in a
  sibling repo.
- A-5. **The poll reuses the PR Stack fetch.** `findPrsForWorktrees` already joins branches to PRs
  under the budget wrapper and the 100-PR limit. A card whose PR is older than the 100 most recent is
  missed by the poll; the hook still covers Claude Code sessions, and such a card has been stuck for
  a long time anyway.
- A-6. **Two-minute cadence at `normal`.** Matches the PR Stack's own refresh order of magnitude;
  the hook covers the case where seconds matter.
- A-7. **Budget consumer `pr-stack`.** The call is the PR Stack's cached fetch, not a new one.
- A-8. **Lowest PR number wins** when one branch has several open PRs; all numbers are recorded as
  evidence.
- A-9. **No new MCP verb and no ACK change.** `docs/harnu-features.md` changes only because the
  expected agent behavior changes (it no longer needs `move_card review`).
- A-10. **The hook reinstall at app start is enough.** No migration step for existing settings
  files, as with earlier hook additions.

- A-11. **Event forwarding is a supplement, off by default.** GitHub supports it only for testing.
  It allows one forwarder per repo, which a teammate or the operator's own dev setup may already
  hold. It does not replay missed events. So the poll stays the source of truth, and forwarding
  only shortens the wait for PRs opened outside a Claude Code session.
- A-12. **The loopback path token is enough authentication.** The docs describe no signing secret.
  The endpoint binds to `127.0.0.1` and accepts only a random per-run path, so only a local process
  that can read Harnu's memory or the child's argv could forge an event, and the worst a forged
  event can do is move an In Progress card to Review.

- A-13. **The poll moves only `worktree` cards.** A `worktree` card's `executedIn` is a branch Harnu
  cut for that card alone. A `session` or `teammate` card runs on whatever branch its folder was on,
  so an open PR there may predate the dispatch or belong to another card's session, and the card
  carries no dispatch time to tell them apart. Those cards move through the hook, which is bound to
  the card's own session id.

## Amendments · Deviations

- 2026-12-06: added Source 3 (opt-in GitHub event forwarding), S-5, AC-10 (the old AC-10 is now AC-11), A-11 and A-12 at the
  operator's request.
- 2026-12-06 (implementation, card T5): S-1 to S-4 shipped on the drafted defaults (D-1 on by
  default, D-2 drafts count, D-3 no backward move). Deviations:
  - The poll reads `findPrsForWorktrees`, whose cached fetch is attributed to the `missions`
    budget consumer, not `pr-stack` (A-7). Sharing that cache was the point of A-5/A-7, so the
    attribution follows the cache rather than adding a second fetch.
  - The pure decisions live in `src/main/roadmap-pr-watch-core.ts`; the shell is
    `src/main/roadmap-pr-watch.ts`. The bridge answers a `pr_create` payload at once and keeps it
    out of the fleet fold (a PostToolUse is not a state change).
  - The Activity entry is written by both automatic sources only; the operator's own
    `moveToReview` writes none (they moved it themselves).
  - S-5 (event forwarding) is not built. It is optional and changes no other slice.
- 2026-12-07 (PR review): the poll considers only cards dispatched to a `worktree` (A-13). With the
  default `session` substrate, `executedIn` is the folder's current branch, so the poll could move a
  card for a PR opened before the dispatch or by another card's session. `session` and `teammate`
  cards now move through the hook alone.
- 2026-12-07 (PR review): Source 2 ships only in the per-session spawn blob
  (`hook-settings-blob.ts`), not in `EVENT_SPECS`. In the global `~/.claude/settings.json` it would
  post every Bash call of every Claude Code session on the machine, and dispatched sessions would
  post twice. A dispatched card always runs in a session Harnu spawned, so the blob is enough; with
  per-session injection off, a `worktree` card still moves through the poll.
