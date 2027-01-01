# ADR-0031 — Memory consolidation runs on its own runner, not as an automation

**Status:** Accepted (the operator approved the amended spec on 2026-12-23)
**Date:** 2026-12-23
**Technical context:** [`docs/specs/2026-11-04-memory-u3-consolidation/spec.md`](../specs/2026-11-04-memory-u3-consolidation/spec.md),
[`ADR-0024`](0024-project-memory-architecture.md) decision (c), [`docs/prds/automations.md`](../prds/automations.md)

## Context

The consolidation spec was approved on 2026-11-04 against a Scheduler and a Harnu-owned "steward"
worker. The steward is gone (`tests/steward-code-removed.test.ts` pins the removal), the Scheduler
screen became Automations, and automation definitions live in a store with two modes, `observe` and
`act`. Nothing was built from the spec yet.

What the Automations engine offers on `main`, measured on 2026-12-23:

| The runner would need                       | On `main`                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A trigger for "a digest was written"        | None. The trigger kinds are interval, times, PR, issue, session, mission, card and file (`src/main/automations/types.ts`)                                                 |
| A Harnu-owned automation with a closed role | None. The credential roles are a closed union, `worker`, `verifier`, `observer` and `run`, and `run` holds every verb (`src/main/mcp/scope.ts`)                           |
| A slot in a pool that others can read       | `MAX_CONCURRENT_TICKS = 2`, and the set of live ticks is private to `src/main/scheduler-shell.ts`                                                                         |
| A place to edit without colliding           | The next phases of the engine and the open provider work plan changes to `scope.ts`, `mcp/server.ts`, `tool-catalog.ts`, `tool-handlers.ts` and the two scheduler modules |

`main` also already runs a closed headless call in production: the Your move judge
(`src/main/your-move/gate.ts`, `judge.ts`) starts `claude -p` with no tools, no MCP, no settings
file and no session, sends its input on stdin from an empty directory, and reads one JSON object back.

## Decision

1. **Consolidation is not an automation.** The memory runner, `src/main/memory-runner/` (new), has its own
   hourly beat and its own watermark (the oldest digest past the last consolidated one). It needs no
   trigger from the engine. The operator sees it as "Memory consolidation", in the folder menu and the
   Memory pane, never on the Automations screen.
2. **A tick is one closed headless call.** No tools, no MCP, no hooks, no settings source, no
   credential, no saved session. Harnu stages the input (the new digest, its transcript spans, and the
   titles and ids of candidate pages on the same topic), the model answers with proposals as JSON,
   and Harnu validates them and applies them through the spec's apply table. The proposal verb, the
   per-tick bearer and the worker MCP config of the first design are not built. Their validation rules
   move to a pure parser and validator. The CLI expands `@path` in a prompt into the file's content even
   with no tools loaded (measured 2026-12-23 on 2.1.357), so the call also turns attachments off and
   every `@` in the staged input, header included, is neutralised.
3. **The runner has its own limit: one consolidation process across all repos,** at low priority. It
   neither counts toward the engine's pool nor reads it.
4. **One adapter.** `src/main/memory-runner/seam.ts` is the only file of the runner that imports a value
   from outside the runner and the memory modules (`src/main/memory-*.ts`, `src/main/mcp/memory-*.ts`); a
   type-only import (`import type`) is allowed directly. The runner imports nothing from
   `src/main/automations/`, the `scheduler-*` modules, `mcp/scope` or `mcp/server`.

This replaces "Scheduler worker" and "shadow log" in ADR-0024 decision (c): the proposal log is the trail.
The rest of (c) stands: consolidation proposes, supersedes and never deletes, runs on a cadence while the
operator is away from the repo, is never a step on the hook's path, and ships off until turned on per repo.

## Options considered

| Option                                                        | Why it lost                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wait for a Harnu-owned (system) automation                    | No phase of the engine plans one, and none plans a digest event. The chapter would have no date                                                                                                                                                                                 |
| A `file` automation on `.harnu/memory/sessions/`              | The feature would depend on an automation the operator can edit or delete. It has no watermark, no idle gate and no daily token budget, and `observe` cannot write pages                                                                                                        |
| A new scoped role in `mcp/scope.ts` with a closed verb list   | Edits the union, the verb map, the payload checks and the server's per-role branches, the same lines other open work edits. A verb-based tick also stops working when the operator turns auto-register off, because no MCP config is written then. Kept as the fallback (below) |
| Its own bearer registry, as the first design had (`mwt_` ids) | A second credential system beside `scope.ts`, and it still edits `mcp/server.ts`                                                                                                                                                                                                |

## Consequences

**Gained**

- No edit to the engine, the server or the credential roles. A change to roles, verbs, the pool, the
  store or the run record cannot break the runner.
- A smaller boundary than a verb list: the tick has no file, network or verb access at all, and that is
  an assertion on its argv.

**Lost**

- **No search inside the tick.** The model cannot query memory, so the staged candidates must cover
  duplicates and supersede targets. Harnu still refuses an exact duplicate itself.
- **No retry after a refused proposal.** The model never learns that a proposal was refused.
- **No kill in the middle of a stream.** The CLI returns one JSON document at the end, so there is no
  running token count. Spend is bounded by one turn and an input cap, and the 500,000-token reserve is
  charged on any ending that is not `ok`. Harnu still kills the process when the operator comes back.

**Guards.** Each is an acceptance criterion of the slice that builds the thing, with a test:

- the adapter asserts, for every symbol it imports, that its type is exactly equal to the written one,
  so a signature change fails typecheck in the pull request that makes it. A change of behaviour behind
  the same type is not caught, nor one inside a project type the written type names;
- an import ratchet over `src/main/memory-runner/`, with a planted-fault case;
- the exact argv: tools empty, no MCP config, no settings, no plugin directory, no added directory,
  no permission mode; with attachments off in its environment, and a real-CLI test that the call cannot
  read a file, with a control run that shows it would otherwise;
- the idle gate: a working persisted session of the repo skips the tick, a run without session
  persistence does not;
- the separate stores: sentinels planted under a bot home never reach the staged input.

**A side effect to know.** An automation the operator made to watch files under `.harnu/memory/` will
fire when the runner writes. The self-trigger guard covers automation runs only.

## Fallback

The first task of the runner slice is a proof: on the spec's fixture input at the size cap, the closed
call returns, in every one of 10 runs, a reply that parses and holds at least one proposal the validator
accepts. If it does not, the slice stops with a blocker.

The fallback is a scoped role with a closed verb list (`memory_read`, `memory_query` and one proposal
verb), added to `mcp/scope.ts` after the engine's next phases land their changes there. It is justified
by either of these:

- the proof fails at the size cap; or
- the quality run of the chapter's last slice misses its bar, and the misses are duplicates or wrong
  supersede targets that search would have found.

## Revisit when

- The engine ships a Harnu-owned automation with a closed role. The runner stays valid; only the beat
  could move.
- The engine exports a machine-wide slot API. The runner then takes a slot through the adapter.
- The engine publishes who started a session. The idle gate could then ignore agent-started ones.
- Either fallback condition above is met.
