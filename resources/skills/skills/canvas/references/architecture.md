# Architecture and dependencies

Parts and what connects them. There is no start, so the frames and the arrow labels carry the meaning.

- A frame is where parts live (a process, a machine, a team). That is what a reader looks for first.
- Pick one meaning for an arrow ("calls", "needs") and point every arrow that way. Two-way talk is
  one arrow with a label that says both, not two arrows: a pair of arrows reads as a knot.
- Label an arrow with what travels on it, in 1 or 2 words.
- Up to about 12 parts and as few arrows as tell the story. A part joined to everything is better
  said in its subtitle than drawn as ten arrows.
- One tone per role (ours, outside, storage), and `muted` for what is only context.

```json
[
  { "op": "add_node", "shape": "text", "label": "Who talks to whom", "style": { "fontSize": "l" } },
  {
    "op": "add_node",
    "key": "web",
    "shape": "box",
    "label": "Web app",
    "props": { "icon": "globe" }
  },
  {
    "op": "add_node",
    "key": "api",
    "shape": "box",
    "label": "API",
    "props": { "icon": "server", "subtitle": "checks every request" }
  },
  {
    "op": "add_node",
    "key": "db",
    "shape": "box",
    "label": "Database",
    "props": { "icon": "database" }
  },
  {
    "op": "add_node",
    "key": "mail",
    "shape": "box",
    "label": "Mail service",
    "props": { "icon": "cloud" },
    "style": { "tone": "muted" }
  },
  {
    "op": "add_node",
    "shape": "frame",
    "label": "Our server",
    "props": { "around": ["api", "db"] }
  },
  { "op": "add_edge", "source": "web", "target": "api", "label": "HTTPS" },
  { "op": "add_edge", "source": "api", "target": "db", "label": "queries" },
  { "op": "add_edge", "source": "api", "target": "mail", "label": "receipts" }
]
```
