# Tabs shell S-5 · Draw sessions as tab groups — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan
> task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The session area becomes the tab layout of the folder on screen: groups split right and down,
resize by their dividers, keep a minimum of 280px by 160px, come back per folder and after a restart, and a
closed session tab leaves its session running. The Topbar and the helper stack on the right stay; session
tuck and the split orientation setting go.

**Architecture:** The layout model and its store are S-1 (`lib/tab-layout.ts`, `stores/tabs.ts`); every
change goes through their pure operations. The session hosts are S-2 (`lib/session-host.ts`): each group is
one host, keyed by folder and group, so a session moves between groups without a restart and a folder that
leaves the screen detaches its sessions without disposing them. A small wiring module (`lib/tab-sync.ts`)
keeps the selection and the layout in step: a sidebar click on a session opens or focuses its tab in the
folder's active group; a click on a folder with tabs shows them (D-3) and selects the session its active
group shows; closing a session tab selects the session tab used before, or the folder (Folder View fills an
empty layout). Three components draw it: `TabLayout.vue` (the split tree and its dividers, recursive),
`TabGroup.vue` (one strip and its body: the session host, or the cloud panel) and `TabStrip.vue` (the tabs,
the split button). A hidden boot host (`MAIN_PANE_ID`, shows nothing) stays mounted so background boots
always have a host to open into (BUG-103), and the active group's host is the primary one.

**Tech Stack:** Vue 3, Pinia, Tailwind v4 tokens, Vitest (jsdom), Playwright `_electron` under xvfb.

**Spec:** `docs/specs/2026-12-02-tabs-shell/spec.md` (Behaviour → Tabs, Splits and sizes, Saved layout, The
focused session; slice S-5; AC-18 to AC-23). ADR `docs/adr/0027-tab-layout-per-folder.md`. Mockup screen
`shell` state `default`, parts `tab-strip` and `tab-group` (`docs/design/tabs-shell/`).

## What S-5 draws, and what it leaves to later slices

| In S-5                                                                            | Later                                                                |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Session tabs (Claude sessions and the folder terminals of the sidebar)            | Side panes as tabs (S-6)                                             |
| Split right, Shift+split down, refused with a notice under 280px by 160px         | `+` and the dots of the strip and their menus (S-10)                 |
| Dividers drag, double click resets; never under the minimum                       | Mission pill in the tab, rename by double click (S-10)               |
| Close: a session tab keeps its session; after a close the tab used before shows   | Tab drag, tab shortcuts, reopen closed tab, tab menu (S-11)          |
| Maximize: double click on the empty strip and `pane.toggleMaximize` in a group    | Tab count in the sidebar, footer focus (S-9)                         |
| Saved layout per folder, restored after a restart when the folder is opened again | Agent tabs and the "new" mark (S-7)                                  |
| Strip scrolls past the minimum tab width, the active tab stays in view            | F6 over every group is S-11 (AC-42); S-5 puts the groups in the ring |
| Session tuck, the split orientation setting, its Topbar button and keys removed   |                                                                      |

The `+` and the dots are not drawn in S-5: a button with no menu behind it is worse than none. The capture
of AC-18 is compared on the parts `tab-strip` and `tab-group`, and the report says which items of the
approved strip arrive in S-10.

## Files

| File                                                                                                                                                                                                                                                                   | Change                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/renderer/src/lib/tab-groups.ts` (new)                                                                                                                                                                                                                             | Pure helpers: host id of a group, the session a group shows, minimum size of a subtree, ratio clamp for a divider, the session to select after a close. |
| `src/renderer/src/lib/tab-sync.ts` (new)                                                                                                                                                                                                                               | `installTabSync()`: selection → layout and layout → selection; `closeTabOf(folder, tabId)`; `splitGroupOf`.                                             |
| `src/renderer/src/stores/tabs.ts`                                                                                                                                                                                                                                      | `loaded(folder)`, the maximized group per folder (in memory).                                                                                           |
| `src/renderer/src/lib/session-host.ts`                                                                                                                                                                                                                                 | `setHostPrimary(hostId, primary)`: the active group is the host boots open into and that takes the focus.                                               |
| `src/renderer/src/components/TerminalPane.vue`                                                                                                                                                                                                                         | A `primary` prop, watched.                                                                                                                              |
| `src/renderer/src/components/TabLayout.vue` (new)                                                                                                                                                                                                                      | The split tree: groups and dividers, recursive; the maximized group over the others.                                                                    |
| `src/renderer/src/components/TabGroup.vue` (new)                                                                                                                                                                                                                       | Strip + body; the body is the session host, the cloud panel, or empty.                                                                                  |
| `src/renderer/src/components/TabStrip.vue` (new)                                                                                                                                                                                                                       | Tabs (glyph, title, close with its space at rest), the split button; scroll; double click maximizes.                                                    |
| `src/renderer/src/App.vue`                                                                                                                                                                                                                                             | The session island holds `TabLayout`; covers as today; tuck and orientation code removed.                                                               |
| `src/renderer/src/lib/pane-ring.ts`                                                                                                                                                                                                                                    | The ring takes the group regions in place of the one main region.                                                                                       |
| Tuck and orientation: `SessionTuckStrip.vue`, `lib/session-tuck.ts`, `lib/split-orientation.ts` (what is unused), `stores/helpers.ts`, `stores/layout.ts`, `stores/settings.ts`, `SettingsDialog.vue`, `Topbar.vue`, `HelperStack.vue`, `src/main/keybindings-core.ts` | Removed with their tests, keys, i18n strings and `design.md` sections.                                                                                  |
| `design.md`                                                                                                                                                                                                                                                            | §6 "Tab strip", "Tab group", "Group divider"; tuck and orientation sections removed.                                                                    |
| `src/renderer/src/i18n/en.json`, `pt-BR.json`                                                                                                                                                                                                                          | Strip strings (close, split, split refused, tab list).                                                                                                  |
| `docs/user/sessions.md`, `CHANGELOG.md`                                                                                                                                                                                                                                | The tab groups, closing, splitting, maximizing, the saved layout.                                                                                       |

## Order of the work

1. [ ] This plan, committed.
2. [ ] AC-21 red: `tests/tab-close.test.ts::closing a session tab keeps the session` against the faked PTY
       bridge of `tests/session-host.test.ts`. Green: `lib/tab-groups.ts`, `lib/tab-sync.ts`.
3. [ ] The components and App wiring (`TabLayout`, `TabGroup`, `TabStrip`, the boot host, the primary host),
       with unit tests for the pure helpers (`tests/tab-groups.test.ts`).
4. [ ] AC-19, AC-20, AC-22, AC-23 red: `tests/e2e/ci/tab-groups.spec.ts`, its four tests run against the
       build of step 2 (before the components) and fail; green after step 3 and each fix.
5. [ ] Remove session tuck and the split orientation setting (tests, keys, settings, i18n, design.md).
6. [ ] `design.md`, `docs/user/`, `CHANGELOG.md`.
7. [ ] Capture `shell@default` at 1280 and 1600, both themes (AC-18); mockup QA; alignment audit; evidence
       README in `.harnu/evidence/mnt-6272efef/stp-8/`.
8. [ ] `npm run typecheck`, `npm run lint`, `npm run build`, the local pipeline, the new e2e spec; push;
       `.harnu/REPORT.md`; report to the leader.

## The test of each criterion

| AC    | Proof                                                                          | What the test does                                                                                                                                                                                                                                                                       |
| ----- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AC-18 | capture `shell@default`                                                        | Built app, neutral folders, two groups (`session*, session, terminal` and one session), 1280 and 1600, dark and light; compared with the mockup's `tab-strip` and `tab-group` parts.                                                                                                     |
| AC-19 | `tests/e2e/ci/tab-groups.spec.ts::splits both ways and keeps the minimum size` | Split right, then Shift+split down; drag each divider far past the edge: every group stays ≥ 280px wide and ≥ 160px tall; a split of a group too small is refused with the notice and changes nothing.                                                                                   |
| AC-20 | `…::each folder gets its layout back`                                          | Folder A: two groups, a resized divider, active tabs chosen; folder B: one group. Switch A → B → A: each has its own groups. Restart the app on the same `HOME`: open A, the groups, order, ratio and active tabs are back; the stub `claude` log shows only the shown sessions resumed. |
| AC-21 | `tests/tab-close.test.ts::closing a session tab keeps the session`             | Show a session in a group host, close its tab: the tab is gone, no `ptyDestroy`, the terminal keeps printing; select its row again: the tab is back in the active group and the same terminal (no second `ptyCreate`) holds all its output.                                              |
| AC-22 | `…::hover moves nothing in the strip`                                          | Measure every item of a strip (tabs' glyph, title, close; split button) at rest and with the pointer on each tab: no box moves; every item's centre is within 0.75px of the strip's centre line; the close button is 16px wide at rest.                                                  |
| AC-23 | `…::a full strip scrolls`                                                      | Twelve session tabs in one group: the tab list scrolls (scrollWidth > clientWidth), the active tab is inside the visible part, and the split button keeps its position after scrolling and after focusing the last tab.                                                                  |

## Risks

- **A session started twice.** A tab move or a folder switch must only change which host asks for a
  session; `session-host.ts` already keeps one terminal per session. The AC-21 test checks `ptyCreate` once.
- **Background boots with no host.** The hidden boot host (`MAIN_PANE_ID`, shows nothing) stays mounted, so
  a boot never waits for a folder to be opened (BUG-103).
- **Parking a covered session.** Groups under a maximized group or a takeover stay mounted and pass
  `covered: true`, so their sessions stay on screen (AC-7) but are not visible.
- **Selection loops.** The sync writes the layout only when the session is not already the focused tab of
  the active group, and writes the selection only when it differs.
- **Old tests pinning the single main pane** (`terminal-pane-always-mounted`, `app-dividers`, `pane-ring`):
  updated to the group hosts, never weakened.
- **Live checks** run in a second isolated instance (built app, xvfb, throwaway `HOME`), never in the
  operator's Harnu. At most 5 cores: `nice -n 19`, vitest `--maxWorkers=2`.
