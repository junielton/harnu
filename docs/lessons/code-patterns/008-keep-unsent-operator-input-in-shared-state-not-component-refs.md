---
status: active
source: own
---

### Keep unsent operator input in shared state, not component refs

**Category:** Code Patterns
**Severity:** High

**Rule:** Text or edits the operator has typed but not sent (an unsaved file, a half-written review, a bounce note) live in a store keyed by what they belong to, are restored when the component shows that thing again, and are dropped only when the operator sends or discards them; never only in a component's local refs.

**Bad:**

```ts
// ReviewPane.vue: a folder switch unmounts the pane while its Review tab stays, and the draft goes with it
const composing = ref(false)
const reviewBody = ref('')
const bouncing = ref(false)
const bounceNote = ref('')
```

**Good:**

```ts
// stores/review.ts: keyed by what is reviewed (folder, card or PR, branch, base); dropped when empty
const drafts = new Map<string, ReviewDraft>()
function keepDraft(key: string, d: ReviewDraft): void {
  if (d.composing || d.bouncing) drafts.set(key, { ...d })
  else drafts.delete(key) // sent or Cancel
}

// ReviewPane.vue: the key needs the loaded diff; restore when it resolves, write only to its owner
let draftOwner: string | null = null
watch(
  draftKey,
  (key) => {
    draftOwner = null
    const saved = key ? store.draftOf(key) : null
    if (saved) Object.assign(state, saved)
    draftOwner = key
  },
  { flush: 'sync', immediate: true }
)
watch(
  [composing, reviewBody, bouncing, bounceNote],
  () => {
    if (draftOwner) store.keepDraft(draftOwner, snapshotOfState())
  },
  { flush: 'sync' }
)
// a re-point nulls draftOwner before it empties the composer, so the old target's draft survives
```

**Why:** A component can unmount while what it edits stays open (one folder's tabs are mounted at a time), and shared guards (the pane cap, close and quit checks) only see a shared registry. Seen twice: the canvas pane kept unsaved edits in a local ref instead of `setDraftDirty`, and Review lost a half-written review on a folder switch (tabs shell S-8, PR #432).
