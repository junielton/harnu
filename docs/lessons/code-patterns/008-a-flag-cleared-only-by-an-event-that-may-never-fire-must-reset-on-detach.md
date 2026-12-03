---
status: active
source: own
---

### A flag cleared only by an event that may never fire must reset on detach

**Category:** Code Patterns
**Severity:** Medium

**Rule:** When a component flag is set by one event (`pointerenter`, `mousedown`) and cleared only by its partner (`pointerleave`, `focusout`), reset it wherever the listeners are removed (detach, unmount) and re-seed it from the live state on attach (`el.matches(':hover')`), because an element that unmounts under the pointer never sends the clearing event.

**Bad:**

```ts
const onEnter = () => {
  pointerIn = true
  hold()
}
const onLeave = () => {
  pointerIn = false
  settle()
}
function detach(): void {
  attached?.removeEventListener('pointerenter', onEnter)
  attached?.removeEventListener('pointerleave', onLeave)
  attached = null // pointerIn may still be true: no pointerleave ever comes
}
```

**Good:**

```ts
function attach(el: HTMLElement): void {
  pointerIn = el.matches(':hover') // a section mounted under a resting pointer
  if (pointerIn) hold()
  // ...addEventListener
}
function detach(): void {
  // ...removeEventListener
  pointerIn = false
  holding.value = false
  for (const t of [settleTimer, focusOutTimer]) if (t !== null) clearTimeout(t)
}
```

**Why:** The stale flag outlives the element and mis-drives the next one: Return here held dealt-with cards for a pointer that had left (`SidebarReturnZone.vue`, PR #423), and a header-mousedown flag mis-routed Ctrl+W (`BrowserPane.vue`, PR #375). Test it by unmounting under the pointer and remounting, not by an enter/leave pair.
