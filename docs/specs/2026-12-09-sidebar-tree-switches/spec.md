---
status: approved
tier: medium
---

# Sidebar tree switches: deeper indent and a Worktrees group

## Problem

The sidebar tree on `main` (2026-12-09) has two readability problems, explored in the mockup at
`docs/design/sidebar-tree-switches/` (open `screens/shell.html`, then the gear in the sidebar dock):

1. Checkouts and their sessions sit close to the folder ring, so the tree reads flat. The mockup
   settled on +4 px for both, with the tree guide and the session bar following them.
2. A repo with many worktrees buries `main` under a long list: every `card/...` checkout, the
   "N idle worktrees" row and the Shelved section all sit at the same level as `main`. The
   mockup folds them under one "WORKTREES · N" row, and that row's rail says when something
   inside needs the operator.

Each change is a proposal the operator wants to try before it becomes the default, so each one
ships as a switch, off by default, in a new **Settings → Sidebar** tab. With every switch off the
sidebar is byte-for-byte what `main` renders today.

Request atoms:

- R-1 Add 2 px of indent to the checkout rows, then 2 px more (+4 px in all).
- R-2 The sessions under a checkout follow the checkout's indent.
- R-3 The session hover and selected bar sits on top of the tree guide.
- R-4 Under `main`, a chevron row with a label groups every other worktree, the idle ones and Shelved included.
- R-5 The chevron lines up with the checkout icon; the group's children get no extra indent.
- R-6 When a session inside the group failed or needs input, the group row's bar shows it.
- R-7 Everything above is an opt-in switch, off by default, inside a settings menu.

**Non-goals:**

- NG-1 No change to the folder header, the session row content or the Shelved section's own rows (R-4).
- NG-2 No per-folder override: the switches are global (R-7).
- NG-3 No new indent value besides +4 px; density presets keep their own row heights (R-1).

## Slices

### S-1 · Add the Sidebar settings tab and the deeper indent

- depends-on: —
- substrate: worktree
- files-may-touch: `src/renderer/src/stores/settings.ts`, `src/renderer/src/components/SettingsDialog.vue`, `src/renderer/src/components/SidebarTreeFolder.vue`, `src/renderer/src/components/SidebarFolder.vue`, `src/renderer/src/components/sidebar-density.ts`, `src/renderer/src/styles/main.css`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CHANGELOG.md`, `docs/user/settings.md`, `tests/**`
- produces: sidebar-settings-tab
- consumes: existing:settings-store
- acs: AC-1, AC-2, AC-3, AC-4

### S-2 · Group worktrees under main with a state rail

- depends-on: S-1
- substrate: worktree
- files-may-touch: `src/renderer/src/components/SidebarTreeFolder.vue`, `src/renderer/src/components/SidebarShelvedSection.vue`, `src/renderer/src/lib/worktree-group.ts`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/stores/settings.ts`, `src/renderer/src/components/SettingsDialog.vue`, `src/renderer/src/styles/main.css`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `design.md`, `CHANGELOG.md`, `docs/user/settings.md`, `docs/user/folders-and-worktrees.md`, `tests/**`
- produces: worktree-group
- consumes: sidebar-settings-tab
- acs: AC-5, AC-6, AC-7, AC-8, AC-9

## Acceptance criteria

| id   | statement                                                                                                                                                     | proof                                                            | refines/inherits | covers        |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------- | ------------- |
| AC-1 | Settings has a Sidebar tab with three switches, all off on a fresh profile; the third is disabled while the second is off.                                    | test:tests/sidebar-tree-switches.test.ts::settings tab defaults  | —                | R-7           |
| AC-2 | With every switch off, the checkout padding, session padding, guide and bar positions equal today's values (14, 24, 20 and 19.5 px).                          | test:tests/sidebar-tree-switches.test.ts::switches off keep main | —                | R-7           |
| AC-3 | With Deeper indent on, checkouts sit at 18 px, sessions at 28 px, the guide at 24 px and the session bar at 23.5 px, centred on the guide, in both densities. | test:tests/sidebar-tree-switches.test.ts::deeper indent geometry | —                | R-1, R-2, R-3 |
| AC-4 | The switch state survives an app restart, and every new string exists in en.json and pt-BR.json.                                                              | test:tests/sidebar-tree-switches.test.ts::persists and i18n      | —                | R-7           |
| AC-5 | With Group worktrees on, `main` stays first and every other checkout, the idle worktrees row and Shelved render inside one disclosure row, folded by default. | test:tests/worktree-group.test.ts::groups all but main           | —                | R-4           |
| AC-6 | The group row reads "WORKTREES · N", where N counts the other checkouts, the idle worktrees and the shelved ones.                                             | test:tests/worktree-group.test.ts::count                         | —                | R-4           |
| AC-7 | The group's chevron centre equals the `main` checkout icon centre, its label starts at the `main` label's x, and its children keep the checkout indent.       | capture:/sidebar@worktree-group-open                             | —                | R-5           |
| AC-8 | The collapse-all cycle folds the group, and its open state persists per repo.                                                                                 | test:tests/worktree-group.test.ts::collapse and persist          | —                | R-4           |
| AC-9 | With the state switch on, the group row's rail is the worst state inside it (failed, then needs input, then working), and none when all are idle.             | test:tests/worktree-group.test.ts::worst state rail              | —                | R-6           |

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
