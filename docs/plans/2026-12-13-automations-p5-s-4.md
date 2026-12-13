# Automations P5 S-4 · The engine takes events

Spec: `docs/specs/2026-12-11-automations-p5-events/spec.md` (S-4; R-2 to R-6, R-8; D-1, D-4, D-5).
Mission `mnt-e05b7a71`, step `stp-6`. Base: `feat/automations-phase-5` (S-1, S-2, S-3 merged).

## What exists

- S-2 and S-3 build `AutomationEvent`s (`events-core.ts`) and publish them on one in-process bus
  (`publishAutomationEvent`, `event-sources.ts`). Nothing listens yet.
- The GitHub sources store the notifications cursor right after they emit (`github-sources.ts`),
  without waiting for anyone to keep the events.
- The engine (`engine-core.ts#plan`) knows clock triggers only. A project holds one `pending` slot,
  one run at a time is keyed by `projectKey(automation, folder)`, and `seenKeys` is never read.

## Design

### Stored state (`types.ts`, `store.ts`)

```ts
/** One queued event run (R-4, R-8): one per subject, the events that joined it, when it closes. */
interface QueuedRun {
  subject: string
  /** The latest event names the run (R-4). */
  key: string
  line: string
  /** The other keys that joined it, oldest first, at most 100. */
  also: string[]
  /** When the first event arrived. */
  at: number
  /** `at` + 30 s: the run may start from here on. */
  closesAt: number
}

interface SeenKey {
  key: string
  at: number
}

interface FolderState {
  pending?: { key; line; at } // unchanged: the `clock` subject's one slot
  queue?: QueuedRun[] // new: event subjects, at most one entry per subject
  seenKeys: SeenKey[] // was string[] (never written); 14 days, at most 2,000
}
```

The single `pending` slot is the `clock` subject's entry of the queue, so a stored `pending` already
reads as a queue of one and needs no rewrite (the migration R-8 asks for). Event subjects go in
`queue`. `store.ts` drops a hand-edited queue entry or seen key that is not well formed.

### The engine (`engine-core.ts`, pure)

- `PlanReason` gains `'event'`; `EngineState.events?: readonly AutomationEvent[]`.
- `triggerMatches(trigger, ev)` and `eventMatches(a, folder, ev)` (R-2): enabled, runnable,
  `ev.folder === folder`, project not paused, a trigger with the same `kind` and `on` (`changed` for a
  file), and `to` for a card, `path` for a file, `mine` for a PR.
- `admitEvent(state, conditions, ev, now)` (R-3, R-5, R-4, R-8): drops a key in `seenKeys` or already
  in the queue; a fact condition (everything but `hours`) that fails marks the key seen at once and
  answers a skip; else joins the subject's entry (`also`) or opens one closing at `at + 30 s`.
- `markSeen(seen, keys, now)`: adds keys, keeps those younger than 14 days, at most 2,000, oldest out.
- `plan()` admits the look's events first, then serves every closed queue entry as a candidate next to
  the clock's: `hours` is checked when it closes (skip `condition`, keys seen), a free slot starts it
  (keys and `also` seen, entry removed), else it stays. Oldest first, by `at`, with the clock's.
- Runs are keyed per subject: `runKey(automation, folder, subject)`. A clock run keeps
  `projectKey`, so 50 PRs start 2 at a time and one PR never runs twice at once.
- `Plan.start` and `Plan.skip` carry `trigger: { key, line, also? }` for an event run.
- D-5: a clock run (and a waiting clock or manual run) checks `hours` alone.
- An `'event'` look evaluates no clock trigger; it serves queues, like `'tick-end'`.
- A runOnBoot automation's boot run does not hide its closed queue entries at boot.

### The shell (`scheduler-shell.ts`, `scheduler-core.ts`)

- `registerScheduler` listens on `onAutomationEvent`; events of one synchronous burst are batched into
  one `decide('event', events)`, which waits for the boot look. The listener's promise resolves once
  the look is written, so the event is on disk before anything else may forget it (R-4).
- After every look, one timer is set for the earliest `closesAt` still ahead; it runs an `'event'`
  look. A tick ending serves a queue too (`serveQueue`).
- `liveTicks` and `starting` are keyed by the run key. `LiveTick` carries the run's `trigger`;
  `completeTick` writes it on the run line (`Run.trigger`, R-6), as does a skipped run.
- `TickContext.triggerLine`: `tickArgv` puts the line before the prompt (`Trigger: …\n\n<prompt>`),
  only when it is one line starting `Trigger: `.

### The bus and the cursor (`event-sources.ts`, `github-sources.ts`)

- `publishAutomationEvent` returns `Promise<boolean>`: true when every listener kept the event. It
  never rejects; a local source ignores it.
- The GitHub sources await their notification events' `emit` before `saveCursor`, in read order; a
  `false` keeps the stored cursor, so a restart reads the same notifications again (R-1, R-4).

## Out of scope (left as seams)

- R-12's confirm reads, per-comment events and D-6's facts (stp-16): `admitEvent` takes the event's
  own facts, so a confirmed reply enters through the same door.
- Over 20 queued runs and the _many-events_ row (R-11): S-5. The queue is ordered by `at`, so S-5
  can keep the newest 5.
- `list_automations` showing `trigger.line` and the queue (S-5); the run row's line in the window
  (S-6). No verb, ACK or string changes here.
- The run credential (S-12) and the open-PR list (S-13).

## Tests (TDD, each red first)

`tests/automations/engine-events.test.ts` (pure, on `plan`):

- R-2: kind and `on`; a card's `to`; a file's `path`; a PR's `mine`; disabled, paused, other folder
  and a non-prompt automation match nothing.
- R-3: a key in `seenKeys` and a key already queued are dropped; `markSeen` keeps 14 days and 2,000.
- R-4 (stp-6 ac-1, AC-2): three events on one PR within 30 s queue one entry, nothing starts before it
  closes, then one run starts named by the latest with the other two in `also`; three PRs start three
  runs, 2 at a time.
- R-4: the entry is in `update` (written) the look it arrives; a boot look starts an entry whose
  `closesAt` passed while closed.
- R-5: a failing fact condition skips at once and marks the key seen; a bot event after a teammate's
  is dropped, the teammate's kept; `hours` is checked at close.
- D-5: a clock run with a `people` condition still runs.
- R-8 (stp-6 ac-2, AC-6): with 2 runs going, a closed entry waits and starts on `tick-end`; an event on
  a subject already running opens a new entry that waits for that run.
- AC-7 (stp-6 ac-3): every key of a started run (its own and `also`) is seen, and the same events
  again start nothing.

`tests/automations/engine-events-app.test.ts` (the real shell on a throwaway `userData`):

- An event published while 2 runs are going is on disk at once, survives a restart, and starts after
  them (AC-6).
- The same event published again after its run started, across a restart, starts no second run
  (AC-7).
- The run's prompt starts with the trigger line and the history row stores `trigger` (R-6).

`tests/automations/github-sources.test.ts` and `event-sources.test.ts`:

- The notifications cursor is stored only after `emit` resolves, and not at all when it answers
  `false` (R-4 with R-1).
- `publishAutomationEvent` resolves after an async listener, and answers `false` when one throws.

`tests/automations/store.test.ts`: a stored queue, a malformed entry and string `seenKeys` read safely.

## Docs

`CHANGELOG.md` line. No verb, ACK or form changes, so `docs/harnu-features.md` and
`docs/user/automations.md` stay as they are (S-5 and S-6 change them). No new strings.
