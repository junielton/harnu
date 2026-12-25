# The canvas as a map the agent follows

2026-12-22, updated 2026-12-23. Direction agreed with the operator in conversation. Only stage 1 has a detailed spec (`spec.md`, beside this file).

## The idea

A board is the plan. The operator and the orchestrator look at the same drawing: the agent walks it node by node from start to end, and the operator sees where the work is, opens any node to read what will happen there, and is told when the route changes.

## Where we are (measured 2026-12-22, one machine)

- About 20 real boards since September. Operators created 3 of 487 nodes: today the canvas is where agents explain things.
- 8 of the 10 boards drawn up to October had labels wider than their box. None of the 10 since November do, probably because of a sizing rule in one operator's personal instructions. Other users do not have that rule.
- A board is already a graph. On a 52-node roadmap board, a script found the one start, the one end, the three forks and all 38 connected steps. Phase names were lost: they are loose text, tied to their steps only by position.

## One canvas, several purposes

A board may explain how something works, show an example the operator asked for, compare options or hold a plan. All of them use the same nodes, arrows, layout and skill. A plan is an ordinary board whose nodes carry more (a plan, links, what they receive and deliver), and only the operator's go turns it into work to follow. So the canvas never requires a plan, and stages 3 to 5 add to it without closing the other uses.

## Stages

| Stage                           | What becomes true                                                                                                                     |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Well-drawn boards            | Any session draws a readable, good-looking board without knowing pixel rules: icons, colours, framed phases, soft and animated arrows |
| 2. Comfortable by hand          | Scroll pans, copy and paste between boards, arrow labels editable                                                                     |
| 3. Ready-made cards and recipes | A node is a card with fixed places for plan, links and status; phases are real groups                                                 |
| 4. Talk to a node               | The operator types in a node and the session answers there, or grows new nodes from it                                                |
| 5. The agent follows the map    | An orchestrator walks the board; the board shows live progress                                                                        |

Each stage ships and is useful alone. Stages 2 to 5 get their own specs.

## How a board should look

From five references the operator sent on 2026-12-22. One flow was drawn in two styles, and the operator chose A, clean and in the app theme. The hand-drawn look (B) may come later as an option per board. This look is part of stage 1.

- A board has a title, and one sentence when it needs it.
- A node has an icon, a short name and one line of explanation.
- Colour tells the role or the phase, as a soft fill with a stronger outline.
- Phases are framed, named and numbered.
- Arrows curve softly, and their labels sit in a pill of the same colour.
- Work that runs in parallel is stacked inside one frame, so a fork and a join are seen at once.
- One idea per board. A side panel may hold a short list, never a second flow.

## Stage 3: ready-made cards and recipes

One anatomy for every card, so the operator always knows where to look:

1. Header: title and live status.
2. Description: one or two lines, always visible.
3. Plan: folded, opens in place.
4. Links: one row at the bottom (card, spec, PR, file, any web page).

The operator and the agent can both edit every field, the plan included.

Proposed first set: step, decision, prompt, note, reference, phase (a group that holds other cards).

**Recipes.** An agent may define a new kind of card by choosing from the same parts: which fields it has, which are folded, its icon and colour. A recipe is data, never HTML, so every card follows the theme and no session can draw arbitrary content in the app. This keeps the rule the canvas already has.

**Arrows have rules too.** Solid is the flow, dashed is a loop or a reference, and an arrow leaving a decision always carries its answer.

### What a step card holds

- A short plan written in the node: what it will do, what it receives, what it delivers, which files it touches.
- Links to the card, the spec, a document or a PR. The link shows live status; the content is never copied, so there is one version of it.
- When it is done, as something that can be checked: a test run, an open PR, the operator's yes. And what happens when it fails: how many tries, then who is asked.
- "Receives" and "delivers" are what make checking node 1 against node 17 concrete: a node that expects something no earlier node delivers is a finding.

## Stage 4: talk to a node

- Ask about a node: the session receives the question with that node, its plan and its neighbours. The answer lands in the node.
- Explore from a prompt: a prompt card grows new nodes linked to it, and any of them can be explored again.
- New nodes from exploring arrive as proposals: the operator keeps or discards them, so a board does not fill with noise.
- Sending what the operator wrote to the session has precedents in Harnu (page comments, guided walks).

Open for its spec: the canvas has an explicit Save. An agent's write redraws a pane with no unsaved edits, but with unsaved edits the operator only gets a "changed on disk" notice. A conversation in a node needs both sides to write at once, so the Save model must change first.

## Stage 5: how the agent walks

- A node starts when every node pointing at it is done. Forks may run in parallel.
- A diamond is a decision: the agent decides with evidence, or stops and asks when the node is marked as the operator's.
- A loop has a retry limit, then the agent asks.
- The agent checks the whole map first and starts only on the operator's go.
- It reads the map again before each node, so an operator's edit changes the route.
- When a node must be added or removed, the agent tells the operator, then changes the drawing, with the new node's plan already inside.
- Proposed limit on that rule: a change to the final goal, or to a node marked as the operator's, waits for a yes.

**The blueprint is the place to look; the cards are the work.** The operator said on 2026-12-23 that the map is for them and for the agent, that it may tell where the work is and how much is left better than a mission does, and that cards stay as they are, linked into the nodes. So:

- A work node links to its card. Its status is read from the card and its PR, never typed on the board, so the two cannot disagree.
- The board shows what no list shows: where we are, what comes next, what runs in parallel, how much is left.
- Nobody has to open a mission to follow a blueprint. Open for the stage 5 spec: whether a mission still runs underneath. It holds what a card does not: criteria settled by a second session, and blockers waiting for the operator.

**The orchestrator is reminded of its map.** When a blueprint is linked to an orchestrating session, Harnu hooks bring it back into view at the moments that matter, as text, never the picture, and only at these moments:

1. when the session starts or its context is compacted, as Harnu already does with a mission's summary: the whole map, one line per node, with the current one marked;
2. before it dispatches work: which node is this, and are the nodes before it done. This one may refuse, not only remind;
3. when the operator changes the board: what changed, before the next node starts.

### What the research on graph engineering changes

The operator brought a survey on 2026-12-23. Its evidence is mostly companies reporting on themselves, with no independent confirmation, and its sources were not opened again here. What it changes or confirms:

- **The picture is for the operator, the text is for the agent.** Making the order, the conditions and the dependencies explicit helped strong models; the notation did not. So the agent gets the map as a short text made from the same file.
- **Show the whole map, mark the current node, lock only what is costly to skip.** Steps written in a prompt get skipped some of the time. Feeding one step at a time raised obedience, and cost more and lost overview. Proposed locks: dispatching a node whose earlier nodes are not done, and passing a node marked as the operator's.
- **A node is done on evidence, not on the agent's word**, and best checked by a session that did not build it. This is the strongest reason to keep that part of a mission, whatever its screen becomes.
- **Fewer nodes.** A node exists for a reason: another context, another permission, an independent check, a human yes. One agent per stage of the same work cost more and gained little. Work that is one line of thought stays one node, with its steps written inside.
- **One writer per branch.** Forks suit work that shares no files, and reading or checking.
- **A restarted node repeats what it did.** Before it runs again, it looks at what already exists: branch, PR, message sent.
- **Prove it before building stage 5.** The same real task, with the same model and budget, by one session with no board and by a board of three or four nodes, several times: success, cost and skipped steps. If the board does not win, it stays a map for the operator, which is worth having alone.

One warning: products that made a visual canvas the program itself have pulled back; one closed its agent builder in November 2026. Here the board stays the plan and the map, the cards stay the work, and git, tests and PRs stay the proof.

### The board as the blueprint of a delivery

From the operator, 2026-12-23. A planning board and the plan `orchestrate-delivery` writes are the same thing in two forms:

| On the board                       | In the delivery                         |
| ---------------------------------- | --------------------------------------- |
| a frame                            | a milestone                             |
| a work node                        | a step: one branch, one session, one PR |
| an arrow                           | what must be ready first                |
| a fork                             | steps that may run in parallel          |
| a diamond marked as the operator's | a question that holds the next steps    |

A work node may also say how it will be built:

- **Model and effort**, chosen while planning. Today a card's model and effort are a hint, and the operator's routing table decides. Open: whether a value the operator set on a node wins over that table. Proposed: yes for the operator's, a hint for the agent's.
- **Worktree.** It does not exist while planning, so nobody types it: Harnu fills the link when the node starts, then the session and the PR. What can be planned is the branch it starts from, which the arrows already say.

A first step that needs only stage 1: `orchestrate-delivery` draws its plan as a board before it asks for the go. It is a picture of the plan, with nothing running from it.

Open for the stage 5 spec: a mission's plan only grows, and it knows nothing of decisions, loops or removed steps.

## Later, after stage 5: a map run by several agents

A someday idea from the operator, in no stage and with no spec.

- Each node says who does it: Claude plans, another agent builds, a third checks. The node shows that agent's icon.
- The orchestrator picks the agent for a node by what it is good at, and the operator can change it on the board.
- Each phase shows its own progress bar.
- What the work teaches goes back to the project memory, and the next map starts from it.

It needs stage 5, and Harnu able to run other agents: today Claude is the only one with an adapter.

## What would make this a failure

- The canvas becomes a third place to track tasks, with a status of its own beside the cards and the missions.
- A board shows green for work nobody checked.
- A board with many small nodes where one session would have done the work better.
- Adding one node reshuffles the whole board. Harnu may move whatever is in the way, the operator's nodes included, but the rest stays put, so the map stays familiar.
