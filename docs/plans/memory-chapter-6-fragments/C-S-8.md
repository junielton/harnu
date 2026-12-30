# C-S-8 — the kept-sessions row

The row is built and not yet placed: F-S-5 mounts it. Release these lines only with that.

**Leader notes (F-S-5).** Mount `<MemoryKeptStrip :folder="paneFolder" />` for the whole time the sessions tab shows,
with no condition on a count: its live region outlives the row and is what says "Forgotten.". The empty-memory state
is vertically centred and moves when the row arrives: top-align it. Two rows of one project do not tell each other:
after one forgets, the other keeps its count until it is pressed or mounted again (the pane gets no event for it).

## CHANGELOG.md

### Added

- The Memory pane says from how many sessions deleted text is still searchable, and **Forget**
  erases it, after asking once.

## docs/user/project-memory.md

In **What you asked in past sessions**, after **Deleting it**, add:

At the foot of the **sessions** tab, the Memory pane says "Deleted text from 3 sessions is still
searchable" when something is kept that no transcript holds any more. Press **Forget**, then
**Forget** again to confirm (**Cancel** or Esc keeps everything). Session summaries stay. If it
takes long, **Close** takes the row away and the erasing goes on. If a file could not be read, the
row says that some text may remain: press **Forget** again while the row is there. A worktree
shows and erases what its project keeps.

## docs/user/agent-control.md

No change.

## docs/harnu-features.md

No change: no agent can call Forget.
