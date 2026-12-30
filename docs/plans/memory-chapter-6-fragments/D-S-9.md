# D-S-9 · Agents see the flags where they take decisions up

## CHANGELOG.md

### Added

- Agents now see when a decision may no longer hold. Reading or searching the project memory, the
  decisions recalled for a new mission, and the decision lines a new session is given say whether
  one has expired, names code that is gone, or clashes with another. Nothing changes for a memory
  with no such decision.

## docs/harnu-features.md

Add after the "**An entry can end, or disagree.**" paragraph:

**Flags say which entries to doubt.** A `memory_read` window of `decisions` or a typed page, each
`memory_query` match (and its `supersededBy`) and each recalled entry of `mission_create` carry
`flags: [{ entryId, kind, detail, other? }]` when an entry there is flagged: `expired` (its
`expires` is past or unreadable), `code-gone` (a watched path was deleted or renamed) or `clash`
(it may disagree with entry `other`). A decision line of the boot handoff, of `hot.md` as
`memory_read` returns it and of an agent brief ends in `(check: <kinds>)`. A missing key or mark
never says "checked and clean": the check may not have answered in time (a read, the boot handoff
and the brief wait for it only a moment), a line may have had no room for its mark, or the operator
dismissed the flag.
A flag is a reason to look, not a verdict: if the entry is wrong, `memory_append` the right one
with `supersedes`. A session started for another one is given no flag that names an entry it may
not read.

## docs/user/project-memory.md

Add at the end of "Decisions that may no longer hold" (D-S-8's section):

Your agents see these flags where they pick decisions up: when they read or search the memory, when
a new mission recalls decisions, and in the decision lines a new session is given, which end in
`(check: clash)` or the like. The marks are added as the text is handed out; `hot.md` on disk is not
changed. A flag you dismiss leaves all of these.
