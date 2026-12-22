---
status: approved
date: 2026-12-21
tier: large
---

# Boot light: what a pane shows while a session starts

Supersedes [the dot grid wave](../2026-12-18-session-loading-wave/spec.md). Approved by the operator on 2026-12-21,
against an HTML mockup that is not in this repository; the geometry it showed is described here and in `design.md` §6
"Boot light".

Amended on 2026-12-22, approved by the operator against a second mockup: a skeleton written down the pane behind the
chevron, and one fade for the whole exit (slice S-2).

## Problem

The dot grid wave reads as noise over a full pane, has nothing of Harnu in it, and outlasts what it covers: the CLI's
first byte was measured at about 110 ms (outside Harnu), and the wave then takes 700 ms to leave, on top of a session
that is ready. An empty pane is not acceptable either, and text cannot be read in that time.

After S-1 the pane still looked a little empty: the light stays on the border and the chevron takes a small part of
the centre.

## Goals

- From the first frame, a 2px light in the theme accent travels clockwise, 900 ms a turn, along the border of the active
  tab and the terminal as one shape: up the tab, over it, down, along the strip's rule and around the terminal. The
  active tab opens into the terminal, so no light crosses under it. Corners are rounded.
- After 150 ms, Harnu's `›` fades in at the centre of the terminal: solid, 28% accent, with a highlight that crosses it
  left to right every 900 ms. Its inner corner has the same radius as its tips. A boot shorter than 150 ms never shows
  it, so it never flashes.
- With the chevron, 150 ms in, grey lines are written from top to bottom of the terminal, one after the other, each
  from left to right, to its last row in 480 ms whatever its height. Each is lit in the accent as it is written and
  fades to grey; while the boot lasts, the glow goes down them again every 1.3 s. They fade out around the chevron,
  which stays in front.
- At the first byte the lines, the chevron, the backdrop and the light fade out together over `--dur` (140 ms) with
  `--ease`, and the terminal comes up under them. When that fade ends, everything is removed and nothing keeps
  animating.
- One colour: the light, the chevron, the glow and the active tab's bar are `--color-accent` in every theme. The grey
  of the lines is `--color-border`.

The rules that go with them:

- The active tab scrolls with its strip. Partly out of view, the light follows the visible part; fully out, it follows
  the terminal alone, closed along the strip's rule.
- The shape is measured again when the pane, the strip or the active tab changes size, or the strip scrolls.
- With several groups on screen, only the one that is booting lights up.
- The island clips its content inside its border, so the light is drawn outside that clip to sit on the border.
- Reduced motion: still grey lines and a still chevron after 150 ms, no light, no fade: everything goes at once.
- In a pane too small to keep the lines clear of the chevron (a body under 320 by 260 px) only the chevron shows.
- A resize during the boot fills the new height and does not start the writing again.
- Unchanged from the wave: when a boot starts and ends, which sessions have one, no text, no clicks, focus or keys
  taken, no timeout, no setting.

Not in this change: holding the previous session on screen, starting the process on hover, and the project's colour. The
solid logo in `BrandMark.vue` keeps its sharp inner corner.

Approaches considered: a light plus a chevron with its own highlight (chosen by the operator: the most visible and the
closest to the logo, at the cost of two movements at once); a hollow chevron lit by the same light (one movement, but
thin and easy to miss); skeleton lines (fill the pane, but guess the shape of the conversation and jump when wrong).

**The rejection of skeleton lines was reversed on 2026-12-22.** With S-1 on screen the operator chose a skeleton
behind the chevron over an empty pane. The cost named above remains: the screen still jumps a little when the real
conversation differs. The lines therefore carry no text and no guess about the session: a fixed pattern of widths,
and the fade takes them off before the CLI's text is read. The other shapes shown beside it (a glow from the border
into the pane, a chevron almost as tall as the pane, a row of chevrons, the chevron writing the lines itself) were not
taken.

## Slices

### S-1 · Replace the dot wave with the boot light

- depends-on: —
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/themes.css`, `src/renderer/src/styles/main.css`,
  `src/renderer/src/lib/boot-light.ts`, `src/renderer/src/lib/session-host.ts`,
  `src/renderer/src/components/BootLight.vue`, `src/renderer/src/components/TabGroup.vue`,
  `src/renderer/src/components/TerminalPane.vue`, `tests/boot-light.test.ts`, `tests/session-host.test.ts`,
  `CHANGELOG.md`, `CLAUDE.md`, `docs/user/sessions.md`
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10

**Where it is drawn.** `TabGroup.vue` wraps its island in an unclipped box and draws `BootLight.vue` over the island,
keyed by the boot's id, when the session the group shows has a boot and the group is not covered. `TerminalPane.vue`
draws nothing. The boot record in `session-host.ts` does not change; only its type moves to `lib/boot-light.ts`.

**The shape.** `bootLightPath` (`lib/boot-light.ts`) takes the island's box, the centre line of the strip's bottom rule,
the active tab's edges and the part of the strip the tab list shows, all in CSS pixels from the island's corner. The
path's centre runs 1px inside the box, so the 2px stroke covers the island's border; the tab's sides run half a pixel
inside its edges, on the 1px tab borders. A tab within 3px of the left edge has no rule to its left. Corners are
quadratic curves of radius 3.

**The drawing.** The path is an SVG mask (a data URL) over a box the size of the island. Inside it a square as wide as
the box's diagonal, painted with `conic-gradient(transparent 0 62%, accent 96%, transparent)`, turns around the box's
centre. The chevron is an outline path with every corner rounded, filled at 28%; its highlight is a gradient bar that
slides under a mask of the same outline. Both loops move `transform` only.

### S-2 · Lines down the pane, and one exit fade

- depends-on: S-1
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/main.css`, `src/renderer/src/lib/boot-light.ts`,
  `src/renderer/src/components/BootLight.vue`, `tests/boot-light.test.ts`, `CHANGELOG.md`, `docs/user/sessions.md`
- acs: AC-3, AC-4, AC-5, AC-10, AC-11, AC-12, AC-13, AC-14, AC-15, AC-16, AC-17

**The lines.** `bootLineCount` (`lib/boot-light.ts`) gives the rows that fit under the terminal's 14 px top inset, 20 px
each, and `bootLines` the bars of a fixed pattern of widths, each with a delay and a duration in proportion to its
width, so the last one is written at 480 ms. The component draws them on the backdrop, under the chevron, 24 px in
from each side. An SVG mask of the bars holds the grey fill and, inside it, the glow: a band one skeleton high that
slides down, one height every 480 ms, repeating every 1300 ms. A cover of the background colour on each bar shrinks to
the right in the bar's turn. A radial mask centred on the body clears them around the chevron. Both loops and the
writing move `transform` only.

**The covers and a resize.** The covers are taken once, at 150 ms, and are removed after the writing. A row that leaves
loses its cover for good and a row that arrives has none, so a resize never writes a bar again.

**The exit.** When the boot ends nothing is taken off the layer: one opacity transition on its root fades it, and
everything is removed when that transition ends. A chevron still entering keeps its own animation under that opacity,
so it has no jump. A clock would cut the fade short: painting the first output held the frame it starts on for 80 to
110 ms of its 140 (measured with software rendering). A 600 ms fallback removes a layer that runs no transition.

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                       | proof                                                                                                           |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| AC-1  | The path goes around the active tab and the terminal as one shape with the tab first, in the middle and last, with no segment under the tab.                                                                                                                    | test:tests/boot-light.test.ts::goes around the active tab and the terminal as one shape                         |
| AC-2  | A tab partly out of view is followed for its visible part; fully out, the path goes around the terminal alone.                                                                                                                                                  | test:tests/boot-light.test.ts::follows only the part of the tab the strip shows                                 |
| AC-3  | The light and the backdrop are there in the tick that mounts them; the chevron and the lines appear after 150 ms, and a boot that ends before that never shows them.                                                                                            | test:tests/boot-light.test.ts::shows the light at once and the chevron after 150 ms                             |
| AC-4  | At the first byte the whole layer (lines, chevron, backdrop, light) stays for its fade and is removed when it ends, with no timer or observer left; a boot shorter than 150 ms fades its backdrop and light the same way.                                       | test:tests/boot-light.test.ts::fades the whole layer over 140 ms and then removes it                            |
| AC-5  | Under reduced motion there is no light, highlight, glow or writing; the still lines and chevron appear after 150 ms and everything is gone as soon as the boot ends.                                                                                            | test:tests/boot-light.test.ts::shows still lines and a still chevron under reduced motion                       |
| AC-6  | The path is measured again when the island, the strip or a tab changes size, the strip scrolls or its tabs change.                                                                                                                                              | test:tests/boot-light.test.ts::measures again when the strip or a size changes                                  |
| AC-7  | Only the group that shows a booting session draws the layer; a covered group and a group showing another tab draw none; a change of session id keeps the same element; it takes no focus or keys.                                                               | test:tests/session-host.test.ts::only the group that shows a booting session lights up                          |
| AC-8  | `--dur` equals the light's fade, `themes.css` and `design.md` declare no token of the old wave, and the loops in `main.css` move `transform` only.                                                                                                              | test:tests/boot-light.test.ts::uses the design values                                                           |
| AC-9  | In the running app, the light sits on the island's border and the strip's rule with the active tab first, middle, last, partly and fully scrolled out, and with two groups; captured in one dark and one light theme.                                           | capture:/session@light, chevron, gone, reduced motion                                                           |
| AC-10 | The production build and every gate of the repo's local CI pass.                                                                                                                                                                                                | script:scripts/ci/local-pipeline.sh && npm run build                                                            |
| AC-11 | The number of rows follows the body height, to the last row under the top inset, and any number of them is written one bar after the other in 480 ms.                                                                                                           | test:tests/boot-light.test.ts::counts the rows from the height and writes any number of them in 480 ms          |
| AC-12 | 150 ms in, the lines appear under the chevron, inside the inset, with a cover per bar in its turn; the covers go once written and the glow stays.                                                                                                               | test:tests/boot-light.test.ts::writes the lines behind the chevron 150 ms into the boot                         |
| AC-13 | A body under 320 by 260 px shows the chevron and no lines; lines that appear later are already written.                                                                                                                                                         | test:tests/boot-light.test.ts::shows only the chevron in a pane too small for the lines                         |
| AC-14 | A resize during the boot fills the new height and no bar is written again.                                                                                                                                                                                      | test:tests/boot-light.test.ts::fills a new height without writing again                                         |
| AC-15 | The lines clear the chevron with a radial mask, the writing and the glow move `transform` only, the glow goes one height every 480 ms and repeats every 1.3 s, in the accent colour.                                                                            | test:tests/boot-light.test.ts::draws the lines with the design values                                           |
| AC-16 | In the running app the lines go down the pane at 0.5 s and 1.5 s boots and a 110 ms boot shows only the light; captured while writing, written, mid fade, after it, with two groups, in a small pane, in one dark and one light theme and under reduced motion. | capture:/session@lines writing, written, mid fade, gone, small pane, reduced motion                             |
| AC-17 | A fade that starts late is not cut: the layer is still there after 240 ms with no transition ended, and is removed after 600 ms where none runs.                                                                                                                | test:tests/boot-light.test.ts::keeps the layer for a fade that started late, and removes it anyway if none runs |

## Open decisions

| id  | question                                   | options                                                                                                  | default               | status                                        |
| --- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------- | --------------------------------------------- |
| D-1 | What does a starting session show?         | light and chevron; hollow chevron lit by the light; skeleton                                             | light and chevron     | resolved · light and chevron · 2026-12-21     |
| D-2 | Which colour is the light?                 | the project's colour; the theme accent                                                                   | the theme accent      | resolved · the theme accent · 2026-12-21      |
| D-3 | What does a boot shorter than 150 ms show? | the chevron too; the light only                                                                          | the light only        | resolved · the light only · 2026-12-21        |
| D-4 | Does the pane show more than the chevron?  | lines down the pane; a glow from the border; a tall chevron; a row of chevrons; the chevron writing them | lines down the pane   | resolved · lines down the pane · 2026-12-22   |
| D-5 | How does the layer leave?                  | the light fades, the rest at once; one fade of all of it                                                 | one fade of all of it | resolved · one fade of all of it · 2026-12-22 |

## Amendments · Deviations

| date       | kind     | what changed                                                                                                         | by       |
| ---------- | -------- | -------------------------------------------------------------------------------------------------------------------- | -------- |
| 2026-12-22 | scope    | Added S-2: the skeleton behind the chevron, rejected on 2026-12-21, chosen by the operator over an empty pane (D-4). | operator |
| 2026-12-22 | change   | The exit is one 140 ms fade of the whole layer; the chevron and the backdrop no longer go at once (D-5, AC-4).       | operator |
| 2026-12-22 | decision | A pane is too small for the lines under a 320 by 260 px body, and rows added by a resize are drawn already written.  | agent    |
| 2026-12-22 | decision | The end of the fade removes the layer, not a 140 ms timer, which the paint of the first output cut short (AC-17).    | agent    |
