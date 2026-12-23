---
name: canvas
description: 'Draw a Harnu canvas board that reads at a glance. Use when you are about to call draw_canvas, or when the operator asks for a diagram, flow, map, timeline or board, or says "draw it", in any language: to explain how something works, show an example, compare options or plan work. Do NOT use for a chart of numbers, a UI mockup, or making or editing an image.'
---

# Canvas

A board is for someone who has not read your message. It works when they see where to start, what
follows what, and what each colour says.

## Draw or write?

Draw when the point is **shape**: what leads to what, what talks to what, where it forks, how two
options differ in structure. A list with no connections, reasons, or a table of values reads better as
text: write it instead. A board is not a list of orders: do not act on a plan because you drew it.

## Pick the kind, then read its page

| The question it answers                                 | Kind                       | Page                         |
| ------------------------------------------------------- | -------------------------- | ---------------------------- |
| What happens, in what order, and where does it fork?    | flow                       | `references/flow.md`         |
| What happened or will happen, and when?                 | timeline                   | `references/timeline.md`     |
| What are the parts and who calls whom? What needs what? | architecture, dependencies | `references/architecture.md` |
| What can it be in, or where can the user go?            | states, screen map         | `references/states.md`       |
| Which option, and where do they differ?                 | comparison                 | `references/comparison.md`   |

## Shape the board

- **Only what a source shows.** Every step and arrow of a real thing is something you read in the
  code, the docs or the conversation. Never invent one to smooth the story: what you are not sure of
  goes in your answer, not on the board. A check sits where it happens, on each path that runs it.
- **One idea per board.** A second idea, or more than about 25 nodes, is a second board: a wall of
  boxes is read by nobody, and the picture shrinks until no label is legible.
- **Its own file.** `path: ".harnu/out/canvas/<idea>.harnucanvas.json"`. `draw_canvas` adds to what
  is already in a file, so the default board collects unrelated drawings.
- **A title**: a `text` node, `style: { fontSize: "l" }`, with no arrow. Harnu puts it on top.
- **A box is an icon, a short name and one line.** Name: up to 4 words. `props.subtitle`: up to
  30 characters, or it is cut. `props` are for boxes: an `ellipse` or a `diamond` takes a `label`
  only, and `props` on one gets the whole call refused.
- **A diamond holds a question of 2 or 3 words** ("Checks green?"): its shape has little room, so
  a long one swells and dwarfs the board.
- **Every arrow out of a diamond says its answer** (`label`). Elsewhere, label an arrow only when the
  reader would ask what travels on it. A label is 1 or 2 words: a longer one crowds the arrows.
- **Work done in parallel forks from a box**, the step that starts it, with no label on those
  arrows. Never as two answers of a diamond: that reads as one _or_ the other.
- **Solid arrows are the main path.** A return (retry, "go back") is `style: { stroke: "dashed" }` and
  goes back to where the work starts again, not to the check that failed. A failure with no way
  back is a stop: say so. `motion: "flow"` marks only the path in progress.
- **A frame is a phase or a place** (`props.around`), numbered when order matters: "1 · Build". It
  holds all that belongs there, two nodes or more. Optional: in a short flow it only crowds the arrows.

## Colour means one thing

Most nodes have no tone, and a tone keeps one meaning on a board: if blue is "our code", it is not
also "phase 2".

| Tone                       | Means                                                       |
| -------------------------- | ----------------------------------------------------------- |
| `green`                    | done, passed, the good ending                               |
| `red`                      | failure, or a stop                                          |
| `amber`                    | a decision, or a wait for someone                           |
| `blue`, `purple`, `accent` | the roles or phases of this board: you choose, then keep it |
| `muted`                    | context that is not part of the subject                     |

Icons (`props.icon`, `box` only): `target flag play split merge repeat code terminal test-tube bug
wrench package git-branch rocket file-text folder database server cloud globe search shield-check
clock lightbulb triangle-alert circle-question-mark message-square user users bot`.

## Send it

One call: every node with a `key`, arrows and frames pointing at keys.

- **No `x`, `y`, `width` or `height`.** Harnu measures the labels and places the nodes; your
  coordinates come from a guess at text widths.
- **Order matters**: list nodes and arrows in the order they are read. Placing follows it.
- `tone`, `stroke` and `motion` go in `style`, `icon` and `subtitle` in `props`.
- **`layout`** (`auto`, `rows`, `down`) places every node again. Use it when the plan changed a lot,
  when problems stay after moving one node, or when a flow with branches came back in wrapped rows
  with a wire across the board: send `layout: "down"`. Leave a board that reads as it is (a tall one
  is fine), and never use it on a board the operator arranged unless they ask: that arrangement is lost.
- **Write the board's words in the operator's language.** Keys, tones and icon names stay as above.

## Judge the picture

The verb tells you how to look, zoom and fix. Judge as the reader, not as the author:

1. Does it say everything that was asked, with nothing invented and nothing missing? Check against
   the request and your sources: `problems` cannot know.
2. Is it obvious where to start?
3. Does the eye follow one path, right or down? (An architecture has no direction: then, can you
   say what each arrow connects without tracing it twice?)
4. Can you read every label at the size of the picture?
5. Is anything crowded, piled up, or a large empty hole?
6. Does each colour still mean one thing?

A "no" is a problem even when `problems` is empty. Fix it with shorter words, a split or fewer
details, not by nudging pixels, and never by dropping a fact or inventing a step. Never delete an
arrow to silence a problem: the board then lies. A crossing you cannot remove is better named.
