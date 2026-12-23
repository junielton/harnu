# States and screen maps

Where something can be, and what moves it. A state is an `ellipse`; a screen is a `box`.

- The arrow label is the event that moves it ("pays", "closes"), on every arrow: without it the
  board only says that two states are related.
- Draw the usual path first, so it reads straight. Returns are dashed.
- "Cancel from anywhere" is one note in the title (an `ellipse` takes no subtitle), not an arrow
  from every state.
- `green` for the good final state, `red` for the failed one.

```json
[
  {
    "op": "add_node",
    "shape": "text",
    "label": "Life of a ticket (any state can be closed)",
    "style": { "fontSize": "l" }
  },
  { "op": "add_node", "key": "new", "shape": "ellipse", "label": "New" },
  { "op": "add_node", "key": "open", "shape": "ellipse", "label": "Being worked on" },
  {
    "op": "add_node",
    "key": "done",
    "shape": "ellipse",
    "label": "Solved",
    "style": { "tone": "green" }
  },
  { "op": "add_edge", "source": "new", "target": "open", "label": "picked up" },
  { "op": "add_edge", "source": "open", "target": "done", "label": "fix confirmed" },
  {
    "op": "add_edge",
    "source": "done",
    "target": "open",
    "label": "reopened",
    "style": { "stroke": "dashed" }
  }
]
```
