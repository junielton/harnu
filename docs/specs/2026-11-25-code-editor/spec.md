---
status: approved
tier: large
---

# VS Code-style editing in the file pane

## Problem

The file pane (`MarkdownPane.vue`) opens and edits any UTF-8 text file: notes, the files the
Browse files tree opens with its "View file" eye, files an agent hands over with `open_file`.
Its edit mode is a raw `<textarea>` (`MarkdownPane.vue:839`), so it has one caret, no line
operations, no search and no syntax colors. View mode renders `.md`/`.markdown` as prose and
every other file as plain monospace text (`<pre class="plain-text-view">`), so a `.vue`, `.php`
or `.json` reads as an uncolored wall of text.

The operator asked for this in one conversation (2026-11-25). The request, atomized:

- R-1 Hold `Ctrl+Shift+Down` (or Up) to add more typing locations, like VS Code.
- R-2 Get the other VS Code typing features too (line moves, select next occurrence, search
  and replace, and so on).
- R-3 Open a `.php` or `.vue` file and see it colored.
- R-4 Edit those files like a mini VS Code.
- R-5 The Browse files tree ("View file") benefits from all of it.
- R-6 The editor library must be MIT licensed (Harnu is open source).

## Goals

- G-1 In edit mode, every text file gets a CodeMirror 6 editor with VS Code keybindings,
  including multiple cursors.
- G-2 Code files show syntax colors in both view and edit mode, the language picked from the
  file extension.
- G-3 Nothing the pane does today regresses: save, dirty tracking, the unsaved-changes dialog,
  the stale-on-disk banner, the draft cache, prose and lesson rendering for Markdown.

**Non-goals:**

- NG-1 No language intelligence: no LSP, no symbol autocomplete, no go-to-definition, no
  diagnostics (R-4). A separate scout card may assess an LSP client later.
- NG-2 No minimap, command palette, Emmet or Vim mode (R-2).
- NG-3 Other textareas in the app (card modals, dialogs, Scheduler prompt field) keep their
  current controls (R-1).
- NG-4 Markdown view mode keeps rendering prose through `MarkdownRenderer`; it does not
  become a highlighted source view (R-3).
- NG-5 No change to which files the pane may open or write (the confined read/write IPC and
  its binary sniff are untouched) (R-5).

**Anti-goals:** the renderer's initial bundle grows by one chunk per language; a global Harnu
shortcut silently stops working while the editor has focus; any color outside the `themes.css`
tokens; an unsaved draft lost on pane recycle, close or quit.

## Slices

### S-1 · CodeMirror editor core in edit mode

Replace the `<textarea>` with a CodeMirror 6 editor wrapped in its own component. Plain text
only (no language yet). VS Code keymap, multiple cursors, search panel, token theme, all the
pane's existing state wired through.

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/components/MarkdownPane.vue`, `src/renderer/src/components/CodeEditor.vue`, `src/renderer/src/lib/code-editor/**`, `src/renderer/src/styles/themes.css`, `design.md`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `package.json`, `package-lock.json`, `tests/markdown-pane-edit.test.ts`, `tests/markdown-pane-store.test.ts`, `tests/code-editor-*.test.ts`, `CHANGELOG.md`, `docs/user/notes.md`, `docs/user/folders-and-worktrees.md`, `docs/specs/2026-11-25-code-editor/spec.md`
- produces: code-editor
- consumes: existing:markdown-pane-edit-state
- gated-by: D-1, D-3
- acs: AC-1, AC-2, AC-3, AC-4, AC-5, AC-6, AC-7, AC-8, AC-9, AC-10, AC-11, AC-12

### S-2 · Languages by extension

Pick a CodeMirror language from the file extension and load it lazily, add syntax-highlight
tokens to `design.md` §9 and `themes.css` for every theme, turn on folding and auto-close for
code files.

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/renderer/src/components/CodeEditor.vue`, `src/renderer/src/lib/code-editor/**`, `src/renderer/src/styles/themes.css`, `design.md`, `package.json`, `package-lock.json`, `tests/code-editor-*.test.ts`, `CHANGELOG.md`, `docs/user/notes.md`
- produces: code-editor-languages
- consumes: code-editor
- gated-by: D-2
- acs: AC-13, AC-14, AC-15, AC-16, AC-17, AC-18

### S-3 · Highlighted view mode for code files

Replace the plain `<pre>` view of non-prose files with the same highlighting, read-only.
Markdown view mode is untouched.

- depends-on: S-2
- substrate: worktree
- files-may-touch: `src/renderer/src/components/MarkdownPane.vue`, `src/renderer/src/components/CodeEditor.vue`, `src/renderer/src/lib/code-editor/**`, `design.md`, `tests/markdown-pane-*.test.ts`, `tests/code-editor-*.test.ts`, `CHANGELOG.md`, `docs/user/folders-and-worktrees.md`
- produces: —
- consumes: code-editor-languages
- gated-by: D-4
- acs: AC-19, AC-20, AC-21

## Acceptance criteria

| id    | statement                                                                                                                                                                                                                                                                                                                 | proof                                                                                         | refines/inherits | covers   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------- | -------- |
| AC-1  | Edit mode of every text file (not only `.md`) mounts a CodeMirror 6 editor; no `<textarea>` remains in the pane.                                                                                                                                                                                                          | test:tests/markdown-pane-edit.test.ts::edit mode mounts the code editor                       | —                | R-1, R-4 |
| AC-2  | Every added runtime dependency is MIT licensed, listed in the PR with its license.                                                                                                                                                                                                                                        | test:tests/code-editor-licenses.test.ts::every codemirror and lezer package is MIT            | —                | R-6      |
| AC-3  | `Ctrl+Shift+Down` / `Ctrl+Shift+Up` add a cursor on the line below / above; `Ctrl+Alt+Down` / `Up` do the same.                                                                                                                                                                                                           | test:tests/code-editor-keymap.test.ts::adds a cursor below and above                          | —                | R-1      |
| AC-4  | `Alt+click` adds a cursor and `Alt+drag` makes a rectangular selection.                                                                                                                                                                                                                                                   | capture:/markdown-pane@multi-cursor                                                           | —                | R-1      |
| AC-5  | Text typed with several cursors lands at every cursor; `Esc` collapses back to one cursor.                                                                                                                                                                                                                                | test:tests/code-editor-keymap.test.ts::types at every cursor                                  | —                | R-1      |
| AC-6  | `Ctrl+D` selects the next occurrence and `Ctrl+Shift+L` selects all occurrences.                                                                                                                                                                                                                                          | test:tests/code-editor-keymap.test.ts::select next and all occurrences                        | —                | R-2      |
| AC-7  | `Alt+Up/Down` moves the line, `Shift+Alt+Up/Down` copies it, `Ctrl+Shift+K` deletes it, `Tab` / `Shift+Tab` indent and outdent.                                                                                                                                                                                           | test:tests/code-editor-keymap.test.ts::line operations                                        | —                | R-2      |
| AC-8  | `Ctrl+F` opens a search and replace panel (regex toggle included), styled with §9 tokens and with its labels through i18n in `en.json` and `pt-BR.json`.                                                                                                                                                                  | capture:/markdown-pane@search-open                                                            | —                | R-2      |
| AC-9  | Save (`Ctrl+S` and the Save button), dirty tracking, the unsaved-changes dialog, the stale-on-disk banner, undo/redo and the draft-cache restore behave exactly as before; every existing test in `markdown-pane-edit.test.ts` and `markdown-pane-store.test.ts` passes, adapted only where it reached into the textarea. | script:npx vitest run tests/markdown-pane-edit.test.ts tests/markdown-pane-store.test.ts      | —                | R-4      |
| AC-10 | The editor uses `--font-mono` 12px/1.6 and only `themes.css` tokens (no raw colors), and recolors live when the theme changes.                                                                                                                                                                                            | capture:/markdown-pane@theme-switch                                                           | —                | R-4      |
| AC-11 | Every Harnu shortcut is audited against the editor keymap; the PR carries the table (key, Harnu action, CodeMirror action, who wins with the editor focused), and `design.md` §6 Markdown pane records it. No Harnu shortcut that must work everywhere is swallowed by the editor.                                        | record:design                                                                                 | —                | R-1, R-2 |
| AC-12 | The renderer's initial bundle grows by no more than the core editor; the PR states the size before and after.                                                                                                                                                                                                             | script:npm run build                                                                          | —                | R-4      |
| AC-13 | The language is picked from the extension by a pure function with a table: Markdown, JS/TS (incl. JSX/TSX), Vue, PHP, JSON, CSS/SCSS, HTML, Python, SQL, YAML, Rust. An unknown extension gets plain text with every editing key still working.                                                                           | test:tests/code-editor-languages.test.ts::maps extensions to languages                        | —                | R-3      |
| AC-14 | Each language is a dynamic import in its own chunk, loaded the first time a file of that language opens.                                                                                                                                                                                                                  | script:npm run build                                                                          | AC-12            | R-3      |
| AC-15 | In a `.vue` file the `<template>`, `<script lang="ts">` and `<style>` blocks are each highlighted in their own language.                                                                                                                                                                                                  | capture:/markdown-pane@vue-file                                                               | —                | R-3      |
| AC-16 | A `.php` file mixing HTML and PHP highlights both.                                                                                                                                                                                                                                                                        | capture:/markdown-pane@php-file                                                               | —                | R-3      |
| AC-17 | Syntax colors come from new tokens declared in `design.md` §9 and defined in `themes.css` for every theme.                                                                                                                                                                                                                | record:design                                                                                 | AC-10            | R-3      |
| AC-18 | Code files get code folding and auto-close of brackets, quotes and tags.                                                                                                                                                                                                                                                  | test:tests/code-editor-languages.test.ts::code files fold and auto-close                      | —                | R-4      |
| AC-19 | View mode of a non-prose file shows the same highlighting read-only, replacing the plain `<pre>`; text stays selectable and copyable.                                                                                                                                                                                     | capture:/markdown-pane@code-view                                                              | —                | R-3, R-5 |
| AC-20 | Opening a `.vue`, a `.php` and a `.json` from the Browse files tree's "View file" eye shows highlighted view mode; switching to edit keeps the colors and the multi-cursor keys.                                                                                                                                          | capture:/explorer@view-file-vue                                                               | AC-19            | R-5      |
| AC-21 | Markdown view mode (prose and lesson mode) is byte-for-byte unchanged.                                                                                                                                                                                                                                                    | test:tests/markdown-pane-edit.test.ts::opens an existing file in VIEW mode (prose, no editor) | —                | R-3      |

## Open decisions

| id  | question                                                                                        | options                                                                                | default                                                                             | status   |
| --- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | -------- |
| D-1 | Do long lines wrap in the editor? (R-4)                                                         | always wrap; wrap prose (`.md`, `.txt`), no wrap for code; a toggle in the header      | wrap prose, no wrap for code                                                        | resolved |
| D-2 | Line numbers in the gutter? (R-4)                                                               | none; code files only; every file                                                      | code files only                                                                     | resolved |
| D-3 | When the editor has focus and a key is bound by both Harnu and the editor, who wins? (R-1, R-2) | editor always; editor only for editing keys, Harnu for pane and app keys; Harnu always | editor for editing keys, Harnu for pane and app keys (Ctrl+S stays the pane's save) | resolved |
| D-4 | How is the read-only code view rendered? (R-3)                                                  | a read-only CodeMirror instance; a static highlighted render (Lezer tree to spans)     | a read-only CodeMirror instance                                                     | resolved |

## Amendments · Deviations

| date       | kind      | what changed                                                                                                                                                                                                                                                                    | by           |
| ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| 2026-12-01 | amendment | Approved. D-1 to D-4 resolved with their defaults. Delivered as mission mnt-c6577bd2 on the integration branch `feat/code-editor`, slices stacked S-1, S-2, S-3.                                                                                                                | orchestrator |
| 2026-12-02 | deviation | AC-21 proof test renamed by S-1: `... (prose, no textarea)` became `... (prose, no editor)`, since no textarea remains. Proof cell updated, statement unchanged.                                                                                                                | orchestrator |
| 2026-12-02 | deviation | S-2 uses nine dedicated `--color-syntax-*` tokens (AC-17) instead of ADR-0011's ANSI-derived highlighting, because the ANSI mapping measures 2.2 to 3.7:1 on light themes, below 4.5:1. ADR-0011 is not edited; whether to amend it is the operator's call.                     | orchestrator |
| 2026-12-02 | deviation | The index chunk grew +72,675 B raw over S-1 after S-2: shared `@codemirror/language` and `@lezer` code plus eager highlight and fold code cannot split from the index (no language pack and no `@codemirror/autocomplete` in it). Accepted by the leader under AC-12 and AC-14. | orchestrator |
| 2026-12-02 | deviation | Unknown extensions get line numbers and folding but no auto-close; auto-close loads with a known code language.                                                                                                                                                                 | orchestrator |
| 2026-12-02 | deviation | S-3 changed the editor scrollbars to the themed `.scrollable` style (edit mode too), outside its ACs. Accepted.                                                                                                                                                                 | orchestrator |
| 2026-12-02 | deviation | Follow-ups carded: T843 (extension themes have no syntax colors) and BUG-311 (selected text turns white in the editor).                                                                                                                                                         | orchestrator |
