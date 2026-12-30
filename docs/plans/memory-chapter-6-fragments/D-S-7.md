## CHANGELOG.md

### Added

- A decision can now say when it ends. An agent sets `expires` (a date) on a `decisions` entry or a
  typed page, or you write it by hand. From the next day it is no longer handed to new missions or
  listed in the handoff; it stays on its page and in search. A rule with an end date is not copied
  to the global memory. An entry can also name one it disagrees
  with (`contradicts`).

## docs/harnu-features.md

Add after the sentence that ends "read the successor, not the stale line." (in "Decisions chain and
are recalled"):

**An entry can end, or disagree.** On `decisions` and typed pages `memory_append` also takes
`expires: 'YYYY-MM-DD'` (today or later, the last local day it holds) and `contradicts: <entryId>`
(a standing entry this one disagrees with and does not replace; both stay). From the day after
`expires` the entry is left out of mission recall and the boot handoff; it stays on the page, in
`memory_query`, and can still be superseded. `memory_read` with no page leaves its `hot.md` row out, and a
`rule` or `gotcha` page with `expires` cannot be promoted (`PROMOTE_NOT_PROMOTABLE`). A past or impossible date, a date with a time, or a
`contradicts` that is unknown, replaced, retracted or equal to `supersedes` is refused `BAD_ENTRY`
and nothing is written. An expired replacement does not bring back what it replaced. In `hot.md` a
decision row that ends shows ` · expires=<date>`.

## docs/user/project-memory.md

Add under "Decisions that replace each other", as its own heading "Decisions that end, or disagree":

A decision can carry the last day it holds. From the next day (your computer's date) Harnu stops
giving it to new missions and leaves it out of the handoff, including a handoff written earlier. The
text is not changed or removed: search still finds it, and a later decision can still replace it. A
decision can also name one it disagrees with; both stay in force until somebody replaces one.

To set either by hand, add it to the entry's `> entry:` line, or to the block at the top of a typed
page:

```
> entry: e-1a2b3c4d · valid_from=2027-01-10 · expires=2027-03-31 · contradicts=e-0f0f0f0f
```

A value Harnu cannot read, such as `2027-02-30` or `next week`, is ignored, and the decision stays in
force. On a typed page a comment after the date (`expires: 2027-03-31 # end of Q1`) is fine.

The global memory cannot end a rule, so a page with an end date is not copied there, even when the
date was added after you were asked to accept it: take the date off first, or keep the rule in this
project. A `contradicts` is not copied.

When Harnu consolidates past sessions, what had ended is judged on the day of the session, not on
today: a session from before the end does not write the same decision again, one from after it may.
