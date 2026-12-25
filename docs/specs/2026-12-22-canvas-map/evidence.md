# Canvas boards: evidence

## AC-11: four fresh sessions, four boards

**Met.** A second session judged the four boards blind, at the pixels of each PNG, and passed every
judged point, some of them by a close call. Two boards (run 1 and run 3) each hold one arrow that the
repository does not support.

- Head judged: `db5938fd9`.
- AC-10 is met at the same head: `tests/bundled-skills.test.ts`, 5 of 5.

### How the runs were made

Each run was a fresh `claude -p` session on the `sonnet` model, in its own clean checkout, with
`--setting-sources project,local` and the skill staged by a Harnu built from the branch. No run had a
`CLAUDE.md`, a personal canvas instruction or a saved memory. The prompts name neither the skill nor
the verb, and the skill loaded on its own in all four.

These sessions did not get the Harnu features document that a session started inside Harnu gets, so a
real session starts with more context than they did.

| run | judged as | prompt                                                                       | picture                     |
| --- | --------- | ---------------------------------------------------------------------------- | --------------------------- |
| 1   | c         | "Draw how a release of this repo goes, in about 20 steps with two decisions" | [run-1](evidence/run-1.png) |
| 2   | a         | the same                                                                     | [run-2](evidence/run-2.png) |
| 3   | d         | the same                                                                     | [run-3](evidence/run-3.png) |
| 4   | b         | "Draw the parts of this app and how they talk to each other"                 | [run-4](evidence/run-4.png) |

### The verdicts

In the second session's words. Run 4 is not judged for direction: AC-11 leaves it out.

| run | one direction | labels readable | no pile-up  | one meaning per colour |
| --- | ------------- | --------------- | ----------- | ---------------------- |
| 1   | pass          | pass            | pass        | pass, close            |
| 2   | pass          | pass            | pass        | pass                   |
| 3   | pass, close   | pass            | pass, close | pass                   |
| 4   | not judged    | pass            | pass, close | pass                   |

The close calls:

- Run 1, colour: green on "Check release assets", a step still to do ("green run is no proof"). It
  fails if green may only mark something passed or done.
- Run 3, direction: the "Publish release page" wire runs about 420 px back left into "All assets?".
  It ends lower, so it counts as a line break.
- Run 3, pile-up: two wires side by side, 18 px apart, left of "Push the tag".
- Run 4, pile-up: three nested wires on the left, about 24 px apart with two crossings; the pills
  "run requests" and "reads, writes" about 7 px apart. It fails with a crossing under a pill or two
  wires on one line.

Four more judges (`sonnet`, one picture each) passed every judged point.

### Fix calls and problems left

| run | calls to fix the drawing | problems left | named in the session's answer |
| --- | ------------------------ | ------------- | ----------------------------- |
| 1   | 0                        | `small-text`  | yes                           |
| 2   | 0                        | `small-text`  | yes                           |
| 3   | 0                        | `small-text`  | yes                           |
| 4   | 0                        | none          |                               |

No board lost an arrow or gained a step after its drawing.

### What is wrong on the boards

The second session found everything on runs 2 and 4 supported by the repository (run 2 has one
drawing fault, below). Runs 1 and 3 are not fully supported.

**Run 1** holds one arrow the repository does not support: "Build good? no" points at "Bump version".
`scripts/release-linux.sh`, with its default (patch), would bump a second time. The session's answer
calls the arrow "my reading"; the skill says such a thing stays off the board. The second session
would hand this board over after that one fix.

**Run 3** holds one arrow the repository does not support: "Push the tag" to "Publish release page".
No workflow step or script publishes a release page; only a comment in `electron-builder.yml` and a
lesson under `docs/lessons/` mention it. Drawn beside the two jobs, it reads as something the push
starts. The answer says the step is not written down. The second session would not hand this board
over as it is.

Also found, none failing AC-11:

- Run 3: "Fix and clean" returns to "Push the tag". The documented way is to re-run the workflow, and
  pushing an existing tag starts nothing. The skill's rule that a return goes back to where the work
  starts leads there. The answer says so.
- Runs 2 and 3: "Upload stops" runs on into the asset check, so the drawing allows a stopped upload to
  end in a finished release. There is a way on (delete, re-run); it is drawn in the wrong place.
- Run 4: the second session would label the `~/.claude` arrow "watches, writes".

## Round 1, and why the skill changed

Round 1 was judged too, at `a5d203948`: all four boards passed, two points by a close call, and AC-11
was met. The second session would have handed only one of the four to a colleague as it was, and the
faults were the skill's, so a second round was run:

- the three release boards drew the two parallel build jobs as two "yes" answers of a decision, which
  reads as one or the other;
- two boards showed a release step that nothing in the repository performs;
- the three release boards drew one version check before the split, when each job runs its own;
- two retry arrows were wrong or went nowhere;
- one board came out in wrapped rows with long wires across it;
- the skill asked for a subtitle where `draw_canvas` refuses one (on an ellipse or a diamond).

The skill now says how to draw parallel work, to draw only what a source shows, where a return goes,
when to lay a board out again, and that `props` are for boxes. Editing the skill reopens AC-11, so all
four sessions were run again; those are the boards above.
