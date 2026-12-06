# T543 spike: OpenCode 2 as a second client of a shared server

**Date:** 2026-12-06. **OpenCode:** 2.4.5 (macOS, arm64). **Spec:** [T545 agent adapter layer](../specs/T545-agent-adapter-layer.md), §8, card T543.
**Result: all seven checks pass.** Two of them pass in a different form than the spec assumed (checks 5 and 7), and
those differences are changes the ADR has to make. The recommended verdict, which is the operator's to take, is in
[Verdict](#verdict-does-the-interface-hold).

## The question

The RFC draws the adapter interface with two shapes in view: Claude Code (hook-shaped) and OpenCode 2
(server-shaped). Before any second adapter ships, this spike checks whether the vocabulary of §5.2 to §5.5 (events
in, commands out, the manifest, identity) holds for a provider where the agent lives behind one shared server and
the vendor TUI is only one of its clients. If it does not hold, the interface is redrawn before Copilot ships, so a
Claude-shaped interface is not frozen.

## How it was run

- **One shared server.** `opencode serve --port 47811`, isolated from the user's install: its own XDG config, data,
  cache and state directories, and its own password. The user's own OpenCode background service was left running
  and untouched.
- **The vendor TUI as one client.** `opencode --server <url> --session <id>` in a `tmux` PTY, driven with
  `send-keys` and read with `capture-pane`.
- **Harnu as a second client.** A standalone harness (`evals/t543-opencode/` on the spike branch, draft PR [#465](https://github.com/junielton/harnu/pull/465), not merged), not main
  process code: a minimal adapter that streams `/api/event`, maps each event to Harnu's vocabulary and calls the
  HTTP API. It uses async I/O only. The harness answers the question as well as main-process code would, and keeps
  the app untouched.
- **A scripted model.** OpenCode's free models answered without sign-in, but their daily quota was already spent
  when the spike ran (HTTP 429, retry in about 9 hours). The harness therefore points a custom OpenAI-compatible
  provider at a local mock model (`mock-llm.mjs`) that returns scripted tool calls. OpenCode still runs its real
  tools, permission engine, event stream and TUI; only the model's text is fake. The model used is `mock/m1`; the
  free model that was tried first is `opencode/big-pickle`. Check 4 therefore shows usage computed from the mock's
  reported tokens and the configured price, not a real provider's bill; the path the numbers travel is the real
  one.
- **Two full runs.** Both passed all seven checks, in about 26 s each. The numbers below are from the first run
  (`evals/t543-opencode/results/2026-12-06-run.json` in PR #465); the second agrees within noise.

## The spec's assumptions against 2.4.5

| The spec says                                     | OpenCode 2.4.5 does                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One shared server per user, `opencode serve`      | Both exist. A per-user **background service** (`opencode service start`, `serve --service`) runs on a fixed port, and plain `opencode` connects to it by default. `opencode serve` still starts a separate server. `serve --stdio` ties a server's life to its parent's stdin. |
| `attach` is gone                                  | Confirmed. A client connects with `--server <url>`; `--standalone` starts a private server instead.                                                                                                                                                                            |
| The session id is returned by the server          | **The caller can mint it.** `POST /api/session { id }` takes an id that starts with `ses` (idempotent), and the TUI's `--session <id>` creates that session on its first prompt.                                                                                               |
| HTTP + SSE                                        | HTTP + SSE under `/api/*`, described by an OpenAPI 3.1 document at `/openapi.json` (about 205 operations; its own description calls the whole surface "Experimental HttpApi surface"). Every server requires HTTP Basic auth, user `opencode`.                                 |
| `permission.asked`, any client answers            | Confirmed. `permission.asked` / `permission.replied` events, `GET /api/permission/request`, and `POST /api/session/{id}/permission/{requestID}/reply` with `once`, `always` or `reject`.                                                                                       |
| Permission rules: one ordered `permissions` array | Confirmed, at three levels: config, agent, and **per session** (`POST`/`PATCH /api/session` take `permissions`, "applied on top of the agent's rules"). The `write` tool asks under the action `edit`.                                                                         |
| `ctx.permission.hook("evaluate")` for plugins     | Not tested. Session rules were enough for every check.                                                                                                                                                                                                                         |
| v2 sessions on disk: not checked                  | SQLite `opencode.db` under the data directory, shared by every server that uses the same data directory.                                                                                                                                                                       |

## The seven checks

| #   | Check                                                                      | Result           | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `identity.bound`, and early events replayed in order                       | pass             | The router bound the row late on purpose. 13 events for the unbound native id were held (an approval among them), then replayed on `identity.bound` in durable-sequence order, none dropped. Because Harnu mints the id, binding needs no handshake and no directory-plus-time match.                                                                                                                                                                                                                                                                                         |
| 2   | Harnu answers, the TUI drops its prompt; and the reverse                   | pass             | The TUI showed "Permission required"; after Harnu's reply the prompt was gone. Answered in the TUI instead, Harnu saw `permission.replied` it had not sent and emitted `approval.resolved { by: provider-ui }`; a late Inbox answer got `404`, mapped to `already-settled`.                                                                                                                                                                                                                                                                                                   |
| 3   | Turn events drive the task-state fold                                      | pass             | `working ← session.execution.started`, `needs-input ← permission.asked`, `working ← permission.replied`, `idle ← session.execution.succeeded`, then `working` / `idle ← session.execution.interrupted` for an interrupt sent from Harnu.                                                                                                                                                                                                                                                                                                                                      |
| 4   | Usage reaches telemetry                                                    | pass             | `session.usage.updated` carries tokens (input, output, reasoning, cache) and cost; `turn.completed` carried `{ input: 547, output: 21 }` and `cost: 0.000589`, equal to the session totals from `GET /api/session/{id}`. The values are **cumulative per session**, not per turn. Mock model, see above.                                                                                                                                                                                                                                                                      |
| 5   | Park and resume without stopping a shared server                           | pass, with a gap | Two sessions with a TUI each, plus an external event-stream client. Parking A killed only A's PTY and dropped Harnu's routing for it; no server call was made. B's TUI ran a turn afterwards, the server pid did not change, and the external client kept receiving B's events. Waking A opened a new TUI on the same id: history intact (3 messages), and a new turn completed. **Gap:** no endpoint lists connected clients and no event marks a client attaching or leaving, so the rule "stop the server only when no client is attached" cannot be decided from the API. |
| 6   | Sessions started outside Harnu are discovered                              | pass             | `opencode run --server <url>` from a plain shell: Harnu got `session.created` live and found it in `GET /api/session`. A session created on a **second** server sharing the data directory also appeared in the first server's list (the database is shared); its live events were not checked.                                                                                                                                                                                                                                                                               |
| 7   | Every tool call can be denied before it runs, pre-authorized ones included | pass, by rules   | Config pre-authorized `edit` and the `build` agent allows `*`. Unarmed, a write ran without a prompt. Harnu armed the session with `[{ edit, *, deny }, { edit, .harnu/*, allow }]`: a write outside `.harnu/` failed with "Permission denied: edit", without a prompt and without touching disk; a write inside `.harnu/` ran. A catch-all `[{ *, *, ask }]` turned even a `read` into an approval Harnu refused. A TUI started with `--auto` could not write either: with `edit` denied everywhere the `write` tool was taken off the model's list.                         |

### Approval round-trip

From Harnu sending its reply to Harnu receiving `permission.replied` on its event stream, 15 approvals on one
loopback server: **min 0.9 ms, p50 1.3 ms, max 5.0 ms** (second run: 1.1 / 1.4 / 4.3). From `session.tool.called` to
`permission.asked`: 0.4 ms on average. The TUI dropped its prompt within 400 ms of the reply, the first moment the
harness looked.

## Endpoints used

The run used only stable `/api/*` endpoints:

| Endpoint                                                     | Calls | For                                                  |
| ------------------------------------------------------------ | ----- | ---------------------------------------------------- |
| `GET /api/event`                                             | 2     | The event stream (Harnu's and the external client's) |
| `POST /api/session`                                          | 6     | `launch` with a minted id and rules                  |
| `PATCH /api/session/{sessionID}`                             | 3     | Arming: the session's permission rules               |
| `GET /api/session`                                           | 1     | `listSessions`, external discovery                   |
| `GET /api/session/{sessionID}`                               | 2     | Totals, existence                                    |
| `GET /api/session/{sessionID}/message`                       | 2     | History before park and after wake                   |
| `POST /api/session/{sessionID}/prompt`                       | 24    | Driving turns (test only)                            |
| `POST /api/session/{sessionID}/interrupt`                    | 1     | `interrupt`                                          |
| `POST /api/session/{sessionID}/permission/{requestID}/reply` | 19    | `answerApproval`                                     |
| `GET /api/permission/saved`                                  | 1     | Saved "always" rules                                 |
| `GET /api/session/active`                                    | 1     | Looking for a client count (there is none)           |
| `GET /api/info`                                              | 3     | Server pid and version                               |

**Under `/api/experimental/`:** none in the checks. Two were probed while exploring and are not needed by the
adapter: `POST /api/experimental/generate/text` (to test the free models' quota) and
`GET /api/experimental/session/{sessionID}/log` (a durable per-session event log with `after` and `follow`, the
natural backfill after a reconnect). Two more would be needed later: instruction entries
(`/api/experimental/session/{sessionID}/instructions/entries`, for `injectInstructions`) and MCP registration
(`PUT /api/experimental/mcp/{server}`, for `registerMcpServer`). Note that the OpenAPI document calls the whole
surface experimental, so "not under `/experimental/`" is a weaker promise than it sounds.

## The manifest, as found

| Flag                        | OpenCode 2.4.5 | Basis                                                                                               |
| --------------------------- | -------------- | --------------------------------------------------------------------------------------------------- |
| `mintsSessionId`            | true           | `POST /api/session { id }`; TUI `--session` creates on first prompt                                 |
| `fork`                      | true           | `POST /api/session/{id}/fork` exists; not exercised                                                 |
| `transcriptTruth`           | true           | Message list, session `outcome`, `time.busy` / `time.idle`; durable log (experimental)              |
| `usage`                     | live           | `session.usage.updated`, cumulative                                                                 |
| `toolRestriction`           | allowlist      | Session rules; a fully denied action removes the tool from the model's list. Exactness not verified |
| `instructionInjection`      | append         | Experimental instruction entries; not exercised                                                     |
| `hooksAnswerPermissions`    | true           | Any client answers                                                                                  |
| `denyBeforeExecution`       | true           | By static rules, not by a per-call hook: see below                                                  |
| `discoversExternalSessions` | true, scoped   | Same server live; same data directory by listing                                                    |
| `receivesMessages`          | false          | Not examined                                                                                        |

## Runtime cost (§5.12)

The harness's event loop over a whole run: p50 5.7 ms, p99 5.9 ms, max 10.5 ms (13.0 ms in the second run), with
every call async and `tmux` driven through `execFile`. That is a harness, not the Electron main thread, and it was
not measured on the reference fleet. Two facts matter for the real adapter:

- **The global stream is chatty.** It carries `session.text.delta`, `session.tool.input.delta` and friends for every
  session on the server. `GET /api/event?types=…` filters on the server; the adapter must use it so token streaming
  in someone else's session never wakes Harnu's main thread.
- **No sync I/O is needed anywhere.** Every capability is an HTTP call or an event; there is no file to watch.

## Verdict: does the interface hold?

**Recommendation: yes, it holds, with the changes below made in the ADR.** A second client saw and answered
approvals while the vendor TUI was attached, in both directions; park and resume worked without touching a shared
server; and every tool call, pre-authorized ones included, could be refused before it ran. Nothing in §5.2 or §5.3
had to be redrawn: every event and command the checks needed had a natural OpenCode mapping. What changed is how
some of them are realized, and three spec assumptions are wrong for OpenCode 2.

The ADR must change:

1. **`denyBeforeExecution` is declarative, not a per-call hook.** OpenCode refuses calls through session permission
   rules that Harnu sets (`deny`, scoped by resource pattern), not through a synchronous callback per call. The
   orchestrator guard maps cleanly (`deny edit *`, `allow edit .harnu/*`). Sentinel's per-call judgement can only be
   had through a catch-all `ask`, and then any other client may answer first. So the interface needs a command that
   takes a **declarative policy** (for example `applyToolPolicy(rules)`), with the per-call hook as one way an
   adapter may implement it, and the flag's name should describe that (the RFC already flags the name). The rules
   are a property of the session on the server, so any client can change them with `PATCH /api/session/{id}`: the
   session ownership and lease item in §10 is no longer optional for this provider.
2. **A deny can end the turn.** Rejecting an approval interrupted the whole turn (`session.execution.interrupted`,
   reason `user`). `answerApproval` returning `denied` must not imply the turn goes on; the Inbox should expect
   `state.changed → idle` and `approval.resolved { by: cancelled }` for any other request of that turn. Whether the
   reply's optional `message` lets the turn continue was not tested.
3. **Identity: the minted path is the normal one.** OpenCode 2 can take a Harnu-minted id, so `identity.bound`
   follows `session.started` at once, as for Claude. The pre-binding buffer is still needed, for a different reason:
   events reach Harnu before its router has a row (a TUI that creates the session itself, a reconnect). Two facts
   for its design: `permission.asked` and `permission.replied` are **not** durable events (no sequence number), so
   after a reconnect pending approvals must be re-read from `GET /api/permission/request`; and the global stream is
   not gap-free (in both runs durable sequence 5 of a fresh session never reached it), so the durable per-session
   log is the backfill, not the stream.
4. **Server lifetime cannot use "no client attached".** There is no client count and no attach or detach event. The
   rule in §5.3 should become: Harnu **never** stops a server it did not start; it prefers the user's own background
   service when one is running; and a server Harnu starts lives as long as Harnu (`serve --stdio` ties it to its
   parent) or until the operator stops it. `park` and `stop` act only on the PTY and Harnu's routing, which is what
   the check showed is enough.
5. **External discovery depends on which server Harnu connects to.** Plain `opencode` in a terminal uses the
   per-user background service, a different server from one Harnu starts. Sessions there are visible to Harnu only
   if it connects to that service, which means reading its password from the user's OpenCode config directory, or
   if both share a data directory (listing then works; live events do not). The ADR should choose: connect to the
   user's service (with consent) or declare `discoversExternalSessions` false outside Harnu's own server.
6. **Usage is cumulative per session.** `turn.completed { usage }` must say whether it carries per-turn or
   per-session numbers; OpenCode reports per-session totals, so a per-turn view needs differencing.
7. **Every server has a password.** The process spec `launch` returns carries a secret (`OPENCODE_SERVER_PASSWORD`)
   into the PTY's environment, and the adapter holds it for its own calls. The ADR should say where adapter secrets
   live and that they never cross into renderer-visible data.
8. **Stream filtering is part of the runtime-cost rules.** A server-shaped adapter must subscribe only to the event
   types it maps.
9. **Correct the landscape row for OpenCode** (§4): `serve` exists, the session id can be minted, the API lives under
   `/api/*` with Basic auth, and v2 sessions are in SQLite.

## Open questions 6 to 8

- **Q6, deny every call before it runs.** Yes for OpenCode 2, through session deny rules, which also beat a
  pre-authorizing config, an agent's `allow *` and a TUI running `--auto`. Not through a per-call hook (item 1
  above).
- **Q7, promises that read `unknown` for OpenCode 2.** Whether any client is attached (no presence signal); whether
  the user's own TUI is alive (Harnu sees its effects, not the process); usage per turn (only cumulative); per-model
  usage history (as for every non-Claude provider). State after a restart is **not** unknown: the session record
  carries `outcome`, `time.busy` and `time.idle`, and `GET /api/session/active` lists running sessions.
- **Q8, liveness deadlines.** On this machine a fresh server was listening before the harness's fixed 3 s wait ended
  (its log shows the database ready in 13 ms and location services booted in 76 ms; we did not time the listen
  itself), and the first event of a turn arrived within milliseconds of the prompt. `session.started` is met at
  `POST /api/session`, so it proves nothing about the stream; the first-event deadline is the real liveness test,
  and it should be per adapter: an HTTP stream that is already open has a much shorter honest deadline than a
  cold-booting CLI with hooks.

## Limits

- The model was a scripted mock, so the spike says nothing about how a real model behaves under these rules (for
  example whether it retries a denied write through `shell`). Shell is a separate action (`shell`) and needs its own
  rules, as `Bash` does for Claude's guard.
- One macOS machine, one server on loopback, OpenCode 2.4.5 only. v2 is young; the drift watcher of §5.11 matters
  more for this provider than for any other.
- The harness is not main-process code: the 50 ms budget was respected by construction (no sync I/O, filtered work),
  not measured on the reference fleet.
- Not exercised: `fork`, instruction injection, MCP registration, plugin permission hooks, the reply `message`
  field, and live events across two servers.
