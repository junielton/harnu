# F-S-4 · One "review" tab

## CHANGELOG.md

### Changed

- The Memory pane now has five tabs, always: **now**, **decisions**, **sessions**, **graph** and
  **review**. **review** holds everything that waits for your yes, from this project and for every
  project, and shows how many wait. What you applied here and what is shared with every project are
  folded under it.
- Memory consolidation can be turned on and off from the **review** tab, with the same disclosure as
  the folder menu.
- The Activity notice for a summary that could not be written is now titled **Session summary
  failed**.

## docs/user/project-memory.md

In "When a digest can't be written", the notice is **Session summary failed**.

In "The memory pane", the pane has five tabs in every project. Replace the **Global** and
**Proposed** bullets and the sentence after them with:

- **review** — everything that waits for your yes. Its first line says whether
  [memory consolidation](#memory-consolidation) is on for the project, with **Turn on…** or **Turn
  off**; while on, what the last run did and how old the oldest session still waiting is. Under
  **Waiting for you** are this project's proposals, then the rules and gotchas proposed for every
  project; the number on the tab counts them. Two folded lists follow: **Applied here** (what you can
  still revert) and **Shared with every project** (what you can retire).

Apart from **review**, the tabs are a viewer, with no edit or save controls.

Elsewhere on the page: the **Proposed** tab and the **Global** tab are both the **review** tab. The
graph tab is the fourth bullet as before.

## docs/user/agent-control.md

In the line about proposing for the global memory: you accept or reject it on the Memory pane's
**review** tab.

## docs/harnu-features.md

`memory_promote`: only the operator accepts, rejects or retires, in the **review** tab of Project
memory. Consolidation: what waits for the operator waits in the **review** tab of Project memory.
