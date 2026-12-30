## CHANGELOG.md

### Changed

- Agents now read a long memory page in pieces. A named page answers with at most 12,000 characters
  (64,000 when asked for), so a large `decisions` page no longer fills a session's context. It opens
  on the newest decisions, and the rest is one call away. The Memory pane still shows whole pages.

## docs/harnu-features.md

Replace "Any other `page` reads that page as before." with:

Any other `page` reads that page, as a **window** of whole lines: `max_chars` (500 to 64,000,
default 12,000) sets its size, and `from_line` or `before_line` (not both) where it opens or closes.
The answer adds `startLine`, `endLine`, `totalLines`, `nextLine`, `previousLine` (`null` at an end)
and `truncated`. With neither cursor, `decisions` opens on its newest whole entries and every other
page at the top. To read on, pass `nextLine` as `from_line`; to read back, pass `previousLine` as
`before_line`. A line longer than the window comes alone, in parts: with `nextLine` pass
`nextColumn` as `column`, with `previousLine` pass the answer's `column`. Line cursors stay valid
across appends and supersede marks (on a typed page the added `superseded_by` line shares the number
of the line above it). `global/` pages follow the same rule.

## docs/user/project-memory.md

Add under "Reading memory in small pieces":

A single page can also be long: `decisions` grows with every entry. When a session asks for a page
by name, it gets at most 12,000 characters (up to 64,000 if it asks), whole lines only. `decisions`
opens on the newest entries; every other page opens at the top. The answer says where to continue,
so the session can page back or forward without losing a line. The Memory pane always shows the
whole page.
