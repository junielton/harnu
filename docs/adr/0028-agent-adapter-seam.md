# ADR-0028 — Every agent CLI sits behind one `AgentAdapter`: events in, commands out, a probed manifest

**Status:** Proposed (accepted when the operator accepts it: mission `mnt-0b9a373d`, step `stp-1`)
**Date:** 2026-12-06
**Author:** agent (T545 unit C1)
**Technical context:** [`docs/specs/T545-agent-adapter-layer.md`](../specs/T545-agent-adapter-layer.md) (§5, §6, §8, §10),
[`docs/studies/T543-opencode2-spike.md`](../studies/T543-opencode2-spike.md), [`docs/dev/performance-contract.md`](../dev/performance-contract.md),
`tests/golden-corpus.test.ts` and `tests/fixtures/golden-corpus/claude-code/`, [ADR-0003](0003-create-session-ack-means-materialized.md),
[ADR-0013](0013-orchestrator-arm-addressing.md), [ADR-0020](0020-agent-terminals-headless-screen-model.md)

---

## Context

The T545 RFC proposes a seam between Harnu and the agent CLIs it drives, and leaves the exact interface to this
ADR. Since the RFC was written, everything it was waiting for has landed on `main`:

- **The gate's first question is answered.** On 2026-12-06 the operator decided the interface holds for a
  server-shaped provider, on the evidence of the T543 spike: OpenCode 2.4.5 passed all seven checks, two of them
  in a different form than the RFC assumed (checks 5 and 7). The spike lists nine changes this ADR must make.
  The spike ran against a scripted mock model, because the free models' quota was spent, so its usage numbers
  (check 4) are mock values that travelled the real path. The gate's second question (when a second provider
  ships, T544) is still open and this ADR does not depend on it.
- **Track B landed.** One projects-root helper (`claudeProjectsRoot` in `src/main/providers/claude/paths.ts`), one
  slug encoder (`encodePathToSlug` in `src/shared/claude-slug.ts`), one spawn-kind union (`SpawnKind` in
  `src/shared/spawn-kind.ts`), one session-id parser (`parseSessionId` in `src/shared/session-id.ts`, which
  already understands `provider:nativeId` and reads a bare id as `claude`, while every predicate still rejects the
  qualified form), and one headless entry point (`headlessArgv` in `src/main/claude-headless.ts`).
- **Track A landed.** The golden corpus (`tests/golden-corpus.test.ts`) snapshots `scanFoldersUncached`,
  `deriveTranscriptTruth` and `reduceTaskState` over a scrubbed real capture, and the performance contract is
  written down (`docs/dev/performance-contract.md`, rules P1, P3, P4 and P8 to P13).

Facts in the current code that shape the decision (cited by symbol; re-read on `origin/main` at `8517df06`):

- The hook bridge keys an event on `body.session_id` (`hook-bridge.ts`), which for Claude is the id Harnu minted.
  The approval path is `approval-resolver.ts`, which sends `hook:approval:resolved` with an
  `ApprovalResolvedReason` (`decided | timeout | superseded`, `approval-parse.ts`).
- The task-state fold is `reduceTaskState` (`hook-state.ts`); `classifyFailure` maps a `StopFailure`'s
  `error_type` to `FailureReason` (`rate_limit | overloaded | billing_error | boot_timeout | prompt_undelivered |
unknown`). The fleet's task state is `FleetTaskState` (`fleet-policy.ts`), with `null` for "no hook yet".
- A PTY ends with `PtyExitReason` (`natural | park`, `pty.ts`); `createPty` spawns from a `SpawnKind`.
- A fresh Claude row is `synthetic-<uuid>` until its transcript appears. The renderer's boot reaper declares a
  synthetic dead after `AGENT_BOOT_TIMEOUT_MS` (120 s, `stores/synthetic-reaper.ts`), and `create_session` waits
  up to `MATERIALIZE_DEADLINE_MS` (60 s, `mcp/create-session-core.ts`, ADR-0003).
- Subagents are children of their parent row: `SessionEntry.subagents` in `claude-reader.ts`, streamed to the
  renderer on `claude:subagent:updated` and `claude:subagent:removed`.
- Telemetry is `SessionTelemetry` (`statusline-parse.ts`), filled from Claude's status line and from the companion
  mod, and merged by `createTelemetryStore` (`telemetry-store.ts`).
- Fourteen IPC channel names start with `claude:` (the watcher's `claude:project:*`, `claude:session:*`,
  `claude:subagent:*`, `claude:index:updated`, `claude:watcher:degraded`, `claude:rescan`, `claude:seed`, plus
  `claude:hook`, `claude:liveness`, `claude:sessionRegistry` and `claude:sessionRegistry:list`). The preload
  methods that wrap them already have neutral names (`onSessionAdded`, `onHook`, `rescan`, …), so the renderer
  never spells a channel.
- The orchestrator guard's boot sweep (`sweepOnBoot` → `listExistingSessionIds`, `orchestrator-guard.ts`) looks
  for `<id>.jsonl` under the Claude projects root.

## Decision

### 1. Where the seam lives

- **Types** live in `src/shared/agent-adapter.ts`: pure, no Node or Electron import, so the main process, a future
  services host (T696) and the renderer (for types only) share them.
- **Adapters** live in `src/main/providers/<id>/`. B1 already put the first file there
  (`providers/claude/paths.ts`). Code outside `src/main/providers/` never imports from a provider directory and
  never compares a provider id to a literal; it reads the manifest. A lint rule or a test enforces this in C2.
- **A router** above the adapters (`src/main/adapter-router.ts`, C4) owns what is Harnu's: the row id, binding,
  the pre-binding buffer, the liveness deadlines, and fanning events out to the fleet model, the Approval Inbox and
  the telemetry store.
- **Everything that crosses the interface is plain serializable data**: no functions, streams, handles or class
  instances. `launch`, `resume`, `fork` and `runHeadless` return a process spec; the PTY host and the spawn runner
  spawn it. No adapter owns a PTY or imports `child_process` (P11).

### 2. Identity

```ts
/** `^[a-z][a-z0-9-]*$`, the provider rule `parseSessionId` already enforces. */
export type ProviderId = string

/** Harnu's row id: minted by Harnu when it creates the row, never reused. */
export type HarnuSessionId = string

/** How an event names its session. Before binding, an event may know only the native id. */
export type SessionRef =
  | { harnuSessionId: HarnuSessionId; nativeId?: string }
  | { harnuSessionId?: undefined; nativeId: string }
```

- Once bound, a session is addressed as `provider:nativeId` (`claude:3f2a…`). A bare id keeps meaning `claude:`,
  exactly as `parseSessionId` reads it today, so no mission file and no stored arm is migrated.
- **The minted path is the normal one.** Claude, Copilot (`--session-id`) and OpenCode 2 (`POST /api/session { id }`,
  an id starting `ses`; spike, "The spec's assumptions") all take an id Harnu mints. For them `identity.bound`
  follows `session.started` at once and binding never needs a handshake or a directory-plus-time match. The
  returned-id path is exercised first by Antigravity CLI (A6): Harnu cannot mint its id, but its hook processes
  inherit `agy`'s environment, so Harnu sets the row id in an environment variable at spawn and the first hook
  (`SessionStart`) returns it with `conversationId`. The binding is exact, never directory-plus-time. Codex takes the
  same path without a hook to carry the variable.
- **The pre-binding buffer stays**, for the reason the spike found: events reach Harnu before its router has a row
  (a vendor TUI that creates the session itself, a reconnect to a running server). It is per provider, holds at
  most **512 events or 30 s** of events, whichever comes first, and replays them in their source order on
  `identity.bound`. An overflow or expiry drops the event, increments a counter the stall monitor can read, and the
  row shows "no signal" (§5). The spike held 13 events and dropped none; 512 is a ceiling, not a target.
  Amended by T545 F5: it never holds an event of a session Harnu already knew, that is, one it bound before (also
  when a re-key has released the binding since) or is resuming. Such an event is routed at once, so a cancel is not
  held, then dropped, because another session of the client is starting.
- **Matching on directory plus time stays forbidden** for dispatched sessions (RFC §6 item 3).
- **On reconnect a server-shaped adapter re-reads what the stream does not replay.** In OpenCode 2
  `permission.asked` and `permission.replied` are not durable events (no sequence number), so pending approvals are
  re-read from `GET /api/permission/request`; and the global stream is not gap-free (in both spike runs durable
  sequence 5 of a fresh session never arrived), so the backfill is the per-session durable log
  (`GET /api/experimental/session/{id}/log`), not the stream. The log endpoint is experimental: when it is absent,
  the adapter backfills from `GET /api/session/{id}/message` and the session's state reads `unknown` until the next
  live event.

### 3. Events in

Adapters emit through a sink handed to them at `start`. Every event carries a `SessionRef` and the time the
adapter learned it (`at`, epoch ms).

```ts
export type SessionState =
  'working' | 'needs-input' | 'idle' | 'completed' | 'failed' | 'stopped' | 'unknown'

export type ApprovalResolvedBy = 'harnu' | 'provider-ui' | 'timeout' | 'superseded' | 'cancelled'

export type ProviderErrorKind =
  'rate_limit' | 'overloaded' | 'billing' | 'auth' | 'disconnected' | 'unknown'

export type SessionEndReason = 'natural' | 'park' | 'archived' | 'failed' | 'completed'

export interface UsageReading {
  /** Whether the numbers cover this turn only, or the whole session so far. */
  scope: 'turn' | 'session'
  inputTokens?: number
  outputTokens?: number
  reasoningTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  costUsd?: number
  model?: string
}

export type AdapterEvent = { ref: SessionRef; at: number } & (
  | { type: 'session.started'; provider: ProviderId; cwd: string }
  | { type: 'identity.bound'; harnuSessionId: HarnuSessionId; nativeId: string }
  | { type: 'state.changed'; state: SessionState }
  | {
      type: 'approval.requested'
      requestId: string
      tool: string
      input: unknown // JSON
      options: Array<'allow-once' | 'allow-always' | 'deny'>
      deadlineAt?: number
    }
  | { type: 'approval.resolved'; requestId: string; by: ApprovalResolvedBy }
  | { type: 'turn.completed'; usage?: UsageReading }
  | { type: 'telemetry.updated'; telemetry: TelemetryReading }
  | { type: 'session.metadata.updated'; metadata: SessionMetadata }
  | { type: 'subagent.updated'; subagent: SubagentReading }
  | { type: 'subagent.removed'; subagentId: string }
  | { type: 'provider.error'; kind: ProviderErrorKind }
  | { type: 'session.ended'; reason: SessionEndReason; exitCode?: number; signal?: string }
)
```

Decisions inside the vocabulary:

- **`unknown` is a state an adapter emits** when it cannot know. **"No signal" is not**: it is the router's verdict
  when the event channel missed its deadline (§5), shown over whatever state the row has.
- **`approval.resolved.by`** splits today's `decided` into `harnu` and `provider-ui`, and adds `cancelled` (the turn
  or session ended under a pending request). The Inbox removes the request on any of them.
- **`provider.error.kind`** uses `billing` where `classifyFailure` says `billing_error`. The Claude adapter maps
  it; the stored `FailureReason` strings do not change in Track C. `boot_timeout` and `prompt_undelivered` stay
  Harnu's own failures above the line. `auth` and `disconnected` are new; `disconnected` is what a server-shaped
  adapter emits when its stream drops.
- **`turn.completed.usage.scope` is required** (spike change 6). OpenCode 2 reports per-session totals
  (`session.usage.updated`, cumulative); Claude reports per turn. A per-turn view of a `session` reading is a
  difference computed above the line, never by the adapter. The footer's number (T545 F5) comes from
  `telemetry.updated.sessionTokens`, a running total: the telemetry store takes it when the state enters `working` or
  `needs-input`, and shows the total now less that. So an adapter that sends it also says what a session had before its
  first turn (Codex: 0 for a new thread; it tells a resumed one's count itself). A turn whose start is not known shows
  no number, and an adapter that may have missed a turn's start (its connection was lost) says so with
  `turnTokensKnown: false`, until it knows better or sees the next turn begin. When the total itself may lack tokens used
  meanwhile, the adapter says so again as that next turn begins, for the turn would be counted from too low a total.
- **The state of a client without hooks reaches the hub through the router** (added by T545 F5, `observeRouted`). It is
  kept under the key the row has now, which the renderer, the fleet snapshot and the PTY's prune ask by, and its edge is
  named `state.changed`, so no observer takes it for one of Claude's hooks. A client with hooks (`isHookSource`) is
  skipped there: its state still comes through `ingestHook` alone. `unknown` drops the last state.
- **`telemetry.updated`, `session.metadata.updated` and `subagent.*`** are the three events the RFC left to this
  ADR; they are settled in §8.
- **An `approval.requested` opens an Inbox row only for a session Harnu runs** (added by T545 F5). A server can
  outlive the process Harnu closed, or serve a launch that failed, and still ask. So the Inbox asks the PTY host what
  it runs, and does one of three things:
  - it **opens** the row when a live process of Harnu's runs the session;
  - it **keeps** the request while a launch in flight, or a process whose id is not known yet, may still turn out to
    be that session (at most 512 requests, the oldest dropped first), and judges it again when that settles;
  - it **refuses** it otherwise. A refused request is never answered: the client's own prompt still asks.

  When a launch settles or a process ends, the Inbox looks at its open event rows again and drops those of sessions
  nobody runs. Hook rows are left alone. A session Harnu did not start opens a row as before, until a launch of that
  client fails or a process of it ends before its id is known: from then on a request for an id Harnu never knew
  could be the lost session's, so it opens no row until Harnu restarts.

- **What an adapter whose requests come as events owes the Inbox** (added by T545 F5):
  - Name the **native id** in every `approval.requested` and `approval.resolved`. A request that names only its row is
    refused once that row has stood for more than one session, because old and new cannot be told apart: it was bound
    to two, or it was started again after a session, a failed launch or a process that ended before its id came.
  - Name both ids in the events of a launch or a resume, so a row whose binding is not there yet is still found.
  - Emit `identity.bound` on every launch and every resume. The Inbox records a session only from that event, so a resume
    that skips it leaves its rows open after the process exits.
  - Emit nothing more for a row once its `launch` or `resume` has thrown. A late `identity.bound` cannot be told apart
    from a session that really moved to a new id.
  - Give a request of a subagent the native id of the session Harnu runs. Under the subagent's own id nothing ends its
    row when the session ends. A request whose session is not known opens no row and gets no answer.
  - Send `sessionCwd`, the folder the session runs in, and the call's own folder as `input.cwd`, links resolved in both.
    The Inbox then counts the folder as shown only when the two are the same, and the row names it. An adapter that sends
    no `sessionCwd` keeps the rule of the other clients.
  - Resolve every open request as `cancelled` when its connection is lost, before any retry. An answer that could not be
    sent is `expired`, never `allowed` or `denied`. Do the same when the host releases the session: a session that is
    opened again at once keeps its address, so the host cannot tell the old rows from the new ones.
  - A request that comes before the client's first probe waits in the host until the probe says whether the client takes
    answers. It answers nothing meanwhile.

### 4. Commands out

```ts
export interface ProcessSpec {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  /** Names of `env` entries that hold a secret: never logged, audited, persisted or sent over IPC. */
  secretEnv: string[]
}

export interface LaunchRequest {
  harnuSessionId: HarnuSessionId
  cwd: string
  /** The native id Harnu minted, when the manifest says `mintsSessionId`. */
  nativeId?: string
  model?: string
  effort?: string
  posture?: 'ask' | 'accept-edits' | 'auto' | 'read-only' | 'plan' | 'bypass'
  /** Harnu's environment doc; applied per `instructionInjection`. */
  instructions?: string
  /** Harnu's MCP server; applied per `mcpRegistration`. */
  mcp?: { name: string; url: string; headers: Record<string, string> }
  /** The tool policy to start under; applied per `toolCallGate` and `toolRestriction`. */
  toolPolicy?: ToolPolicy
  /** Amended by T545 D5: the client's own launch options, checked against its launch catalog. */
  options?: ClientLaunchConfig
  /** Appended after Harnu's own arguments, minus the catalog's reserved flags; never parsed further. */
  extraArgs?: string[]
}

export interface LaunchResult {
  spec: ProcessSpec
  /** Present when the id is known at launch: minted, or (T545 F3) returned by the adapter's own handshake. */
  nativeId?: string
}

/** Ordered rules, first match wins, the shape OpenCode 2 and the orchestrator guard both express. */
export interface ToolPolicy {
  rules: Array<{ action: string; pattern: string; decision: 'allow' | 'deny' | 'ask' }>
}

export interface AgentAdapter {
  readonly id: ProviderId
  readonly displayName: string

  /** Resolve the manifest. Cached per installed CLI version (P12); never per session or per tick. */
  probe(): Promise<CapabilityManifest>
  /** Begin watching the provider's sources and emit through `ctx.emit`. */
  start(ctx: AdapterContext): Promise<void>
  dispose(): Promise<void>

  launch(req: LaunchRequest): Promise<LaunchResult>
  resume?(req: LaunchRequest & { nativeId: string }): Promise<LaunchResult>
  fork?(req: LaunchRequest & { fromNativeId: string }): Promise<LaunchResult>

  answerApproval?(
    ref: SessionRef,
    requestId: string,
    answer: 'allow-once' | 'allow-always' | 'deny',
    message?: string
  ): Promise<'allowed' | 'denied' | 'expired' | 'already-settled'>
  applyToolPolicy?(ref: SessionRef, policy: ToolPolicy | null): Promise<'applied' | 'unsupported'>
  interrupt?(ref: SessionRef): Promise<void>

  /** Release provider-side resources after the PTY host closed the session's PTY. */
  release(ref: SessionRef, why: 'stop' | 'park' | 'archive'): Promise<void>

  runHeadless?(req: HeadlessRequest): Promise<ProcessSpec>
  parseHeadlessOutput?(stdout: string): HeadlessResult
  listSessions?(req: {
    cwd?: string
    cursor?: string
  }): Promise<{ sessions: SessionSummary[]; cursor: string }>
  sessionExists?(ref: SessionRef): Promise<boolean | 'unknown'>
  deliverMessage?(ref: SessionRef, envelope: MessageEnvelope, body: string): Promise<DeliveryResult>
}
```

`AdapterContext` carries `emit(event)`, the data directory, a logger that scrubs `secretEnv` values, and the
spawn runner's `runFile`/`spawnChild` for probes. `HeadlessRequest` is `HeadlessSpec` from `claude-headless.ts`
made provider-neutral; `SessionSummary` is the subset of `SessionEntry` that `listSessions` can fill.
`MessageEnvelope` and `DeliveryResult` are the RFC §5.15 envelope and its `delivered | queued | refused` answer.
D7 settled three details. `deliverMessage` takes the body as a third argument, for a structured inbox only:
Claude frames it into its cross-session socket exactly as before, and an adapter that writes to a terminal
builds its own one-line notice from the envelope and never writes the body anywhere (the recipient reads it
with `message_read`). `AdapterContext` gains `prompt` (`stateOf(ref)`, the hub's hook-set state, and
`paste(ref, line)`), so a terminal adapter decides and Harnu acts, with only a string crossing the line.
`delivered` may carry a `receipt` (`pid`, `socket`, `bytes`), which keeps Claude's `message_session` ACK
unchanged.

**The server port (amended by T545 F3).** `AdapterContext.servers` is where a server-shaped adapter runs its
server. An adapter never spawns one itself: Harnu starts it through the spawn runner, in its own process group,
and answers for stopping it. The port has four methods:

- **`acquire(spec, holder)`** starts the server `spec.key` names, or joins it when it is running with the same
  command and socket. It resolves once the server's Unix socket accepts a connection, and rejects when the server
  cannot start, is not ready in time (10 s by default), would run on a socket path Harnu did not create, or when
  Harnu is quitting. A key that is still stopping is waited for, never joined.
- **`release(key, holder)`** drops one holder and answers `kept`, `stopped` or `unknown`. The last holder stops the
  server: SIGTERM to its whole process group, SIGKILL to the group 3 s later whether or not the leader already
  exited, then its socket file is removed. The group matters: the F1 spike saw a server's `git` children outlive
  a pid-only kill.
- **`onExit(listener)`** tells when a server ends, `expected: true` when the port stopped it. A server that exits
  on its own has its group stopped the same way, and its holders are dropped.
- **`servers()`** lists the live servers (key, pid, holders, start time) for measurement. There is no cap.

The port stops at the socket's readiness on purpose. The framing on the socket is the client's (Codex speaks
WebSocket over it), so each adapter opens its own protocol connection and the port sends the server nothing.

**The two-phase launch (amended by T545 F3).** A client that returns its own id may learn it before its TUI
exists. Its adapter does both phases inside `launch`: it acquires a server, creates the session over the protocol,
emits `identity.bound` from that answer, and returns the TUI's `ProcessSpec` with `LaunchResult.nativeId`, which
the host keeps for a returned-id client. The host arms the pre-binding buffer (§2) **before** it calls `launch`,
because events race the handshake on the same socket. When `launch` throws, the host disarms the row, so no event
waits for an identity that will not come, and calls `release` for what the launch acquired. Amended by BUG-24:
when that leaves no launch of the provider awaiting an identity, what was held is delivered at once by native id,
in source order, whether the launch failed in its handshake or when its process started. While another row still
awaits, it stays held, and once that row binds, what names a third session still waits and is dropped at the
maximum age. The failed session's own early events cannot be told from another session's, but a request among them
opens no Inbox row, also when the server is shared and still runs (§3, amended by T545 F5). Of two launches of one
row in flight, only the last to fail disarms and releases the row.

**A row stays bound to a session that runs** (added by T545 F5). Of two launches of one row, one can bind it and then
fail, or run and end first. When no launch of the row is left in flight, the host binds the row again to the session
its live process runs, and that session keeps its pending requests. A failed launch that leaves nothing running
gives up the binding it made.

**A running row can move to another session of its client** (added by T545 F5). A client's own terminal can open another
session on the same process: `/new` in Codex. The adapter then emits a second `identity.bound` for the row, and the host
takes the new id for the running process, so the state, the tokens, the requests and the next resume are the new
session's. It may do so only when all of this holds:

- the row's own process runs, and no launch of the row is in flight (the host ignores the id otherwise: it is the launch's);
- the operator opened the session in the row's terminal, and the client says so. A subagent's session, one the client
  opens for itself and one nobody can place never move a row;
- no other row holds the session, and the row keeps holding the ones it left until it closes, so two rows never stand
  for one session.

The adapter resolves the left session's open requests as `cancelled` first. The Inbox does the same for the address that
was left, and refuses what still comes from it.

**A new row opened again resumes the session it had, when its client names its own sessions** (added by T545 F5). The
binding is spent when the process ends, so the row keeps the id, and whether the client chose it (`idFromClient`, sent
with every `identity.bound` from the client's static manifest). The row never asks a probed manifest: a probe may not have
answered, or may have failed. A second launch would start another session and send the first prompt again. The
prompt goes along only while no terminal of the row ever opened, which the host notes as soon as main returns one, also
for a launch it then stops. So a launch that failed after its client named the session is resumed with the prompt, and a
row whose terminal opened and that never got an id starts afresh without it, since nobody can say whether it ran.
A client that takes Harnu's id is launched as before, since that id may name no session yet. For the same reason only a
row whose client chose the id stops counting as a blank new row.

**A launch whose row went away is stopped as soon as it is there** (T545 F5, every client). Closing, dismissing or
restarting a row can come while the launch still runs. The host then kills the process when main returns it, and a new
launch of the same row waits for that. A folder that is removed, or that a reload of the model no longer finds, stays
listed while something starts in it (BUG-13), so its launch goes on.

How this departs from the RFC's command list, and why:

- **`injectInstructions`, `registerMcpServer` and `restrictTools` fold into `LaunchRequest`.** Every known
  provider applies them when the session is created: Claude by flags (`--append-system-prompt`, `--mcp-config`,
  `--tools`), Copilot by flags and environment, OpenCode 2 at `POST /api/session` (rules) and through two
  experimental endpoints the adapter calls inside `launch` (instruction entries, `PUT /api/experimental/mcp/{server}`;
  neither was exercised by the spike). Only the tool policy changes mid-session, so only it keeps a command.
- **`restrictTools` becomes `applyToolPolicy(policy)`, a declarative policy** (spike change 1). OpenCode refuses
  calls through session rules Harnu sets, not through a per-call callback, and the orchestrator guard maps onto
  rules (`deny edit *`, `allow edit .harnu/*`, plus the same for `shell`). An adapter with a per-call hook (Claude's
  `PreToolUse`, served by `guard.mjs`) implements the policy by evaluating it per call. `null` clears it.
- **`stop`, `park` and `archive` become one `release(ref, why)`.** The PTY host closes the PTY; the adapter then
  drops its routing and any per-session client. `wake` is not a separate command: it is `resume` with the parked
  history, as the RFC itself says. Amended by T545 F3: the host calls `release` when an agent session's process
  ends (`park` for a hibernation, else `stop`; the PTY host does not send `archive` yet), and after a failed launch
  or PTY spawn (`stop`). It does not call it for an old process of a row that was reopened, since the new process
  holds under the same row. `release` **stops a server only through the port, and only when no holder is left**
  (§6).
  Amended by BUG-24: the host routes no `session.ended` for that old process either, during the relaunch or
  after it. A row counts as reopened by the key it had when it closed, since a re-keyed session keeps its first
  row id, which still routes to the address the new process holds. The host drops what is the old row id's alone
  (binding, awaiting launch, signal watch), and if the relaunch fails it routes the held end then. It also clears
  the old session's event rows when no live or resuming session holds their address, since after a re-key the new
  bind cannot find them; this answers nothing and leaves hook calls. The old
  process's pending requests on the same session stay until the client settles them or the new process ends.
- **A deny can end the turn** (spike change 2). `answerApproval` returning `denied` says nothing about the turn
  going on: in OpenCode 2 a reject interrupted the whole turn (`session.execution.interrupted`). The Inbox expects
  `state.changed → idle` and `approval.resolved { by: 'cancelled' }` for every other pending request of that turn.
  Whether the reply's optional `message` lets a turn continue is **unverified**; the parameter is in the signature
  so an adapter can pass it.
- **Amendment (T545 D5, 2026-12-11): `options` is new, and `extraArgs` loses the flags Harnu owns.** Each
  client declares a launch catalog (`ClientStatics.settings.launch`, `src/shared/client-settings.ts`): typed rows,
  a flag per row the adapter writes, and the reserved flags (the session id, resume, the hook plugin, the first
  prompt). `options` carries the operator's saved values for those rows, resolved global ⊕ folder ⊕ one-shot in
  `agent-launch.ts` and re-checked against the catalog, so a hand-edited file never reaches argv. Model, effort and
  posture stay the normalized fields above; a saved posture the manifest no longer lists launches with none, never a
  near one. Extra arguments were "verbatim"; they now pass through `stripReserved`, the same rule
  `claude-args.ts` always applied to Claude's.
- **`sessionExists` is new**, for the guard's boot sweep (C6). `'unknown'` keeps the arm: an adapter that cannot
  tell (a server that is down) never causes a drop.
- **`parseHeadlessOutput` is new** because a function cannot cross the line: `runHeadless` returns the spec, the
  caller runs it through the spawn runner, and parses stdout with the adapter's pure parser.

### 5. Liveness: N and M

- **N, the identity deadline, is one number for every adapter: 15 s from `launch` to `session.started`.** It
  measures Harnu's own launch path (process spec, PTY or HTTP create), not the provider. For a minted id it is met
  at spawn; for OpenCode 2 at `POST /api/session`, which answered in milliseconds in the spike. 15 s sits well
  under `MATERIALIZE_DEADLINE_MS` (60 s), so `create_session` can still report the failure, and under
  `AGENT_BOOT_TIMEOUT_MS` (120 s), whose reaper is unchanged.
- **M, the event-channel deadline, is per adapter, declared in the manifest** (`liveness.firstEventMs`), from
  `launch` to the first adapter event. A missed M shows "no signal" on the row; it never fails, kills or reaps the
  session, and the first event clears it. The values:

| Adapter     | M    | Basis                                                                                                                                                                                                                                                  |
| ----------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude      | 30 s | The first event is the `SessionStart` hook (`hook-installer.ts` installs it). The reaper's own comment puts a real `claude` boot in "low single-digit seconds"; **not measured** for this ADR. 30 s leaves room for a cold npm shim and a slow disk.   |
| OpenCode 2  | 10 s | The event stream is open before launch, and `session.created` arrived within milliseconds in the spike. A server Harnu starts was listening before the harness's fixed 3 s wait ended (the listen itself was not timed), so 10 s covers a cold server. |
| Copilot     | 30 s | Provisional, hook-shaped like Claude. Set from a measurement in D1.                                                                                                                                                                                    |
| Antigravity | 10 s | Measured (T545 E4, agy 1.5.30): ten cold launches, ptyCreate to the first hook, p99 2381 ms, so 3 × p99 rounded up to 5 s. The first event is the `SessionStart` hook, which fires on the first prompt (A6), so M counts from the first prompt.        |
| Codex       | 5 s  | Measured (T545 F5, Codex 0.180.0): ten cold launches, ptyCreate to `identity.bound`, 492 ms at most, so 3 × that rounded up to 5 s. The first event is Codex's answer to `thread/start` or `thread/resume`, on Harnu's own connection.                 |

Where M starts is declared too (`liveness.countsFrom`, added in T545 E5): `launch` (the default) or
`first-prompt`. A `first-prompt` client is armed at the first Enter Harnu writes into its PTY, or at launch when
its first prompt is on the command line, so an idle session nobody has prompted never shows "no signal". The clock
stays in Harnu's signal monitor for every adapter; only its start moves.

Codex's M is a formality today. Its adapter tells `session.started` only once Codex has answered, together with the
thread's state, so the clock starts and stops at once. A Codex that hangs at its start ends in a launch error after the
adapter's own time limits (10 s for the server, 30 s for a request), not in "no signal". M would show only for an
answer whose state Harnu does not know.

The rule for setting M: three times the measured cold-start p99 on the reference fleet (P8), rounded up to 5 s,
floor 5 s, ceiling 60 s. The ceiling keeps "no signal" visible before `create_session`'s own deadline. Until C5
measures Claude, its 30 s is a judgement, not a measurement.

Why per adapter (open question 8): an HTTP stream that is already open has a much shorter honest deadline than a
CLI that cold-boots and then calls a hook. One number would be either too slow to flag a dead stream or too eager
for a cold CLI.

### 6. Server lifetime (spike change 4)

The RFC's rule ("stop a shared server only when no live session and no external client is attached") cannot be
decided: OpenCode 2 has no endpoint that lists connected clients and no attach or detach event. It is replaced by:

1. **Harnu never stops a server it did not start.**
2. When the user's own per-user background service is running, the adapter **prefers it** (with the consent in §7).
3. A server Harnu starts through the port (§4) lives until its last holder lets go, it exits on its own, or Harnu
   quits. `serve --stdio` is one case of this, where the parent's life is the hold. On quit every server's process
   group gets SIGKILL at once, with no grace period. (Amended by T545 F3.) It starts with the same environment as
   the terminal, the login shell's PATH included. (Amended by T545 F5.)
4. `release` acts on the session's PTY, Harnu's routing and the adapter's hold on its server. For park and resume
   the spike showed the first two are enough (check 5). (Amended by T545 F3.)

### 7. External sessions and adapter secrets (spike changes 5 and 7)

- **`externalSessions` is a scope, not a bool**: `'all'` (Claude: anything under the projects root), `'own-server'`
  (OpenCode 2 when Harnu runs its own server), or `'none'`. Plain `opencode` in a terminal talks to the user's
  background service, a different server. **Decided:** the OpenCode adapter declares `'own-server'` by default.
  Connecting to the user's service, which needs its password from the user's OpenCode config directory, is an
  explicit opt-in per machine in Settings → Clients; with it on, the adapter declares `'all'`. Harnu never reads
  another tool's credentials without that opt-in. The opt-in's copy belongs to D4/D5, `design.md` first.
- **Adapter secrets live in main-process memory only.** A server password Harnu generates is minted per server
  start, never persisted, passed to the PTY through `ProcessSpec.env` with its key in `secretEnv`, and held by the
  adapter for its own calls. `secretEnv` values are scrubbed from logs and the audit log, and never appear in an
  IPC payload, a `get_fleet` answer or a manifest. A password read from the user's config under the opt-in is read
  when needed and not copied.

### 8. The items the RFC left to this ADR (§10, "For the ADR")

**Subagent topology.** Subagents are **children of one row**, never separate rows and never invisible when the
provider reports them. That is today's shape (`SessionEntry.subagents`, `claude:subagent:*`), and a separate row
would count a subagent as a session in WIP, the fleet and Your move, and imply a terminal it does not have. The
events are `subagent.updated { subagent: { id, description?, state, lastActivityAt } }` and `subagent.removed`.
The manifest says `subagents: 'children' | 'none'`. OpenCode 2's task tool creates child sessions with a parent id
in v1; whether v2 does the same is **unverified**, so its adapter declares `'none'` until checked, and child
sessions it cannot attribute are not shown as top-level rows.

**`telemetry.updated`.** One event carrying a `TelemetryReading`: the fields of `SessionTelemetry` that are not
Claude's status-line plumbing (`contextPercent`, `contextWindowSize`, `costUsd` with a `costScope` of `turn` or
`session`, `sessionTokens` and `turnTokensKnown` (T545 F5), `effortLevel`, `modelId`, `modelName`, `rateLimits`), every field optional. The telemetry store merges
per field and keys rate limits by provider, since they are account-wide. Claude's status line
(`parseStatusLineBlob`) and the companion part become the Claude adapter's sources of this event; nothing above
the line reads a status line. A client other than Claude has records of its own in the store (T545 F5): they reach the
footer, and never the fleet figure, usage history or the cache on disk. A provider that sends no telemetry leaves the footer empty for its rows, and
`usage: 'none'` hides the usage panels.

**`session.metadata.updated`.** One event carrying `{ title?, branch?, model?, cwd? }`, each optional, so that no
feature reads a title, branch or model from a transcript. The Claude adapter derives them where `claude-reader.ts`
derives them today. A field never sent shows as today's fallback (the folder name for a title), not as a guess.

**Session ownership and lease.** Three kinds of driver can act on a session: Harnu (the PTY host and the adapter),
an in-process extension (Claude's companion mod), and an external client (the user's TUI on a shared server, any
other API client). The rules:

1. Every row carries `owner: 'harnu' | 'external'`. Harnu owns what it launched. A discovered session is
   `external`: Harnu shows it and the Inbox may answer its approvals, but Harnu never parks, stops, archives,
   arms or messages it. This is today's reach rule for `message_session` and `orchestrator_arm` (ADR-0013),
   generalized.
2. **The tool policy is a lease Harnu holds, and it is checked, not trusted** (spike change 1). On OpenCode 2 the
   rules are a property of the session on the server, and any client may change them with
   `PATCH /api/session/{id}`. The adapter re-reads the session's rules at the start of every turn
   (`session.execution.started`) and re-applies Harnu's policy when it has been removed or weakened, writing an
   audit row. If re-applying fails, the guard shows "not enforced" for that session. Whether OpenCode 2 emits an
   event when another client patches the rules is **unverified**; if it does, the adapter re-checks on it too.
3. An approval answered by another client is not an error: it is `approval.resolved { by: 'provider-ui' }`, and a
   late Inbox answer is `already-settled`.
4. Claude's companion mod keeps its own arbitration (`companion/arbitration-core.ts`); nothing changes for it.

**The feature-to-capability table.** Every feature above the line against the flag it reads. A feature whose flag
is off is hidden, or reads `unknown`; it never shows a confident wrong answer (RFC §5.6).

| Feature                                                | Reads                                                                                                         | When the flag is off                  | Read at                                                                             |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------- |
| Fork menu item, fork from a card                       | `fork`                                                                                                        | Hidden                                | `useSessionActions.ts` (`fork`)                                                     |
| Hibernation (park and wake), resume after restart      | `resume`                                                                                                      | Never parked; no resume item          | `useSessionActions.ts` (`resume`); an agent PTY is never parked (`fleet-policy.ts`) |
| Task-state dot after a restart, before any live event  | `transcriptTruth`                                                                                             | `unknown`                             | `session-dot.ts` (`taskStateAfterRestart`)                                          |
| "No signal" deadline                                   | `liveness.firstEventMs`                                                                                       | n/a (always declared)                 | `adapter-router-ipc.ts` (`noSignalDeadlineMs`)                                      |
| Approval Inbox                                         | `answersApprovals`                                                                                            | Row shows "approvals in the client"   | `session-limits.ts`, the preview's limits line                                      |
| `orchestrator_arm`, the orchestrator guard             | `toolCallGate` is `rules` or `per-call`, and Harnu enforces the guard for the client (today Claude Code only) | Verb refused, menu item hidden        | `tool-handlers.ts`, the `orchestratorGuard:arm` IPC, `SessionMenu.vue`              |
| Sentinel auto-deny                                     | `toolCallGate` is `per-call`                                                                                  | Hidden for the session                | `sentinel-resolver.ts`                                                              |
| `observe` Scheduler worker                             | `headless` and `toolRestriction: allowlist` and `toolRestrictionExact`                                        | Refused at create and update          | `scheduler-core.ts` (`workerClientRefusal`), D6                                     |
| `act` Scheduler worker                                 | `provider` is `claude` until RFC §10 item 12 is decided                                                       | Refused                               | `scheduler-core.ts` (`workerClientRefusal`), D6                                     |
| Usage panels, footer cost and context                  | `usage` is `live` or `history`                                                                                | Hidden                                | `footer-format.ts`, `SessionPreview.vue` (`usagePanels`)                            |
| Per-model usage history, plan cockpit                  | `usage: history`                                                                                              | Hidden                                | C3: the usage scan reads only the default client's transcripts                      |
| "Active elsewhere" zone                                | `externalSessions`                                                                                            | Shows only Harnu's own sessions       | `adapter-sessions.ts` (`activeElsewhere`)                                           |
| `message_session`, `deliverMessage`                    | `receivesMessages`                                                                                            | Refused with the reason               | `tool-handlers.ts` (`messageSession`)                                               |
| Harnu's environment doc in the session                 | `instructionInjection` is `append`                                                                            | Not delivered; row says so on hover   | `session-limits.ts`, the preview's limits line                                      |
| Harnu's MCP verbs inside the session                   | `mcpRegistration: launch`                                                                                     | Not registered                        | `session-limits.ts`, the preview's limits line                                      |
| Subagent children under a row                          | `subagents: children`                                                                                         | No children shown                     | `session-limits.ts` (`agentsShown`)                                                 |
| Model and effort fields in the launch form             | `launch.models`, `launch.effort`                                                                              | Effort hidden; model from the adapter | D4 (the New session dialog)                                                         |
| Permission posture field                               | `launch.postures`                                                                                             | Postures not listed are hidden        | D4 (the New session dialog)                                                         |
| Companion mod, bundled skills, mods audit, status line | `extensions` contains `companion-mod`, `bundled-skills`, `mods-audit`, `status-line`                          | Hidden                                | `pty.ts`: the agent launch asks none of them; `footer-format.ts` (`statusLine`)     |
| Config tab                                             | the adapter's config descriptor (RFC §5.13)                                                                   | Tab absent                            | D4                                                                                  |

This table is the contract C2 tests against the fake adapter: each row has a case that turns the flag off and
checks the behaviour in the "When the flag is off" column. D2 implements the hiding; "Read at" names where each
flag is read, and `tests/capability-table-consumers.test.ts` fails when a manifest gate has no reader and no owning
unit.

**A wider T542 corpus.** The corpus grows with the code it guards, one derivation per unit, each committed before
the move it characterizes:

| Derivation                                             | Lands with | Source                                                                                                   |
| ------------------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------- |
| Launch, resume and fork argv (the Claude process spec) | C2         | The `SpawnKind` paths of `createPty`, as `tests/headless-argv-characterization.test.ts` did for headless |
| Hook body to approval and task-state events            | C4         | The corpus's `hooks.ndjson`, through the Claude adapter instead of `reduceTaskState` directly            |
| Usage and telemetry                                    | C4         | A new scrubbed capture of status-line blobs; the current corpus holds none                               |
| Screen detection                                       | T544       | The `CODEX` and `AIDER` manifests in `detect/manifest-registry.ts`, against captured screens             |

A provider's corpus moves under its contract directory in C7; the snapshots do not change when it moves.

**The name of `denyBeforeExecution`.** It becomes **`toolCallGate: 'none' | 'rules' | 'per-call'`**: how Harnu stops
a tool call before it runs, pre-authorized calls included. `rules` means a declarative policy the provider enforces
(OpenCode 2); `per-call` means Harnu judges each call synchronously (Claude's `PreToolUse`). The name describes
interception, the value says which form, and the guard (which needs either) and Sentinel (which needs `per-call`,
because a catch-all `ask` would let any other client answer first) branch on it directly.

### 9. The capability manifest

```ts
export interface CapabilityManifest {
  provider: ProviderId
  /** The installed CLI version, or null when none is installed. */
  cliVersion: string | null
  testedRange: { min: string; max: string }
  /** False: config writes stop and the UI says "<provider> X, tested up to Y" (RFC §5.11). */
  withinTestedRange: boolean

  mintsSessionId: boolean
  resume: boolean
  fork: boolean
  transcriptTruth: boolean
  usage: 'none' | 'live' | 'history'
  toolRestriction: 'none' | 'allowlist' | 'sandbox'
  /** The allowlist was verified to be exact, MCP tools included. */
  toolRestrictionExact: boolean
  toolCallGate: 'none' | 'rules' | 'per-call'
  instructionInjection: 'append' | 'replace' | 'none'
  mcpRegistration: 'launch' | 'none'
  headless: boolean
  /** Harnu can answer an approval out of band (hook or protocol). Was `hooksAnswerPermissions`. */
  answersApprovals: boolean
  externalSessions: 'all' | 'own-server' | 'none'
  receivesMessages: boolean
  subagents: 'children' | 'none'
  liveness: { firstEventMs: number; countsFrom?: 'launch' | 'first-prompt' }
  launch: {
    models: string[] | 'free-text'
    effort: boolean
    postures: Array<'ask' | 'accept-edits' | 'auto' | 'read-only' | 'plan' | 'bypass'>
  }
  extensions: Array<'companion-mod' | 'bundled-skills' | 'mods-audit' | 'status-line'>
}
```

- **Renamed:** `hooksAnswerPermissions` → `answersApprovals` (OpenCode answers through its API, not a hook);
  `denyBeforeExecution` → `toolCallGate`; `discoversExternalSessions` → `externalSessions` (a scope).
- **Added:** `resume`, `mcpRegistration` and `headless`, which the RFC named as candidates; `toolRestrictionExact`,
  which RFC §5.9 already needs; `subagents`, `liveness`, `launch` and `extensions`, each read by a row of the
  table above. Every flag has a reader; a flag nobody reads is removed.
- **`instructionInjection: 'replace'` reads as `'none'`** by default, as the RFC proposed.
- **The manifest is probed, not hard-coded** (RFC §5.11). An adapter ships static defaults; `probe()` turns a
  capability off when the installed CLI no longer lists what it depends on, and the result is cached per CLI
  version (P12).

The manifest each planned adapter is expected to declare, with its basis:

| Flag                    | Claude Code        | OpenCode 2.4.5 (spike)                          | Copilot CLI                                                                                                 | Antigravity CLI 1.5.25 (A6)                                                           |
| ----------------------- | ------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `mintsSessionId`        | true               | true (`POST /api/session { id }`)               | true (`--session-id`, probed in A4)                                                                         | false (returned `conversationId`, bound through an env var on the first prompt)       |
| `resume` / `fork`       | true / true        | true / true (fork not exercised)                | true / false (TUI only)                                                                                     | true / false (`--conversation`; fork only in the TUI or ACP)                          |
| `transcriptTruth`       | true               | true (`outcome`, `time.busy`, `time.idle`)      | false (state from hooks only)                                                                               | false until checked (`transcript.jsonl` has per-step status)                          |
| `usage`                 | `history`          | `live` (session scope; mock model)              | `none` until A4/D1 check                                                                                    | `live` candidate (status line JSON, per-step tokens in `transcript.jsonl`), not wired |
| `toolCallGate`          | `per-call`         | `rules`                                         | `per-call` (`preToolUse` deny, A4)                                                                          | `per-call` (`PreToolUse` `deny`, probed); fails open on a hook error                  |
| `toolRestriction`       | `allowlist`, exact | `allowlist`, exactness not verified             | `allowlist`, exact (A4, MCP incl.)                                                                          | `none` (permission rules and modes only; no exact allowlist)                          |
| `answersApprovals`      | true               | true (any client)                               | true (`preToolUse`, `permissionRequest`; A4)                                                                | true (`auto_approve` / `deny`, probed in print mode and the TUI)                      |
| `externalSessions`      | `all`              | `own-server` (`all` with the opt-in)            | `all` (`~/.copilot/session-state`)                                                                          | `all` (global `~/.gemini/antigravity-cli/brain/`), listing by folder not checked      |
| `receivesMessages`      | true               | false (not examined)                            | true (D7: notice at an idle prompt; body via `message_read`, needs `--additional-mcp-config` and the hooks) | false                                                                                 |
| `subagents`             | `children`         | `none` until checked                            | `none` until checked                                                                                        | `none` until checked                                                                  |
| `instructionInjection`  | `append`           | `append` (experimental endpoint, not exercised) | `append` (instructions directory)                                                                           | `append` (`SessionStart` `injectSteps`, lands as a system message, probed)            |
| `liveness.firstEventMs` | 30 000             | 10 000                                          | 30 000 (provisional)                                                                                        | 10 000 (measured, E4), counted from the first prompt                                  |

### 10. Runtime cost

Every rule of the performance contract binds every adapter from its first line (P1, P10 to P13). Two additions,
from the spike:

- **A server-shaped adapter subscribes only to the event types it maps** (spike change 8). OpenCode's global
  stream carries token deltas for every session on the server; `GET /api/event?types=…` filters on the server, so
  streaming in someone else's session never wakes the main thread. This line is added to P13 of the performance
  contract in the same PR as this ADR.
- **The pre-binding buffer and queued messages are capped** (§2 and RFC §5.15), and their drops are counted where
  the stall monitor can read them.
- **An adapter's work names the adapter when it stalls** (P9, fixed in T545 D8). The owner is
  `adapter:<provider>.<job>`, built by `adapterOwner(provider, job)` in `src/main/monitor/stall-owner.ts`, with
  the owner kind `job`, so the System Monitor shows it with the labels it already has. The jobs today are `list`
  (the session listing, its 30 s timer included), `boot-watch` (one tick of a session's boot watch),
  `hook:<event>` (one hook request on `/agent/<provider>/…`, parsed, normalized and handed on; for a guard hook,
  parsed and judged), `events` (one chunk of a server's socket: its frames parsed, filtered and handed on),
  `headless-parse` (reading an automation run's output), `launch` (building a launch), `hook-check` (a client's hook self-check), `boot-check` (the check at
  start that each kept session still exists) and `ledger-save` (writing the kept sessions; both from
  `own-session-ledger.ts`, T545 E10). Reading that file is one job for every client, so its owner is
  `ledger:own-sessions.load`. `withOwner` covers synchronous code only: the awaited half of a job is named by the
  watchdog's sampled stack, as for every other owner.

#### Amendment log

- **2026-12-26, T545 F3:** §4 gains the server port (`AdapterContext.servers`) and the two-phase launch, and says
  when the host calls `release`; §6 rules 3 and 4 follow.
- **2026-12-27, BUG-24:** §4 says a reopened row's old process routes no `session.ended`, and that a failed
  launch delivers what it held.
- **2026-12-29, T545 F5:** §2's buffer never holds an event of a session Harnu already knew; §3 says when an
  `approval.requested` opens a row and what an adapter owes the Inbox; §4 says a failed launch's request opens no row,
  and that a row stays bound to a session that runs.
- **2026-12-29, T545 F5 (Codex launch):** §3 says how the state of a client without hooks reaches the hub and how the
  tokens of a turn are counted; §4 says what a new row opened again resumes, and what becomes of a launch whose row
  went away; §6 says which environment a server gets;
  §8 gives `TelemetryReading` a `sessionTokens` and a `turnTokensKnown`.
- **2026-12-29, T545 F5 (Codex approvals):** §3 adds `sessionCwd` and `reason` to `approval.requested` and says how an
  adapter tells a subagent's request and a lost connection; §4 says when a running row moves to another session.
- **2026-12-30, T545 F5 (Codex listing):** Codex lists its sessions through a server: a running one, or one started for
  the question, whose answer then stands for 10 minutes. A row that moves to another session takes its state and tokens
  along, and the session it left is listed by itself. `fork` is a way to launch (`fork` beside `launch` and `resume`), offered where the
  manifest says so. `instructionInjection` decides whether a launch carries Harnu's instructions
  (`LaunchRequest.instructions`), so Copilot and Antigravity launch as before. §5 has Codex's measured deadline.
  Codex takes them in place of the operator's own `developer_instructions`, so its adapter reads those first and sends
  both, or leaves Harnu's out when it cannot tell what the operator's are.
  `mcpRegistration` is `launch` for Codex. A command it runs can read its server's environment
  ([study](../studies/T545-F5-codex-0.180-recheck.md), L5), so Codex never gets Harnu's own token. Each launch gets a
  random bearer that the control server knows only in memory and refuses once the session's process, terminal or
  server is gone, or Harnu is. It grants what an ordinary client may do; the server fills in the session's own id and
  records its calls under it. Codex's config hides the variable from commands, except in a thread its terminal opens. A command outside
  the sandbox can also read it from the server's process, and so can the operator's own `notify` and hooks. A session
  an automation's run started is kept without the server by its address (`codex:<id>`), also after a restart or
  a first start that failed. A fork of it opens without the server too, and is the operator's own session once it is opened
  again. `LaunchRequest.mcp.leftOut` is how an adapter says that a session starts without the server after all: the
  bearer ends there.
- **2026-12-30, T545 F5 (Codex folder trust):** a new Codex session that could write starts only where the operator
  trusts the folder. Codex has no request that tells, so the adapter asks a second Codex, for a moment, in a home of
  Harnu's own that holds only the operator's list and, outside git, their `project_root_markers`
  ([study](../studies/T545-F5-codex-0.180-recheck.md), T1). It is first asked about a folder nobody trusts, a repository
  of its own, so nothing above Harnu's data folder counts for the answer. It adds
  131 ms at the median (134 ms where the project has a `.codex`); the 5 s of §5 stand. `ServerSpec.ownEnv` gives such a server none of the operator's
  environment but what finds programs.
- **2026-12-31, T545 F10 (messages to Codex):** `receivesMessages` is true for Codex. Its `deliverMessage` starts a turn
  with the notice on the session's own connection, only while the thread is idle, so nothing is pasted and no screen is
  read. The message's id goes with it (`clientUserMessageId`), so a send whose answer was lost is looked up in the thread
  and never repeated. A session an agent launched gets a server credential as F5's, narrowed to D7's `recipient`
  role (`LaunchRequest.mcp`, not `messageTool`: Codex returns its id only after the launch); one of a mission step
  (F7) keeps its step's role and holds `message_read` beside it. One key has one scope, never two. A client without
  hooks tells no end of its own, so the queue takes it from the router: `session.ended` but for a park, and
  `provider.error` with `disconnected`. An end is the end for every conversation the row had (`/new`). Codex loads what
  `$name`, `[$name](path)` and `[@name](plugin://…)` in a user turn name, so the line keeps only letters, digits and
  plain punctuation of a title. After the terminal went to another conversation the session gets no message, also once it
  went back: Codex unloads a conversation that no connection followed for a minute, Harnu's tools with it, and says nothing
  (`evals/t545-codex/mcp.mjs`). The queue asks again, for every client, whether the folder is blocked or the client is
  off when a message goes.

### 11. IPC: rename once, no alias layer

The fourteen `claude:*` channels **keep their names through Track C**, while Claude is the only consumer. They
are **renamed in one PR, with D1 or immediately before it**, to provider-neutral names carrying a `provider` field
in the payload (`claude:session:updated` → `session:updated`, `claude:hook` → `adapter:event`,
`claude:liveness` → `session:liveness`, and so on).

No alias layer. Main, preload and renderer ship in one build, nothing outside the app subscribes to these
channels, and the preload methods (`onSessionAdded`, `onHook`, `rescan`, …) already have neutral names, so the
rename touches channel strings in `src/main` and `src/preload` and nothing in the renderer. An alias would keep two
names alive to protect a consumer that does not exist. Channels that stay Claude-only by nature (the companion,
the Claude config tab, the status line) keep the `claude` prefix.

### 12. Open questions 6 to 8, from the spike

- **Q6, can a server-shaped provider deny every tool call before it runs?** Yes for OpenCode 2.4.5, through
  session deny rules, which beat a pre-authorizing config, an agent's `allow *` and a TUI started with `--auto`;
  with `edit` denied everywhere the `write` tool left the model's list (spike check 7). Not through a per-call hook.
  Hence `toolCallGate: 'rules'`: the guard is offered, Sentinel is not. A real model's behaviour under a deny (for
  example retrying a write through `shell`) is **unverified**, because the model was a mock; the guard's policy
  therefore always carries rules for `shell` too.
- **Q7, which promises read `unknown` for OpenCode 2, and what the UI says.** Whether any client is attached: no
  feature asks any more (§6), so nothing is shown. Whether the user's own TUI is alive: Harnu tracks its own PTY;
  an external TUI is not shown as a process at all. Usage per turn: shown as session totals, labelled as such.
  Per-model usage history: the panel is hidden, as for every non-Claude provider. State after a restart is **not**
  `unknown` (`outcome`, `time.busy`, `time.idle`, `GET /api/session/active`). The Copilot half of Q7 is left to A4
  and D1.
- **Q8, the liveness deadlines.** Answered in §5: N is one number (15 s), M is per adapter.

Questions 5 and 11 were answered by the Copilot pre-checks ([A4](../studies/T545-A4-copilot-cli-checks.md), 2026-12-09): an `http` hook to `127.0.0.1`
answers both approval events once `COPILOT_HOOK_ALLOW_LOCALHOST=1` is set, and `--available-tools` is exact, MCP tools
included, so the Copilot column above declares `toolRestriction: allowlist`, exact, and `observe` workers are allowed
on Copilot. Question 12 (`act` workers off Claude) stays open and the table above refuses them.

### 13. Spike changes, where each landed

| Spike change                                      | Where in this ADR                                     |
| ------------------------------------------------- | ----------------------------------------------------- |
| 1. Deny-before-execution is declarative           | §4 `applyToolPolicy`, §8 `toolCallGate` and the lease |
| 2. A deny can end the turn                        | §4                                                    |
| 3. The minted path is normal; buffer and backfill | §2                                                    |
| 4. Never stop a server Harnu did not start        | §6                                                    |
| 5. External discovery depends on the server       | §7                                                    |
| 6. Usage scope                                    | §3 `UsageReading.scope`                               |
| 7. Adapter secrets                                | §4 `ProcessSpec.secretEnv`, §7                        |
| 8. Stream filtering is a runtime-cost rule        | §10 and P13                                           |
| 9. Correct the OpenCode landscape row             | The RFC's §4 table, corrected in the same PR          |

## Alternatives

- **One liveness deadline M for every adapter.** Simpler to explain, but either too slow for an open stream or too
  eager for a cold CLI (§5).
- **Keep `injectInstructions`, `registerMcpServer` and `restrictTools` as separate commands.** No provider applies
  them after launch except the tool policy, so three commands would be three ways to get launch order wrong.
- **A per-call permission hook as the only form of `denyBeforeExecution`.** OpenCode 2 would then declare it false
  and lose the orchestrator guard, which its rules express exactly.
- **An alias layer for the IPC rename.** It protects no consumer and doubles the channel surface.
- **Subagents as separate rows.** Inflates every count that reads the fleet and implies a terminal.
- **Keep the "no client attached" server rule** and approximate it from `GET /api/session/active`. That lists
  running sessions, not clients, so it would stop a server under a user's idle TUI.

## Consequences

- **C2** adds `src/shared/agent-adapter.ts`, the Claude adapter's `launch`/`resume`/`fork` returning a
  `ProcessSpec` (argv pinned by a new characterization test first), `runHeadless` over `headlessArgv`, and a fake
  adapter that drives the feature-to-capability table's cases. It is additive and changes no record.
- **C3 and C4** change the session record (`provider`, `owner`), the fleet key (provider plus synthesized slug,
  through the promoted `createTranscriptLocator`) and the synthetic-to-real migration (replaced by
  `identity.bound`). C5 adds `unknown` and "no signal" to `design.md` first. C6 moves `sweepOnBoot` to
  `sessionExists`. C7 adds the probed manifest, the Claude contract directory and the drift watcher.
- **Branching plan for Track C** (operator rule, 2026-12-06): **C2 goes to `main`**, because an interface with a
  fake adapter is additive and cannot break the app. **C3 and C4 target an integration branch** with a draft PR
  against `main`, because they change the session record, the fleet key and the synthetic-to-real migration; every
  C3/C4 unit PR targets that branch, and it merges to `main` only when the golden corpus snapshots and the full
  suite are green on it and the operator judges it stable. C5, C6 and C7 are decided when dispatched: C5 and C6
  depend on C4 and C3 and so start on the integration branch; C7 can go to `main` if it lands before C3.
- **The golden corpus snapshots are the bar for every Track C PR**: a snapshot that moves is a behaviour change,
  explained in the PR that moves it.
- **The agent-facing doc changes only when a verb changes** (C3's qualified ids, D3's `provider` on
  `create_session`), with `docs/harnu-features.md` and its marker bump in that PR. This ADR changes no verb.
- **What is still unverified** and must be measured or checked by the unit that depends on it: Claude's cold-start
  time (C5), the OpenCode reply `message` field and rule-patch events (OpenCode adapter), OpenCode v2 child sessions
  (OpenCode adapter), the Copilot cells A4 did not probe (D1: `usage`, `subagents`, `transcriptTruth`, liveness), the Antigravity cells A6 did not probe (`transcriptTruth`, `usage`, external listing by
  folder, and whether the global hook file is subject to folder trust), and every usage number on a real model.

## Revisit when

- A provider can only report a returned id (Antigravity, then Codex): the returned-id path of §2 is exercised for the
  first time, by Antigravity's env-var binding (A6).
- A provider offers a client-presence signal: the server-lifetime rule of §6 can be reconsidered.
- The services host (T696) is built: the router and the adapters move with it; the interface must not change.
