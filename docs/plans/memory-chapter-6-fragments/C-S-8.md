# C-S-8 — the kept-sessions row

The row is built and not yet placed: F-S-5 mounts it. Release these lines only with that.

## CHANGELOG.md

### Added

- The Memory pane says how many deleted sessions are still searchable, and **Forget** erases what
  was kept from them, after asking once.

## docs/user/project-memory.md

In **What you asked in past sessions**, after **Deleting it**, add:

At the foot of the **sessions** tab, the Memory pane says "3 deleted sessions are still
searchable" when something is kept that no transcript holds any more. Press **Forget**, then
**Forget** again to confirm (**Cancel** or Esc keeps everything). Session summaries stay. If a
file could not be read, the row says that some text may remain: press **Forget** again later. A
worktree shows and erases what its project keeps.

## docs/user/agent-control.md

No change.

## docs/harnu-features.md

No change: no agent can call Forget.
