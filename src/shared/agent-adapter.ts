/**
 * The seam between Harnu and the agent CLIs it drives (T545 C2, ADR-0028).
 *
 * Every agent CLI sits behind one {@link AgentAdapter}: it reports what happens in a session as
 * {@link AdapterEvent}s (events in), Harnu asks it for process specs and acts through its commands
 * (commands out), and it describes what it can do in a {@link CapabilityManifest}. Adapters live in
 * `src/main/providers/<id>/`; code outside that directory reads the manifest and never compares a
 * provider id to a literal (`tests/agent-adapter-seam.test.ts` enforces both).
 *
 * Pure and type-only: no Node or Electron import, so the main process, a future services host
 * (T696) and the renderer share it. Everything that crosses the interface is plain serializable
 * data: no functions, streams, handles or class instances (ADR-0028 §1). The one exception is the
 * {@link AdapterContext} Harnu hands an adapter at `start`, which never crosses back.
 *
 * Where ADR-0028 names a type without spelling it out, the type below is its narrowest reading; the
 * reason for each is in its doc comment and in the mission log of T545 C2.
 */
import type { ClientLaunchConfig, ClientSettings } from './client-settings'
import type { MessageEnvelope } from './message-envelope'

// ── §2 Identity ───────────────────────────────────────────────────────────────────────────────────

/** `^[a-z][a-z0-9-]*$`, the provider rule `parseSessionId` already enforces. */
export type ProviderId = string

/** Harnu's row id: minted by Harnu when it creates the row, never reused. */
export type HarnuSessionId = string

/** How an event names its session. Before binding, an event may know only the native id. */
export type SessionRef =
  | { harnuSessionId: HarnuSessionId; nativeId?: string }
  | { harnuSessionId?: undefined; nativeId: string }

// ── §3 Events in ──────────────────────────────────────────────────────────────────────────────────

export type SessionState =
  'working' | 'needs-input' | 'idle' | 'completed' | 'failed' | 'stopped' | 'unknown'

export type ApprovalResolvedBy = 'harnu' | 'provider-ui' | 'timeout' | 'superseded' | 'cancelled'

export type ProviderErrorKind =
  'rate_limit' | 'overloaded' | 'billing' | 'auth' | 'disconnected' | 'unknown'

export type SessionEndReason = 'natural' | 'park' | 'archived' | 'failed' | 'completed'

export type ApprovalAnswer = 'allow-once' | 'allow-always' | 'deny'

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

/** One account-wide rate-limit window: `RateWindow` of `statusline-parse.ts`. */
export interface RateLimitReading {
  usedPercent: number
  /** Epoch ms, or null when the provider did not say. */
  resetsAtMs: number | null
}

/**
 * ADR-0028 §8: the fields of `SessionTelemetry` (`statusline-parse.ts`) that are not Claude's
 * status-line plumbing, every one optional. The telemetry store merges per field and keys rate
 * limits by provider, since they are account-wide.
 */
export interface TelemetryReading {
  contextPercent?: number
  contextWindowSize?: number
  /**
   * T545 F5: every token the session has used so far, for a client that reports a running total. The
   * tokens of one turn are a difference, computed above the adapter line (§3).
   */
  sessionTokens?: number
  /**
   * T545 F5: false when the client cannot say where its last turn began, so that turn has no count
   * (true takes it back). The next turn the client sees begin is counted again, unless it says false
   * once more after that turn's state.
   */
  turnTokensKnown?: boolean
  costUsd?: number
  /** Required with `costUsd`: whether the cost covers this turn or the whole session. */
  costScope?: 'turn' | 'session'
  effortLevel?: string
  modelId?: string
  modelName?: string
  /** Keyed by window name (`fiveHour` and `sevenDay` for Claude, as `SessionTelemetry` has them). */
  rateLimits?: Record<string, RateLimitReading | null>
}

/** ADR-0028 §8: what no feature may read from a transcript. A field never sent shows today's fallback. */
export interface SessionMetadata {
  title?: string
  branch?: string
  model?: string
  cwd?: string
  /** T545 E8: the session started without Harnu's environment doc, or lost it before it arrived. */
  environmentDoc?: 'missed'
  /** T545 E10: the session started with no way for Harnu to answer it: the client asks, for its life. */
  approvals?: 'client'
  /**
   * T545 F6: whether Harnu is asked before each tool call of this session. Sent by a client where that
   * is a session's own fact, not the client's (Codex: only while the operator trusts Harnu's hook).
   */
  toolCallGate?: 'per-call' | 'none'
  /**
   * T545 stp-10: who the client has answer the session's requests now. It can change while it runs. In a
   * session an agent started (stp-11) a model is meant to: `auto`. `no-reviewer`: there was none from the start, so
   * the operator does from the first request on. `auto-failed`: it could not, so they do from the next turn on.
   */
  requestsAnsweredBy?: 'operator' | 'model' | 'auto' | 'no-reviewer' | 'auto-failed'
  /** T545 stp-10: whether a session started read-only still is. It can change while it runs. */
  readOnly?: 'holds' | 'can-write'
  /**
   * T545 stp-10: whether Harnu could see everything the session asked. `not-all`: a model may have
   * answered meanwhile, and can go on as long as the client does not say what is open or refuses Harnu's
   * settings. `none`: Harnu lost the client for good, and its terminal goes on.
   */
  requestsSeen?: 'all' | 'not-all' | 'none'
  /**
   * T545 stp-10: whether a session started read-only was so all along. `maybe-not`: something ran, or may
   * have run, before Harnu could set it. It stays so until the terminal opens another conversation.
   */
  readOnlySoFar?: 'held' | 'maybe-not'
  /**
   * T545 stp-10: the terminal went to another conversation, and the client does not say which one it
   * shows now. The row stays, so no `identity.bound` tells it.
   */
  terminalLeft?: true
}

/** T545 F6: whether a session can be held to the orchestrator guard; `why` says what to do about it. */
export type ToolGateReading = { on: true } | { on: false; why: string }

/** ADR-0028 §8: a subagent is a child of one row, never a row of its own. */
export interface SubagentReading {
  id: string
  description?: string
  state: SessionState
  /** Epoch ms. */
  lastActivityAt: number
}

/** One thing a call asks for beyond what its session may do. `deny` keeps a path from being read. */
export type AskedAccess = { kind: 'network' } | { kind: 'read' | 'write' | 'deny'; path: string }

export type AdapterEvent = { ref: SessionRef; at: number } & (
  | {
      type: 'session.started'
      provider: ProviderId
      cwd: string
      /**
       * T545 E5: the launch carried its first prompt on the command line, so it was submitted at
       * spawn. A client whose M counts from the first prompt is armed now, not at the first Enter.
       */
      promptSubmitted?: true
    }
  | {
      type: 'identity.bound'
      harnuSessionId: HarnuSessionId
      nativeId: string
      /** T545 F5: the terminal just made this session, and nothing was said in it yet. */
      blank?: true
    }
  | { type: 'state.changed'; state: SessionState }
  | {
      type: 'approval.requested'
      requestId: string
      tool: string
      /** JSON. */
      input: unknown
      options: ApprovalAnswer[]
      deadlineAt?: number
      /**
       * T545 F5: the folder the session runs in, links resolved. With it, the call's own folder
       * (`input.cwd`, resolved too) counts as shown only when it is this one.
       */
      sessionCwd?: string
      /** T545 F5: why the client asks, in its own words. Shown beside the call, never part of it. */
      reason?: string
      /**
       * BUG-37: the access the call asks for beyond its session's, which its Allow gives. Named on the
       * row, whose Allow then waits for the full call. `unreadable`: it asks for some that could not be
       * read in full, so the row offers no Allow.
       */
      access?: AskedAccess[] | 'unreadable'
      /**
       * BUG-37: allowed, the call may run without the client's sandbox, and the client does not say
       * whether it will. The row says so; its Allow stays where it was. Absent: it will not, or it is not
       * that kind of call.
       */
      mayLeaveSandbox?: true
      /** An Allow lasts for the rest of the turn, not for this one call. The row says so. */
      lastsTurn?: true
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

export type AdapterEventType = AdapterEvent['type']

// ── §4 Commands out ───────────────────────────────────────────────────────────────────────────────

export interface ProcessSpec {
  command: string
  args: string[]
  cwd: string
  /**
   * What the adapter adds to the child's environment. The host that spawns the spec (the PTY host,
   * the spawn runner) owns the inherited, sanitized base and merges this over it; an adapter never
   * copies `process.env` into a spec.
   */
  env: Record<string, string>
  /** Names of `env` entries that hold a secret: never logged, audited, persisted or sent over IPC. */
  secretEnv: string[]
}

/** A permission posture a session can start under. `launch.postures` lists the ones a provider has. */
export type Posture = 'ask' | 'accept-edits' | 'auto' | 'read-only' | 'plan' | 'bypass'

/** Every {@link Posture}, for checking a value that came over IPC or from a saved config. */
export const POSTURES: readonly Posture[] = [
  'ask',
  'accept-edits',
  'auto',
  'read-only',
  'plan',
  'bypass'
]

/** Ordered rules, first match wins, the shape OpenCode 2 and the orchestrator guard both express. */
export interface ToolPolicy {
  rules: Array<{ action: string; pattern: string; decision: 'allow' | 'deny' | 'ask' }>
}

export interface LaunchRequest {
  harnuSessionId: HarnuSessionId
  cwd: string
  /** The native id Harnu minted, when the manifest says `mintsSessionId`. */
  nativeId?: string
  model?: string
  effort?: string
  posture?: Posture
  /** Harnu's environment doc; applied per `instructionInjection`. */
  instructions?: string
  /** T545 E8: there is a doc, and the client cannot take it at this launch. */
  instructionsWithheld?: true
  /**
   * Harnu's MCP server; applied per `mcpRegistration`. The headers hold a secret: it goes to the client
   * in an environment named in `secretEnv`, never in a config, an argv or a log.
   */
  mcp?: {
    name: string
    url: string
    headers: Record<string, string>
    /** What only a session with these verbs is told: it follows `instructions`, or is left out with the server. */
    instructions?: string
    /** Call it when the session starts without this server: the secret is worth nothing from then on. */
    leftOut?(): void
  }
  /**
   * T545 D7: a config file that gives this session one Harnu tool, `message_read`, under a credential
   * that reads only its own messages. Set only when the manifest says `receivesMessages` and Harnu
   * launches the session for an agent; a client whose messages travel inline never receives it.
   */
  messageTool?: { configPath: string }
  /** The tool policy to start under; applied per `toolCallGate` and `toolRestriction`. */
  toolPolicy?: ToolPolicy
  /**
   * T545 D5: the client's own launch options (rows of its launch catalog that name a flag), resolved
   * global ⊕ folder ⊕ one-shot and checked against the catalog. Normalized fields stay above.
   */
  options?: ClientLaunchConfig
  /** Appended after Harnu's own arguments, minus the catalog's reserved flags; never parsed further. */
  extraArgs?: string[]
  /** T545 D3: the session's first prompt, run as soon as it starts. Never on a resume. */
  prompt?: string
  /**
   * T545 stp-11: the one start Harnu makes for an agent's request, so nobody may be there to answer it.
   * Never on a resume or a fork: a person does those, and who started the conversation may not be known.
   */
  unattended?: true
  /** T545 stp-11: a new session with an agent's prompt that the operator started, so they answer it. */
  askedByAgent?: true
}

export interface LaunchResult {
  spec: ProcessSpec
  /** Present when the id is known at launch: minted, or returned by the adapter's own handshake (T545 F3). */
  nativeId?: string
}

/** Where a headless run's prompt goes (the `HeadlessPrompt` of `claude-headless.ts`). */
export type HeadlessPrompt =
  /** Right after the print flag, as its positional value. Only for prompts Harnu writes itself. */
  | { at: 'print'; text: string }
  /**
   * Last, after an end-of-options separator. For free text an operator can edit: without the
   * separator, a prompt that equals a real flag is parsed as that flag.
   */
  | { at: 'end'; text: string }
  /** Not in argv: the caller writes it to the child's stdin. */
  | { at: 'stdin' }

/**
 * A built-in tool a Scheduler tick may load, named neutrally (T545 D6). Each adapter spells it in
 * its own CLI's names (Claude `Read`, Copilot `view`); a name an adapter cannot spell refuses the
 * run rather than loading something else.
 */
export type NeutralTool = 'read' | 'grep' | 'glob' | 'skill' | 'web-fetch'

/**
 * One Scheduler tick, described without any CLI's flags (T545 D6, spec §5.9). Built by
 * `scheduler-core.ts#tickPlan`; the worker's adapter turns it into a {@link ProcessSpec}.
 */
export interface TickPlan {
  /** The full prompt: the previous result already carried, legacy mentions already rewritten. */
  prompt: string
  /** T90: the run's own session id, its key in the run ledger. */
  sessionId?: string
  model: string
  effort: string
  /** `act` bypasses permissions with the full toolset; `observe` loads only {@link tools}. */
  mode: 'observe' | 'act'
  /** `observe`: the exact built-in allowlist. Empty for `act`. */
  tools: NeutralTool[]
  /** Harnu's control server for this tick, when it is up. */
  mcp?: {
    /** A config file Harnu wrote (it carries a token, so never inline). */
    configPath: string
    /** The server name the tools are registered under. */
    server: string
    /** `observe`: the verbs the tick may call, bare. Ignored for `act`. */
    allowVerbs: readonly string[]
  }
  /** Replaces the CLI's system prompt. */
  systemPrompt?: string
  /**
   * Appended after the system prompt (Automations P4: the `result:` line instruction). A CLI with
   * no system-prompt flag appends it to the prompt instead.
   */
  appendSystemPrompt?: string
  /** Harnu's companion mod, staged for this tick. */
  companionPluginDir?: string
  /** The folder's staged bundled skills. */
  skillsPluginDir?: string
  /** Harnu's hook settings, for a CLI that takes them inline. */
  hookSettingsJson?: string
}

/**
 * `HeadlessSpec` from `claude-headless.ts` made provider-neutral (ADR-0028 §4), plus the `cwd` a
 * {@link ProcessSpec} needs. Either `flags`, in the provider's own syntax (built with its helpers,
 * `headlessFlag` for Claude), or a neutral `tick` (T545 D6), which the adapter translates. Not both.
 */
export interface HeadlessRequest {
  cwd: string
  model: string
  effort?: string
  prompt: HeadlessPrompt
  flags?: readonly string[]
  tick?: TickPlan
}

/**
 * What a headless run's stdout said. `ok: false` is output the parser could not read at all; a run
 * the provider itself reports as failed is `ok: true, isError: true`.
 */
export type HeadlessResult =
  | {
      ok: true
      isError: boolean
      text: string
      usage?: UsageReading
      /** How many turns the run took, when the CLI says. */
      turns?: number
      /** Why the run stopped, in the CLI's own words (Claude's `terminal_reason`). */
      stopReason?: string
      /** Tool calls the CLI refused, rolled up as "Tool ×N". */
      denials?: string[]
    }
  | { ok: false; reason: 'unparseable' }

/** Whether a client takes a model name, and why not (T545 D6). */
export type ModelCheck = { ok: true } | { ok: false; reason: string }

/** The subset of `SessionEntry` (`claude-reader.ts`) that `listSessions` can fill, neutrally named. */
export interface SessionSummary {
  nativeId: string
  cwd: string
  title?: string
  branch?: string
  /** Epoch ms. */
  modifiedAt: number
  resumable: boolean
}

/**
 * RFC §5.15: a bounded envelope, never free text. The adapter builds the injected line from these
 * validated fields itself; the body is read by the recipient with a tool call.
 */
export type { MessageEnvelope } from './message-envelope'

/**
 * What `deliverMessage` answers (T545 D7). `delivered` means the bytes reached the recipient's
 * channel, never that the message was read; a structured inbox (Claude's socket) adds a `receipt`.
 * `queued` means "not now": the recipient is not at its prompt, and Harnu holds the message.
 */
export type DeliveryResult =
  | { outcome: 'delivered'; receipt?: { pid: number; socket: string; bytes: number } }
  | { outcome: 'queued' }
  | {
      outcome: 'refused'
      reason: string
      /**
       * T545 D7: the recipient may still act on what was written (a notice left at its prompt), so the
       * body stays readable until it expires instead of being dropped with the refusal.
       */
      keepBody?: true
    }

/**
 * The prompt port a terminal-only adapter delivers through (T545 D7, plan D-12). The adapter
 * decides; Harnu acts. `stateOf` is the task-state hub's latest state for the session, set only by
 * hooks. `paste` puts one line at the session's prompt and submits it, waiting until the operator
 * has stopped typing there; `no-pty` means the session has no live terminal.
 */
export interface PromptPort {
  stateOf(ref: SessionRef): SessionState | undefined
  /**
   * `busy` (review of #563): nothing of the notice is at the prompt, because the operator kept typing,
   * the client's screen did not show an empty composer at an idle prompt, or Enter could not go out and
   * the notice was cleared; the adapter keeps the message queued. `stranded`: the notice was typed and
   * could neither be submitted nor safely cleared, so it may still be at the prompt.
   */
  paste(
    ref: SessionRef,
    line: string
  ): Promise<'pasted' | 'busy' | 'stranded' | 'no-pty' | 'refused'>
}

/** A logger that scrubs every `secretEnv` value before it writes. */
export interface AdapterLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/**
 * What Harnu hands an adapter at `start`. `runFile` is the shared spawn runner's (P11), for probes.
 * The runner's `spawnChild` is left out until an adapter needs a long-lived child: its stream
 * types are Node types this module cannot import.
 */
/**
 * T545 E6: something an adapter wants the operator to see in Activity. `titleKey` and
 * `descriptionKey` translate it in the renderer; the plain text is what a reader without them shows.
 */
export interface AdapterNotice {
  folderPath: string
  title: string
  description: string
  kind: 'warning'
  sessionId?: string
  titleKey?: string
  descriptionKey?: string
  params?: Record<string, string | number>
}

export interface AdapterContext {
  emit(event: AdapterEvent): void
  /** T545 E6: the adapter's manifest is now this. The host records it synchronously. */
  manifestChanged?(manifest: CapabilityManifest): void
  /**
   * T545 E6: tell the operator. Absent: the host shows no notices. A rejection or `{ ok: false }`
   * means the notice was not shown.
   */
  notice?(n: AdapterNotice): unknown
  dataDir: string
  log: AdapterLogger
  runFile(
    file: string,
    args: readonly string[],
    opts?: { cwd?: string; env?: Record<string, string>; timeout?: number; stdin?: string }
  ): Promise<{ stdout: string; stderr: string }>
  /** T545 D7: where a terminal-only adapter delivers a message. Absent: it cannot. */
  prompt?: PromptPort
  /**
   * T545 E5: the router's bindings of this adapter's own provider (row id and native id), a fresh
   * read-only copy per call. An adapter whose client keeps a session's folder where Harnu cannot read
   * it lists its own rows from these. Absent: the host does not tell.
   */
  bindings?(): ReadonlyArray<AdapterBinding>
  /**
   * T545 E5: the sessions Harnu started for this provider in earlier runs and this one, with the
   * folder each was launched in, kept across restarts. Given only to a client that lists only
   * Harnu's own sessions (`externalSessions: 'none'`); a fresh copy per call.
   */
  ownSessions?(): ReadonlyArray<AdapterOwnSession>
  /** T545 E7: what the client list says about this adapter changed. Absent: nobody listens. */
  clientChanged?(): void
  /**
   * T545 F6: where a session (`provider:nativeId`) was made an orchestrator, null when it is none. It
   * rejects when Harnu cannot read who is one. Absent: the host has no orchestrators.
   */
  armedFolderOf?(address: string): Promise<string | null>
  /** T545 F3: where a server-shaped adapter runs its server. Absent: the host offers none. */
  servers?: ServerPort
}

/** A long-lived server an adapter runs through Harnu (ADR-0028 §4, T545 F3). */
export interface ServerSpec {
  /** Names the server: two acquires with one key share it. */
  key: string
  /** What to run. Its `secretEnv` values are never logged, nor is anything the server prints. */
  process: ProcessSpec
  /** The Unix socket path the server listens on. The server is ready when it accepts a connection there. */
  socketPath: string
  /** Default 10 000. */
  readyTimeoutMs?: number
  /**
   * Start it with `process.env` and what a program needs to be found (`PATH`, `TMPDIR`), and with
   * nothing else of the operator's environment, which can hold a key or name a folder of theirs.
   */
  ownEnv?: boolean
  /** Who a stall while it is spawned is blamed on (`adapterOwner`, contract P9). */
  owner?: string
  /** Told the process id as soon as the program runs, before it is ready. It leads its own group. */
  onSpawned?(pid: number): void
}

/** A holder's claim on a running server: where to connect. The protocol on the socket is the client's. */
export interface ServerLease {
  key: string
  pid: number
  socketPath: string
}

/** How a server ended. `expected` is true when the port stopped it. */
export type ServerExit = {
  key: string
  code: number | null
  signal: string | null
  expected: boolean
}

/** Runs the servers of server-shaped adapters: started once, shared by holder count, stopped as a group. */
export interface ServerPort {
  /** Start the server `spec.key` names, or join it when it is running. Resolves once it is ready. */
  acquire(spec: ServerSpec, holder: string): Promise<ServerLease>
  /** Drop one holder. The last one stops the server: its whole process group, then its socket file. */
  release(key: string, holder: string): Promise<'stopped' | 'kept' | 'unknown'>
  /** Told when a server exits, stopped by the port (`expected: true`) or on its own. */
  onExit(listener: (exit: ServerExit) => void): () => void
  /** The live servers, for measurement (F11). A fresh copy per call. */
  servers(): ReadonlyArray<{ key: string; pid: number; holders: number; startedAt: number }>
}

/** What {@link AgentAdapter.readConfig} answers (T545 F8). */
export interface ClientConfigReading {
  /** Where the client says the file is; absent when it did not. */
  path: string | undefined
  settings: Record<string, unknown>
  /** The client cannot load the file as it is. */
  corrupt: boolean
}

/** A session Harnu started, kept across restarts (T545 E5). Ids, folders and times only. */
export interface AdapterOwnSession {
  readonly nativeId: string
  readonly cwd: string
  /** Epoch ms of the binding. */
  readonly boundAt: number
}

/** One row Harnu launched and the native id it is bound to (T545 E5). */
export interface AdapterBinding {
  readonly harnuSessionId: HarnuSessionId
  readonly nativeId: string
}

/**
 * T545 T122: which of Harnu's verbs a session has: all, those of its mission step, or at most the one
 * that reads its messages.
 */
export type GuideKind = 'all' | 'step' | 'messages'

/** A part of a client's guide, read as `harnu://guide/<name>`. */
export interface GuideTopic {
  readonly name: string
  /** One line for the list of resources. */
  readonly about: string
  readonly text: string
}

export interface AgentAdapter {
  readonly id: ProviderId
  readonly displayName: string
  /**
   * T545 E8: this client's own environment doc, when Harnu's default one would mislead its sessions.
   * Absent: the default. It reaches a session only through `LaunchRequest.instructions`. A function
   * gives each kind of session its own, and the orchestrator's text and a mode's are added to that.
   */
  readonly environmentDoc?: string | ((kind: GuideKind) => string)
  /**
   * T545 T122: what the doc leaves for later, as resources of Harnu's MCP server that the session reads
   * when it needs them. Only for a client that takes that server at launch.
   */
  readonly environmentTopics?: (kind: GuideKind) => readonly GuideTopic[]
  /**
   * T545 F5: the client takes the instructions with every start, so a resume is given them again.
   * Absent: the conversation holds them already, and a resume gets none.
   */
  readonly instructionsOnResume?: true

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
    answer: ApprovalAnswer,
    message?: string
  ): Promise<'allowed' | 'denied' | 'expired' | 'already-settled'>
  applyToolPolicy?(ref: SessionRef, policy: ToolPolicy | null): Promise<'applied' | 'unsupported'>
  interrupt?(ref: SessionRef): Promise<void>

  /**
   * T545 E7: the file outside Harnu this adapter writes into, as last read. Null before it was read,
   * absent for an adapter that writes none. Never reads anything itself.
   */
  hookFile?(): ClientHookFile | null

  /**
   * T545 F8: the client's own config file, read by the client itself, for one whose file Harnu does
   * not parse. Only the keys the adapter's config descriptor names, and never a value that can be a
   * secret: the answer goes to the Config tab. Throws when the client did not say.
   */
  readConfig?(): Promise<ClientConfigReading>

  /** Release provider-side resources after the PTY host closed the session's PTY. */
  release(ref: SessionRef, why: 'stop' | 'park' | 'archive'): Promise<void>

  runHeadless?(req: HeadlessRequest): Promise<ProcessSpec>
  /**
   * Whether this client takes `model` (T545 D6). Asked when a Scheduler worker is created or
   * updated, never at load or tick time. Absent: any non-empty name is taken.
   */
  validateModel?(model: string): ModelCheck
  parseHeadlessOutput?(stdout: string): HeadlessResult
  listSessions?(req: {
    cwd?: string
    cursor?: string
    /** At most this many sessions in the page; the adapter's own default when absent. */
    limit?: number
    /** Ask the client now: an adapter that keeps its last answer does not give that one (T545 F5). */
    fresh?: boolean
  }): Promise<{ sessions: SessionSummary[]; cursor: string }>
  sessionExists?(ref: SessionRef): Promise<boolean | 'unknown'>
  /**
   * T545 F6: whether Harnu is asked before each tool call of this session, read from the client now.
   * For a client whose manifest cannot say it for every session. Never rejects.
   */
  toolGate?(ref: SessionRef): Promise<ToolGateReading>
  /**
   * Deliver a message (T545 D7, spec §5.15). `body` is for a structured inbox only (Claude frames it
   * into its socket, as before D7); an adapter that writes to a terminal builds its own one-line
   * notice from `envelope` and never writes `body` anywhere.
   */
  deliverMessage?(ref: SessionRef, envelope: MessageEnvelope, body: string): Promise<DeliveryResult>
  /**
   * What the client's own screen says about its composer (T545 D7, re-review of #563). A terminal-only
   * adapter that delivers messages implements it: Harnu pastes a notice only into `empty` and submits it
   * only while the composer holds exactly that notice. `unknown` pastes nothing.
   */
  readComposer?(screen: ScreenSnapshot): ComposerState
}

/** A terminal's visible screen, resolved: one string per row, the cursor on the visible screen. */
export interface ScreenSnapshot {
  rows: string[]
  cursor: { row: number; col: number }
  altScreen: boolean
}

/**
 * The composer of a terminal client, read from its screen. `empty`: an idle prompt with nothing typed.
 * `text`: something is in the composer (the operator's draft, a recalled line, a pasted notice).
 * `unknown`: no composer is recognizable (a picker, a dialog, a running turn, an unfamiliar layout).
 */
export type ComposerState = { kind: 'empty' } | { kind: 'text'; text: string } | { kind: 'unknown' }

// ── §9 The capability manifest ────────────────────────────────────────────────────────────────────

export type AdapterExtension = 'companion-mod' | 'bundled-skills' | 'mods-audit' | 'status-line'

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
  liveness: {
    firstEventMs: number
    /**
     * T545 E5 (ADR-0028 §5): where M starts. `launch` (absent): at spawn. `first-prompt`: at the first
     * Enter Harnu writes into the session's PTY, or at spawn when the prompt rode in on the command
     * line, for a client whose first event fires on the first prompt and that writes nothing before.
     */
    countsFrom?: 'launch' | 'first-prompt'
  }
  launch: {
    models: string[] | 'free-text'
    effort: boolean
    postures: Posture[]
  }
  extensions: AdapterExtension[]
  /**
   * Set when no probe of the installed CLI succeeded (T545 D6): `not-installed` when there is no CLI
   * to check, `probe-failed` when its help pages could not be read. Such a manifest is the adapter's
   * defaults minus every claim only a probe can verify, so it never claims an exact allowlist.
   * Absent: the manifest comes from a probe that succeeded, or from a client that sets no such mark.
   */
  unchecked?: 'not-installed' | 'probe-failed'
}

// ── What the renderer learns about each client (T545 D2, D-2) ─────────────────────────────────────

/** The static facts a client declares about itself, before and without a probe. */
export interface ClientStatics {
  displayName: string
  installCommand: string | null
  /** How the operator resumes a session in their own terminal: `{id}` stands for the native id. Null when it cannot resume. */
  resumeCommand: string | null
  /** The client's launch catalog and config descriptor (T545 D5, spec §5.13); null when it declares none. */
  settings: ClientSettings | null
  /** Platforms (`process.platform` names) Harnu has the client's code for but has never run it on (T545 E10). */
  unverifiedPlatforms?: readonly string[]
  /** Platforms the client cannot run on in Harnu yet (BUG-43): it is off there, whatever the flag says. */
  unsupportedPlatforms?: readonly string[]
  /**
   * T545 F6: the client runs Harnu's guard hook only once the operator trusted it there, so whether a
   * session can be an orchestrator is that session's to say. Settings → Clients tells how to trust it.
   */
  hookNeedsTrust?: true
}

/**
 * The state of Harnu's own part of a file a client keeps outside Harnu's data (T545 E7):
 * - `installed`: it is there, as Harnu writes it.
 * - `missing`: no entry, or no file.
 * - `disabled`: the operator switched it off.
 * - `changed`: it differs from what Harnu writes.
 * - `corrupt`: the file is unreadable or does not parse.
 */
export type ClientHookFileState = 'installed' | 'missing' | 'disabled' | 'changed' | 'corrupt'

/** A file Harnu writes into outside its own data. `path` shows the home folder as `~`. */
export interface ClientHookFile {
  path: string
  state: ClientHookFileState
  /**
   * Why `state` alone would mislead. `client-too-old`: the client's version cannot take the entry, so
   * Harnu writes none. The rest are Windows only (T545 E10). `check-pending` and `check-failed`: the
   * entry is there, but Harnu has not seen its script run. The others: Harnu will not write it.
   */
  problem?:
    | 'client-too-old'
    | 'check-pending'
    | 'check-failed'
    | 'path-percent'
    | 'path-quote'
    | 'system-root'
}

/** One client Harnu ships an adapter for, as `clients:list` reports it. */
export interface ClientInfo extends ClientStatics {
  provider: ProviderId
  experimental: boolean
  /** The flag turned it on (always true for a non-experimental client). */
  enabled: boolean
  /** This machine's platform is one of the client's `unverifiedPlatforms`. */
  unverifiedHere: boolean
  /** The name of this system ("Windows") when the client does not run on it yet (BUG-43), else null. */
  unsupportedHere: string | null
  /** What the next start turns on (T545 D4, D-6): Settings → Clients saved it, or the environment names it. */
  enabledAfterRestart: boolean
  /** From the cached probe: null until probed, false when no CLI is installed. */
  installed: boolean | null
  cliVersion: string | null
  /**
   * What the client can do. Null for an enabled client whose probe has not landed yet: its rows read
   * all-off until it does. A disabled client is described from its static defaults.
   */
  manifest: CapabilityManifest | null
  /** The file outside Harnu the client's adapter writes into (T545 E7); null when there is none. */
  hookFile: ClientHookFile | null
}
