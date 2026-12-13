---
status: active
source: own
---

### A press without movement is a click, never a reorder

**Category:** Code Patterns
**Severity:** High

**Rule:** A pointer drag must start only after a movement threshold, and a release in the original slot must call no reorder handler.

**Bad:**

```ts
// drag starts on pointerdown; a plain click reaches the handler with from === to
function move(keys: readonly string[], from: number, to: number): void {
  if (from < 0 || to < 0 || to >= keys.length) return
  options.onReorder(order, key, to) // the handler switches the saved sort mode
}
```

**Good:**

```ts
if (from < 0 || to < 0 || to >= keys.length || from === to) return
// ...and on pointermove, before lifting the row:
if (Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < DRAG_THRESHOLD_PX) return
```

**Why:** A handler with side effects (persisting a preference, showing a toast) runs on an accidental click. A browser proof that only drags will not catch it, so test press-and-release with no movement.
