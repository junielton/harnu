---
status: active
source: own
---

### Tie each run of an async action to its own request

**Category:** Code Patterns
**Severity:** High

**Rule:** When an async action can run twice at once (a held key, two folders, an agent acting meanwhile), serialize its runs or tie each result to the request that asked for it; never take "whatever arrived" or "the last write" as this run's result.

**Bad:**

```ts
// src/renderer/src/lib/tab-reopen.ts: any new tab counts as the one this reopen opened
const ids = Object.keys(layout.tabs).filter((id) => !before.has(id))
if (ids.length > 0) return ids[0]! // another reopen's tab, or an agent's page
```

**Good:**

```ts
// Reopens run one after another per folder...
const next = (running.get(folder) ?? Promise.resolve()).then(() => reopenNow(folder, deps))
running.set(folder, next)
// ...and the wait matches the tab it is bringing back.
const id = Object.keys(layout.tabs).find((id) => !before.has(id) && matches(layout.tabs[id]))
```

**Why:** Two reopens in a row each moved the other's tab to the wrong place, and a page an agent opened meanwhile was taken for the reopened tab (tabs shell S-11, PR #436; first seen as a late load of the folder left behind replacing the next folder's view, `pr-stack.ts` / `roadmap.ts` / `review.ts`, PR #432).
