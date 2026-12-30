# F-S-5 — the safe store's pieces sit where drawn

With this, the kept-sessions row of C-S-8 is placed, so its fragment's lines can be released.

## CHANGELOG.md

### Changed

- The folder menu and the consolidation notice say **session summaries** where they said "session
  digests": **Write session summaries** / **Stop writing session summaries**.

### Fixed

- A **Forget** that could erase only one of the two now says which is left, the prompts and
  Claude's replies or the command output, and to press **Forget** again.
- From the Memory pane of a linked worktree kept outside `.claude/worktrees`, **Turn on…** and
  **Turn off** switch consolidation for the repository, also when the import state is late or fails.

## docs/user/

In `project-memory.md`, under **Turning digests off for a folder**, the menu entries are now **Folder
settings ▸ Stop writing session summaries** and **Write session summaries**. In **It also searches
what was asked**, add after the **Forget** lines: if only one of the two could be erased, the row
names what is left; press **Forget** again.

## docs/harnu-features.md

No change.
