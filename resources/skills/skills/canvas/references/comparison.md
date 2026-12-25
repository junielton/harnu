# Comparison

Two or three options, so that the difference is what the eye finds.

- One frame per option, named after it. No arrow ever joins two options: Harnu then sets the frames
  apart, aligned.
- Draw both options at the same grain, step for step in the same order, so the difference shows as
  the one node that is not there or not the same.
- Tone only the differences (`green` for the gain, `red` for the cost) and leave the shared steps
  plain. A colour per option hides where they differ.
- Say which you would pick in a `text` node with no arrow, or in the chat. Not by colouring a frame.

```json
[
  {
    "op": "add_node",
    "shape": "text",
    "label": "Cache in memory or on disk?",
    "style": { "fontSize": "l" }
  },
  { "op": "add_node", "key": "a1", "shape": "box", "label": "Request" },
  { "op": "add_node", "key": "a2", "shape": "box", "label": "Look in memory" },
  {
    "op": "add_node",
    "key": "a3",
    "shape": "box",
    "label": "Gone on restart",
    "style": { "tone": "red" }
  },
  { "op": "add_node", "key": "b1", "shape": "box", "label": "Request" },
  { "op": "add_node", "key": "b2", "shape": "box", "label": "Look on disk" },
  {
    "op": "add_node",
    "key": "b3",
    "shape": "box",
    "label": "Survives restart",
    "style": { "tone": "green" }
  },
  {
    "op": "add_node",
    "shape": "frame",
    "label": "In memory",
    "props": { "around": ["a1", "a2", "a3"] }
  },
  {
    "op": "add_node",
    "shape": "frame",
    "label": "On disk",
    "props": { "around": ["b1", "b2", "b3"] }
  },
  { "op": "add_edge", "source": "a1", "target": "a2" },
  { "op": "add_edge", "source": "a2", "target": "a3" },
  { "op": "add_edge", "source": "b1", "target": "b2" },
  { "op": "add_edge", "source": "b2", "target": "b3" }
]
```
