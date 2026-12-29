# Timeline

Moments in time order. The reader asks "when", so the date or the version is on every node.

- One chain: each moment points at the next. No branches; a branching history is a flow.
- The name is the event, the subtitle is when: "Beta opens" / "March".
- `green` for what already happened, no tone for what is ahead, `amber` for a date still open.
- Frames for periods ("1 · Spring"), only when a period holds two moments or more.

```json
[
  { "op": "add_node", "shape": "text", "label": "Road to version 2", "style": { "fontSize": "l" } },
  {
    "op": "add_node",
    "key": "spec",
    "shape": "box",
    "label": "Spec agreed",
    "props": { "subtitle": "January", "icon": "file-text" },
    "style": { "tone": "green" }
  },
  {
    "op": "add_node",
    "key": "beta",
    "shape": "box",
    "label": "Beta opens",
    "props": { "subtitle": "March", "icon": "users" }
  },
  {
    "op": "add_node",
    "key": "ga",
    "shape": "box",
    "label": "Public release",
    "props": { "subtitle": "date open", "icon": "flag" },
    "style": { "tone": "amber" }
  },
  { "op": "add_edge", "source": "spec", "target": "beta" },
  { "op": "add_edge", "source": "beta", "target": "ga" }
]
```
