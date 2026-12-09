---
status: approved
tier: large
---

# T544 · Terminal-only tier for unmanaged CLIs (T545 unit A3)

## Problem

Harnu already recognizes two other coding CLIs when they run in a folder terminal (a plain shell
opened from a folder, session id `shellterm-<uuid>`, listed under the folder's "Terminals" heading
in the sidebar as "Terminal N"). The screen detector (`src/main/detect/screen-detect.ts` around the
pure `reduceDetect` in `detect-orchestrate-core.ts`; the `CODEX` and `AIDER` manifests in
`detect/manifest-registry.ts`; any override manifest in `~/.claude/detectors/<id>.json`) classifies
the pane by its foreground process name, its OSC title or content markers, then reads the bottom 30
lines into a `TaskState` (`working`, `needs-input`, `idle`). Today that guess is used as if it were
known: the renderer sets the terminal's `taskState` (`applyScreenState` in `stores/sessions.ts`),
which can fire a "needs input" OS notification and raise urgency, and main reports it through
`taskStateRecord()` in `src/main/mcp/tool-handlers.ts` (read by `get_fleet`, `get_session`,
`archive_session` and `wait`). The manifests say they are "NOT all verified against a live pane"
(codex's process name is unverified). ADR-0028 §8 forbids exactly that: "A feature whose flag is
off is hidden, or reads `unknown`; it never shows a confident wrong answer." Nothing on screen says
which CLI runs or that Harnu does not manage it: the sidebar row shows a terminal icon and
"Terminal N", and the tab shows no glyph.

The T545 spec (`docs/specs/T545-agent-adapter-layer.md`) decided in §7c: "For any CLI without an
adapter, offer a plain terminal pane: no fleet state, no inbox, an honest badge … **Decided: yes.**
The badge reads "Unmanaged: no state, no approvals", and under the degradation rule the dot renders
`unknown`, never idle." Its §8 card T544 adds: "behind a setting … and link a public discussion. No
telemetry is sent, so activity on that public discussion is the metric." This spec pins the surface.

**Terms.** A folder terminal is _Unmanaged_ while the setting is on and the detector names a CLI
other than Claude in it. The _terminal-only tier_ is every CLI that can only ever be Unmanaged
(every CLI except Claude today). The _detected agent_ is the manifest id the detector classified
the pane as (`codex`, `aider`, an override's id) or `null`; it is called `agent` on the wire,
`screenAgent` in the store and `unmanagedClient` in the fleet.

Request atoms (the operator's A3 brief):

- R-1 For the CLIs Harnu already detects in folder terminals (`codex` and `aider`), a terminal
  running one of them is shown as an Unmanaged client.
- R-2 The tier sits behind a setting that is off by default.
- R-3 It carries the badge "Unmanaged: no state, no approvals".
- R-4 Its dot renders `unknown`, never idle.
- R-5 It has no fleet state, no Approval Inbox, no workers and no adapter.
- R-6 No telemetry: the probe is a link to a public GitHub discussion where people say which CLI
  they want, and activity on that discussion is the metric.
- R-7 The operator creates the discussion. The link is a single constant with an obvious
  placeholder, its title and body are drafted for the operator to post, and the PR lists filling in
  the URL as an open item.
- R-8 The spec pins where the badge and the dot appear, the setting's name and location, the link
  target, how a detection becomes and stops being Unmanaged, and the acceptance criteria.
- R-9 The repo contracts hold: `design.md` first, `en` and `pt-BR` strings, a label or tooltip on
  every control, a `CHANGELOG.md` entry, `docs/user/`, and `docs/harnu-features.md` when an agent
  reads something new.
- R-10 It is verified in the real app, with screenshots.
- R-11 The T545 spec marks A3 done in §8 and moves decided item 1 to shipped.

## Goals

**The setting.** Settings → General, one toggle row placed right after the Haiku auto-name row,
off by default:

- label: "Show other agent CLIs as Unmanaged"
- hint: "Codex, Aider and other CLIs Harnu recognizes in a folder terminal get an Unmanaged badge
  and an unknown dot instead of a guessed state. Harnu tracks no state and handles no approvals for
  them."
- then a separate `<button>` styled as a link (`text-accent hover:underline`, 12px), "Tell us
  which CLI you want supported", that opens the discussion through `shellOpenExternal`.

The value lives in `localStorage` under `om2tab.unmanagedClients` (`'true'` or absent), like the
Haiku auto-name toggle. `src/renderer/src/lib/unmanaged-clients.ts` owns it: a module-level
`unmanagedClientsEnabled` ref (Vue `ref`, so it is reactive), read once at load, written only by
`setUnmanagedClientsEnabled(on)`, and imported by the sessions store and `SettingsDialog.vue`.

- G-1 **The wire.** `reduceDetect` changes. `DetectOutcome` gains `agent: string | null`, the
  **wire id**: the manifest id when it matches `[A-Za-z0-9._-]{1,40}`, else `other`, else `null`
  for an unrecognized pane (`wireAgentId(id)` in `detect-orchestrate-core.ts` does the mapping, and
  `DetectState.agent`, which already exists, stores the wire id; `explain.agent` stays the raw id for the tuning log). It also gains `send: boolean`, true when the `TaskState`
  or the wire id differs from the previous `DetectState` (a plain `!==` on each, no smoothing).
  `emit` keeps its meaning and still feeds the `screenStates` map and the tuning log. `screen-detect.ts` sends when `send` is true, with the current state:
  the `screen:state` message goes from `{ sessionId; taskState: TaskState | null }` to
  `{ sessionId; taskState: TaskState | null; agent: string | null }`. A recognized pane always has a
  non-null `TaskState`; an unrecognized one sends `taskState: null, agent: null`. The per-session
  `DetectState` is already dropped on `pane:screen-detach` when the terminal closes.
- G-2 **Becoming and ending.** `unmanagedClientOf(sessionId)` in the sessions store is computed from
  `(unmanagedClientsEnabled, screenAgent)`: the wire id when the setting is on and the id is
  non-null and not `claude` (compared lowercased), else `undefined`. A `claude` started inside a folder terminal has no
  manifest, so the detector sends `agent: null`; the `claude` guard covers an override someone names
  `claude`. A Claude session is never screen-read. Unmanaged ends on `agent: null` (the CLI exited,
  or its content markers left the screen), on closing the terminal, or on turning the setting off.
- G-3 **One reducer.** The store keeps two reactive maps, `screenTaskState` and `screenAgent`
  (`reactive(new Map<string, …>())`, keyed by session id), written by every `screen:state` message
  (`taskState: null` deletes the stored state; `closeFolderTerminal` deletes both).
  `syncScreenTaskState(sessionId)` is the only writer of a folder terminal's `taskState`: `undefined`
  while Unmanaged, else the stored screen state (or `undefined`). `applyScreenState(sessionId: string, taskState: TaskState | null, agent: string | null)`, a member of the Pinia store whose existing `window.api.onScreenState` subscription (in `stores/sessions.ts`) passes the new field, stores, then calls it; a watch on `unmanagedClientsEnabled` calls it for every folder terminal. It runs
  `markUrgencyEdge` on every change of `taskState` (going Unmanaged clears urgency like a revert does
  today) and `maybeNotify` on a change to a real state, so turning the setting off with a stored
  `needs-input` notifies, as a fresh `needs-input` would. The store exports `applyScreenState`,
  `unmanagedClientOf` and `screenAgentOf` for the tests.
- G-4 **What else reads the state.** In the renderer a folder terminal's state is read only through
  its `taskState` (notifications, urgency, attention and Your move); the sidebar and the tab never
  painted a folder terminal's activity. In main every reader goes through `taskStateRecord()` in
  `tool-handlers.ts`, which now passes the screen states through
  `withholdUnmanaged(states, shellSessions)` (pure, in `shell-session-core.ts`: `(states: Record<string, TaskState>, shell: readonly ShellSessionInfo[]) => Record<string, TaskState>`, a new object without the Unmanaged ids) with the reported
  shell sessions from `getShellSessions()`. So `get_fleet`, `get_session`, `wait` and
  `archive_session` see no state for an Unmanaged terminal. There is a window between the
  `screen:state` that names an agent and the renderer's next report (one renderer tick, the report
  being synchronous after the watch) in which main still holds the screen state.
- G-5 **The names.** `clientDisplayName(id, t)` returns "Codex" for `codex`, "Aider" for `aider`,
  `t('unmanaged.otherClient')` ("Other CLI") for `other`, and any other id unchanged. N is the
  terminal's existing per-folder number: the 1-based index in `terminalsForFolder` that "Terminal N"
  uses today (it renumbers when an earlier terminal closes, as today); `TabStrip.vue` already
  computes it (`terminalIndex`).
- G-6 **The glyph and the view model.** `terminalGlyph(s: Session, store: { unmanagedClientOf(id: string): string | undefined }): 'unknown' | null` in `session-dot.ts` returns `'unknown'` for an Unmanaged folder terminal and `null` otherwise; it does not go through `dotFor`
  and needs no fake signal. `terminalView({ client, n, t }): { label: string; tooltip: string }` in `unmanaged-clients.ts` (beside `clientDisplayName`; `t: (key: string, params?: Record<string, unknown>) => string`, a stub in the AC-15 test) (`client` is the wire id or `undefined`, `t` the i18n function the component
  passes) returns, when `client` is set, label `t('unmanaged.rowLabel', { client: name, n })` and
  tooltip `label · t('unmanaged.tabHint')`; otherwise label `t('sidebar.terminalLabel', { n })` and
  the label as tooltip, today's values.
- G-7 **The sidebar row** (`SidebarFolder.vue`, "Terminals" heading). Before: terminal icon,
  "Terminal 2". While Unmanaged: the ring **replaces** the terminal icon in the 12px glyph slot,
  using the markup the row already has for a session's `unknown` dot (design.md §6 "Session status":
  6px, `border border-dashed border-text-3`, `rounded-full`); the label reads "Codex · 2" and
  truncates (`flex-1 truncate`) before the badge does; the **Unmanaged badge** sits after the label
  (`shrink-0`), before the close control.
- G-8 **The tab** (`TabStrip.vue`). A folder terminal's tab has no glyph today. While Unmanaged it
  gains the ring in the place a session tab draws its dot (before the label: the `views` computed in `TabStrip.vue` sets the terminal view's `dot` from `terminalGlyph`, and the template's existing `tab.dot === 'unknown'` branch draws it), the label "Codex · 2" and the tooltip "Codex · 2 · Unmanaged: no state, no
  approvals". No badge in the tab.
- G-9 **The badge** (`UnmanagedBadge.vue`). design.md §6 "Badges" gains an "Unmanaged badge"
  paragraph before the component exists: the **Default** variant's colors (`bg-surface`,
  `text-text-3`, `border border-border`, `rounded-full`), compacted for a 26px row: `h-4 px-1.5 text-[10px] font-medium leading-[14px]`, no icon, no new token; the design.md paragraph carries these sizes, the 10-10.5px the sidebar's chips already use. Prop: `client`
  (the display name). Visible text per D-1 (default "Unmanaged", which the build uses unless the operator picks the other option). `title` and `aria-label`:
  "Unmanaged: no state, no approvals. Click to ask for full {client} support." It is a
  `span role="button"` with `tabindex="-1"` inside the row's `<button>`, the pattern the row's close
  control already uses; its click calls `shellOpenExternal(UNMANAGED_DISCUSSION_URL)` and stops
  propagation, so the row is not selected.
- G-10 **The fleet.** The renderer's report (the `watch` in `stores/sessions.ts` that calls
  `window.api.fleetReportShellSessions`, a whole-set replace on `fleet:shell-sessions`) adds
  `unmanagedClient` to an entry that has one, and its watch signature now includes each terminal's
  `unmanagedClientOf`, so it re-sends when the terminal list, an agent or the setting changes.
  `ShellSessionInfo` gains `unmanagedClient?: string`, kept by `sanitizeShellSessions` only when it
  matches `[A-Za-z0-9._-]{1,40}`. `toFleetInputs()` (`tool-handlers.ts`) copies it onto the folder
  terminal's `FleetSessionInput` (new field `unmanagedClient?: string`), and `buildFleetSnapshot()` (`mcp/fleet-snapshot.ts`) projects it as
  `unmanagedClient` and omits `taskState` for that row. The row keeps its other fields (`sessionId`,
  `folderAlias`, `status: "active"`, `isSidechain`, `modified`, `agentControllable`, `inflight: false`; no `provider`,
  `owner` or `qualifiedId`). `get_fleet` and `get_session` both build rows through `toFleetInputs()`
  then `buildFleetSnapshot()`. `buildMissionFleetProjection` (`mission_get`) is unchanged: a folder
  terminal is not a mission session. `tool-catalog.ts` is unchanged; `docs/harnu-features.md`
  documents the field.
- G-11 **The link.** `UNMANAGED_DISCUSSION_URL` in `unmanaged-clients.ts` is the only definition of
  the URL; the badge and the setting both import it (the repository is `junielton/harnu`, from
  `package.json` `repository`). Until the operator posts the discussion it is
  `https://github.com/junielton/harnu/discussions/PLACEHOLDER-T544`, which opens a 404 page. The PR
  body carries an unchecked operator item to post the discussion and replace it before merging. The
  title and body are drafted in `discussion-draft.md` beside this spec.
- G-12 **The strings** (`en` below; `pt-BR` translates them): `unmanaged.badge` (D-1),
  `unmanaged.badgeHint` "Unmanaged: no state, no approvals. Click to ask for full {client}
  support.", `unmanaged.tabHint` "Unmanaged: no state, no approvals", `unmanaged.rowLabel`
  "{client} · {n}", `unmanaged.otherClient` "Other CLI", and `settings.unmanagedClients.label`,
  `.hint` and `.link` with the texts above.
- G-13 **The docs.** `docs/user/sessions.md` describes the Unmanaged row, tab and badge;
  `docs/user/settings.md` the setting; `docs/user/agent-control.md` that a session reading the fleet
  sees `unmanagedClient` and no state for such a terminal. `CHANGELOG.md` gets a 2026-12-09 entry.

**Already true, no work:** a folder terminal gets no Approval Inbox row (approvals come only from
Claude hooks); `message_session` refuses it (`harnuOwnsSession` fails with
`RECIPIENT_NOT_HARNU_SPAWNED` in `mcp/tool-handlers.ts`); and Scheduler workers launch only Claude
(`resolveClaudePath` in `scheduler-shell.ts`, AC-18), so a terminal-only CLI runs no worker (T545
§5.9).

**Non-goals:**

- NG-1 No telemetry and no counting of any kind. Harnu sends nothing; the only outbound action is
  the browser opening the link when the operator clicks it (R-6).
- NG-2 No client chooser in the tab strip's `+` menu and no client chips (T545 §5.14 items 1 and 2,
  and the chip badges): those belong to the T545 D track. A3 labels terminals the operator already
  opened (R-1).
- NG-3 No new screen manifest (opencode, goose), no change to the `codex` and `aider` rules, and no
  hold before `agent: null` ends Unmanaged. A content-only manifest whose markers scroll away ends
  it early; the screen state is then applied as today, and a user tunes that with an override
  manifest (R-1).
- NG-4 No table of resume arguments, which T545 §7c lists as optional (R-1).
- NG-5 No message delivery to an Unmanaged terminal (T545 §5.15's guarded paste) (R-5).
- NG-6 No adapter and no Scheduler change (R-5).
- NG-7 No public post made by Harnu or by an agent: the operator posts the discussion (R-7).
- NG-8 The spec does not prescribe test mechanics (module resets, harness setup) beyond the named
  tests (R-8).

**Anti-goals:** an Unmanaged terminal ever painted `idle`, `working` or `needs-input`; a badge or
copy that reads as support; any request leaving the machine without a click.

## Slices

All three slices land on one branch, `feat/T544-terminal-only-tier`, in one PR. `substrate:
session` means the slice is built in this session, not in a fresh worktree.

### S-1 · The detected agent reaches the renderer and the fleet

- depends-on: —
- substrate: session
- files-may-touch: `src/main/detect/detect-orchestrate-core.ts`, `src/main/detect/screen-detect.ts`, `src/main/detect/shell-session-core.ts`, `src/main/mcp/tool-handlers.ts`, `src/main/mcp/fleet-snapshot.ts`, `src/preload/index.ts`, `src/renderer/src/stores/sessions.ts`, `src/renderer/src/lib/unmanaged-clients.ts`, `src/renderer/src/components/session-dot.ts`, `tests/screen-agent-wire.test.ts`, `tests/unmanaged-clients.test.ts`, `tests/unmanaged-fleet.test.ts`, `tests/detect-orchestrate-core.test.ts`, `tests/shell-session-core.test.ts`, `tests/mcp-fleet-snapshot.test.ts`, `tests/sessions-store.test.ts`
- produces: screen-agent-wire, unmanaged-state, unmanaged-view, unmanaged-fleet-marker
- consumes: existing:screen-detect, existing:session-signal-dot
- acs: AC-1, AC-3, AC-4, AC-5, AC-6, AC-14, AC-15, AC-18, AC-22, AC-23

### S-2 · The badge, the glyph and the setting

- depends-on: S-1
- substrate: session
- files-may-touch: `design.md`, `CLAUDE.md` (the design-entity map row for `UnmanagedBadge.vue`), `src/renderer/src/components/UnmanagedBadge.vue`, `src/renderer/src/components/SidebarFolder.vue`, `src/renderer/src/components/TabStrip.vue`, `src/renderer/src/components/SettingsDialog.vue`, `src/renderer/src/i18n/en.json`, `src/renderer/src/i18n/pt-BR.json`, `tests/unmanaged-badge.test.ts`
- produces: unmanaged-badge
- consumes: unmanaged-state, unmanaged-view
- gated-by: D-1
- acs: AC-7, AC-8, AC-9, AC-16, AC-20

### S-3 · Docs, live verification, the discussion draft and the T545 bookkeeping

- depends-on: S-2
- substrate: session
- files-may-touch: `CHANGELOG.md`, `docs/user/sessions.md`, `docs/user/settings.md`, `docs/user/agent-control.md`, `docs/harnu-features.md`, `docs/specs/T545-agent-adapter-layer.md`, `docs/specs/2026-12-09-t544-terminal-only-tier/spec.md`, `docs/specs/2026-12-09-t544-terminal-only-tier/critics.md`, `docs/specs/2026-12-09-t544-terminal-only-tier/discussion-draft.md`
- produces: —
- consumes: unmanaged-badge, unmanaged-fleet-marker
- acs: AC-10, AC-11, AC-12, AC-13, AC-17, AC-19, AC-21, AC-24, AC-25, AC-26

## Acceptance criteria

Proof kinds are the template's: `test:` a named test, `script:` a command that exits 0, `capture:` a
screenshot of the real app attached to the PR, `record:` a file or PR text to inspect. AC-2 was
merged into AC-12, AC-24 and AC-25 and is not reused.

| id    | statement                                                                                                                                                                                                                                                                                                                                 | proof                                                                                                                             | refines/inherits | covers         |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------- | -------------- |
| AC-1  | With the setting off (the default), and with it on while the agent is `null`, a folder terminal behaves as before: its latest screen state is its `taskState`, a `needs-input` notifies, and it has no badge and no glyph.                                                                                                                | test:tests/unmanaged-clients.test.ts::setting off keeps the screen-derived state                                                  | —                | R-2            |
| AC-3  | With the setting on and an agent detected, the terminal's `taskState` stays `undefined` whatever screen state arrives, so no notification and no urgency fire.                                                                                                                                                                            | test:tests/unmanaged-clients.test.ts::unmanaged withholds the screen state                                                        | ADR-0028 §8      | R-4, R-5       |
| AC-4  | With an Unmanaged terminal reported, `buildFleetSnapshot` projects `unmanagedClient` and no `taskState` for its row, and `withholdUnmanaged` drops its screen state.                                                                                                                                                                      | test:tests/unmanaged-fleet.test.ts::unmanaged terminal has no task state in the fleet                                             | —                | R-5            |
| AC-5  | Unmanaged ends on `agent: null`, on closing the terminal, and on turning the setting off; turning the setting on while an agent is detected withholds the state at once, and turning it off applies the latest state received meanwhile.                                                                                                  | test:tests/unmanaged-clients.test.ts::unmanaged follows the agent, the close and the setting                                      | —                | R-8            |
| AC-6  | `reduceDetect` sets `send` when only the wire id changes, never when neither the wire id nor the `TaskState` changes, and maps an out-of-pattern id to `other`.                                                                                                                                                                           | test:tests/screen-agent-wire.test.ts::sends on an agent change alone                                                              | —                | R-1, R-8       |
| AC-7  | The badge shows the D-1 text, its `title` and `aria-label` carry "Unmanaged: no state, no approvals. Click to ask for full Codex support.", and only a click calls `shellOpenExternal` with `UNMANAGED_DISCUSSION_URL`, without selecting the row.                                                                                        | test:tests/unmanaged-badge.test.ts::click opens the discussion                                                                    | —                | R-3, R-6       |
| AC-8  | Settings → General has the row "Show other agent CLIs as Unmanaged", off when `om2tab.unmanagedClients` is absent, saved there when toggled, with the discussion link button.                                                                                                                                                             | test:tests/unmanaged-badge.test.ts::the setting defaults off and persists                                                         | —                | R-2, R-6       |
| AC-9  | Every new string exists in `en.json` and `pt-BR.json`.                                                                                                                                                                                                                                                                                    | script:node scripts/ci/i18n-parity.mjs                                                                                            | —                | R-9            |
| AC-10 | `docs/harnu-features.md` says a folder-terminal fleet row may carry `unmanagedClient` and then has no `taskState`.                                                                                                                                                                                                                        | script:grep -q "unmanagedClient" docs/harnu-features.md                                                                           | —                | R-9            |
| AC-11 | The discussion's title and body are drafted for the operator.                                                                                                                                                                                                                                                                             | record:docs/specs/2026-12-09-t544-terminal-only-tier/discussion-draft.md                                                          | —                | R-6, R-7       |
| AC-12 | The real app, run as an isolated second instance, shows the setting off in Settings → General.                                                                                                                                                                                                                                            | capture:settings-general@unmanaged-off                                                                                            | —                | R-2, R-10      |
| AC-13 | The T545 spec's A3 row starts "T544 demand probe and terminal-only tier, done 2026-12-09".                                                                                                                                                                                                                                                | script:grep -q "terminal-only tier, done 2026-12-09" docs/specs/T545-agent-adapter-layer.md                                       | —                | R-11           |
| AC-14 | With the setting on, `agent: 'claude'` and `agent: null` never make a terminal Unmanaged.                                                                                                                                                                                                                                                 | test:tests/unmanaged-clients.test.ts::claude is never unmanaged                                                                   | —                | R-1            |
| AC-15 | `terminalGlyph` returns `'unknown'` only for an Unmanaged terminal, and `terminalView` gives "Codex · N", "Aider · N", "Other CLI · N" or the raw override id, with the tab tooltip, and today's label otherwise.                                                                                                                         | test:tests/unmanaged-clients.test.ts::row and tab view model                                                                      | —                | R-1, R-4       |
| AC-16 | Every new control has a visible label or a `title` and an `aria-label`.                                                                                                                                                                                                                                                                   | test:tests/icon-button-labels.test.ts                                                                                             | —                | R-9            |
| AC-17 | `CHANGELOG.md`, `docs/user/settings.md` and `docs/user/sessions.md` all mention Unmanaged.                                                                                                                                                                                                                                                | script:grep -q "Unmanaged" CHANGELOG.md && grep -q "Unmanaged" docs/user/settings.md && grep -q "Unmanaged" docs/user/sessions.md | —                | R-9            |
| AC-18 | Scheduler workers launch only Claude.                                                                                                                                                                                                                                                                                                     | script:grep -q "resolveClaudePath" src/main/scheduler-shell.ts                                                                    | —                | R-5            |
| AC-19 | The PR body carries an unchecked operator item: post the discussion from `discussion-draft.md` and replace `PLACEHOLDER-T544` in `UNMANAGED_DISCUSSION_URL` before merging.                                                                                                                                                               | record:pr-body                                                                                                                    | —                | R-7            |
| AC-20 | `design.md` §6 "Badges" specifies the Unmanaged badge.                                                                                                                                                                                                                                                                                    | script:grep -q "Unmanaged badge" design.md                                                                                        | —                | R-3, R-9       |
| AC-21 | §10 of the T545 spec has a "Shipped" heading holding item 1, which leaves the "Decided in review" list.                                                                                                                                                                                                                                   | script:grep -q "^### Shipped" docs/specs/T545-agent-adapter-layer.md                                                              | —                | R-11           |
| AC-22 | `sanitizeShellSessions` keeps an in-pattern `unmanagedClient` and drops any other value.                                                                                                                                                                                                                                                  | test:tests/unmanaged-fleet.test.ts::sanitizer bounds the client id                                                                | —                | R-5            |
| AC-23 | The shell-session report is re-sent with `unmanagedClient` when an agent is detected or the setting flips.                                                                                                                                                                                                                                | test:tests/unmanaged-clients.test.ts::the fleet report follows the agent and the setting                                          | —                | R-5            |
| AC-24 | The real app with `codex` running in a folder terminal and the setting on shows the ring, "Codex · N" and the badge in the sidebar row. If codex is not detected live, a throwaway script that prints `Aider v0.86.2` and `with diff edit format` then waits at `> ` (aider's content markers) stands in, and the PR says which was used. | capture:sidebar@unmanaged-live                                                                                                    | —                | R-1, R-3, R-10 |
| AC-25 | The same terminal's tab shows the ring, the label and the tooltip.                                                                                                                                                                                                                                                                        | capture:tab@unmanaged-live                                                                                                        | —                | R-4, R-10      |
| AC-26 | `docs/harnu-features.md`'s version marker is one higher than on `main`.                                                                                                                                                                                                                                                                   | script:git diff origin/main -- docs/harnu-features.md \| grep -q "^+<!-- harnu-features v"                                        | —                | R-9            |

## Open decisions

| id  | question                                                                                                       | options                                                                                                      | default                                                                                                | status                              |
| --- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| D-1 | What does the badge show as visible text (R-3)? The sidebar row has room for about one word after "Codex · 2". | "Unmanaged", full wording in the tooltip; the full "Unmanaged: no state, no approvals", truncating the label | "Unmanaged", with "Unmanaged: no state, no approvals" in its `title`, `aria-label` and the tab tooltip | resolved · "Unmanaged" · 2026-12-09 |

## Amendments · Deviations

| date | kind | what changed | by  |
| ---- | ---- | ------------ | --- |
