---
status: active
source: own
---

### An agent's input must never be taken for the operator's

**Category:** Code Patterns
**Severity:** High

**Rule:** Before an event or a state change moves the operator's focus, selection or active group, check whether an agent caused it (an input verb running, a background selection), and skip the operator-only effect when it did.

**Bad:**

```ts
// src/main/browser/view-host.ts: browser_click (CDP Input.dispatchMouseEvent) fires this too
wc.on('before-mouse-event', (_event, mouse) => {
  if (mouse.type !== 'mouseDown') return
  // "Only real input fires this event; an agent's click (CDP) never does."
  this.send('browser:pagePointerDown', { paneId: e.paneId }) // page's group becomes active, keyboard moves
})
```

**Good:**

```ts
wc.on('before-mouse-event', (_event, mouse) => {
  if (mouse.type !== 'mouseDown') return
  const now = this.deps.now()
  // A mouse-down during an agent input run, or just after it, is the agent's.
  if (this.deps.registry.agentInputOverlaps(e.paneId, now - AGENT_CLICK_TAIL_MS, now)) return
  this.send('browser:pagePointerDown', { paneId: e.paneId })
})
```

**Why:** Synthetic input (CDP, a background selection for an agent) reaches the same handlers as a real click. Taken for the operator's, it moved the keyboard away from the session they were typing in and their keys were lost (tabs shell S-11, PR #436; first seen as an agent's background selection opening a focused tab, `tab-sync.ts`, PR #431). Assume an event can be synthetic unless the code proves otherwise, and test the agent path end to end.
