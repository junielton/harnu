# 0027 · One tab layout per folder, owned by the renderer, in its own file

Date: 2026-12-02 · Status: accepted · Spec: `docs/specs/2026-12-02-tabs-shell/spec.md`

## Context

The main area has one session host, one flat stack of helper panes per folder, and full-area takeovers
that share one global slot. The tabs shell needs sessions, terminals, browsers, files and folder views
side by side, split both ways, with one layout per folder.

Facts that constrain the choice, read on `rc/sidebar-redesign`:

- `TerminalPane.vue` has one host and one attached terminal; a `claude` helper pane is a second kind of
  host that starts without a session key, so parking and re-adoption skip it.
- Agent verbs place panes through the renderer (`command-dispatch.ts` → `helpers.add*Helper`).
- `helpers.json` (version 1) holds a flat list with ratios. A build that does not know a version reads
  the file as empty, and its next write replaces it.

## Decision

1. **The layout is a binary split tree of tab groups**, one per folder path. A tree node is a group or a
   split with a direction and a ratio. A group holds the order of its tabs and its active tab. Every
   operation is a pure function on the tree, and a load repairs a damaged tree instead of dropping it.
2. **The renderer owns the layout and is its only writer.** The verbs already reach the renderer. Main
   stores the file, drops the entry of a removed folder, and reads the browser tabs from it at startup,
   because it lists the saved browsers before the window exists.
3. **The layout lives in a new file, `tab-layouts.json`.** The side panes of a folder are
   imported from `helpers.json` once. After that the old file is not written any more, except to drop a
   removed folder, so going back to an older build finds its panes.
4. **One session host.** Any number of groups can show a session through the same host, keyed by session
   id. A session has at most one tab. The `claude` helper pane type goes away.
5. **`selectedId` keeps its meaning of "the session the operator works with"**: the session tab focused
   last in the folder on screen. A separate set holds the sessions that are visible, and what asks "is
   the operator looking at it?" reads that set.

## Alternatives

- **Main owns the layout**, as other tab-based desktop apps are moving towards. It pays off with several windows or a phone
  client. Harnu has one window, and the move would put every verb through a new round trip.
- **Version 2 of `helpers.json`.** An older build would replace it with an empty version 1.
- **Every pane in a flat layer above the tree**, placed over its group. Harnu already moves a live
  terminal between hosts without losing it, and a browser page only needs new bounds.
- **A docking library.** The ones surveyed are built for React or bring their own look; the tree is small.

## Consequences

- Reads of `selectedId` stay valid; only the ones that ask "is the operator looking at it?" move.
- The session tuck, the split orientation setting and the helper stack ratios lose their reason to exist.
- A future second window needs the layout to move to main; the pure tree functions move with it.
