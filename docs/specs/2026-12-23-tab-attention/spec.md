---
status: approved
date: 2026-12-23
tier: large
---

# Tab attention: a tab an agent opens can be noticed

Settled with the operator on 2026-12-23 against an animated HTML mockup that is not in this repository; everything it
showed is described here. Extends "Agent tabs (S-7)" in `design.md` §6.

## Problem

An agent opens tabs behind the one a group shows: a file, a browser page, a canvas, a terminal, a session. The only sign
in the strip is a 6px accent dot at the right of the tab's name. In a strip full of 96px tabs it is easy to miss, and a
tab that lands outside the visible part of the list shows nothing at all. Nothing even says that the list goes on past
its end. On a session tab the dot is never drawn: `pane-tab-sync.ts` marks the tab, but `TabStrip.vue` builds session
tabs with `unseen: false`.

- R-1 A new tab must catch the eye when it opens, with a light like the boot light's (the light that turns around a
  starting session's tab and terminal, with a chevron a highlight crosses).
- R-2 The light is the shine that crosses the tab, not the turning border.
- R-3 When the new tab is hidden to the left or right, that end of the strip shows an accent gradient.
- R-4 The gradient only fades in and stays. It does not pulse.
- R-5 Every colour follows the theme.
- R-6 The strip does not scroll to the new tab. The operator goes there when they want.
- R-7 The dot stays at the left of the tab's name, where a session's status dot is.

## Goals

- G-1 **Shine.** The first time a tab an agent opened behind another is in view, an accent band crosses it twice, left to right, 900ms
  each at a constant speed, then it is removed.
- G-2 **Fill.** While it is unseen, the tab has an `--color-accent-soft` background. It has no top bar: that is the
  active tab's.
- G-3 **Dot on the left.** The 6px accent dot is drawn in the 12px glyph slot, before the name. The dot at the right of the
  name is gone from every tab.
- G-4 **List ends.** An end of the list with more tabs past it has a neutral fade. When an unseen tab is hidden there, an
  accent gradient fades in once and stays still until no unseen tab is hidden on that side.

**Words used here**

- _Unseen_: the mark that exists today (`unseenAgentTabs` in `lib/pane-tab-sync.ts`), unchanged. It starts when an
  agent opens a tab, or later types into its terminal, drives its page or writes to its panel, and the operator is not
  seeing it. It ends when the tab is **seen**: it is the active tab of its group, nothing covers the group, and Harnu's
  window has the focus and is not hidden. Scrolling a tab into view is not seeing it.
- _Covered_: something is drawn over the group (a full-area view, a maximized neighbour, the Folder View). This is the
  strip's `covered` prop.
- _In view_: at least half of the tab's width is inside the visible part of the list. Otherwise the tab is _hidden_, on
  the side its centre is on.
- _On screen_: the strip is mounted, has a width, is not covered (a folder that is not on show has no mounted strip), and the window has the focus and is not hidden.
- The page of a browser tab taking the keyboard counts as the window losing the focus, as it does for the mark today.
  This is accepted: the shine waits until the operator is back in Harnu's own controls, while the fill, the dot and the
  ends show at once.

**When an agent's tab opens behind another.** The tab goes right after the active tab of a group that already shows
something: the group used last that is not the active one, or the only group when half of it would be under 280px. A folder with one wider group, or with one group and not on
screen, opens the tab in a second group, on show there. It is that group's active tab, so it gets no shine, fill or
end: a whole new pane is its signal (D-6). A session an agent starts while no session is selected is placed by the same rule, so it is behind another tab whenever that rule puts it there. Agents open files, browsers, canvases, terminals and sessions; the other kinds of tab are never unseen.

**Rules**

- The active tab of a group never gets the fill or the shine and never lights an end, even while it is unseen because
  the window lost the focus or it was scrolled out by hand. Its dot follows the mark, as today. An opening on a tab that
  is already active never waits for a shine.
- One shine per opening. An agent opening something that already has a tab the operator saw before marks it again and
  counts as an opening. When that tab is still unseen it does not: an agent that draws ten times on the same board
  gets one shine, not ten.
- An opening waits until its tab is in view in a strip that is on screen, then shines. It is dropped, and never shines,
  when the tab becomes active, is seen or is closed first.
- A tab that opens hidden lights its end of the list. In view, the end goes out and the shine plays. Scrolled out again
  while unseen, the end lights again and no second shine plays.
- A shine in progress is removed when its tab becomes active or its strip leaves the screen, and runs to its end when
  the tab is scrolled out. It never restarts.
- Several openings are independent: each tab has its own shine, and both ends can be lit at once.
- In the glyph slot of every tab that is not a session's (a file, browser, canvas or terminal) the dot replaces the icon while the tab is unseen, and the icon comes back when it is seen.
  The name does not move.
- A session tab keeps its status glyph, and so does a terminal running a CLI Harnu does not manage (its dashed ring). Only the plain idle grey dot turns accent; every other glyph (working, needs
  you, failed, done, parked, cloud and any other) keeps its shape and colour, and the fill says the tab is new.
- Nothing scrolls the list to a new tab. When the list already overflows, a tab added out of sight, on either side, leaves the tabs on screen where they are. A tab added inside the visible part takes its place there and moves the ones after it, as today; while there is still room, tabs shrink to fit a new one, as today.
- The shine and the ends are out of the flow and take no pointer events. The right end stops at the list's edge, before
  the `+`.
- Colours: the band, the dot and the accent gradient come from `--color-accent`, the neutral fade from
  `--color-sidebar`.
- Reduced motion: an opening is dropped with no shine, and the ends change with no fade. The fill, the dot and the ends
  still show.

**Non-goals:**

- NG-1 No scrolling to a new tab, and no change to where a new tab lands (R-6).
- NG-2 No tab for the agent sessions that get none today: a session started while another is selected still shows only
  in the sidebar.
- NG-3 No change to the sidebar's agent-panes badge, or to when a mark starts and ends.
- NG-4 No setting to turn this off.

**Anti-goals:** a strip that keeps moving while agents work; a tab that shifts under the pointer.

## Slices

### S-1 · Draw the shine, the fill, the left dot and the list ends

- depends-on: —
- substrate: worktree
- files-may-touch: `docs/specs/2026-12-23-tab-attention/*.md`, `design.md`, `src/renderer/src/components/TabStrip.vue`, `src/renderer/src/lib/tab-attention.ts`, `src/renderer/src/lib/pane-tab-sync.ts`, `src/renderer/src/styles/main.css`, `tests/tab-attention*.test.ts`, `tests/helpers/agent-tab-area.ts`, `tests/agent-*.test.ts`, `tests/tab-strip-*.test.ts`, `CHANGELOG.md`, `docs/user/agent-control.md`
- produces: tab-attention
- consumes: existing:unseen-agent-tabs
- gated-by: D-4, D-5, D-6
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13

The words and rules of Goals are part of this slice.

**Openings.** `pane-tab-sync.ts` keeps, beside the unseen set, the set of tabs whose opening waits for its shine. Its
pane listener adds to it where an agent's opening (`opened`, `openSession`) marks a tab that was not unseen; `markAgentWrite`, the
path of every later write to a terminal or a page, does not. A tab leaves the set when its shine starts, so a shine cut short by an unmount is not
played again.

**The window.** `windowLooks` in `pane-tab-sync.ts` is a plain function over a plain variable, so the strip cannot hear
the window come back. Expose it as a reactive value, updated by the listeners that exist, false on blur and when the document is hidden, and true again only after `windowBack` has marked
the shown tabs as seen: those are dropped, and only the others shine.

**Geometry.** `tab-attention.ts` holds one pure function. From the list's `scrollLeft`, `clientWidth` and `scrollWidth`
and the offset and width of each unseen tab that is not active, it returns which unseen tabs are in view and the state of each end. The states:

| state  | when                                                                | neutral layer | accent layer |
| ------ | ------------------------------------------------------------------- | ------------- | ------------ |
| `none` | the list does not scroll further that way (1px of tolerance)        | hidden        | hidden       |
| `more` | the list scrolls further that way and no unseen tab is hidden there | shown         | hidden       |
| `new`  | an unseen tab is hidden there                                       | hidden        | shown        |

`TabStrip.vue` calls it when the list scrolls or resizes, when its tabs, its active tab, the unseen set or the waiting set change, when any
tab changes width (a late page title, the mission pill, the agent chip: observe the tabs), and when the strip comes on
screen.

**Drawing.** The band sits in its own clipping box, `inset: 0` inside the tab, painted over the glyph, the name and the close
button; the tab itself does not clip. It is a layer three times as wide as the tab, with
`linear-gradient(105deg, transparent 38%, color-mix(in oklab, var(--color-accent) 60%, transparent) 50%, transparent 62%)`. It slides from `translateX(-66.6667%)`
to `0` (the keyframe `tab-shine-sweep` in `main.css`), and
is removed on `animationend`. The neutral layer is 40px wide, `--color-sidebar` to transparent. The accent layer is 56px
wide, from 75% `--color-accent` mixed with `--color-sidebar` to transparent, drawn at `opacity: 0.7`. Both change their
opacity over `--dur-enter` (400ms) with `--ease`, in and out. They belong to a box around the list, so they do not scroll.
A tab that is only half in view shines partly under an end; that is accepted.

**The dot.** `TabStrip.vue` draws one 6px accent dot, centred in the slot, in place of what the slot holds: the icon of
a pane tab, or a session's `SessionStatusDot` when its `RowGlyph` is `idle`. With any other `RowGlyph` the glyph stays.
`SessionStatusDot.vue` does not change.

**Keeping the tabs still.** This is new work: no code does it, and the browser engine does not either
(measured 2026-12-23 in Harnu's own browser pane, Chrome 156: a 96px tab added left of the visible part of a scrolled
list moved the visible tabs 96px and left `scrollLeft` as it was). Before the list draws a new tab, take the first tab _in view_ and its
position; after it is drawn, add the difference to `scrollLeft`. A tab that lands before that one is out of sight, even
when the tab before it still shows a few pixels. It applies to every tab added without becoming active, whoever
opened it. The list's own rule stays: it brings the
active tab into view when another tab becomes active, the list gets narrower or a partly visible active tab grows. An
added tab triggers none of the three.

**Accessible name.** The glyph slot is `aria-hidden` and stays so, the new dot included; the tab's tooltip stays as it is today. While a tab is unseen it also holds visually hidden text, outside the slot, with
`tabs.pane.agentNew`. On a pane tab the slot has the same text as its `title`, as the dot has today.

**Tests.** `tests/tab-attention.test.ts` mounts the strip alone over the real stores, as `tests/tab-strip-reveal.test.ts`
does, stubs its layout values and clears the unseen and waiting sets between tests. It does not use
`tests/helpers/agent-tab-area.ts`, which allows one scenario per file.

**Order.** Land this spec and its review (`critics.md`) in `docs/specs/2026-12-23-tab-attention/` first; the card gives the path
to copy both from; then update `design.md` before the code: §6 "Agent tabs (S-7)", "Strip" and "Too many tabs", and §7 for the two motions.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                                                                                                                                                                               | proof                                                                                   | refines/inherits | covers   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | A file, browser, canvas, terminal or session tab an agent opens in view behind another gets one shine of two passes, which is then removed; opened again while unseen it does not shine, and after being seen it does; two such tabs shine independently; one the operator opens gets none.                                                                                                                                                             | test:tests/tab-attention.test.ts::shines twice on a tab an agent opened                 | —                | R-1, R-2 |
| AC-2  | An unseen tab that is not its group's active tab has the fill until it is seen; the active tab has neither fill nor shine and lights no end when scrolled out, and a shine in progress goes when its tab becomes active.                                                                                                                                                                                                                                | test:tests/tab-attention.test.ts::keeps the fill until the tab is seen                  | —                | R-1      |
| AC-3  | An unseen pane tab draws the dot in the glyph slot instead of its icon, and the icon returns when it is seen; no tab draws a dot after its name; the tab holds `tabs.pane.agentNew` as hidden text and as the slot's `title`.                                                                                                                                                                                                                           | test:tests/tab-attention.test.ts::draws the dot in the place of the icon                | —                | R-7      |
| AC-4  | An unseen session tab turns only the idle dot accent; a session in any other state keeps its glyph. The tab also holds the text of `tabs.pane.agentNew`, visually hidden, and its tooltip does not change.                                                                                                                                                                                                                                              | test:tests/tab-attention.test.ts::keeps a session's own state                           | —                | R-7      |
| AC-5  | The geometry gives each end `none`, `more` or `new` as in the table of S-1, counts an unseen tab as in view from half its width, and gives `new` on both ends when unseen tabs hide on both.                                                                                                                                                                                                                                                            | test:tests/tab-attention.test.ts::says what each end of the list hides                  | —                | R-3      |
| AC-6  | A tab opened hidden lights its end without a shine; brought into view, by a scroll or by a tab that changed width, the end goes out and the shine plays once; scrolled out again, the end lights with no second shine, and a shine in progress runs to its end. Closing the tab puts the end out.                                                                                                                                                       | test:tests/tab-attention.test.ts::shines when a hidden tab comes in view                | —                | R-3      |
| AC-7  | An agent write brings back the fill, the dot and the end, and plays no shine.                                                                                                                                                                                                                                                                                                                                                                           | test:tests/tab-attention.test.ts::does not shine on a write                             | —                | R-1      |
| AC-8  | With layout values stubbed: a tab added on the right leaves `scrollLeft` alone, and one added left of the visible part adds its width to `scrollLeft`. AC-13 measures it in the running app.                                                                                                                                                                                                                                                            | test:tests/tab-attention.test.ts::never moves the tabs on screen                        | —                | R-6      |
| AC-9  | The band moves `transform` only, 900ms linear, twice; the accent end has a transition and no animation; both use theme tokens; under reduced motion there is no band and the ends have no transition. The neutral layer shows in `more` only, no layer takes pointer events, and the right end is inside the list's box, before the `+`.                                                                                                                | test:tests/tab-attention.test.ts::uses the design values                                | —                | R-4, R-5 |
| AC-10 | A tab that lands behind another in a covered strip, a folder off screen or a window without the focus shines when the strip is next on screen; one whose tab is active, seen or closed first never does.                                                                                                                                                                                                                                                | test:tests/tab-attention.test.ts::waits for a strip that is not on screen               | —                | R-1      |
| AC-11 | In the running app, with its window focused, captured in the default, `github-dark` and `github-light` themes: mid shine, after the shine, left end lit, right end lit, both lit, and seen; once more under reduced motion. The images go in the PR's description. A real session opens the tabs with `open_file`, `browser_open` and `create_session`, in a folder with two groups, so each lands behind; for `create_session` no session is selected. | capture:/session@mid shine, after, left end, right end, both ends, seen, reduced motion | —                | R-5, R-7 |
| AC-12 | The production build and every gate of the repo's local CI pass, with the changelog and the user guide updated.                                                                                                                                                                                                                                                                                                                                         | script:scripts/ci/local-pipeline.sh && npm run build                                    | —                | —        |
| AC-13 | Measured in the same running app and written in the PR: the name's x inside its tab is the same before and after it is seen, and with an overflowing list no visible tab moves when one is added out of sight on either side.                                                                                                                                                                                                                           | record:pr-measurements                                                                  | —                | R-6, R-7 |

## Open decisions

All six are answered, and the text above follows the answers.

| id  | question                                                     | options                                               | default              | status                                                         |
| --- | ------------------------------------------------------------ | ----------------------------------------------------- | -------------------- | -------------------------------------------------------------- |
| D-1 | Which light marks a new tab (R-2)?                           | shine across the tab; turning border                  | shine across the tab | resolved · shine across the tab · 2026-12-23                   |
| D-2 | How does a lit end appear (R-4)?                             | one fade in; fade in and two pulses                   | one fade in          | resolved · one fade in · 2026-12-23                            |
| D-3 | Where is the dot (R-7)?                                      | left of the name; right of the name                   | left of the name     | resolved · left of the name · 2026-12-23                       |
| D-4 | Do session tabs an agent opens get all of this (R-1)?        | yes, like any other tab; no, only panes as today      | yes                  | resolved · yes, like any other tab · 2026-12-23                |
| D-5 | Does a later agent write to an unseen tab shine (R-1)?       | no, only the fill, the dot and the end; yes, it does  | no                   | resolved · no, only the fill, the dot and the end · 2026-12-23 |
| D-6 | Does a tab that opens in a new group of its own shine (R-1)? | no, the new pane is the signal; yes, in the new strip | no                   | resolved · no, the new pane is the signal · 2026-12-23         |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                                  | by           |
| ---------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-12-23 | amendment | S-1: the `files-may-touch` list is on one line, so the card planner reads all of it. No content changed; applied before the first dispatch.                                                                                                                                                                                                   | orchestrator |
| 2026-12-23 | deviation | S-1 also touched `src/renderer/src/lib/tab-sync.ts` (one call and its import), outside `files-may-touch`: session tab ids repeat per folder, so their mark is keyed by folder and the jump to an agent's tab clears that key.                                                                                                                 | shipper      |
| 2026-12-29 | deviation | S-1: the band has its own keyframe, `tab-shine-sweep`, with the same movement, timing and passes. It reused the keyframe of the boot light's chevron, which the boot light redesign removed from `main`, so the shine would have drawn nothing. R-1 still describes the boot light as it was when the request was made. No criterion changed. | shipper      |
