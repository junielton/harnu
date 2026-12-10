## Once a slice has a card

A spec is frozen at its first dispatch. A slice has a card when either holds:

- the Amendments table has a row of kind `card` (`S-n → <card slug>`);
- a card whose `spec:` names this spec carries `spec-slice: S-n` (`check --cards` counts the cards
  that name the spec).

From then on, change the spec only by appending a row to Amendments · Deviations, and never edit
the body above it, not even to fix a typo:

```md
| YYYY-MM-DD | amendment | <what changed, naming the slices and ACs it touches> | <who> |
```

Then send the affected executor the change as a delta: the new row verbatim and the AC lines it
changes, to the session building that slice's card (`SendMessage` to a live peer,
`message_session` to a parked Harnu-spawned one). No session is building it yet: the next derive
at dispatch carries the change onto the backlog card. Before any slice has a card, edit the body
in place and still add the row, saying it was applied before the first dispatch.
