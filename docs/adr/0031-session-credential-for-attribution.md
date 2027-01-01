# ADR-0031 — Each ordinary session gets its own MCP credential, for attribution only

**Status:** Accepted
**Date:** 2026-12-30
**Technical context:** [`docs/specs/2026-12-30-artifacts/spec.md`](../specs/2026-12-30-artifacts/spec.md) (S-1), [ADR-0013](0013-orchestrator-arm-addressing.md), [ADR-0028](0028-agent-adapter-seam.md), `src/main/mcp/scope.ts`, `src/main/mcp/server.ts`, `src/main/pty.ts`

## Context

Every ordinary session Harnu starts uses one shared MCP credential, so the server cannot tell which session made a call. ADR-0013 left caller identity out because of its size and made `orchestrator_arm` name its target instead. Two things changed since:

- A mission step's session and an automation run now get a credential of their own, so the mechanism exists: a signed bearer in a 0600 file, read by the server on each call.
- The operator cannot tell which session opened the artifact on screen, and types answers into the wrong one. An id the agent declares is optional, often missing and never checked.

## Decision

1. **Each ordinary session gets a credential of its own.** Ordinary means exactly the spawns that get the shared registration today; one that is denied the server on purpose (an `agentControlled` spawn, a read-only companion, a session an automation run started) stays denied. The credential names the spawn, not the session, because a session's id changes during one spawn. The server resolves the spawn to the terminal's current session on each call.
2. **It is attribution, not authority.** The handlers receive it as a new field, `openerSessionId`. `ctx.caller` stays absent for these sessions, because its absence means "ordinary client" to the mission verbs and to `missionHint`. No verb and no permission is added or removed.
3. **The proven id wins over a declared one** for the owner of what a call opens, so an agent can no longer attribute a pane, a terminal or a walk to another session. The opener also joins the replay key of the verbs that show something, so two sessions making the same call both act. With neither, the owner is unknown and is never guessed.
4. **It is provider-neutral.** The credential is issued in the shape of `LaunchRequest.mcp`, and the adapter decides how it reaches the CLI, never in argv. The capability manifest gains `mcpIdentity: 'session' | 'shared'`; a provider that puts many sessions behind one registration declares `shared`, keeps the shared credential and proves nothing.
5. **Failure falls back to today.** If the credential cannot be written, the session starts with the shared one.

## Alternatives

- **Require `ownerSessionId` on every verb.** No infrastructure, but it depends on the model passing its own id correctly, and `open_file` and `draw_canvas` would gain an argument only Harnu needs.
- **Guess from the folder** (its one live session). Wrong whenever two sessions share a folder, and a wrong owner sends the operator to the wrong session.
- **Put the session id in the credential.** The id is not known when a new session starts and changes on `/clear`.
- **Reuse the scoped credential of mission steps.** It also restricts which verbs a session may call, so ordinary sessions would lose verbs.

## Consequences

- One small file per live session, removed when its terminal ends and swept at startup.
- Sessions already running when this ships, and CLIs started outside Harnu, still prove nothing until they are restarted by Harnu.
- The same proof could later serve other verbs that take the caller's word for its id (`orchestrator_arm`, `your_move`). That is a decision for another ADR; this one grants none.
