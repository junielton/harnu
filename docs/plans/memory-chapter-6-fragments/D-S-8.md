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
  history. The flag names the path and the day of that change. Only a watch with a `/` in it is
  checked (`src/theme.ts`, `docs/`): a bare file name such as `design.md` never is. A path that is
  only missing from your disk, or that exists on another branch only, is not flagged. Without git, or
  while git does not answer, this is not checked.
- **Clash:** two decisions may disagree: one says it contradicts the other, both record the same
  numbered decision (`D-3`) of one spec, or they watch the same thing and their first lines use
  mostly the same words. Lines that each name something else (`BUG-12` and `BUG-13`, "chapter 2"
  and "chapter 3", "Wave A" and "Wave B") are not compared. A value with a unit (`22px`, `40%`,
  "5 seconds") is not a name, so two lines that disagree on one still are.

A decision shows at most five flags of one kind; the fifth says how many more there are.

A flag is a reason to look, not a verdict. Fix one by recording a decision that replaces the old one.
Flags you dismiss are kept in `checks-dismissed.json` in the memory folder.
