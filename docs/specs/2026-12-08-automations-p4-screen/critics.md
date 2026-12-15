# Goldfish review

Author model: claude-opus-5-5 · reviewer model: claude-opus-5-5 (a fresh Harnu session, high effort; no
other model was asked for). The reviewer read the spec, the PRD, the phase 3 spec, the mockup and the
code on `feat/automations-phase-4-spec`, read-only.

## Reviewers

| reviewer | round | model           | status |
| -------- | ----- | --------------- | ------ |
| critic   | 1     | claude-opus-5-5 | ran    |
| critic   | 2     | claude-opus-5-5 | ran    |

## Findings

| id   | reviewer | severity | finding                                                                                                                                                | disposition  | evidence                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F-1  | critic   | Blocker  | Day counts cannot be rebuilt from 200-record run files                                                                                                 | fix          | Verified `RUN_RETENTION = 200` (`scheduler-store.ts:29`). §Useful runs: counts persisted in `automation-days.json`, rebuilt from run files only when missing and marked partial; detail reads what the last 200 runs cover. AC-6 rewritten; S-2 adds `scheduler-store.ts`                                                                                                                                                            |
| F-2  | critic   | Blocker  | `tickArgv` has no system prompt by default; `--system-prompt` replaces it; `opinionArgv` reuses `tickArgv`; `capResult` cuts the last line             | fix          | Verified `scheduler-core.ts:500`, `capResult` head-only, `appendSystemPrompt` in `claude-headless.ts`. §Useful runs: `--append-system-prompt` on automation runs only, order with a custom `systemPrompt`, parsed in `runFromResult` before `capResult`, line stripped from stored/notified result. New AC-4; S-2 files added                                                                                                        |
| F-3  | critic   | Major    | AC-17 cannot pass while the mockup draws what D-1, D-2, NG-2 removed; `by-project` state left dangling; `after-update*` misassigned                    | fix          | §Mockup: S-0 adds `p4` states, retires `overview:by-project` into `default`, re-baselines the listed rows, marks `after-update*` as phase 4; S-0 files add `automation.html`, `index.html`, `footer-pill.html`                                                                                                                                                                                                                       |
| F-4  | critic   | Major    | S-1 to S-7 would fail the CHANGELOG and user-docs gates                                                                                                | fix          | §Delivery shape: every `src/` slice lists `CHANGELOG.md`; S-4 to S-7 carry `no-user-docs` into the integration branch (screen not mounted until S-8), S-8 writes the docs; S-2 and S-3 update user docs for their visible effect                                                                                                                                                                                                     |
| F-5  | critic   | Major    | Your move integration under-specified: `CardSource`, hygiene, expiry, operator closes, watchdog refiling, card folder, Observe mode                    | fix          | Verified `core.ts:16`, `hygiene.ts:85`, `expireStale`. §Needs you: `automations` source, exempt from hygiene and expiry, one card per occurrence, operator close keeps the row and does not refile, phase 2 watchdogs card untouched, folder is a label, Observe/off stated. AC-8 per action; S-3 adds `core.ts`, `hygiene.ts`                                                                                                       |
| F-6  | critic   | Major    | Copy-deck strings describe phase 5; invented keys; `automations.update.row` would orphan stored cards                                                  | fix          | New §Phase 4 copy table; S-1 updates PRD §7.15; `automations.update.row` kept (NG-5); AC-3 extended                                                                                                                                                                                                                                                                                                                                  |
| F-7  | critic   | Major    | `notifyOn: 'found'` resolves to `silent`                                                                                                               | fix          | Verified `resolveNotifyOn`. §Useful runs: `found` added to `NOTIFY_ON_VALUES`, notifies useful runs; in AC-5                                                                                                                                                                                                                                                                                                                         |
| F-8  | critic   | Major    | S-4/S-5/S-8 miss files (`TakeoverHost.vue`, `scheduler-shell.ts` handlers, main-built strings, `stores/ui.ts`, ~30 tests, marker pins, footer stubs)   | fix          | Verified `TakeoverHost.vue:43`. Files added to S-5 and S-8; S-4 drops `App.vue`/`TakeoverShell.vue`; AC-21 covers notice titles and confirm texts                                                                                                                                                                                                                                                                                    |
| F-9  | critic   | Major    | AC-1 needs a browser vitest CI lacks; AC-18 e2e is in the local-only smoke project                                                                     | fix          | AC-1 split into a pure core test plus a `script:` run in Electron's Chromium; keyboard/hover AC moved to `tests/e2e/ci/` with a fixture store (AC-20)                                                                                                                                                                                                                                                                                |
| F-10 | critic   | Major    | Read-only state of an unknown `automations.json` version dropped                                                                                       | fix          | R-2 and §Screen add the read-only strip and disabled controls; in AC-9                                                                                                                                                                                                                                                                                                                                                               |
| F-11 | critic   | Minor    | Which screen is mounted between S-4 and S-7 is unstated                                                                                                | fix          | §Delivery shape: integration branch, old screen mounted until S-8 swaps; anti-goal added                                                                                                                                                                                                                                                                                                                                             |
| F-12 | critic   | Minor    | Folder-gone actions across several automations, payload, duplicates                                                                                    | fix          | §Needs you: actions apply to every named automation, `folder?` in payload, no duplicates; in AC-7                                                                                                                                                                                                                                                                                                                                    |
| F-13 | critic   | Minor    | `automations:changed` does not carry needs or day rollover                                                                                             | fix          | §Window to main: `automations:needsChanged` push and a midnight `automations:changed`                                                                                                                                                                                                                                                                                                                                                |
| F-14 | critic   | Minor    | `automations:runs` vs `projectRuns` named two designs                                                                                                  | fix          | §Window to main picks `automations:projectRuns(folder, sinceDays)`; `:runs` unchanged                                                                                                                                                                                                                                                                                                                                                |
| F-15 | critic   | Minor    | Keybinding id is `view.scheduler`; dialog already on `ui/Dialog`; renaming `scheduler:watchdogs:*` buys nothing                                        | fix          | R-1, NG-5 corrected; restyle line removed; `scheduler:watchdogs:*` kept                                                                                                                                                                                                                                                                                                                                                              |
| F-16 | critic   | Minor    | PRD rows silently dropped (unmigrated row, transient-24h, usage limit, skill not found, estimate, ellipsis, Up next)                                   | decline NG-7 | Deferred rows listed in NG-7 (card T20) and NG-8 (Up next); the runs-a-week estimate (R-9, AC-17) and long-name tooltip (R-5, AC-10) are built here                                                                                                                                                                                                                                                                                  |
| F-17 | critic   | Minor    | 50 ms timing in a jsdom unit test is flaky                                                                                                             | fix          | AC-12 moved to `tests/perf/automations-open.perf.ts` (`npm run test:perf`); AC-11 keeps "reads no run file"                                                                                                                                                                                                                                                                                                                          |
| F-18 | critic   | Minor    | Other `docs/user/*.md` mention Scheduler and link `scheduler.md` anchors                                                                               | fix          | §Rename and S-8 cover every `docs/user/*.md`; `scheduler.md` keeps its anchors; AC-22 checks links                                                                                                                                                                                                                                                                                                                                   |
| F-19 | critic   | Major    | S-8's test globs delete tests of code that stays (incl. AC-5's proof) and miss tests outside them that call the removed channels or read deleted files | fix          | Verified `markdown-prose-css.test.ts` reads `SchedulerWorkerDetail.vue`. §Screen splits S-8 tests into deleted (old UI) and ported (`scheduler-argv`, `-core`, `-run-outcome`, `-store-load-guard`, `-network-migration`, `-prompt-field`, `-mentions`, `tests/scheduler/**`, three `tests/automations/*`, `markdown-prose-css`); result-CSS e2e ported to `automations-result-css.spec.ts`; AC-5 cases call main functions directly |
| F-20 | critic   | Major    | S-7's new `AutomationDialog.vue` fails `tests/dialog-surfaces.characterization.test.ts`, which S-7 does not list                                       | fix          | Verified `dialog-surfaces.characterization.test.ts:202` (`toHaveLength(30)`). S-7 lists it and `tests/dialog-surfaces/*.ts`                                                                                                                                                                                                                                                                                                          |
| F-21 | critic   | Major    | The day-count rebuild applies D-3 to pre-phase-4 runs, so update day shows nearly every past run as useful for 14 days                                 | fix          | §Useful runs: runs carry `asked: true`; old runs are `unknown`, drawn as the grey mark, never useful; D-3 applies to asked runs only; no `partial` flag shown. AC-5, AC-6 cover it                                                                                                                                                                                                                                                   |
| F-22 | critic   | Major    | S-2 is agent-facing (`notifyOn: 'found'`, the appended instruction, the stripped result) but updates no `docs/harnu-features.md`                       | fix          | S-2 and S-3 list `docs/harnu-features.md` (marker bump), `docs/user/agent-control.md` and the five marker-pin tests; §Useful runs names the agent-visible changes                                                                                                                                                                                                                                                                    |
| F-23 | critic   | Major    | S-0's phase rule does not say where a phase 4 row's `at` points, so AC-1 and AC-19 cannot both hold for re-baselined rows                              | fix          | §Mockup: every phase 4 row's `at` moves to a `p4` state (or a state drawn as phase 4 ships); full drawings keep only phase 6-8 rows; `app-map.json` maps every state a phase 4 row names. AC-2 asserts both                                                                                                                                                                                                                          |
| F-24 | critic   | Minor    | `notifyOn: 'found'` drops failure notices, a hidden decision against the PRD ladder and the `every ⊇ failure` rule                                     | fix          | Verified `shouldNotifyRun` doc (`scheduler-core.ts:192`). `found` notifies useful runs and failures, a superset of `failure` like `every`; AC-5 updated                                                                                                                                                                                                                                                                              |
| F-25 | critic   | Minor    | S-3 misses `scheduler-ipc.ts` (watchdog offer); no slice mounts `WatchdogReviewDialog` in the new view                                                 | fix          | Verified `scheduler-ipc.ts:28,121`. S-3 lists `scheduler-ipc.ts`; S-5 mounts `WatchdogReviewDialog` in `AutomationsView`; AC-13 covers Review                                                                                                                                                                                                                                                                                        |
| F-26 | critic   | Minor    | A card's label folder makes `remove_folder` refuse the ghost folder (`OPEN_CARDS`); per-folder Your move off is unaddressed                            | fix          | §Your move: card label is the first affected folder with Your move on, none filed if all off; `remove_folder` ignores `automations` cards for `OPEN_CARDS` and acts as Remove it here. S-3 lists `mcp/tool-handlers.ts`, `tests/your-move/verb.test.ts`; AC-8 covers it                                                                                                                                                              |
| F-27 | critic   | Minor    | The detail's paused strip and per-project Try again have no channel once `scheduler:tryAgain` is removed                                               | fix          | §Needs you: the detail strip calls `needsAct` with its row's action, or `setEnabled` (**Turn on**) for Off; AC-15 updated                                                                                                                                                                                                                                                                                                            |
| F-28 | critic   | Minor    | Phase 4 copy: "{n} automations is paused", undefined `{where}` and "{n} working", no key for the last-folder case, delete text omits what is kept      | fix          | §Phase 4 copy: whole-sentence singular/plural keys for sign-in and failures, `{project}` defined, `folderGoneLast` added, delete text says what is kept, summary and pill say "running" (PRD §7.3) until phase 6 brings workers; AC-9, AC-14 updated                                                                                                                                                                                 |
| F-29 | critic   | Minor    | AC-8 (S-3, main test) claims card actions that only S-5's renderer wires; S-3 to S-5 files cards with no working buttons                               | fix          | AC-8 is main-side only; the card-button clause moved to AC-13 (S-5, `tests/your-move/card.test.ts` listed)                                                                                                                                                                                                                                                                                                                           |
| F-30 | critic   | Minor    | Day counts: lifecycle (delete, folder replaced or removed, corrupt file), PRD §8.2/§8.7 not updated, condition skips vs PRD §5.1 step 4                | fix          | §Day counts: delete removes the entry, Choose folder moves and sums, Remove drops, a corrupt file is moved aside and rebuilt; the quiet line counts `nothing` plus condition skips as PRD §5.1 step 4 does ("Checked {n} times, found nothing new."), so no deviation; S-2 updates PRD §8.2 and §8.7                                                                                                                                 |

## Report

The reviewer's report, verbatim. Reviewed `spec.md` (draft) against `docs/prds/automations.md`, the phase 3 spec and its Amendments,
`docs/design/automations/`, and the code on `feat/automations-phase-4-spec` (stacked on PR #502).

1. **Blocker · §Useful runs (main), AC-5, S-2.** The 14-day day counts cannot be rebuilt from run
   files. A run file keeps only the last 200 records per automation, shared by all its projects
   (`src/main/scheduler-store.ts:30` `RUN_RETENTION = 200`, trimmed on every `appendRun`, `:246-253`).
   Skipped runs (`condition`, `queued`) take slots too (`scheduler-shell.ts:904`). A 5-minute interval
   in 3 projects keeps about 5.5 hours of history. After every restart the bars, `lastUsefulAt` (the
   right slot), `usefulThisWeek`, the "{n} useful runs this week" header and the detail's 14 days are
   wrong. AC-5 ("rebuilt at boot from 14 days of run files equal the counts kept live") cannot hold for
   any frequent automation. PRD §8.7 asks for "a small daily count kept in memory", but phase 4 has no
   source to rebuild it from. Fix: persist the daily counts (one small file in `userData`, written
   through the existing queued atomic writer, rebuilt from run files only when the file is missing),
   and keep `lastUsefulAt` in that file too. Say plainly that the detail's _What it did_ shows "what the
   last 200 runs cover", or raise retention for useful runs. Add `scheduler-store.ts` and the new file
   to S-2.

2. **Blocker · §Useful runs (main), S-2, NG-6.** "`tickArgv`'s system prompt gains one paragraph"
   does not match the code, and the obvious reading breaks things outside this feature:
   - `tickArgv` emits no system prompt by default. It pushes `--system-prompt` only when
     `worker.systemPrompt` is set (`scheduler-core.ts:500-501`), and that flag _replaces_ Claude Code's
     default prompt. Adding the paragraph that way changes every run's behaviour, which contradicts
     NG-6. An automation that has its own `systemPrompt` also needs a stated merge rule.
     `headlessFlag.appendSystemPrompt` exists (`claude-headless.ts:52,81`).
   - Cleanup's advisor reuses `tickArgv` (`gc/opinion-core.ts:767`, `opinionArgv`). If nothing stops
     it, the GC opinion runs get the `result:` instruction as well, and their output contract changes.
   - `capResult` keeps the _head_ of the result (`scheduler-core.ts:216-218`, 4000 chars). The last
     line is cut from any long result, so by D-3 the run counts as "useful". The line has to be parsed
     from the raw `doc.result` in `runFromResult` (`scheduler-shell.ts:134-180`) before the cap.
   - `runNotificationText` and `carryLastResult` (`Last run: …`) will now include `result: …`.
   - S-2's files miss `tests/scheduler-argv.test.ts` (it pins the argv), `src/main/gc/opinion-core.ts`
     or its test, and `src/main/claude-headless.ts` if a flag is needed.
     Fix: specify `--append-system-prompt` on automation runs only (not `opinionArgv`), the order with a
     custom `systemPrompt`, parse before `capResult`, strip the line from the stored/notified result (or
     say it stays), and list those files. Also, there is no `scheduler-run-outcome` module. The parser is
     `runFromResult` in `scheduler-shell.ts`. Name it correctly.

3. **Major · §Mockup and measurements, AC-2, AC-17, G-4.** AC-17 cannot pass as written. The operator
   decisions change drawn values that the phase-tagging rule does not skip, because generic selectors
   measure them:
   - M-108 `.first .card` count 3 (D-2 draws one).
   - M-114..M-120 `new-menu` (D-1 has no menu). M-117 is the New button's position in that state.
   - M-171 trigger-picker button count 16 and M-170 width, plus M-173 `edit-more` dialog height 722
     (NG-2 hides three of the four groups).
   - M-090 `.sh .def` count 4 at 880 (only two sections exist).
   - M-016/M-017/M-021: their first matches change once the Bots and Workers sections are gone.

   The spec also puts the `after-update` and `after-update-review` states in phases 6 to 8, but the old
   watchdogs row and its dialog are phase 4's (R-3, §Needs you). M-142/M-143 belong to this phase.
   `mockup.json` already declares an `overview:by-project` state, and M-098..M-100 measure it. The spec
   creates `overview:by-subject` and redraws `default`, but says nothing about the existing
   `by-project` state or its rows, which leaves two By project drawings. G-4 ("matches the drawn one to
   the pixel") contradicts D-1/D-2/NG-2 while the mockup still draws the menu, three cards and four
   groups. Fix: in S-0, redraw the phase 4 states as D-1/D-2/NG-2 decided (or add phase-4 variants:
   `overview:default` without menu, `empty` with one card, `edit-trigger` with Time only). Re-baseline
   the affected rows with the phase that owns each value. Retire or merge `overview:by-project`. Mark
   `after-update*` as phase 4. S-0's files also need `screens/automation.html` (edit-trigger,
   edit-more) and `index.html`, if the state list there changes.

4. **Major · Slices S-1 to S-7 vs the CI gates.** Every slice is one PR (`substrate: worktree`), yet
   only S-8 lists `CHANGELOG.md` and `docs/user/`.
   - `scripts/ci/changelog-gate-core.mjs` fails any PR that touches `src/` without `CHANGELOG.md`.
     That covers S-1 (i18n, `Button.vue`), S-2, S-3, S-4, S-5, S-6 and S-7.
   - `user-docs-gate-core.mjs` fails any PR that adds a top-level `components/*.vue`. That covers S-4
     (`AutomationsView.vue`, `AutomationGroup.vue`, `AutomationRow.vue`), S-5, S-6 and S-7.
   - S-2 changes run behaviour (the `result:` line), and S-3 files new Your move cards. Both are
     user-visible and need an entry.

   Fix: add `CHANGELOG.md` to every slice that touches `src/`, and `docs/user/automations.md` (or
   `scheduler.md` until S-8) to S-4 to S-7. Alternatively, state which slices merge into a phase branch
   with labels, and why.

5. **Major · §Needs you (main), §Your move, S-3, AC-7.** The Your move integration is under-specified,
   and S-3 misses the files it must change.
   - `CardSource` has no `'automations'` (`your-move/core.ts:16-24`). `core.ts` is not in S-3.
   - Hygiene closes cards that have no session or whose folder is missing. It exempts only `watchdogs`
     (`your-move/hygiene.ts:85`). An `automations` card has `sessionId: ''`, so it closes as
     transcript-missing. A `folder-gone` card carries the missing folder, so it closes as
     `folder-removed` on the next sweep. `hygiene.ts` is not in S-3.
   - Live cards expire after 7 days (`core.ts:356-361`), and `stillExpired` (`core.ts:453-463`) stops
     them being filed again. A folder gone for 8 days keeps its row but loses its card. The operator
     can also close a card as `already-handled` or `not-for-me` while the cause stands. "Dealing with
     one clears the other" breaks in both directions.
   - Phase 2 files the watchdogs card once (`source-watchdogs.ts:176-178`, `offer.filedAt`). "One card
     per row" through `reconcileSource` would file it again, which is a silent change of that rule.
   - AC-7 says "acting on the card clears the row and the row's cause". That cannot hold for sign-in:
     copying `gh auth login` fixes nothing until the free check passes.
   - Which `folder` a sign-in or watchdogs card carries is unstated (`YourMoveCard.folder` is required).
     Observe mode (not off, not live) is unstated.

   Fix: add `core.ts` and `hygiene.ts` to S-3. Exempt `automations` from sweep and expiry, the way
   `mission` is exempt. State what a card closed by the operator means: the row stays, and the card is
   filed again or not. Write AC-7 per action: Try again, Choose folder and Remove clear the cause;
   sign-in clears on the free check.

6. **Major · §Needs you table, R-3, R-7, AC-3, AC-13.** Several copy-deck strings are false for the
   phase 4 screen, and the spec invents keys the deck does not have.
   - `automations.detail.quiet` reads "Checked GitHub {n} times, found nothing new. No Claude used." In
     phase 4 every run is a `claude -p` run on a clock, so both halves are false.
   - `automations.caption` reads "Listening to GitHub, sessions, missions and the clock". Only the
     clock exists until phase 5.
   - `automations.detail.offSince` reads "It is not watching GitHub."
   - `automations.needs.signIn` hard-codes "GitHub" but also has to serve the Claude sign-in row, and
     "{name}" cannot name 5 automations.
   - `automations.needs.failures`, `.folderGone` and `.watchdogs` are not in PRD §7.15. The watchdogs
     row already uses `automations.update.row`, which is stored as `askKey` on existing cards
     (`source-watchdogs.ts:188`, `en.json` `automations.update.row`). A new key orphans those cards.
   - Keys with no deck entry: the button labels (Open, Try again, Choose folder, Remove it here,
     Review, Stop), the summary parts with a zero left out, the bars' label, _In {n} projects_, _What
     happened here_, and the delete confirmation.

   Fix: add a phase 4 copy table to the spec, with the phase 4 wording of those strings ("Ran {n}
   times, found nothing new."), and update PRD §7.15 in S-1. Keep `automations.update.row`, or alias it.

7. **Major · R-6, R-9, AC-15 (Tells you).** The dialog offers "When it finds something"
   (`automations.form.tellFound`, `notifyOn: 'found'`). `resolveNotifyOn` maps every value outside
   `silent|failure|every` to `silent` (`scheduler-core.ts:173-181`), and nothing in `src/main` handles
   `'found'`. The MCP verbs already accept it (`tool-catalog.ts:2510`). Phase 4 introduces `useful`, but
   the spec never connects `found` to it, so the option silently means "never". Fix: in S-2, make
   `shouldNotifyRun` notify on `found` when the run is useful, and add an AC. Otherwise, hide the
   option and record the deferral.

8. **Major · S-4, S-5, S-8 files-may-touch, and AC-19.** Files the slices must change are missing, so
   the build or tests go red.
   - The takeover is mounted in `TakeoverHost.vue:32,43` (`scheduler: SchedulerView`). Neither S-4
     nor S-8 lists it. S-4 lists `App.vue` and `TakeoverShell.vue` instead.
   - The `scheduler:*` handlers and the `scheduler:changed` push live in `scheduler-shell.ts:476,
1954-2023`, not in `scheduler-ipc.ts`. S-8 omits `scheduler-shell.ts`.
   - Visible strings built in main: the notice titles `Scheduler: ${worker.name}` and "Scheduler:
     network access is now opt-in" (`scheduler-shell.ts:505,997`), the steward notice (`:1897`) and the
     operator confirm texts "Create an ACT Scheduler worker…" (`mcp/server.ts:782-812,900`). AC-19 greps
     only `en.json`, so these survive the rename (R-1, G-5).
   - `stores/ui.ts:512` takes the view tab's title from `scheduler.title`.
   - The tests outside `tests/scheduler/**` that break when the old screen goes: about 20
     `tests/scheduler-*.test.ts` at the top level (`scheduler-list`, `-format`, `-pin*`,
     `-renderer-store`, `-takeover-shell`, `-worker-detail-*`, `-paused-view`, `-run-detail`,
     `-folder-list`, …), `tests/e2e/ci/scheduler-result-css.spec.ts` and
     `scheduler-row-hover.spec.ts` (the CI e2e job), `tests/folder-hue.test.ts` (it imports
     `scheduler-list`) and `tests/mission-old-surfaces-removed.test.ts`. The five tests that pin the
     doc marker (`gc-shelve-docs`, `harnu-features-prefs`, `containers-autopilot-actor`,
     `capacity-watcher-docs`, `park-docs`) break on the bump. The footer api stubs (`tests/helpers/*`,
     `status-footer-*`, `footer-*`) must answer `automations:needs` once S-5 calls it, which is the
     same trap commit 2a0c89a6 fixed for `automations:list`.
   - `src/main/keybindings*.ts` is listed, but nothing there needs to change (see 15).

   Fix: add these files to the slices, and widen AC-19 to the strings main sends and the confirm texts.

9. **Major · AC-1 and AC-18 proofs.** AC-1's proof is a vitest test that opens the mockup with
   Playwright. The vitest CI job installs no browser: the only Playwright use in CI is `_electron`
   ("No `playwright install` needed", `ci.yml` e2e job). The test fails in CI or silently skips. AC-18's
   proof, `tests/e2e/automations-keyboard.spec.ts`, sits in the `smoke` project, which runs locally
   against a live `npm run dev` (`playwright.config.ts`). It never runs in CI, and no slice lists the
   file. Fix: run the mockup check through Electron's Chromium, or make AC-1 a `script:` proof. Move
   AC-18 to `tests/e2e/ci/automations-keyboard.spec.ts` (a built app with a fixture store) and add it
   to S-8, or a slice of its own.

10. **Major · R-2, R-12 (a dropped behaviour).** Phase 3 shows a read-only strip when
    `automations.json` has an unknown version (PRD §8.2; `design.md` "Read-only and refused saves
    (Automations P3)"; `AutomationList.readOnly`, `automations/ipc.ts:37`). The new screen, the dialog
    and the ACs never mention it, so deleting the old screen drops it. Fix: add the read-only state to
    R-2 and R-9 (a strip, with New, Edit, the switch and Needs-you actions disabled), with an AC.

11. **Minor · Slice order (a hidden decision).** S-4 replaces the takeover, but the dialog (S-7) and the
    details (S-6) come later, and the old screen goes in S-8. The spec never says which screen is
    mounted between S-4 and S-7, or whether the slices merge to `main` one by one. If they do, there
    are PRs where automations cannot be edited. Fix: state that S-4 to S-7 build the new screen behind
    the old one (mounted only in tests or behind a dev flag) and S-8 swaps it, or that they merge into
    the phase branch only.

12. **Minor · §Needs you (main), `automations:needsAct`.** A folder-gone row is "one per missing folder"
    (AC-6), but **Choose folder** and **Remove it here** act "in that automation's `folders`". A missing
    folder shared by 3 automations has no single automation. `{ rowId, action }` cannot carry the
    picked folder. Choosing a folder the automation already has would create a duplicate project and
    clash in `perFolder`. Fix: define the action across every automation the row names, add `folder?`
    to the payload, and refuse or merge duplicates.

13. **Minor · §Window to main.** `automations:changed` carries `{ items, removed }` of automations
    (`automations/ipc.ts:41-44,180-195`) and fires only when an automation changes. Answering the
    watchdogs offer changes no automation, so its row never leaves the screen. Midnight shifts the bars
    without any change. Fix: add a `needs` field, or a separate push, and a day-rollover push.

14. **Minor · §Window to main.** "`automations:runs` gains `{ folder?, sinceDays }` … (`automations:projectRuns`,
    one call per open)" names two designs. `automations:runs(id)` is per automation
    (`automations/ipc.ts:219`) and cannot return 7 days _across_ automations. Fix: pick
    `automations:projectRuns(folder, sinceDays)` and leave `:runs` alone, or say otherwise.

15. **Minor · Factual errors.**
    - The keybinding id is `view.scheduler` (`keybindings-core.ts:104,420`, `App.vue:1005`).
      `view_scheduler` is only its i18n label key.
    - `WatchdogReviewDialog.vue` is already on `ui/Dialog` (`:13,93`), so "restyled on `ui/Dialog`" is
      not a change.
    - Renaming `scheduler:watchdogs:*` to `automations:watchdogs:*` renames an internal id that PRD
      §5.8 keeps and that NG-5's spirit protects. It buys nothing.

    Fix those lines.

16. **Minor · Scope (silent drops).** PRD rows that this phase does not build, with no non-goal saying
    so:
    - The `unmigrated` entries "shown in Needs you" (§8.2; phase 3 fills `unmigrated` with broken
      entries and retired stewards).
    - The row for a transient failure past 24 hours (§5.1), the usage-limit row (§10) and "Skill not found: /name"
      on the row (§10).
    - The dialog footer's "About {n} runs a week" (§7.14, `automations.form.estimate`).
    - Ellipsis with a tooltip on long names (§10).
    - `SchedulerUpNext.vue` content.

    Fix: list each as built here or deferred, with its card.

17. **Minor · AC-10.** "Takes under 50 ms with 50 automations" is proven in a jsdom vitest store test.
    Timing there is noise, and flaky in sharded CI. Fix: move the timing to `vitest.perf.config.mts`
    (`npm run test:perf`, its own CI job), and keep "reads no run file" in the unit test.

18. **Minor · §Rename, S-8.** "User docs" covers more pages than S-8 lists. "Scheduler" also appears in
    `agent-control.md` (23 times), `sessions.md` (4), `bundled-skills.md` (3), `cleanup.md`,
    `missions.md` and `system-monitor.md`. Several of these link into `scheduler.md` anchors, which a
    one-line redirect drops. Fix: add `docs/user/*.md` to S-8, and keep the anchors or update the links.

**Verdict.** The spec gets the shape of phase 4 right and respects the operator's decisions, but it is
not ready to approve. The two blockers sit under the bars, which are the core of R-6 and G-2. Day counts
cannot be rebuilt from 200-record run files (finding 1). The `result:` line, as described, would replace
Claude Code's system prompt on every run, reach the Cleanup advisor, and be cut off by `capResult`
(finding 2). Beyond those, AC-17 cannot pass against a mockup that still draws what D-1, D-2 and NG-2
removed (finding 3). The slices would fail the CHANGELOG and user-docs gates one PR at a time (4). The
Your move cards would be swept, expired or orphaned by hygiene rules the spec does not touch (5).
Several copy-deck strings describe the phase 5 world (6), `found` notices silently mean "never" (7),
and S-8 misses the files where the old channels, the main-built "Scheduler" strings and about 30
dependent tests live (8). Fix 1 to 10 and revise before approval. 11 to 18 are wording and scope
records.

## Report, round 2

Reviewed the revised `spec.md` (draft), the round 1 dispositions above, `docs/prds/automations.md`,
`docs/design/automations/`, and the code on `feat/automations-phase-4-spec`, read-only.
`spec-check.mjs` and `spec-check.mjs --cards` report the spec clean.

**Round 1 check.** These fixes are in the spec and hold against the code: F-1 (persisted counts), F-2
(`headlessFlag.appendSystemPrompt` exists, `claude-headless.ts:52,81`. `tickArgv`'s only other caller is
`opinionArgv`, `gc/opinion-core.ts:767`. An opt-in `TickContext` field leaves
`tests/headless-argv-characterization.test.ts` green, because it calls `tickArgv(worker, {})`). The other fixes
that hold: F-4 (CI runs on every `pull_request`, with no branch filter, `ci.yml:14`, so the gates run on PRs
into the integration branch), F-9, F-10 to F-18. These are only partly fixed: F-3 (see F-23), F-5 (see F-26,
F-29), F-6 (see F-28), F-7 (see F-24) and F-8 (see F-19, F-20, F-25).

19. **Major · §Screen ("S-8 then deletes … and their tests"), S-8 files-may-touch.** `tests/scheduler*.test.ts`
    and `tests/scheduler/**` are listed as files to delete with the old screen. They also hold tests of code
    that stays:
    - `scheduler-argv`, `scheduler-core` and `scheduler-run-outcome`. The last is AC-5's proof, and it calls
      `scheduler:save` and `scheduler:list` (`:175,187`).
    - `scheduler-store-load-guard` (it pins the store's write guard through `scheduler:delete` and
      `scheduler:save`, `:319-341`) and `scheduler-network-migration` (`scheduler:list`, `:78`).
    - `scheduler-prompt-field` and `scheduler-mentions`, for the kept `SchedulerPromptField.vue` and
      `scheduler-mentions.ts`.
    - `tests/scheduler/watchdog-review.test.ts` and `watchdog-review-dialog.test.ts`, for the kept
      `scheduler:watchdogs:*` channels and the dialog.

    Tests outside the globs call the removed channels and are not listed:
    - `tests/automations/engine-core.test.ts:943-996` (`scheduler:save`).
    - `tests/automations/migrate.test.ts:166,241-242,297-299` (`:list`, `:runs`, `:save`, `:setPinned`,
      `:delete`).
    - `tests/automations/store.test.ts:126`.

    `tests/markdown-prose-css.test.ts:40` reads `SchedulerWorkerDetail.vue` (ENOENT once deleted). Deleting
    `tests/e2e/ci/scheduler-result-css.spec.ts` (48 KB) drops the coverage of how run results render in
    Markdown, which the new run-open row still needs.

    Fix: split the S-8 test list into "delete" (old UI only) and "port to `automations:*`" (main, the kept
    components and the watchdog review). Add the three `tests/automations/*.test.ts` files and
    `markdown-prose-css.test.ts`, and name the e2e or unit test that replaces the result-CSS coverage for
    `AutomationDetail`. Port the AC-5 proof to the new channels in S-2, or state that it is ported in S-8.

20. **Major · S-7 files-may-touch.** `tests/dialog-surfaces.characterization.test.ts:197-202` reads every
    `components/*Dialog.vue` and requires the list to equal its `TABLE` (`toHaveLength(30)`). S-7 adds
    `AutomationDialog.vue`, so the S-7 PR fails the `test` job. Fix: add
    `tests/dialog-surfaces.characterization.test.ts` and `tests/dialog-surfaces/*.ts` to S-7, with the new
    dialog's row (its expected deviations, or none).

21. **Major · §Useful runs, "Day counts", AC-6, G-2.** On update day `automation-days.json` is missing, so the
    counts are rebuilt from run files that were written before the instruction existed. No old run carries
    `useful` (`types.ts:135`, set nowhere in `src/main`). By D-3, every old `ok` run with a non-empty result
    then counts as useful. PRD §2 measured 96% of runs as finding nothing, but the first 14 days of bars,
    right slots and "{n} useful runs this week" will show nearly every run as useful. D-3 is about a prompt
    that ignores the line, not runs that were never asked for it. `partial: true` marks only the missing
    days, and the spec never says what the screen does with it. Fix: in the rebuild, count a run without a
    `useful` field as unknown (drawn as the grey mark or left out), apply D-3 only to runs that got the
    instruction, say how `partial` shows (or that it does not), and add that case to AC-6.

22. **Major · S-2 vs the self-awareness contract (CLAUDE.md).** S-2 changes what an agent's verbs mean:
    - `create_automation` and `update_automation` accept `notifyOn: 'found'` (`tool-catalog.ts:2510,2564`),
      which goes from "silent" to "notify useful runs".
    - Every automation run a session creates gets an appended instruction. A prompt that wants its runs to
      count as useful should end with the `result:` line.
    - The stored result loses that line. That is the last run `list_automations` returns.

    S-2 lists neither `docs/harnu-features.md` nor `docs/user/agent-control.md`. S-8's update is limited to
    "where they name the screen". The awareness CI gate will not catch it (`tool-catalog.ts` and
    `harnu-features.ts` are untouched). Fix: add the doc, the marker bump and the five marker-pin tests
    (`gc-shelve-docs`, `park-docs`, `capacity-watcher-docs`, `containers-autopilot-actor`,
    `harnu-features-prefs`) to S-2, or move the bump to S-8 and say explicitly that it covers these semantics.

23. **Major · §Mockup and measurements (S-0), AC-1, AC-2, AC-19.** The phase rule classifies rows by part,
    but a row is addressed by its `at` (`screen:state@width`). It says to re-baseline M-016, M-017, M-021,
    M-090, M-108, M-117 and M-170 to M-173 "against the `p4` drawing", without saying whether their `at`
    moves to an `overview:p4*` or `automation:p4-*` state:
    - If `at` stays, AC-1 ("every Appendix A row passes" against the mockup) fails for those rows, because
      `overview:default`, `empty`, `new-menu` and `edit-trigger` still draw three cards, the menu and four
      groups.
    - If `at` moves, the 97 `overview:default` rows, the 15 `overview:new-automation` rows and the
      `empty`/`quiet`/`search` rows that the rule calls phase 4 still name states the phase 4 app cannot
      reach (default draws Bots, Workers and Ideas, and new-automation is reached through the New menu).
      AC-19 then depends on an `app-map.json` mapping the spec does not define.

    Fix: state that every phase 4 row's `at` is rewritten to a `p4` state (and the full drawings keep only
    phase 6-8 rows), or that `app-map.json` maps each full state to its `p4` fixture. Make AC-2 assert the
    rule: no phase 4 row names a non-`p4` overview state, or every one maps.

24. **Minor · §Useful runs, AC-5 ("`found` notifies a useful run and only a useful one").** PRD §5.1 lists
    _Tells you_ as a ladder: Never · Only when it cannot work (default) · When it finds something · Every
    run. `shouldNotifyRun` documents that `every` is a superset of `failure` "for the same reason"
    (`scheduler-core.ts:191-194`). As written, choosing "When it finds something" silences the first and
    second failures that the default announces. That is a hidden decision. Fix: make `found` notify useful
    runs and failures (as `every` does), or record the choice as a decision and say it in the dialog's hint.

25. **Minor · S-3, S-4, S-5 files-may-touch.**
    - The watchdog offer's state (`watchdog-review.json`) and the Keep and Remove handlers live in
      `src/main/scheduler-ipc.ts` (`:30,103,120-123`), and only it knows when the offer is answered.
      `needs-core` reads that offer, and `automations:needsChanged` must fire when it is answered, but S-3
      does not list `scheduler-ipc.ts`.
    - `WatchdogReviewDialog.vue` is mounted only inside `SchedulerView.vue` (`:67,100-103`).
      `YourMoveCard.vue:135-138` sets `watchdogReviewRequested` and opens the view, so after S-8 the Review
      button opens nothing unless `AutomationsView.vue` mounts the dialog. No slice says it does.

    Fix: add `scheduler-ipc.ts` to S-3, and the dialog mount to S-5 (with AC-13 covering Review).

26. **Minor · §Needs you, "Your move".** For a folder-gone row, the card's label folder ("the first affected
    project") is the missing folder itself. `remove_folder` refuses `OPEN_CARDS` for exactly that folder
    (`mcp/tool-handlers.ts:1791`). The `automations` source is exempt from hygiene, so the ghost cannot be
    removed while the row stands. Removing it is the very cleanup the operator or an agent reaches for. A
    sign-in or failures card blocks its label project the same way. Your move also has a per-folder Off
    (`isFolderDisabled`, `your-move/prefs.ts:42`), and the spec says nothing about which folder governs a
    card that spans projects. Fix: exempt `automations` cards from the `OPEN_CARDS` check, or have
    `remove_folder` resolve the row (as **Remove it here** does), and state the per-folder rule.

27. **Minor · R-7, §Window to main.** PRD §7.11 gives the paused strip "one button", and _In {n} projects_
    shows Paused per project. S-8 removes `scheduler:tryAgain`, `automations:*` has no try-again
    (`automations/ipc.ts:206-219`), and `automations:needsAct` takes a row id. The spec never says what the
    strip's button calls (Try again, Copy command, Choose folder, or Turn on for Off). Fix: say the strip
    calls `needsAct` with its row id (and `setEnabled` for Off), or add `automations:tryAgain(id, folder?)` to
    S-6.

28. **Minor · §Phase 4 copy.**
    - `automations.needs.signIn` "{service} sign-in expired, so {what} is paused", with `{what}` = "{n}
      automations", reads "so 5 automations is paused". §Needs you itself says "{n} automations are paused".
    - `{where}` in `failures` is undefined for one automation in 3 projects.
    - The row "says to delete it" when **Remove it here** cannot remove the last folder, but no key holds that
      text.
    - The delete text says nothing is kept, while PRD §7.14 and AC-18 require "what stops and what is kept".
    - "{n} working" (summary and footer pill) has no phase 4 meaning. There are no workers, PRD §7.3 uses
      "Running" for automations, and today's pill counts running ticks (`footer.schedulerRunning`).

    Fix: split singular and plural (or use a whole-sentence key for each), define `{where}` and "working"
    for phase 4, and add the missing keys.

29. **Minor · AC-8, S-3 vs S-5.** AC-8 ("Try again and Choose folder on the card clear the cause, Copy command
    leaves the card…") is proven by S-3's main-side test. The card's buttons are built in the renderer
    (`your-move-view.ts:164-168` maps a source to its exits, `YourMoveCard.vue:128-138` runs them), and those
    files are in S-5. From S-3 to S-5 the integration branch files `automations` cards that render with the
    generic session exits, on `sessionId: ''`. Fix: keep AC-8 to what main does (filing, closing, not
    refiling), move the card-button clause to an S-5 test (`tests/your-move/card.test.ts` or
    `needs-you.test.ts`), or move the two renderer files into S-3.

30. **Minor · §Useful runs, "Day counts".** Several things about the counts are unstated:
    - Delete says "Its history is deleted too", but the spec does not say whether that removes the
      automation's entry in `automation-days.json`.
    - **Choose folder** and **Remove it here** change a project key without saying what happens to its
      counts.
    - A corrupt (present but unreadable) file is not covered, only a missing one.
    - PRD §8.2 (files on disk) and §8.7 ("a small daily count kept in memory") are not updated, and S-2 does
      not list the PRD.
    - PRD §5.1 step 4 counts a failed condition toward the day's "found nothing" counter. The spec keeps
      `skipped` apart and never says which the bars and the "Ran {n} times" line use. That is an unrecorded
      deviation.

    Fix: state each, add the PRD to S-2, and record the deviation.

**Verdict.** The revision fixes both round 1 blockers properly. The `--append-system-prompt` design,
the parse before `capResult`, the persisted counts and the integration-branch delivery all hold against
the code. It is still not ready to approve. Three findings would turn a slice's CI red or break its own
proofs:

- S-8's test globs delete live tests, including AC-5's proof, and miss six files that call the removed
  channels (F-19).
- S-7's new dialog fails the dialog-surfaces characterization test (F-20).
- The S-0 phase rule leaves AC-1 and AC-19 contradictory for the re-baselined rows (F-23).

F-21 would make the bars show the opposite of the truth for the first 14 days after the update, which
undercuts G-2, the reason the bars exist. F-22 skips the self-awareness contract for a change agents can
see. Fix F-19 to F-23 before approval. F-24 to F-30 are hidden decisions, missed files and copy, and each
fits in a sentence of the spec.
