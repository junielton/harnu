---
status: approved
tier: large
---

# Edit canvas arrows by hand

## Problem

On a canvas board an arrow can be drawn, recoloured and deleted, and nothing else. Read in the code on 2026-12-29:

- The label of an arrow can only be written by a session. A double-click works on nodes and on blank board (`DiagramPane.vue`), not on arrows.
- An end cannot move to another shape. The library's own handles are switched off in `canvas-graph.ts`, and `update_edge` in `draw_canvas` takes only `label`, `router` and `style`.
- Harnu chooses every path and the place of every label (`canvas-routing.ts`). When it picks a poor route the operator cannot correct it.
- Every arrow has one head, at its end.
- A selected arrow is shown by the library's orange box around its whole rectangle, which also surrounds shapes that are not selected.

The operator tried the gestures in a throwaway page built on the same library and Harnu's own router, and chose them on 2026-12-29. That page also taught three things this spec depends on:

- None of the library's edge tools (AntV X6 2.19.2) fits: its end handle hides the arrowhead, its segment handle covers labels, and its double-click is not reliable over a selected arrow. Harnu needs its own pointer handling for arrows.
- Harnu's router writes the label's place again after every change on the board, so a label placed by hand jumps back unless the router respects a stored place.
- An arrow drawn along an exact path, through a connector of our own, works for every line type.

The request:

- R-1 Add and remove an arrow.
- R-2 Move an end of an arrow to another shape. Moving an end only connects; it never makes a shape.
- R-3 Add text in the middle of an arrow, and edit it.
- R-4 Move that text.
- R-5 Put a head at the end, at the start, or both.
- R-6 Choose the kind of line, and shape the path by hand.
- R-7 The best arrow features of the other drawing tools, beyond the first list.
- R-8 A session can set what the operator can set.
- R-9 It feels like drawing, as in Excalidraw, not like filling a form.
- R-10 The operator tries each package in a test build before anything reaches `main`.

## Goals

- G-1 The operator corrects any arrow on the board itself: its text, its ends, its heads, its path.
- G-2 An arrow nobody touched keeps being routed by Harnu, exactly as today, and any touched path goes back to that with one click.
- G-3 An arrow always joins two shapes. No gesture leaves one hanging, and none makes a shape by surprise.
- G-4 What the operator sets by hand is in the file, survives Save and reopen, and is what a session reads.
- G-5 One gesture is one undo step.

**Non-goals:**

- NG-1 Arrows with a free end, several labels on one arrow, database heads, line jumps at crossings, arrow width and a hand-drawn style (R-7).
- NG-2 Fixing an end to one side or point of a shape. The dot shown in the middle of a side only helps aim (R-2).
- NG-3 Automatic arrows avoiding the ones shaped by hand, and hand-made paths avoiding shapes. `draw_canvas` already reports both in `problems` (R-6).
- NG-4 A session moving one run of an elbow. It sets bends on any other line, or leaves the path to Harnu (R-8).
- NG-5 The bundled `canvas` skill. Sessions learn the new keys from the tool description and the `edgeStyle` answer; the skill changes in work of its own (R-8).
- NG-6 Text, links and icons on shapes, and copy and paste between boards (R-7).
- NG-7 Touch and pen input (R-9).
- NG-8 Keeping two arrows apart when both join the same two shapes with a line chosen by hand: they may lie on each other, and `problems` reports it (R-6).

**Anti-goals:** opening and saving an existing board changes an arrow nobody touched; an arrow moves on screen because another one was shaped by hand; a hand-made path disappears in a case S-6, S-8 or S-10 does not name.

**Delivery.** The work goes to the feature branch `feat/canvas-arrows`, cut from `feat/canvas-export`, or from `main` once that branch is merged. It comes in three packages: S-1 to S-4 edit an arrow, S-5 and S-6 shape its path, S-7 to S-10 build a flow. After S-4, after S-6 and after S-10 (or S-9, if D-6 is answered no), a separate piece of work builds a test AppImage and the operator tries it. Their yes is D-8, D-9 and D-10: the first holds S-5 back, the second S-7, and the third the pull request (R-10). One pull request then goes to `main`, and the operator merges it. The branch is on GitHub before S-1 starts.

**Words used here.** A _session_ is an agent working in Harnu; it draws with the verb `draw_canvas`, whose `ops` include `add_edge` and `update_edge`, and reads `problems`, the list of what is wrong with the drawing, and `edgeStyle`, the style keys an arrow takes, in the answer. `layout` in that call places every shape again. A session reads a board by reading its file, which is plain JSON. An _arrow_ is an `edge` in the file. Its _label_ is the text on it, drawn in a rounded tag, the _pill_. A _frame_ is the dashed outline around a group of shapes. A _card_ is a `harnu/mockup-card` node. _Automatic_ means routed by `src/renderer/src/components/canvas/canvas-routing.ts`. The _picture_ is what a session gets back; an _export_ is the PNG or SVG file.

## Slices

### S-1 · Arrow and tool gestures leave the pane component

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvasGestures.ts`, `src/renderer/src/composables/useCanvasSelection.ts`, `src/renderer/src/composables/useCanvasRename.ts`, `src/renderer/src/composables/useCanvasImages.ts`, `src/renderer/src/composables/useCanvasKeys.ts`, `tests/canvas-gestures.test.ts`
- produces: canvas-gestures
- consumes: existing:canvas-pane
- acs: AC-1, AC-32

`DiagramPane.vue` has 2,441 lines, and every slice below adds gestures to it. The tool gestures (draw, arrow, eraser, pan, held Space) move to `useCanvasGestures.ts`, the selection and its repair to `useCanvasSelection.ts`, renaming and placing text to `useCanvasRename.ts`, pasted and dropped images to `useCanvasImages.ts`, and the window's key handling to `useCanvasKeys.ts`. Nothing changes for the operator, and no existing canvas test is edited. The limit of AC-32 stays in place for the slices below, so their gestures go to the composables too.

### S-2 · Select an arrow, draw one, and move its ends

- depends-on: S-1
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/main.css`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasArrowOverlay.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/i18n/*.json`, `src/renderer/src/lib/canvas-picture.ts`, `src/renderer/src/lib/canvas-export-svg.ts`, `src/main/mcp/canvas-ops.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`, `docs/user/*.md`, `CHANGELOG.md`, `CLAUDE.md`, `tests/canvas-*.test.ts`, `tests/mcp-canvas-ops.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`
- produces: arrow-overlay, arrow-ends
- consumes: canvas-gestures
- acs: AC-2, AC-3, AC-4, AC-5, AC-6, AC-7

All distances in this spec marked "on screen", and the sizes of the dots, the halo and the lit outlines, are in screen pixels and do not change with the zoom. Everything here works in the Select tool, except where the Arrow tool is named.

**Selected.** The line keeps its colour, width and motion. The library's box around it is hidden with CSS; its element stays, because the existing tests read the selection from it. A hollow dot of 8 px with a 1.5 px accent line sits exactly on each end, over the head. The dots are an overlay above the board: they are not cells, are not saved, and are in no picture or export. With several arrows selected each shows its end dots, and they cannot be dragged. Under the dot the pointer is over, an accent circle of 20 px at 35% fades in in 120 ms.

**What a press takes.** In this order: an end dot of the selected arrow, another dot of it (S-6), both within 10 px on screen; the label of an arrow; one of the four dots a shape shows today for starting an arrow; a shape, the topmost where two overlap; the line of an arrow, within 8 px on each side, on screen; blank board. Where two lines are in reach the nearest wins, and on a tie the selected one. The resize handles of a selected shape come before shapes, and the outline and name of a frame after lines.

A press Harnu takes for an arrow never reaches the library's own handlers for blank board, so near a line no selection band starts and no text is placed. A click selects the arrow, `Shift`, `Ctrl` or `⌘` with a click adds or removes it, and the selection band takes arrows as today. Dragging a line does nothing until S-6. In Select the cursor is `grab` over a dot or a label, `grabbing` while one is dragged, and `pointer` over a line.

**Aim.** While an end is dragged, or a new arrow is drawn, the shape that would take it lights its outline: 2 px in the accent colour, with 8 px of the same at 28% behind it. A shape is in reach under the pointer and up to 24 px outside its outline, on screen, and the outline is the drawn one, so the empty corner of a diamond counts as outside. The shape under the pointer decides alone, even when it refuses; otherwise the nearest one that accepts wins. Two refuse, and do not light: the shape at the arrow's other end, and a shape that would repeat an arrow already going the same way between the same two shapes. A frame is never a shape here: its inside counts as blank board, so shapes inside a frame are reached like any other. Within 14 px, on screen, of the middle of a side a filled accent dot of 10 px shows there. It is only an aid: Harnu still chooses the side.

**Moving an end.** Over blank board the tip stays under the pointer and the arrow is one straight line from the other shape's outline. Over a shape that accepts, the arrow is drawn as it would be after the release. Released there, the arrow connects and keeps its id, label, style and every setting. Released anywhere else, outside the pane or on the shape it was already on included, the end goes back and undo gets nothing. `Esc` does the same during the drag.

**The Arrow tool** aims the same way, also before the press. The real arrow, with its head, follows the pointer from the first pixel and replaces today's dashed preview line. A press must start on a shape, or within the same 24 px of one. Released on nothing, the arrow is gone. Drawing from one of a shape's four dots in Select follows the same rules.

**Older rule kept.** An arrow is removed with Delete, Backspace or the Eraser, and goes with a shape that is deleted.

**A session** moves an end with `update_edge { id, source?, target? }`. Both take an id or a `key` of the same call, and the two may change in one op. The refusals are those of `add_edge` today: an unknown node is `UNKNOWN_ID` and a frame is `BAD_ARGS`. A repeated arrow, or one from a shape to itself, is accepted as `add_edge` accepts it. The arrow keeps everything else, except where S-4 and S-6 say so.

### S-3 · Write on an arrow and slide its text

- depends-on: S-2
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/main.css`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasArrowOverlay.vue`, `src/renderer/src/components/CanvasPropertiesPanel.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/lib/canvas-picture.ts`, `src/renderer/src/lib/canvas-export-svg.ts`, `src/renderer/src/i18n/*.json`, `src/main/canvas-path.ts`, `src/main/mcp/canvas-ops.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`, `docs/user/*.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/mcp-canvas-ops.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`
- produces: arrow-text, arrow-path-data
- consumes: arrow-overlay
- acs: AC-8, AC-9, AC-10, AC-11, AC-12

**Writing.** A double-click on an arrow or on its label, or `Enter` with one arrow selected, puts the cursor on the line itself, in the label's own font, size and pill, which widens while typing. The double-click works in Select, Hand and Arrow, like renaming a shape. `Enter` or a click elsewhere keeps the text, `Esc` throws it away, and a text with nothing but spaces removes the label. A label that goes, by hand or by a session, takes its stored place with it. It is one line, and typing stops at `MAX_CANVAS_LABEL_CHARS`. On an arrow with no label the cursor is at the middle of the line; if the router would then put the new text more than 2% of the line's length away, the place it was typed at is stored. A double press is detected by Harnu, not by the library: two presses within 400 ms and 6 px. A double-click on a dot along the line belongs to the dot (S-6); anywhere else on the line or the label it writes.

**One author.** The label in the arrow's `data.label` is the only one anything reads or saves. The library's own copy is drawn from it and never read back, so the two cannot disagree. A removed label stays removed: the Save read-back (`edgeFromCell` in `canvas-edit.ts`) falls back to the label of the last saved file when an arrow has none, and that fallback goes.

**Sliding.** In Select, dragging a label moves it along its own line, whether or not the arrow was selected. It follows the point of the line nearest to the pointer and never leaves the line. The arrow does not move, does not unbind and does not become selected. The place is kept as a share of the line's length, so it stays at the same share when a shape moves.

**The router respects it.** A stored place wins over the seven spots the router tries, on screen after every pass, and other labels keep clear of it as they do of any other label: another arrow's label may step aside, but no other arrow's line moves.

**Where it lives.** Hand-made geometry goes in one optional key of the arrow's `props`, which current builds already keep: `props.path`. This slice adds `props.path.labelAt`, a number from 0, the start, to 1, the end. Reading `props.path`, and the rules for changing it, live in a new file, `src/main/canvas-path.ts`, which the pane and `draw_canvas` both use. A value of another kind in a file is ignored when drawing and kept when saving. An empty `path` is removed, and so is an emptied `props`, so an arrow put back is identical to one never touched.

**Back to automatic.** With one arrow selected, the Properties panel shows an "Actions" group, always the last one: after "Layers" for a shape, after the style groups for an arrow. It holds action buttons like those of "Layers", in the order of this table, each added by the slice it names:

| button (name and tooltip) | lucide icon                       | slice | disabled when                                                                                                    |
| ------------------------- | --------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------- |
| Reverse arrow             | `arrow-left-right`                | S-4   | the opposite arrow exists, with the tooltip "An arrow already goes the other way"; or it joins a shape to itself |
| Automatic text place      | `align-horizontal-justify-center` | S-3   | no place is stored                                                                                               |
| Select connected          | `network`                         | S-9   | the selected shape has no arrows                                                                                 |

**A session** sends `path: { labelAt }` on `add_edge` and `update_edge`. It merges per key: `labelAt: null` removes the place, `path: null` removes the whole key. A number outside 0 to 1, a value of another kind or an unknown key is `BAD_PROPS` and nothing is written.

### S-4 · Heads at both ends, and reverse

- depends-on: S-3
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasPropertiesPanel.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/lib/canvas-picture.ts`, `src/renderer/src/lib/canvas-export-svg.ts`, `src/renderer/src/i18n/*.json`, `src/main/canvas-path.ts`, `src/main/mcp/canvas-shapes.ts`, `src/main/mcp/canvas-ops.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`, `docs/user/*.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/fixtures/canvas-style-merge.ts`, `tests/mcp-canvas-ops.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`, `tests/e2e/ci/canvas-tools.spec.ts`, `tests/e2e/ci/canvas-export.spec.ts`
- produces: arrow-heads
- consumes: arrow-path-data
- acs: AC-13, AC-14, AC-15, AC-16

**Heads** are two style keys of an arrow, beside `tone`, `stroke` and `motion`, and follow the same rules (merge per key, `null` or the default removes the key, another value from a session is `BAD_PROPS`, and another value in a file draws as the default and is kept): `startHead`, default `none`, and `endHead`, default `arrow`. Both take:

| value      | drawing, in the arrow's colour                   |
| ---------- | ------------------------------------------------ |
| `none`     | the line reaches the shape                       |
| `arrow`    | today's filled triangle, 8 × 6                   |
| `triangle` | an outlined triangle, 10 × 9, filled with `--bg` |
| `circle`   | an outlined circle, radius 4, filled with `--bg` |
| `diamond`  | a filled diamond, 12 × 9                         |
| `bar`      | a line of 14 across the arrow, 2 wide            |

A head touches the outline with its tip, or its far edge, and the line runs under it to the outline; `bar` is drawn 4 px before the end. Outlined heads have a line as wide as the arrow's.

**The router** does not look at heads, nor at the line of S-5, so neither changes the path of any arrow.

**In the panel.** With only arrows selected, a "Heads" group comes first (second once S-5 adds "Line") and holds two 24 px buttons, "Start of the arrow" and "End of the arrow", each with a 16 px drawing of its current head. A press opens a popover with the panel's surface, 8 px to its right and kept inside the pane, with the six heads in two rows of three 24 px options, named None, Arrow, Outlined triangle, Circle, Diamond and Bar. It closes on a choice, on a press anywhere else and on `Esc`. The two new groups have the test ids `canvas-prop-group-heads` and, in S-5, `canvas-prop-group-line`, and the existing test that lists the groups of an arrow is updated with them. With several arrows selected a choice applies to all, and a button whose arrows disagree is empty.

**Reverse** is in "Actions", for one selected arrow. The arrow then leaves the shape it reached and reaches the one it left. `startHead` and `endHead` stay with the start and the end, so a plain arrow points the other way. A stored label place `p` becomes `1 - p`, so that label does not move on a line that does not. An automatic arrow is routed again for its new direction. A session reverses an arrow by sending its two ends swapped in one `update_edge`: the label place and the path change as with the button. Like any arrow a session repeats, the swap is accepted when the opposite arrow exists.

### S-5 · Choose the line: automatic, straight, curve or elbow

- depends-on: S-4
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasPropertiesPanel.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/lib/canvas-picture.ts`, `src/renderer/src/lib/canvas-export-svg.ts`, `src/renderer/src/i18n/*.json`, `src/main/canvas-path.ts`, `src/main/mcp/canvas-shapes.ts`, `src/main/mcp/canvas-ops.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`, `docs/user/*.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/fixtures/canvas-style-merge.ts`, `tests/mcp-canvas-ops.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`, `tests/e2e/ci/canvas-tools.spec.ts`
- produces: arrow-line
- consumes: arrow-heads
- gated-by: D-8
- acs: AC-17, AC-18, AC-19, AC-34, AC-35

One more style key, `line`, default `auto`, with the values `auto`, `straight`, `curve` and `elbow`, under the same rules as the heads. "Line" is the first group of the panel when only arrows are selected, before Heads, Color, Stroke and Motion: four options, Automatic (`route`), Straight (`slash`), Curve (`spline`) and Elbow (`corner-down-right`). A choice applies to every selected arrow.

| value      | path, when nothing was shaped by hand                                                                                                                                                                                |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auto`     | Harnu's router, as today                                                                                                                                                                                             |
| `straight` | on the line between the two centres, from outline to outline                                                                                                                                                         |
| `curve`    | one cubic from the middle of one facing side to the middle of the other. Each control point lies straight out of its side, at half the distance between the two ends along that side's direction, and at least 24 px |
| `elbow`    | level and upright runs between the middles of the two facing sides, turning halfway, corners rounded at 12 px, or at half the shorter run when that is less                                                          |

The facing sides are left and right when the gap between the two shapes' rectangles is at least as wide in x as in y, top and bottom otherwise; which of the two each shape uses follows from its centre. The gap is negative where the shapes overlap, and the same rule holds; where the centres are level on the chosen axis, the first shape uses its right or bottom side and the second its left or top. With both centres in one place, `straight` runs between the middles of those sides. An arrow from a shape to itself, which only a session can make, is always drawn as today, whatever keys it has. The three hand-chosen lines avoid nothing. They follow a shape while it is dragged, as every path shaped by hand does; automatic arrows keep drawing straight until the release, as today.

**No other arrow moves.** The router still counts an arrow with a chosen line, or with a path shaped by hand, as the automatic arrow it was, and only its result for that arrow is left unused. So choosing a line, or bending one, never changes the path of another arrow. Only labels look at the real place of a label (S-3).

**Automatic** in the panel is an action, not only a style. It removes `line`, the older field `router` and the whole `props.path`, the label's place included, so one click gives back the arrow Harnu would draw. It shows as the current line only when the arrow has none of `line`, `router`, bends and runs. `router` is a name the library understands, which already keeps Harnu's router away from an arrow; a `line` other than `auto`, bends or runs win over it, and an arrow drawn by it shows no current line. The Save read-back falls back to the last saved file for a missing `router`, as it does for the label, and that fallback goes too.

A session's `line: 'auto'`, or `null`, removes `line`, bends and runs, also when the arrow had no `line`. It keeps `labelAt` and `router`, which have keys of their own.

**The label** of an arrow with a chosen line, bends or runs sits at its stored place, or at the middle of its line when none is stored, and other labels keep clear of it there. The picture, `problems` (`canvas-problems.ts`, in the same folder as the router) and both exports read the path as drawn, whatever its line.

### S-6 · Shape the path by hand

- depends-on: S-5
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/main.css`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasArrowOverlay.vue`, `src/renderer/src/components/CanvasPropertiesPanel.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/lib/canvas-picture.ts`, `src/renderer/src/lib/canvas-export-svg.ts`, `src/renderer/src/i18n/*.json`, `src/main/canvas-layout.ts`, `src/main/canvas-path.ts`, `src/main/mcp/canvas-ops.ts`, `src/main/mcp/tool-handlers.ts`, `src/main/mcp/tool-catalog.ts`, `docs/harnu-features.md`, `docs/user/*.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/mcp-canvas-ops.test.ts`, `tests/mcp-draw-canvas-handler.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`
- produces: arrow-shape
- consumes: arrow-line, arrow-path-data
- acs: AC-20, AC-21, AC-22, AC-23, AC-24, AC-25, AC-26, AC-33, AC-36, AC-37, AC-38

**In the file.** `props.path.bends` is a list of `{ x, y }` on the board, from start to end. `props.path.runs` is a list of `{ axis: 'h' | 'v', at, moved }`, from start to end: `at` is the y of a level run or the x of an upright one, and `moved` is true for a run the operator moved. This is how an arrow draws; the first row that fits wins, and a key it does not use is ignored and kept:

| `line`            | has           | draws                                |
| ----------------- | ------------- | ------------------------------------ |
| `elbow`           | runs          | through the runs                     |
| `elbow`           | no runs       | as S-5 says                          |
| `straight`        | bends         | in straight pieces through the bends |
| `curve` or `auto` | bends         | as a smooth curve through the bends  |
| `auto`            | runs          | through the runs                     |
| any               | anything else | as S-5 says                          |

**Through bends.** The path starts where the line from the first shape's centre to the first bend leaves its outline, and ends the same way from the last bend; a bend inside the shape gives the direction all the same, and one on the very centre counts as the middle of the facing side. The smooth curve is a Catmull-Rom spline through the two ends and the bends, as cubics: between points `b` and `c`, with `a` before and `d` after (the end point itself where there is none), the control points are `b + (c - a) / 6` and `c - (d - b) / 6`.

**Through runs.** Two neighbours in the list across each other meet at their corner. Two neighbours the same way are joined by a run across them. It lies halfway between the point where the first of the two starts (its corner with the run before, or where it leaves the shape) and the next run across them in the list, or, with none, the centre of the arrow's second shape. For example, `h 100, h 180` leaving a shape at x 200 towards one centred at x 500 is joined by an upright run at x 350. At each end: when the run's `at` lies within the shape's extent less 4 px of the board on both sides, the path leaves the outline there, on that run; otherwise it leaves from the middle of the side that `at` is nearer to, by the shape's centre, and goes straight to the run. So the list fits any place the two shapes have, and nothing is repaired when they move. Corners are rounded as in S-5. Two points closer than 0.5 px, and three on one line, become one stretch.

**Which kind of shaping** a drag does: an arrow that draws through bends, or is `straight` or `curve`, bends. One that draws through runs, or is `elbow`, moves runs. An automatic arrow nobody shaped moves runs when its drawn path is only level and upright runs with at least one corner, and bends otherwise.

**Dots.** One selected arrow also shows 8 px dots along its line, hollow at each bend and on each moved run, and filled in the accent colour where a drag would start something new. An arrow that bends has one at each bend, and one halfway along the drawn line between neighbours (ends and bends) that are at least 70 px apart on screen; with no bend, one at the middle, whatever the length. An arrow that moves runs has one at the middle of each run of at least 24 px on screen. A dot within 10 px of the label, on screen, is drawn at the nearest place along the line that is clear of it by as much, or 10 px under the label when there is none. That moves the dot only: the bend stays, and dragging the dot moves the bend by as much as the pointer moves. While an end is dragged only the two end dots show.

**Bending.** Dragging a dot between two points adds a bend there, and dragging a bend moves it. The first bend of an automatic arrow replaces the path Harnu had drawn. A bend released within 6 px, on screen, of the straight line between its neighbours is removed, and so is one that is double-clicked. An arrow holds at most 20 bends; at the limit the dots between bends are not shown.

**Moving a run.** When the drag starts, an arrow with no runs in the file takes the runs it is drawn with, less the first and the last, all with `moved: false`; they stay where they are from then on. The dragged run gets the pointer's `at` and `moved: true`. A run on the screen with no entry in the list (the first, the last or the only one of the path, a straight piece at a shape, or a run that joins two neighbours) gets one, at its place in the order of the path. Within 6 px, on screen, of the `at` of the next run the same way, on either side, it takes that `at`, the run between them goes, and the two become one entry with `moved: true`. For example, `h 100, v 300, h 180` with the first run dragged to 178 becomes `h 180, moved`. A double-click on the dot of a moved run takes it out of the list and the rest stays. When no moved run is left the whole list goes, and the arrow draws by its `line` again.

**Dragging the line itself**, away from any dot, bends the piece that was pressed, at that point, or moves the run that was pressed. It never unbinds an end. With 20 bends it does nothing. A press without a drag only selects.

**The label** stays at the share of the line where it was when the shaping began, and that share is stored in `labelAt`. An arrow with no label stores none. Removing the last bend or run keeps it, and "Automatic" clears it. While an end is dragged over blank board, an arrow with bends keeps going through them to the pointer.

**Click by click.** In the Arrow tool, a click on a shape without a drag starts an arrow. Each click after that ends it when a shape that accepts is in reach, by the rules of S-2; does nothing on a shape that refuses, or past 20 bends; and otherwise, on a line or a label too, adds a bend. A double-click on the first shape right away still opens its name, as today, and gives the arrow up. `Esc`, a double-click on blank board (with the bend its first click added), a switch of tool or the pane losing focus gives the arrow up. The whole arrow is one undo step.

**When something else changes:**

| what happens                                                      | bends                            | runs                             |
| ----------------------------------------------------------------- | -------------------------------- | -------------------------------- |
| one end's shape moves or is resized, by anyone                    | stay where they are on the board | stay where they are on the board |
| both ends' shapes move by the same amount in one step or one call | move with them                   | move with them                   |
| both move, by different amounts                                   | stay where they are on the board | stay where they are on the board |
| an end is moved to another shape                                  | stay                             | removed                          |
| the arrow is reversed, by the button or by a session              | stay, in the opposite order      | stay, in the opposite order      |
| the line is set to `straight` or `curve`                          | stay                             | removed                          |
| the line is set to `elbow`                                        | removed                          | stay                             |
| the line is set to `auto`, in the panel or by a session           | removed                          | removed                          |
| `draw_canvas` with `layout`                                       | removed from every arrow         | removed from every arrow         |

A session adding a step makes Harnu move other shapes to make room; the first three rows say what follows.

In the panel, an automatic arrow with bends shows "Curve" as its current line, and one with runs shows "Elbow". `layout` removes `labelAt` only from the arrows that lose bends or runs, and `draw_canvas` then answers `pathsReset`, the ids of those arrows, empty when there are none, so the session can tell the operator.

**A session** may send `path: { bends }` on `add_edge` and `update_edge`: up to 20 points of finite numbers, `null` to remove them; more points, or another kind of value, are `BAD_PROPS`. Setting bends removes runs. Within one op `source` and `target` apply first, then `style`, then `path`; so `line: 'auto'` with bends in one op leaves an automatic arrow with those bends. Bends on an arrow whose `line` is then `elbow` are `BAD_ARGS`. `runs` in `path` is an unknown key, refused as in S-3. The tool description says to leave bends to Harnu unless the operator asks for a path, or `problems` names an arrow, and warns that `layout` removes every path shaped by hand.

### S-7 · Next step from the keyboard

- depends-on: S-6
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/styles/main.css`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasArrowOverlay.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/i18n/*.json`, `docs/user/canvas.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`
- produces: next-step
- consumes: arrow-overlay
- gated-by: D-9
- acs: AC-27, AC-28

With one shape selected in Select, `Ctrl` (`⌘` on macOS) and an arrow key shows a ghost of the next shape in that direction, already joined by an arrow: the outline, the line and a 9 px head, 1.5 px in `--text-3` at 55%, with no fill. The same key again, with `Ctrl` still held, adds one more beside it, up to six. Another arrow key starts again in that direction. Releasing `Ctrl` makes them real, in one undo step, selects the first and opens its name for typing. `Esc`, or the pane losing focus, throws the ghosts away. It is the only gesture that makes a shape together with its arrow.

The new shape has the kind and size of the one it leaves, without its text, icon or style; from a diamond, a text, an image or a card it is a box of 160 × 56. The gap is 96 px in the direction of travel and 40 px between ghosts, and the row of ghosts is centred on the shape; the first is the topmost, or the leftmost. When a ghost would come within 8 px of any shape, the row steps further out by its own size in the direction of travel plus 40 px, up to 12 times. If there is still no room, the ghosts stay as they were before that press. A frame is not a shape to avoid, and a frame cannot start one. When the shape it leaves is in a frame, the new ones join that frame, which grows around them.

### S-8 · Put a step in the middle

- depends-on: S-7
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasArrowOverlay.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/i18n/*.json`, `src/main/canvas-path.ts`, `docs/user/canvas.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`
- produces: step-in-the-middle
- consumes: arrow-ends
- acs: AC-29

This, S-9 and S-10 were not in the page the operator tried. The test build of this package is their first try.

In Select, one shape with no arrows is dragged alone. While the pointer is within 8 px, on screen, of an arrow's line, that line, the nearest when there are several, draws in the accent colour at 2.5 px. Released there, the shape stays where it was dropped and becomes the middle step: the arrow keeps its id, label and style and now ends at the shape, and a new arrow with the same style and no label goes from the shape to the old end. The start head stays on the first arrow and the end head goes to the second, whose start has none; the first gets the default end head. Bends, runs, the label's place and `router` are removed. The shape joins no frame by this. A frame, or a shape that has any arrow, never lights a line.

### S-9 · Select everything connected

- depends-on: S-8
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/CanvasPropertiesPanel.vue`, `src/renderer/src/components/canvas/*.ts`, `src/renderer/src/i18n/*.json`, `docs/user/canvas.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`
- produces: —
- consumes: existing:canvas-pane
- acs: AC-31

With one shape or one arrow selected, "Select connected" in "Actions", which for a shape holds only that button, selects every shape and arrow that can be reached from it, following arrows both ways. It has no shortcut of its own: `Ctrl+Shift+A` belongs to the Approval Inbox. Frames are not selected. Moving the selection then moves every hand-made path in it, by the table of S-6.

### S-10 · Take a step out of the middle

- depends-on: S-9
- substrate: worktree
- files-may-touch: `design.md`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/composables/useCanvas*.ts`, `src/renderer/src/components/canvas/*.ts`, `docs/user/canvas.md`, `CHANGELOG.md`, `tests/canvas-*.test.ts`, `tests/e2e/ci/canvas-arrows.spec.ts`
- produces: —
- consumes: arrow-ends
- gated-by: D-6
- acs: AC-30

Deleting one selected shape with exactly one arrow in and one out, from and to two different shapes, joins its neighbours: the arrow in keeps its id, label and style and now ends where the arrow out ended, without its bends, runs or label place, and takes the end head of the arrow out. With any other count, with several things selected, or when the neighbours are already joined that way, it deletes as today. The Eraser and `remove_node` from a session never join.

## Acceptance criteria

"By hand" means with real pointer and keyboard events in the running pane. Every slice but S-1, which changes nothing the operator sees, also carries its `design.md`, user guide, changelog and, when a session can use it, `docs/harnu-features.md` changes; the repo's own gates check those.

| id    | statement                                                                                                                                                                                                                                                                                                                                                                               | proof                                                                                                                                                                                                                                                                                                      | refines/inherits | covers   |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | On the slice's branch, before its merge, every canvas test that existed passes, those in the real app included, and the change edits, renames and deletes no existing test file.                                                                                                                                                                                                        | script:npx vitest run tests/canvas tests/mcp-canvas tests/mcp-draw-canvas tests/mcp-export-canvas && npm run build && xvfb-run -a npm run e2e:ci -- canvas-tools canvas-look canvas-picture canvas-export && test -z "$(git diff --diff-filter=MDR --name-only origin/feat/canvas-arrows...HEAD -- tests)" | —                | R-9      |
| AC-32 | `DiagramPane.vue` has under 1,700 lines.                                                                                                                                                                                                                                                                                                                                                | test:tests/canvas-gestures.test.ts::the pane component stays small                                                                                                                                                                                                                                         | —                | R-9      |
| AC-2  | By hand, selecting an arrow with corners shows a dot on each end and no box, the line's colour and width do not change, and neither a saved picture nor an export has the dots.                                                                                                                                                                                                         | test:tests/e2e/ci/canvas-arrows.spec.ts::a selected arrow shows its dots                                                                                                                                                                                                                                   | —                | R-9      |
| AC-3  | By hand, each end of an arrow, dragged to 20 px outside another shape at zoom 0.5, 1 and 1.5, lights that shape and connects to it, also when both shapes are inside one frame; the arrow keeps its id, label, style and other end, and one undo puts it back.                                                                                                                          | test:tests/e2e/ci/canvas-arrows.spec.ts::moves either end                                                                                                                                                                                                                                                  | —                | R-2      |
| AC-4  | By hand, an end released on blank board, on an empty part of a frame, on the other end's shape, on a shape that would repeat an arrow, or outside the pane goes back, adds no undo step and creates nothing; over blank board the tip stays within 2 px of the pointer.                                                                                                                 | test:tests/e2e/ci/canvas-arrows.spec.ts::an end only connects                                                                                                                                                                                                                                              | —                | R-2      |
| AC-5  | By hand, the Arrow tool lights the shape in reach before the press, draws the real arrow with its head from the first move, joins two shapes on release and leaves nothing on blank board.                                                                                                                                                                                              | test:tests/e2e/ci/canvas-arrows.spec.ts::draws an arrow                                                                                                                                                                                                                                                    | —                | R-1      |
| AC-6  | An arrow is still removed by Delete, Backspace, the Eraser and with its shape (but for the case of S-10), each in one undo step.                                                                                                                                                                                                                                                        | test:tests/e2e/ci/canvas-arrows.spec.ts::removes an arrow                                                                                                                                                                                                                                                  | —                | R-1      |
| AC-7  | `update_edge` with `source`, `target` or both moves the ends and keeps the id, label, style and `props`; an unknown id is `UNKNOWN_ID`, a frame is `BAD_ARGS`, and then nothing is written.                                                                                                                                                                                             | test:tests/mcp-canvas-ops.test.ts::update_edge moves an end                                                                                                                                                                                                                                                | —                | R-8      |
| AC-8  | By hand, double-click and Enter open the text on the line; Enter keeps it, Esc cancels it, an empty text removes it with its stored place, also from an arrow whose label was in the saved file; a double-click 7 px off the line, on screen, writes too and places no text on the board; each is one undo step, survives Save and reopen, and the file's `label` is what is on screen. | test:tests/e2e/ci/canvas-arrows.spec.ts::writes on an arrow                                                                                                                                                                                                                                                | —                | R-3      |
| AC-9  | By hand, a label dragged on a selected and on an unselected arrow follows the line, never leaves it and moves no end; after another shape is moved, and after Save and reopen, it is on screen at the same share of the line.                                                                                                                                                           | test:tests/e2e/ci/canvas-arrows.spec.ts::slides the text                                                                                                                                                                                                                                                   | —                | R-4      |
| AC-10 | By hand, "Automatic text place" gives the label back to the router, is then disabled, and the arrow is saved exactly as before it was touched.                                                                                                                                                                                                                                          | test:tests/e2e/ci/canvas-arrows.spec.ts::gives the text back                                                                                                                                                                                                                                               | —                | R-4      |
| AC-11 | `path: { labelAt }` from a session sets the place, `null` removes it, and a value outside 0 to 1, of another kind or under an unknown key is refused with nothing written.                                                                                                                                                                                                              | test:tests/mcp-canvas-ops.test.ts::path labelAt                                                                                                                                                                                                                                                            | —                | R-8      |
| AC-12 | A board with none of the new keys, opened, with one node moved and saved, has every arrow in the file byte for byte as before; a wrong value in `props.path` draws as if absent and is still in the file after Save.                                                                                                                                                                    | test:tests/canvas-arrow-path.test.ts::old and odd files                                                                                                                                                                                                                                                    | —                | R-6      |
| AC-13 | Each of the six heads draws at the start and at the end, in the arrow's colour, in a dark and a light theme, in the pane, in the picture a session gets, in the PNG and in the SVG; an arrow with neither key draws today's head.                                                                                                                                                       | test:tests/e2e/ci/canvas-arrows.spec.ts::heads draw everywhere                                                                                                                                                                                                                                             | —                | R-5      |
| AC-14 | By hand, a head chosen in the popover applies to every selected arrow in one undo step; every button of the panel and the popover has a tooltip and a name and works with the keyboard.                                                                                                                                                                                                 | test:tests/e2e/ci/canvas-arrows.spec.ts::chooses heads                                                                                                                                                                                                                                                     | —                | R-5, R-9 |
| AC-15 | Reverse swaps `source` and `target` in the file, a plain arrow then points at the shape it left, a hand-placed label does not move on screen, it is one undo step, and it is disabled when the opposite arrow exists; a session swapping both ends gets the same file, also when the opposite arrow exists.                                                                             | test:tests/e2e/ci/canvas-arrows.spec.ts::reverses an arrow                                                                                                                                                                                                                                                 | —                | R-5, R-7 |
| AC-16 | A session sets `startHead` and `endHead` in `style`, the defaults leave no key in the file, `edgeStyle` lists both, and another value is `BAD_PROPS` with nothing written.                                                                                                                                                                                                              | test:tests/mcp-canvas-ops.test.ts::arrow heads                                                                                                                                                                                                                                                             | —                | R-8      |
| AC-17 | `straight`, `curve` and `elbow` each draw the path of S-5 for two shapes side by side, one above the other and diagonal, overlapping, from a box, an ellipse and a diamond, and an arrow from a shape to itself draws as today.                                                                                                                                                         | test:tests/canvas-arrow-path.test.ts::line types                                                                                                                                                                                                                                                           | —                | R-6      |
| AC-18 | On a board of 20 arrows, choosing each line and each head for one of them changes the route points of no other arrow.                                                                                                                                                                                                                                                                   | test:tests/canvas-arrow-path.test.ts::no other arrow moves                                                                                                                                                                                                                                                 | —                | R-6      |
| AC-19 | A session sets `line` in `style`, the default leaves no key, `edgeStyle` lists it, another value is `BAD_PROPS`, and `line: 'auto'` keeps `labelAt` and `router`.                                                                                                                                                                                                                       | test:tests/mcp-canvas-ops.test.ts::arrow line                                                                                                                                                                                                                                                              | —                | R-8      |
| AC-34 | By hand, "Automatic" on an arrow with a `line`, on one with only a `router` and on one with a stored label place gives back Harnu's path; after Save and reopen the file has none of the three keys.                                                                                                                                                                                    | test:tests/e2e/ci/canvas-arrows.spec.ts::chooses automatic                                                                                                                                                                                                                                                 | —                | R-6      |
| AC-35 | On one board with every kind of line and a label placed by hand, the picture a session gets, the PNG, the SVG and `problems` use the path and the label place on screen.                                                                                                                                                                                                                | test:tests/e2e/ci/canvas-arrows.spec.ts::the same path everywhere                                                                                                                                                                                                                                          | —                | R-6, R-8 |
| AC-20 | By hand, a bend is added from the middle dot and from the line itself, moved, removed by bringing it back and by double-click, each in one undo step; no end moves, and after Save and reopen the path is the same.                                                                                                                                                                     | test:tests/e2e/ci/canvas-arrows.spec.ts::bends an arrow                                                                                                                                                                                                                                                    | —                | R-6      |
| AC-21 | By hand, one run of a cornered automatic arrow is moved, joins the next parallel run within 6 px, and a double-click on a moved run gives it back, each in one undo step.                                                                                                                                                                                                               | test:tests/e2e/ci/canvas-arrows.spec.ts::moves a run                                                                                                                                                                                                                                                       | —                | R-6      |
| AC-22 | "Automatic" on an arrow with bends, and on one with moved runs, brings back the path and the label place Harnu had drawn, in one undo step, and leaves no `props.path` in the file.                                                                                                                                                                                                     | test:tests/e2e/ci/canvas-arrows.spec.ts::back to automatic                                                                                                                                                                                                                                                 | —                | R-6      |
| AC-23 | By hand, the rows of the table in S-6 that the operator can cause hold, for an arrow with bends and for one with moved runs.                                                                                                                                                                                                                                                            | test:tests/e2e/ci/canvas-arrows.spec.ts::when something else changes                                                                                                                                                                                                                                       | —                | R-6      |
| AC-24 | `path: { bends }` sets and clears bends; more than 20, a point that is not a finite number, and bends on an elbow are refused with nothing written; `line: 'auto'` and bends in one op leave the bends.                                                                                                                                                                                 | test:tests/mcp-canvas-ops.test.ts::path bends                                                                                                                                                                                                                                                              | —                | R-8      |
| AC-36 | The rows of the table in S-6 that a session can cause hold, for an arrow with bends and for one with moved runs, also when Harnu makes room for a new step.                                                                                                                                                                                                                             | test:tests/mcp-canvas-ops.test.ts::paths when something else changes                                                                                                                                                                                                                                       | —                | R-8      |
| AC-37 | The answer of `draw_canvas` with `layout` lists in `pathsReset` exactly the arrows that lost a hand-made path, and the file no longer has those paths.                                                                                                                                                                                                                                  | test:tests/mcp-draw-canvas-handler.test.ts::pathsReset                                                                                                                                                                                                                                                     | —                | R-8      |
| AC-38 | On the same board, bending one arrow and moving a run of one changes the route points of no other arrow.                                                                                                                                                                                                                                                                                | test:tests/canvas-arrow-path.test.ts::shaping moves no other arrow                                                                                                                                                                                                                                         | —                | R-6      |
| AC-25 | By hand, in the Arrow tool a click on a shape, two on blank board and one on another shape make one arrow with two bends in one undo step; Esc after the second click, and a double-click on the first shape, leave no arrow.                                                                                                                                                           | test:tests/e2e/ci/canvas-arrows.spec.ts::draws click by click                                                                                                                                                                                                                                              | —                | R-1, R-6 |
| AC-26 | With a label at a bend, a press on the label slides it and a press on the bend's dot moves the bend, and bending, writing and pressing Enter leaves the text where it was written.                                                                                                                                                                                                      | test:tests/e2e/ci/canvas-arrows.spec.ts::text and dots do not mix                                                                                                                                                                                                                                          | —                | R-3, R-4 |
| AC-33 | The end points, corners and control points of a path through bends and of one through runs are the ones S-6 defines, for the two shapes side by side, one above the other and diagonal, for a run inside and outside a shape's extent, for two neighbours the same way, and for a single run.                                                                                           | test:tests/canvas-arrow-path.test.ts::through bends and runs                                                                                                                                                                                                                                               | —                | R-6      |
| AC-27 | By hand, `Ctrl` and an arrow key, in each of the four directions, shows a ghost, a second press adds one, releasing `Ctrl` makes the shapes and arrows in one undo step with the first name open for typing, inside the frame of the shape they leave when it has one, and Esc makes nothing.                                                                                           | test:tests/e2e/ci/canvas-arrows.spec.ts::next step from the keyboard                                                                                                                                                                                                                                       | —                | R-7      |
| AC-28 | A ghost never comes within 8 px of a shape, and none shows when 12 steps find no room.                                                                                                                                                                                                                                                                                                  | test:tests/canvas-next-step.test.ts::keeps clear of shapes                                                                                                                                                                                                                                                 | —                | R-7      |
| AC-29 | By hand, a shape with no arrows dropped on a lit arrow becomes its middle step as S-8 says, in one undo step; released off the line, or with arrows of its own, it only moves.                                                                                                                                                                                                          | test:tests/e2e/ci/canvas-arrows.spec.ts::puts a step in the middle                                                                                                                                                                                                                                         | —                | R-7      |
| AC-30 | By hand, deleting a step with one arrow in and one out joins its neighbours as S-10 says, in one undo step; with two arrows in, with several things selected, with neighbours already joined, and with the Eraser it deletes as today.                                                                                                                                                  | test:tests/e2e/ci/canvas-arrows.spec.ts::takes a step out                                                                                                                                                                                                                                                  | —                | R-7      |
| AC-31 | By hand, "Select connected" on a shape, and on an arrow, selects exactly the shapes and arrows reachable both ways, and moving them moves their hand-made paths.                                                                                                                                                                                                                        | test:tests/e2e/ci/canvas-arrows.spec.ts::selects what is connected                                                                                                                                                                                                                                         | AC-23            | R-7      |

The operator also settles R-9 in the test build of each package. D-8, D-9 and D-10 record their answers.

## Open decisions

| id   | question                                                         | options                                                               | default                          | status                                        |
| ---- | ---------------------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------- | --------------------------------------------- |
| D-1  | What happens to an arrow released on blank board (R-2)?          | the end goes back; the next shape is created; it stays loose          | the end goes back                | resolved · the end goes back · 2026-12-29     |
| D-2  | What does the dot in the middle of a side do (R-2)?              | it only helps aim; it fixes the end to that side                      | it only helps aim                | resolved · it only helps aim · 2026-12-29     |
| D-3  | Where does a bend go when one of its shapes moves (R-6)?         | it stays on the board; it follows the shapes                          | it stays on the board            | resolved · it stays on the board · 2026-12-29 |
| D-4  | What happens to a bend when an end moves to another shape (R-6)? | it stays, and "Automatic" clears it; it is removed                    | it stays                         | resolved · it stays · 2026-12-29              |
| D-5  | Who makes a new shape from an arrow (R-7)?                       | only `Ctrl` and an arrow key; also a release on blank board           | only the keyboard                | resolved · only the keyboard · 2026-12-29     |
| D-6  | Does deleting the step in the middle join its neighbours (R-7)?  | yes, as S-10 says; no, the arrows go with it, as today                | yes                              | open                                          |
| D-7  | When does the work reach `main` (R-10)?                          | once, after the operator tried all three packages; package by package | once                             | resolved · once · 2026-12-29                  |
| D-8  | Is the first package good in the test build (R-10)?              | yes; changes first                                                    | S-5 waits                        | open                                          |
| D-9  | Is the second package good in the test build (R-10)?             | yes; changes first                                                    | S-7 waits                        | open                                          |
| D-10 | Is the third package good in the test build (R-10)?              | yes; changes first                                                    | the pull request to `main` waits | open                                          |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                                                                         | by                 |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| 2026-12-30 | amendment | "What a press takes": the text of an arrow that lies under a shape takes the press only up to 12 px on screen inside the shape's outline; further in, the shape does. Without it a hidden text took a press at the centre of a shape.                                                                                                | the leader session |
| 2026-12-31 | amendment | The operator tests once, at the end of all the work, in one final test build. D-8 and D-9 no longer hold S-5 and S-7 back, and the test builds after S-4 and S-6 are dropped. D-10 still holds the pull request to main. D-6 is answered yes, its default, under the operator's standing acceptance of the leader's recommendations. | the leader session |
