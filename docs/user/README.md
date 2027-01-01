# Harnu user guide

Harnu is a desktop app that turns the sprawl of running and idle Claude Code sessions into one browsable workspace. This guide covers how to _use_ Harnu — for the visual design system see `design.md`, and for how the codebase is put together see `CLAUDE.md`.

## Guide

- [Getting started](getting-started.md) — install, first launch, adopting a folder, starting your first session.
- [Sessions](sessions.md) — new / resume / fork, the terminal pane, splits, the command palette, shortcuts.
- [Folders and worktrees](folders-and-worktrees.md) — the checkout tree, pin vs. hide, git worktrees, the `WORKTREE.md` manifest.
- [Approvals](approval-inbox.md) — Needs you in the sidebar, confirms, "always allow this verb here", mission grants (budget + TTL), and the Activity bell in the footer's corner.
- [Agent control](agent-control.md) — what a session can do from inside Harnu via its MCP server (the human-readable counterpart to `docs/harnu-features.md`, which is written for the agent, not for you).
- [Bundled skills](bundled-skills.md) — the skills Harnu ships, the per-skill on/off panel, per-project overrides, and the opt-in install outside Harnu.
- [Mods](mods.md) — Settings → Mods: the mods your sessions can load and what each one can do, read from its source. Read-only; it points at where each mod is switched on or off.
- [Quick notes](notes.md) — a daily scratch note per repo, one shortcut away: where it lives, the all-notes picker, rebinding the shortcuts, and how unsaved edits are protected on close and quit.
- [Project memory](project-memory.md) — `.harnu/memory/`, the hot/decisions/roadmap pages, the memory pane.
- [Missions](missions.md) — the Mission dropdown, the one place a mission lives: the pill in the session's tab that opens it, your next step, the tree, and what you can do on an open step. The pane that used to hold a mission, and the popups and review lists, are gone.
- [Guided test walk](guided-test-walk.md) — a pane that walks you through a feature, a pull request or a mission one check at a time: the roadmap, the five answers, what to do when something fails, Explain more, and the close-out.
- [Roadmap board](roadmap-board.md) — the kanban, card kinds, dispatch, the manifest gate, substrate, model routing.
- [Review pane](review-pane.md) — the branch diff plus its receipts, side by side
  with the card that asked for it: what changed, what is missing, Close or bounce back.
- [PR Stack](pr-stack.md) — the merge chain of your open PRs on a canvas: which
  branch to deploy to staging, which PR to merge next, and the base-merged hazard.
- [Artifacts](artifacts.md) — which session opened each thing on your screen: the icon in the pane's bar, the seal on the terminal and the index it opens (find and reopen what a session showed you), the mark on a tab, and where your answer goes.
- [Canvas pane](canvas.md) — the whiteboard that lives in your worktree as a file: how to open one, how to read and move around a board, and what is still read-only.
- [Browser pane](browser-pane.md) — a real Chromium page in a tab for your dev server or any site: the address bar, what the badges and the chip mean, what you can hand to or take from a session, and what the page is not allowed to do.
- [Claude Boot](claude-boot.md) — per-folder launch options, model/effort, custom endpoints.
- [Usage](usage.md) — the plan usage popover, usage history, the usage dashboard.
- [System Monitor](system-monitor.md) — the live process/session task-manager view, and why a parked session shows a dash.
- [Automations](automations.md) — prompts that run themselves on the clock in your projects, without opening a session: the screen, read-only vs. making changes, what a schedule costs, and the limits worth knowing before you turn one on.
- [Cleanup](cleanup.md) — the guarded worktree/branch deletion view, the checkpoint timeline, the sweep confirm dialog, and the safety model (trash, reflog, journal).
- [Containers](containers.md) — every docker stack on your machine, sorted into zombies, orphans and the ones to leave alone: what they cost, stop / start / remove, and the undo for each.
- [Voice](voice.md) — having Harnu read things to you: your own TTS command, and the opt-in ~119 MB offline neural voice (English only, and why the download includes the code).
- [Settings](settings.md) — themes, the `settings.json` editor, notifications/push channels, the changelog tab.
- [Extensions](extensions.md) — user-installable theme + board-template packs from `~/.claude/capy-extensions/`, hot-reloaded, zero code execution.
- [Troubleshooting](troubleshooting.md) — Gatekeeper (older macOS builds) and SmartScreen, Wayland/KDE flakiness, the `.deb` not auto-updating, `npm: not found` in fresh worktrees.

Every PR that ships a new user-visible capability must add or update a page here — see the "User docs are mandatory" contract in `CLAUDE.md`.
