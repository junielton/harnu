# D-S-8 · The check rules

Nothing is shown by this slice alone: agents see the flags with D-S-9 and the operator with D-S-10.
Write the text below once one of them has landed.

## CHANGELOG.md

Nothing of its own: the entries of D-S-9 and D-S-10 cover it.

## docs/harnu-features.md

Nothing of its own: D-S-9 adds `flags` to the answers.

## docs/user/project-memory.md

Add under "Decisions that end, or disagree", as its own heading "Decisions that may no longer hold":

Harnu looks for three signs that a decision may be out of date. It uses fixed rules, not a model, and
it never changes or removes a decision.

- **Expired:** its end date has passed. A date that cannot be read is flagged too, because such a
  decision never ends.
- **Code gone:** a file or folder the decision watches was deleted or renamed in the project's git
  history. A path that is only missing from your disk, or that exists on another branch only, is not
  flagged. Without git this is not checked.
- **Clash:** two decisions may disagree: one says it contradicts the other, both record the same
  numbered decision (`D-3`) of one spec, or they watch the same thing and their first lines use
  mostly the same words.

A flag is a reason to look, not a verdict. Fix one by recording a decision that replaces the old one.
Flags you dismiss are kept in `checks-dismissed.json` in the memory folder.
