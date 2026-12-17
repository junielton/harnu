# Automations P5 S-12 — a run's own credential (plan)

Spec: `docs/specs/2026-12-11-automations-p5-events/spec.md`, R-7 and slice S-12, AC-4.
Mission `mnt-e05b7a71`, step `stp-14`. Base: `feat/automations-phase-5`.

## Goal

Every _Make changes_ (act) run connects on its own credential, so Harnu can tell which sessions and
turns a run caused, and none of them triggers an automation that listens to sessions. What a run may
do does not change, except that it loses the native `SendMessage`.

## Pieces

1. **`run` role** (`src/main/mcp/scope.ts`). `{ role: 'run', automationId, folder, sessionId }`,
   minted and verified like the other roles. `SCOPED_VERBS.run` is every catalog verb (an act tick
   holds every verb today). `scopeCallRefusal` passes a run call through unchanged.
2. **The server** (`src/main/mcp/server.ts`, `tool-handlers.ts`). A run bearer becomes the caller
   `{ kind: 'run', scope }`, not `scoped`, so every check that narrows a step or observer session
   (the scope gate, the offered verb list, the step attach, the mission actor) leaves a run alone.
   `ctx.caller` carries it to the handlers. `writeScopedMcpConfig` names a run's file `run-<sid>`.
3. **The tick** (`scheduler-shell.ts`, `scheduler-core.ts`). The run's session id is minted first;
   `tickMcpConfigFor(worker, sessionId)` writes the run credential for an act worker (no writer, or
   the server down, means no Harnu verbs, never `harnu.mcp.json`). The run's config file is removed
   when the run ends. `tickArgv` adds `--disallowedTools SendMessage` for an act run.
4. **The set** (`src/main/automations/tick-sessions.ts`). Two records, one file
   (`<userData>/automation-run-sessions.json`, 0600):
   - run ids: the run's own session, capped at 1,000, oldest out (as S-2);
   - withheld: sessions a run started, never evicted by count, dropped at load when their
     transcript is gone (`lookup` says `missing`; `unknown` keeps it).
     `tickSessions()` is the union. Plus a pending run-spawn note (`noteRunSpawn` / `takeRunSpawn`,
     matched like `scope.ts`'s notes: a card by its boot prompt, a `create_session` by its folder) and
     the messaged-turn marks.
5. **create_session.** On a run caller: a run note for the folder before the dispatch, the synthetic
   id noted at once, the real id noted from the ACK. `pty:create` takes the note on the
   agent-controlled spawn and notes the id it mints before the process starts.
6. **submit_manifest.** On a run caller the stamp writes `dispatchedBy: run:<run sid>` beside
   `approved`; any other stamp writes `dispatchedBy: null` (removed). `update_card` refuses it
   (`CARD_CONTROLLED_FIELDS`). The drain's `noteSpawnOfCard` leaves a run note keyed by the boot
   prompt for a card with `dispatchedBy`; `pty:create` then withholds `harnu.mcp.json` (a step card
   keeps its step credential) and notes the minted id before the spawn.
7. **Resume.** `pty:create` gives a `claude-resume` of a withheld session no `harnu.mcp.json`; a
   step card keeps its step credential.
8. **message_session.** On a run caller the recipient is marked just before the send (unmarked if
   the send fails). The session source drops every event of the first turn that starts
   (`UserPromptSubmit`) after the mark, until it ends (`Stop`, `failed`, `SessionEnd`). An unstarted
   mark lapses after 10 minutes; a started one never lapses by time.

## Tests (TDD, one per AC-4 path)

- create_session: a run's `create_session` child, its `pty:create` id in the set before `spawn`,
  no `--mcp-config`; its Stop / failed / needs-input emit nothing; an operator session's do.
- manifest drain: a card stamped on a run credential spawns without `harnu.mcp.json` and its id is
  in the set before `spawn`; re-stamped by a normal session it drains with the shared config.
- message_session turn: the marked turn's needs-input and stop are dropped, also past 10 minutes;
  a turn that starts after 10 minutes is not; a stop before the turn starts is not.
- resume: a withheld session resumes without `harnu.mcp.json`, and stays in the set after 1,000
  later runs and a store reload; a record whose transcript is gone leaves at load.
- the run's own session id is in the set when `spawnChild` is called (S-2's unpinned order).
- argv: an act run denies `SendMessage`; an act run's config is the run credential.

## Out of scope

The S-4 engine and S-13. No dependency changes.

## Docs

`CHANGELOG.md` (S-12, plus S-2's missing line), `docs/harnu-features.md` (`mode: 'act'`, marker
bump), `docs/user/automations.md` (_Make changes_ has every tool but `SendMessage`).
