---
status: approved
tier: complex
mockup: docs/design/your-move-by-session/
---

# Return here: start from activation, one row per session

## Problem

Return here (Your move in mode Live) lists one box per card, oldest first. Measured on the
operator's own queue, 2026-12-02:

- 64 open live cards over 22 sessions. Six sessions hold 46 of them (15, 9, 6, 6, 5, 5).
- 57 are judge cards and 7 are mission cards. 18 are older than 1 day, 10 older than 7 days.
- In a 280px sidebar with a mockup of that queue, today's layout shows 4 cards of 2 sessions at a time.

There is no record of when Your move was switched on. A session first seen at its Stop has its
newest 256 KiB judged whatever its date, and an operator message of any age makes a session
eligible, so asks from before the operator turned the feature on reach the queue.

The request, 2026-12-02:

- R-1 The queue shows only sessions from the moment the operator activated Your move.
- R-2 The panel shows one row per session with a count, and a click opens it.
- R-3 Standing concern, same queue: nothing that is still owed may be lost.

A cutoff alone does not fix the panel: 46 of the 64 cards are less than a day old. Grouping alone
keeps old asks. The two slices are independent and both are needed.

## Goals

- G-1 Asks older than the moment the operator chose never enter the queue.
- G-2 The operator sees every waiting session in a few screens, with what it asks, before any click.
- G-3 Answering costs what it costs today: one click to open, one to answer.

**Non-goals:**

- NG-1 No cap on cards per session, no configurable expiry; the 7-day rules of BUG-308 stay (R-1).
- NG-2 No button that closes every card of a session at once (R-3). It would close cards nobody read. Reconsider if sessions with more than 5 cards are still common a week after release.
- NG-3 No Undo on Not for me and Already handled (R-3). Closed cards stay readable in Settings for 7 days, as today. The mockup does not draw an Undo.
- NG-4 No change to what the judge asks or how it decides, to card kinds, or to answer delivery (R-1, R-2).
- NG-5 No paging of the sidebar list over IPC; BUG-301 owns it (R-2).
- NG-6 No change to Return here in modes Off and Observe (R-2).
- NG-7 No new agent verb and no change to `your_move`'s arguments or ACK (R-1).

**Anti-goals:** a session that owes something and has no row; a row that moves under the pointer; a
new timer, watcher, process or whole-transcript read per Stop.

## Slices

### S-1 · Start the queue from activation

- depends-on: —
- substrate: worktree
- files-may-touch: `src/main/your-move/**`, `src/preload/index.ts`, `src/renderer/src/components/YourMovePane.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `docs/user/settings.md`, `CHANGELOG.md`, `tests/your-move/**`
- produces: your-move-cutoff
- consumes: existing:your-move-store
- gated-by: D-1, D-2
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9

Base: `main`. Card: T848.

The cutoff is one epoch-ms field, `activeSince`, in the Your move preferences. Absent means no
cutoff. Readings the request leaves out:

| Case                                                      | Reading                                                          |
| --------------------------------------------------------- | ---------------------------------------------------------------- |
| An install already on when this ships                     | No `activeSince`, nothing closes. The operator uses Start fresh. |
| Observe to Live, Live to Observe                          | `activeSince` does not move.                                     |
| An old session the operator types in again                | Eligible from that message on.                                   |
| A transcript entry with no readable timestamp             | Kept: a false alarm beats a miss.                                |
| An agent-spawned session's launch prompt                  | Still not an operator message (BUG-308).                         |
| A judge run that started before the cutoff moved          | Files nothing; its cursor still advances.                        |
| `activeSince` saved, then a crash before the cards closed | The next start closes them.                                      |

Cards that state something owed right now are never cut: sources `mission` and `human-gate`.

### S-2 · One row per session in Return here

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/components/SidebarReturnZone.vue`, `src/renderer/src/components/SidebarDockSection.vue`, `src/renderer/src/components/YourMoveCard.vue`, `src/renderer/src/components/YourMoveSession.vue`, `src/renderer/src/lib/your-move-view.ts`, `src/renderer/src/stores/your-move.ts`, `src/renderer/src/styles/main.css`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CLAUDE.md`, `docs/user/sessions.md`, `docs/user/settings.md`, `CHANGELOG.md`, `tests/your-move/**`, `tests/e2e/ci/**`
- produces: queue-by-session
- consumes: existing:sidebar-dock
- gated-by: D-3, D-4
- acs: AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17, AC-18, AC-19

Base: `main`, which carries the sidebar redesign since PR #403 merged on 2026-12-03 (see
Amendments). The visual contract is variation A of the mockup. New sizes
go into `design.md` first, in the same PR: session row 46px, ask row 28px, right lane 28px, fixed
open height `min(380px, 45vh)`. No new colour, radius or motion token.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                        | proof                                                       | refines/inherits | covers   |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------- | -------- |
| AC-1  | Going from Off to Observe or Live stores `activeSince` as that moment; Observe to Live and back leaves it unchanged; an install already on with no value gets none and closes nothing at start.                                                                                  | test:tests/your-move/active-since.test.ts::activation       | —                | R-1      |
| AC-2  | With `activeSince` set, no judge input contains a transcript entry timestamped before it, including a session's first-sight tail; an entry with no readable timestamp is kept.                                                                                                   | test:tests/your-move/active-since.test.ts::judge input      | —                | R-1, R-3 |
| AC-3  | With `activeSince` set, a session whose operator last typed before it spawns no judge; after the operator types in it again, its next Stop is judged.                                                                                                                            | test:tests/your-move/active-since.test.ts::eligibility      | —                | R-1, R-3 |
| AC-4  | The eligibility check reads only the bytes appended since its last check of that transcript.                                                                                                                                                                                     | test:tests/your-move/active-since.test.ts::incremental read | —                | R-1      |
| AC-5  | When `activeSince` is set, open cards of source `judge`, `verb`, `death` and `judge-failure` opened before it close in every lane with the reason `fresh-start`; `mission` and `human-gate` cards stay open.                                                                     | test:tests/your-move/active-since.test.ts::closing          | —                | R-1, R-3 |
| AC-6  | A judge run in flight when `activeSince` moves files no card, and a cutoff saved before a crash closes its cards at the next start.                                                                                                                                              | test:tests/your-move/active-since.test.ts::races            | —                | R-1      |
| AC-7  | Settings, Your move has Start fresh from now. It states how many queue cards it will close before the click and again on the confirm button; Cancel sits where the first button was, so a double click closes nothing; Esc cancels only the confirm. It is disabled in mode Off. | test:tests/your-move/pane.test.ts::start fresh              | —                | R-1, R-3 |
| AC-8  | Cards closed by the cutoff show in the Settings list with a readable reason for 7 days, in English and pt-BR.                                                                                                                                                                    | test:tests/your-move/pane.test.ts::fresh-start reason       | —                | R-3      |
| AC-9  | Start fresh run on a copy of a real store leaves only `mission` and `human-gate` cards open; the report gives the counts before and after by source.                                                                                                                             | record:report                                               | AC-5             | R-1      |
| AC-10 | In mode Live the panel renders one row per session that has an open live card, oldest waiting first, and every open live card is reachable from exactly one row.                                                                                                                 | test:tests/your-move/queue-by-session.test.ts::grouping     | —                | R-2, R-3 |
| AC-11 | A closed row shows the session name, the folder, the ask that has waited longest, its age, and the number of cards when it is more than 1.                                                                                                                                       | capture:/return-here@many-sessions                          | —                | R-2      |
| AC-12 | One click on a row opens its oldest card with its buttons; the session's other cards are rows below it, and a click opens one in place without closing any other.                                                                                                                | test:tests/your-move/queue-by-session.test.ts::opening      | —                | R-2      |
| AC-13 | The number in the dock head is the number of sessions; its tooltip and accessible name also say how many cards.                                                                                                                                                                  | test:tests/your-move/queue-by-session.test.ts::dock count   | —                | R-2      |
| AC-14 | Hover, focus, opening a card and answering one move no other row while the pointer or the focus is in the panel; an answered card keeps its height until both leave.                                                                                                             | test:tests/e2e/ci/return-here-by-session.spec.ts::no shift  | —                | R-2      |
| AC-15 | A card that arrives while the panel is open joins at the end; rows re-sort only when the panel is opened again.                                                                                                                                                                  | test:tests/your-move/queue-by-session.test.ts::stable order | —                | R-2      |
| AC-16 | The panel is one tab stop: Up, Down, Home and End move, Enter or Right opens, Left or Esc goes back, and after an answer the focus goes to the session's next card, then the next session, then the dock head.                                                                   | test:tests/e2e/ci/return-here-by-session.spec.ts::keyboard  | —                | R-2      |
| AC-17 | A closed row renders no hidden card; with 1,500 open cards over 300 sessions the panel renders at most 50 rows until more are asked for, and an open session at most 25 cards.                                                                                                   | test:tests/your-move/queue-by-session.test.ts::bounded      | —                | R-2      |
| AC-18 | The built panel matches variation A at 260px and 280px in the default dark theme and in Light, with name, age and count on shared lanes (0px off, measured).                                                                                                                     | capture:/return-here@mockup-parity                          | AC-11            | R-2      |
| AC-19 | Modes Off and Observe render Return here as before this change.                                                                                                                                                                                                                  | test:tests/your-move/queue-render.test.ts::legacy rows      | —                | R-2      |

## Open decisions

| id  | question                                                                                    | options                                                      | default                       | status                       |
| --- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ----------------------------- | ---------------------------- |
| D-1 | Does switching Your move on set the cutoff by itself, or only the Start fresh button (R-1)? | on activation and by button; button only                     | on activation and by button   | resolved 2026-12-02: default |
| D-2 | Do old cards about a dead session or a failed check close too (R-1, R-3)?                   | close; keep                                                  | close                         | resolved 2026-12-02: default |
| D-3 | Which layout (R-2)?                                                                         | A next ask on the row; B names only; C one session at a time | A next ask on the row         | resolved 2026-12-02: default |
| D-4 | Where is the new panel built (R-2)?                                                         | on the sidebar redesign stack; on main                       | on the sidebar redesign stack | resolved 2026-12-02: default |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                                 | by           |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------ |
| 2026-12-02 | amendment | The operator approved this spec and the default of D-1 to D-4 in chat.                                                                                                                                                                                                                                                                                       | orchestrator |
| 2026-12-02 | amendment | S-1 and S-2 run in parallel although both edit `en.json`, `pt-BR.json`, `design.md`, `docs/user/settings.md` and `CHANGELOG.md`: neither uses code of the other, each edits only its own keys and sections, and any textual conflict is resolved when the sidebar redesign stack merges `main`. `src/renderer/src/stores/your-move.ts` belongs to S-2 alone. | orchestrator |
| 2026-12-08 | amendment | The sidebar redesign merged into `main` on 2026-12-03 (PR #403), so S-2 bases on `main` and D-4 no longer decides anything. The note above about S-1 and S-2 editing the same files is moot: both land on `main`.                                                                                                                                            | orchestrator |
