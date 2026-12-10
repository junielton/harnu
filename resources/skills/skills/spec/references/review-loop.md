# The review loop: one handoff, one batch per round

Used from step 5 of _Medium and up_. It cuts the author's turns, not the checks: the staged
reviewers, the targeted re-check and the one-round, one-fix-pass rule are unchanged.

## The handoff

Before the first reviewer runs, write `handoff.md` beside the spec. It is the only thing you carry
into the review, so make it complete:

```md
# Handoff

Draft: docs/specs/YYYY-MM-DD-<slug>/spec.md

## Operator answers

| id  | answer (verbatim)                     |
| --- | ------------------------------------- |
| D-1 | "the operator's own words, in quotes" |

## Sources

- path/to/file.ext:42 — what it settles

## Open findings

- none yet
```

- **One row per resolved D-n**, with the operator's answer verbatim in quotes. A correction to the
  playback, and a constraint they volunteered, is a D-n row too. Never paraphrase an answer, and
  never drop one because the spec states it in other words.
- **Sources** are `path:line` pointers to the code, the docs and the memory entries a decision rests on.
- **Open findings** lists the `critics.md` ids still without a disposition, and nothing else.

From then on work from `handoff.md` and the files, not from the conversation: read each reviewer
report once, write its dispositions, and do not re-read it; re-open a source by its pointer instead
of repeating the search. Keep the handoff current when a D-n resolves.

`check` enforces it when a `critics.md` sits beside the spec and the spec has a resolved D-n:
`handoff-missing` (no file), `handoff-missing-answer` (a resolved D-n with no row, or an empty
answer), `handoff-unknown-decision` (a row for a D-n the spec lacks) and `handoff-bad-pointer` (a
source that is not `path:line`).

## One batch per round

Read every report of the round before touching the spec, then:

1. **One ledger.** Write every finding's row in `critics.md` at once: one line each, the disposition
   and a one-line evidence cell, no prose. A finding the reviewer began `Decision:` takes the
   disposition `escalate D-n` (or `contest` with evidence), and its `finding` cell starts
   `Decision:`; `check` reports `decision-not-escalated` on such a row marked `fix`.
2. **Escalate before patching.** A finding that changes behaviour, scope or a decision goes to the
   operator first (`harnu:one-by-one`), one question per message. It is never batched into the fix pass.
3. **One edit pass.** Apply every accepted `fix` to the spec in a single pass, then fill each
   `fix` row's evidence with the section or AC id it changed.
4. **One check.** Run `check` once after the pass, and again only when the next round changed
   something.
