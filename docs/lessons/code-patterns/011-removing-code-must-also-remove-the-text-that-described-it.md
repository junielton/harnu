---
status: active
source: own
---

### Removing code must also remove the text that described it

**Category:** Code Patterns
**Severity:** Medium

**Rule:** When you delete or replace code, reread the comment above it and grep `src/`, `docs/harnu-features.md`, `docs/user/` and `design.md` for the words that describe the removed behavior.

**Bad:**

```ts
// The call was deleted; its comment stayed and now describes nothing.
// Left needs-input by another path → drop its parked approvals.
if (next === 'failed') {
  s.failureReason = meta?.failureReason ?? 'unknown'
}
```

**Good:**

```sh
# After removing the shadow log: find every sentence that still promises it
git grep -niE "shadow.?log" -- src docs/harnu-features.md docs/user design.md
# and every link to a section whose content you cut
git grep -n "#reviewing-a-pending-item" -- docs/user
```

**Why:** Typecheck and tests never read prose, so the leftover ships and misleads the next reader, an agent reading `docs/harnu-features.md` included. It happened on PR #404 and again on T896.
