---
status: draft
tier: medium
---

# Export a canvas board as PNG or animated SVG

## Problem

A board can only be looked at inside Harnu. To put one in a pull request, a document or a chat, the
operator takes a screenshot of the window, and an arrow that moves (`motion: flow`) is lost. Harnu
already builds a PNG of a board off screen (`src/renderer/src/lib/canvas-picture.ts`), but only as a
block in the answer of `draw_canvas` and `view_canvas`: no file is written and the operator cannot
reach it.

- R-1 The operator can copy a board as an image, or save it as a PNG, from the canvas pane.
- R-2 The operator can save a board as an SVG whose moving arrows still move outside Harnu.
- R-3 A session can write the same two files, so a board can go into a pull request.

What this work does not do: GIF or video; a transparent background; exporting only the selection from
the pane; SVG files made for editing in a drawing tool; any change to how a board draws, to
`draw_canvas` or `view_canvas`, or to the bundled `canvas` skill.

It is stacked on the well-drawn boards work (`docs/specs/2026-12-22-canvas-map/spec.md`, pull request
#663) and reaches `main` only after it.

**The three ways out of the pane.** One icon button in the pane header, "Export board", before
"Reload", opens a menu: "Copy image", "Save PNG…" and "Save animated SVG…". Save uses the system's
save dialog and proposes the board's name. The export is the whole board as the pane shows it now,
unsaved edits included, in the current theme with its solid background, with no toolbar, selection,
ports or dot grid. It never writes the board file and never marks it as changed.

**The verb.** `export_canvas({ folder, path?, format, ids?, out? })`, `format` being `png` or `svg`.
`path` follows `view_canvas`. It exports the saved file. With no `out` the file goes to an `exports`
folder next to the board, named after it (`exports/<board>.png`); an `out` is a path inside the folder
that ends in the format's extension. A file already at that place is replaced. It answers `path`,
`format`, `bytes`, `width`, `height` and `scale`. It is a new verb because `view_canvas` promises to write nothing and
is open to read-only automations; `export_canvas` is not open to them.

**Size.** An export is for people, so it is sharper than the picture a session gets: 2 image pixels per
board unit, less only when a side would pass 8,192 px.

**A file that stands alone.** The SVG holds everything it needs: colours resolved from the theme, the
animation with its reduced-motion rule, images as data. It has no script, no link to another file or
address, and no path of this computer. The app's font is not in every computer, so each line of text
carries its measured width (`textLength`) and stays inside its shape with another font.

## Slices

### S-1 · PNG from the pane and from a session

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/lib/canvas-picture.ts`, `src/renderer/src/lib/canvas-export*.ts`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/components/CanvasExportMenu.vue`, `src/renderer/src/components/canvas/canvas-problems.ts`, `src/renderer/src/stores/command-router.ts`, `src/renderer/src/App.vue`, `src/renderer/src/i18n/*.json`, `src/main/canvas-export*.ts`, `src/main/index.ts`, `src/main/mcp/**`, `src/main/scheduler-core.ts`, `src/preload/index.ts`, `tests/**`, `design.md`, `CLAUDE.md`, `CHANGELOG.md`, `docs/harnu-features.md`, `docs/user/*.md`
- produces: board-export
- consumes: existing:canvas-picture
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6

### S-2 · Animated SVG from both

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/renderer/src/lib/canvas-picture.ts`, `src/renderer/src/lib/canvas-export*.ts`, `src/renderer/src/components/DiagramPane.vue`, `src/renderer/src/components/CanvasExportMenu.vue`, `src/renderer/src/i18n/*.json`, `src/main/canvas-export*.ts`, `src/main/mcp/**`, `src/preload/index.ts`, `tests/**`, `design.md`, `CHANGELOG.md`, `docs/harnu-features.md`, `docs/user/*.md`
- produces: —
- consumes: board-export
- acs: AC-7, AC-8, AC-9, AC-10

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                         | proof                                                                         | refines/inherits | covers   |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | "Save PNG…" in the pane's Export menu writes a PNG of the whole board as shown, unsaved edits included, with no toolbar, selection, ports or dot grid; the board file and its unsaved state do not change.                        | test:tests/e2e/ci/canvas-export.spec.ts::saves a PNG of the board as shown    | —                | R-1      |
| AC-2  | "Copy image" puts the same picture on the clipboard, and the operator is told it worked or why it did not.                                                                                                                        | test:tests/e2e/ci/canvas-export.spec.ts::copies the board as an image         | —                | R-1      |
| AC-3  | The Export button and menu work with the mouse and the keyboard, are named, follow the header's other buttons in a dark and a light theme, and are disabled on an empty board.                                                    | test:tests/e2e/ci/canvas-export.spec.ts::the export menu                      | —                | R-1, R-2 |
| AC-4  | An exported PNG has 2 pixels per board unit, and less only when a side would pass 8,192 px; the picture sessions get from `draw_canvas` and `view_canvas` keeps its size.                                                         | test:tests/canvas-export.test.ts::sizes an export                             | —                | R-1      |
| AC-5  | `export_canvas` with `png` writes the file next to the board or at `out`, creates the folder, replaces an earlier export and answers `path`, `format`, `bytes`, `width`, `height` and `scale`; `ids` limits it to those nodes.    | test:tests/mcp-export-canvas.test.ts::writes the export                       | —                | R-3      |
| AC-6  | It refuses, writing nothing: an `out` outside the folder also through a symlink, in `.git` or in project memory, or with the wrong extension; an empty board; an unknown id; no window; a blocked folder; a read-only automation. | test:tests/mcp-export-canvas.test.ts::refuses and writes nothing              | —                | R-3      |
| AC-7  | "Save animated SVG…" writes a file that, shown as an image in a plain browser page, looks like the pane, and its `flow` arrows move there and stand still under reduced motion.                                                   | test:tests/e2e/ci/canvas-export.spec.ts::the SVG moves outside Harnu          | —                | R-2      |
| AC-8  | The SVG stands alone: no script or event handler, no reference outside the file, no `var()`, no path of the computer; images on the board are inside it; it is valid XML also with control characters in a label.                 | test:tests/e2e/ci/canvas-export.spec.ts::the SVG stands alone                 | —                | R-2      |
| AC-9  | Shown with a much wider font in place of the app's, every label, subtitle, frame name and arrow label of the SVG stays as wide as it was drawn.                                                                                   | test:tests/e2e/ci/canvas-export.spec.ts::text keeps its width in another font | —                | R-2      |
| AC-10 | `export_canvas` with `svg` writes the same kind of file, under the rules of AC-5 and AC-6.                                                                                                                                        | test:tests/mcp-export-canvas.test.ts::writes an SVG                           | AC-5             | R-3      |

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
