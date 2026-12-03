---
status: active
source: own
---

### Keep unsent operator input in shared state, not component refs

**Category:** Code Patterns
**Severity:** High

**Rule:** Text or edits the operator has typed but not sent (an unsaved file, a half-written review, a bounce note) live in a store keyed by what they belong to, are restored when the component mounts again, and are dropped only when that thing closes; never only in a component's local refs.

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
// stores/review.ts: keyed by the folder whose tab holds it and what it reviews, forgotten when that Review closes
const drafts = new Map<string, ReviewDraft>()
function keepDraft(key: string, d: ReviewDraft): void {
  /* set, or delete when empty */
}
useUiStore().registerReviewClosedHandler(forgetDrafts)

// ReviewPane.vue: restored at setup, written as it is typed
const saved = store.draftOf(draftKey.value)
if (saved) {
  composing.value = saved.composing
  reviewBody.value = saved.reviewBody /* … */
}
watch(
  [composing, reviewBody, bouncing, bounceNote],
  ([c, body, b, note]) =>
    store.keepDraft(draftKey.value, {
      composing: c,
      reviewBody: body,
      bouncing: b,
      bounceNote: note
    }),
  { flush: 'sync' }
)
```

**Why:** A component can unmount while what it edits stays open (one folder's tabs are mounted at a time), and shared guards (the pane cap, close and quit checks) only see a shared registry. Seen twice: the canvas pane kept unsaved edits in a local ref instead of `setDraftDirty`, and Review lost a half-written review on a folder switch (tabs shell S-8, PR #432).
