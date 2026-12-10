# Ask about behaviour, then play it back

Used in step 3 of _Medium and up_, before the draft. It is a method for any feature request:
it names no library, tool or kind of problem, and it adds no rule for one.

## 1. One concrete invocation

Do not ask "what should it do?". Pick one realistic invocation of the feature, the way a real user
would trigger it once, and write it out in the message: the input, the setting that governs it, the
place the result lands. Ask the operator to correct it, then ask what must **change** and what must
**stay true** when that invocation varies along each axis below. Ask only about the axes the
feature touches, and only what the code and the lessons did not already answer (facts first).

| Axis                                   | Ask                                                                                                                                               |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every input mode and source of a value | The value can come from a flag, the environment, a config file, a default, stdin or a file: which wins, and does the behaviour hold in each mode? |
| Sibling and nested entry points        | What else reaches the same behaviour (another command, a nested call, a second caller)? Does it change too?                                       |
| Error and abort paths                  | What fails or is cancelled halfway, and how does the error reach the caller: raised, logged, an exit status, silent? What is left behind?         |
| Output streams                         | What goes to the normal output, what to the error output, what to a file, and what stays quiet?                                                   |

One question per message (`harnu:one-by-one`), the options, your default and your recommendation.

## 2. Record at once

Whatever the operator volunteers, a constraint, a precedence, an exception, becomes a D-n row in
the same turn, `resolved` with their words, before the next question. Never hold an answer in the
conversation to write later: the handoff (`references/review-loop.md`) copies it verbatim.

## 3. Play it back, once

Before the draft, send one message: a short numbered list of the behaviours you understood, each a
single sentence in the operator's terms (not the spec's), each citing the D-n or R-n it comes from.
End with "What is wrong or missing?". Apply what they correct (a D-n row, or an edit to an R-n atom),
then draft. Never play it back twice, and never in place of a question that is still open.
