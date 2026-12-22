---
status: approved
date: 2026-12-21
tier: large
---

# Boot light: what a pane shows while a session starts

Supersedes [the dot grid wave](../2026-12-18-session-loading-wave/spec.md). Approved by the operator on 2026-12-21,
against an HTML mockup that is not in this repository; the geometry it showed is described here and in `design.md` §6
"Boot light".

## Problem

The dot grid wave reads as noise over a full pane, has nothing of Harnu in it, and outlasts what it covers: the CLI's
first byte was measured at about 110 ms (outside Harnu), and the wave then takes 700 ms to leave, on top of a session
that is ready. An empty pane is not acceptable either, and text cannot be read in that time.

## Goals

- From the first frame, a 2px light in the theme accent travels clockwise, 900 ms a turn, along the border of the active
  tab and the terminal as one shape: up the tab, over it, down, along the strip's rule and around the terminal. The
  active tab opens into the terminal, so no light crosses under it. Corners are rounded.
- After 150 ms, Harnu's `›` fades in at the centre of the terminal: solid, 28% accent, with a highlight that crosses it
  left to right every 900 ms. Its inner corner has the same radius as its tips. A boot shorter than 150 ms never shows
  it, so it never flashes.
- At the first byte the chevron and the backdrop go at once and the light fades over `--dur` (140 ms). Nothing covers
  the CLI's text, and nothing keeps animating.
- One colour: the light, the chevron and the active tab's bar are `--color-accent` in every theme.

The rules that go with them:

- The active tab scrolls with its strip. Partly out of view, the light follows the visible part; fully out, it follows
  the terminal alone, closed along the strip's rule.
- The shape is measured again when the pane, the strip or the active tab changes size, or the strip scrolls.
- With several groups on screen, only the one that is booting lights up.
- The island clips its content inside its border, so the light is drawn outside that clip to sit on the border.
- Reduced motion: a still chevron after 150 ms, no light, no fade.
- Unchanged from the wave: when a boot starts and ends, which sessions have one, no text, no clicks, focus or keys
  taken, no timeout, no setting.

Not in this change: holding the previous session on screen, starting the process on hover, and the project's colour. The
solid logo in `BrandMark.vue` keeps its sharp inner corner.

Approaches considered: a light plus a chevron with its own highlight (chosen by the operator: the most visible and the
closest to the logo, at the cost of two movements at once); a hollow chevron lit by the same light (one movement, but
thin and easy to miss); skeleton lines (fill the pane, but guess the shape of the conversation and jump when wrong).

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

## Acceptance criteria

| id    | statement                                                                                                                                                                                                             | proof                                                                                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| AC-1  | The path goes around the active tab and the terminal as one shape with the tab first, in the middle and last, with no segment under the tab.                                                                          | test:tests/boot-light.test.ts::goes around the active tab and the terminal as one shape  |
| AC-2  | A tab partly out of view is followed for its visible part; fully out, the path goes around the terminal alone.                                                                                                        | test:tests/boot-light.test.ts::follows only the part of the tab the strip shows          |
| AC-3  | The light and the backdrop are there in the tick that mounts them; the chevron appears after 150 ms, and a boot that ends before that never shows it.                                                                 | test:tests/boot-light.test.ts::shows the light at once and the chevron after 150 ms      |
| AC-4  | At the first byte the chevron and the backdrop go, the light is still there 139 ms later and gone at 140 ms, with no timer or observer left.                                                                          | test:tests/boot-light.test.ts::takes the chevron at once and fades the light over 140 ms |
| AC-5  | Under reduced motion there is no light and no highlight, the still chevron appears after 150 ms and everything is gone as soon as the boot ends.                                                                      | test:tests/boot-light.test.ts::shows only a still chevron under reduced motion           |
| AC-6  | The path is measured again when the island, the strip or a tab changes size, the strip scrolls or its tabs change.                                                                                                    | test:tests/boot-light.test.ts::measures again when the strip or a size changes           |
| AC-7  | Only the group that shows a booting session draws the layer; a covered group and a group showing another tab draw none; a change of session id keeps the same element; it takes no focus or keys.                     | test:tests/session-host.test.ts::only the group that shows a booting session lights up   |
| AC-8  | `--dur` equals the light's fade, `themes.css` and `design.md` declare no token of the old wave, and the loops in `main.css` move `transform` only.                                                                    | test:tests/boot-light.test.ts::uses the design values                                    |
| AC-9  | In the running app, the light sits on the island's border and the strip's rule with the active tab first, middle, last, partly and fully scrolled out, and with two groups; captured in one dark and one light theme. | capture:/session@light, chevron, gone, reduced motion                                    |
| AC-10 | The production build and every gate of the repo's local CI pass.                                                                                                                                                      | script:scripts/ci/local-pipeline.sh && npm run build                                     |

## Open decisions

| id  | question                                   | options                                                      | default           | status                                    |
| --- | ------------------------------------------ | ------------------------------------------------------------ | ----------------- | ----------------------------------------- |
| D-1 | What does a starting session show?         | light and chevron; hollow chevron lit by the light; skeleton | light and chevron | resolved · light and chevron · 2026-12-21 |
| D-2 | Which colour is the light?                 | the project's colour; the theme accent                       | the theme accent  | resolved · the theme accent · 2026-12-21  |
| D-3 | What does a boot shorter than 150 ms show? | the chevron too; the light only                              | the light only    | resolved · the light only · 2026-12-21    |

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
