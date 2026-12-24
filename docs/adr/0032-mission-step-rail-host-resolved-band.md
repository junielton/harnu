# ADR-0032 — the mission step rail is host-resolved band content, and a press is an event Harnu acts on

- **Status:** proposed
- **Date:** 2026-10-09 (round 5); amended 2026-10-22 (amendment 1)
- **Card:** T454 · Spec: [`00-spec.md`](../specs/T454-mission-step-rail/00-spec.md), [`02-host.md`](../specs/T454-mission-step-rail/02-host.md)
- **Related:** ADR-0018 (the Harnu mod as integration substrate), ADR-0019 (the `$.harnu` noun's
  transport), T389 P4W2 (the terminal band), T257 (the review-selection band that shipped on the same slot), T447 (the `$.harnu` noun and its D-A)

## Context

The rail draws a session's own Mission step above the prompt and lets the person at that terminal
claim the step, raise or clear a blocker, or log a note with a key. Four facts constrain where it
can live, how a press reaches a mission, and what may aim it:

1. The sessions it is for, executors an orchestrator dispatched with `create_session`, are spawned
   **without** the Harnu MCP server (`src/main/pty.ts:1554-1561`). `$.mcp.call('harnu', …)` has no
   server there, and T447's `$.harnu` noun answers `NO_MCP` for every mission method.
2. The Harnu mod (`harnu-companion`) **is** loaded in every such session
   (`src/main/pty.ts:1576-1600`) and already holds a command channel to Harnu (T389 P2W1). It may not
   call `$.mcp.call` (T389 SEC-9 (b)), and it may have one `AbovePrompt` hook (MOD-4), which T389
   P4W2 specified and T257 shipped on 2026-10-20 for the review companion.
3. Nothing the mod says is authority. Any plugin can rewrite a `$.state` value through a
   `state.set` hook and post events with the readable `conn` (smoke D6). The `session.rebound`
   handler re-keys a binding on the mod's word (`identity-adapter.ts:259-268`), so the binding's
   `sid` is sensor traffic too (SEC-3b: no consumer trusts events as authority).
4. Harnu main already derives every open mission (`listMissionViews`), owns the PTY index that maps
   a PTY to the session keys Harnu itself observed, and owns the `mission_*` handlers, the
   blocked-folder check and the audit log.

## Decision

1. **The rail is a second client of the shipped band hook.** It is drawn by the one `AbovePrompt`
   hook the companion already has, but it carries its own state key (`rail`) and its own command
   (`ui.rail.set`), because `ui.band` is T257's: its parser drops unknown fields, `line: null`
   clears its whole key, and three locks reserve it for the `read-only` class. A fixed priority
   picks one row: the rail while the person is mid-input, then a live review selection, then the
   idle rail. No second site, no second plugin.
2. **Harnu main resolves and pushes, on its own clock.** Main matches the binding to its mission
   and step (owner; child by a `session` link; display-only child by a `worktree` link), builds the
   rail from the mission's `derived.progress`, and pushes it over the channel when the value
   changes, from a timer it owns and after every mission write. The match is one pure function
   that T447's D-A verb can later wrap, each keeping its own role order.
3. **A write is aimed only with ids Harnu observed.** The ids a press may target are those Harnu's
   PTY index holds for the binding's PTY: the spawn key, migrations Harnu correlated itself, never
   the binding's `sid` and never a `session.rebound`. One companion-reported id is trusted: the
   one a fresh executor's first hello names when it binds the PTY's own synthetic row, under five
   conditions Harnu checks itself (the transcript landed in the PTY's folder, no other PTY or
   synthetic row is there, it is new and held by no other PTY, and no mission links it). A rebound
   (`/clear`, `/resume`) is recorded (audit, the operator gesture of OQ-8), flagged contested when
   a step or an owner links it, and never matches: Harnu cannot tell a genuine `/clear` from a
   forged rebound once a step links the id, so that rule is fail-closed.
4. **A press is an edge event carrying the action and the revision the person saw.** Harnu main
   checks it, takes the mission and step from its own record of that revision (which must still be
   the current target, else `RAIL_STALE`), and applies the verb's own pure mutation together
   with a Log entry in one locked write, under a `· rail ·` header (`mission_log` will neutralise
   heading lookalikes, W2) and with a `via: 'rail'` mark on the record, which no verb can set and
   every verb clears. It never reaches an operator door
   (verify, checks, re-scope, end).
5. **What the person started, the person ends.** An open confirm or text field is never removed by
   a push, an expiry or a width change; its target is checked when the person ends it. An idle
   row that drew keys keeps one. A key the band does not bind sends the keyboard back to the
   prompt (observed live), so removing a field under someone's typing would deliver the rest of it
   to the model.
6. **The rail is opt-in for good.** The Harnu mod key `rail` defaults to `false` and no wave flips
   it; the switch is in Settings → Mods. A default-on idea is an open question for the operator.
7. **The mission's progress is also pinned in the status line.** The mod builds the text from
   numbers and closed words in the pushed value and calls `$.ui.status`; it never touches the
   user's `statusLine` setting or Harnu's footer telemetry.

## Consequences

- The rail works in every session Harnu spawns, with or without MCP, and costs no MCP or `gh` call
  per session: it reuses or runs the mission list on a 20 s timer of its own, with no GitHub wait,
  and republishes on every mission write.
- A sibling plugin in the same session can still forge a press (tokens are correlation, SEC-3). The
  effect is bounded to four agent-level writes on the step Harnu resolved from its own ids, one per
  2 s, each under a `· rail ·` header, marked and audited. It can also relabel the rail's Buttons,
  since plugins of one tier are not isolated. The model cannot press. In "Ask before agent
  actions" mode the rail is display only.
- After a `/clear` or `/resume` typed in an executor the rail is display-only through a `worktree`
  link, or absent, until Harnu respawns the session (a spawn key) or the operator uses a gesture
  (OQ-8). Fresh executors, which in companion mode `active` reach their real id through a
  `companion` migration, keep their actions through the spawn-claim rule. A stronger design that
  needs no claim, minting the id with `--session-id`, is OQ-B.
- An executor whose band drew keys and whose mission closes shows a Dismiss row until someone
  presses it; the mod cannot tell whether the band had the keyboard.
- Residual, named: a letter for a key no longer drawn sends the keyboard to the prompt (K-10). A
  field the person walks away from stays drawn: no timer closes it, because every close tried
  either left nothing focusable or sent the person's next letter to the prompt.
- The companion already has a `ui.render` hook (T257), so the rail adds no Mods-tab chip. The
  mission file gains two optional fields (`Blocker.via`, `MissionStep.claimedVia`).
- P4W2 is amended in ten named places (spec §4.3), the last two for the shared slot and the status line, including its "no band inside Harnu" rule for
  linked children (the Topbar pill is owner-only) and its "no Button in the band" non-goal.

## Alternatives considered

- **A third-party mod on `$.harnu` (T447).** Rejected: it needs MCP, which the rail's main
  sessions do not have; it would also add a poll per session.
- **A separate plugin with its own `$.mcp.call`.** Rejected for the same reason, and it would put a
  second `AbovePrompt` site next to the companion's.
- **The mod sends the step id, or a session id, with the press.** Rejected: both can be rewritten
  or forged by any plugin; the host must name the target.
- **An id chain from `session.rebound` (round 1's `sidHistory`).** Rejected: it would let a forged
  rebound aim a press at any linked step.
- **Run the verb's handler, then `mission_log`.** Rejected: two writes, a gap between them, and a
  Log line any MCP holder could forge verbatim.
- **Presses as operator doors (renderer-only writes).** Rejected: the operator doors are reachable
  only from renderer IPC by design, and a press arrives over an untrusted channel.
- **Replace a field with a final row when its target goes.** Rejected after the live run: the
  person's next letters would go to the prompt.
- **Send the current revision with a press.** Rejected: a note typed for step 3 would be applied
  to whatever step the host resolves when Enter is pressed. A press names the revision the person
  saw.
- **Trust the Log header as provenance.** Rejected: `mission_log`, `mission_verify_step` and
  `mission_set_end` insert caller text raw. `via` and `claimedVia` are the marks; one shared helper (W2)
  will neutralise heading lookalikes in every free-text path to the Log.
- **Trust no companion-reported id.** Rejected after the round-4 grading: in companion mode
  `active` a fresh executor reaches its real id through a `companion` migration, so the rail would
  work in the legacy modes only. The spawn claim is trusted under S1–S5, rebounds never.
- **Close an abandoned field on a timer.** Rejected after the round-3 grading: to idle it leaves
  nothing focusable when the line is gone, and with the line present the person's next letter
  goes to the prompt. The pinned revision makes a lingering field safe.

- **Carry the rail in `ui.band.set` (round 5's plan).** Rejected on `MAIN`: the shipped parser drops
  the field, a clear from either producer would erase the other's line, and widening the
  `read-only` locks to carry it would loosen a shipped feature's guard.
- **Turn the rail on by default once the live checks pass (round 5's W3).** Withdrawn by the
  operator: opt-in permanently; any default-on idea goes to OQ-C.

## Kill criteria

- W0 shows that Harnu's watcher does not see a `/clear`'s transcript in time: the operator
  gesture of OQ-8 has nothing to corroborate, and an executor that clears its context stays
  display-only until it is respawned.
- W0 shows that a process the Bash tool starts can read `conn`: the action half (W2) does not ship
  until presses carry a proof the model cannot produce.
- W0 shows that the field rule does not hold in Harnu's xterm.js (keys typed into an open field
  reach the prompt): the action half waits until it does.
