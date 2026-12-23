# Flow

Steps in order, with the places where it forks.

- One start, and endings the reader can find. Give the good ending `green`, a stop `red`.
- A decision is a `diamond` with `amber`, and both answers leave it as labelled arrows. Draw a check
  where it happens: if each branch runs its own, each branch has it.
- Work in parallel forks from a box, the step that starts it: two arrows with no label. From a
  diamond they would read as one _or_ the other.
- List the straight path first, then the side branches: the first path reads as the main one.
- Past about 8 steps that fall into clear phases, give each phase a numbered frame. Parallel work goes
  in one frame.
- A retry is one dashed arrow back to where the work starts again, not to the check that failed, and
  not a copy of the steps. A failure with no way back is a stop, in `red`.

```json
[
  {
    "op": "add_node",
    "shape": "text",
    "label": "How an order ships",
    "style": { "fontSize": "l" }
  },
  {
    "op": "add_node",
    "key": "in",
    "shape": "box",
    "label": "Order arrives",
    "props": { "icon": "package" }
  },
  { "op": "add_node", "key": "pick", "shape": "box", "label": "Pick the items" },
  {
    "op": "add_node",
    "key": "ok",
    "shape": "diamond",
    "label": "All there?",
    "style": { "tone": "amber" }
  },
  {
    "op": "add_node",
    "key": "wait",
    "shape": "box",
    "label": "Wait for stock",
    "props": { "icon": "clock" }
  },
  { "op": "add_node", "key": "book", "shape": "box", "label": "Book the order" },
  { "op": "add_node", "key": "pack", "shape": "box", "label": "Pack the box" },
  { "op": "add_node", "key": "slip", "shape": "box", "label": "Print the label" },
  {
    "op": "add_node",
    "key": "out",
    "shape": "box",
    "label": "Ship it",
    "props": { "icon": "rocket" },
    "style": { "tone": "green" }
  },
  { "op": "add_edge", "source": "in", "target": "pick" },
  { "op": "add_edge", "source": "pick", "target": "ok" },
  { "op": "add_edge", "source": "ok", "target": "book", "label": "yes" },
  { "op": "add_edge", "source": "ok", "target": "wait", "label": "no" },
  { "op": "add_edge", "source": "wait", "target": "pick", "style": { "stroke": "dashed" } },
  { "op": "add_edge", "source": "book", "target": "pack" },
  { "op": "add_edge", "source": "book", "target": "slip" },
  { "op": "add_edge", "source": "pack", "target": "out" },
  { "op": "add_edge", "source": "slip", "target": "out" }
]
```
