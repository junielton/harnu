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
}

/** ADR-0028 §8: a subagent is a child of one row, never a row of its own. */
export interface SubagentReading {
  id: string
  description?: string
  state: SessionState
  /** Epoch ms. */
  lastActivityAt: number
}

export type AdapterEvent = { ref: SessionRef; at: number } & (
  | { type: 'session.started'; provider: ProviderId; cwd: string }
  | { type: 'identity.bound'; harnuSessionId: HarnuSessionId; nativeId: string }
  | { type: 'state.changed'; state: SessionState }
  | {
      type: 'approval.requested'
      requestId: string
      tool: string
      /** JSON. */
      input: unknown
      options: ApprovalAnswer[]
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
  /** Harnu's MCP server; applied per `mcpRegistration`. */
  mcp?: { name: string; url: string; headers: Record<string, string> }
  /** The tool policy to start under; applied per `toolCallGate` and `toolRestriction`. */
  toolPolicy?: ToolPolicy
  /** Appended verbatim after Harnu's own arguments; never parsed. */
  extraArgs?: string[]
}

export interface LaunchResult {
  spec: ProcessSpec
  /** Present when the id is known at launch (minted). */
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
 * `HeadlessSpec` from `claude-headless.ts` made provider-neutral (ADR-0028 §4), plus the `cwd` a
 * {@link ProcessSpec} needs. `flags` stay in the provider's own syntax, built with that provider's
 * helpers (`headlessFlag` for Claude): no second provider runs headless yet, so no neutral flag
 * vocabulary exists to translate from.
 */
export interface HeadlessRequest {
  cwd: string
  model: string
  effort?: string
  prompt: HeadlessPrompt
  flags?: readonly string[]
}

/**
 * What a headless run's stdout said. `ok: false` is output the parser could not read at all; a run
 * the provider itself reports as failed is `ok: true, isError: true`.
 */
export type HeadlessResult =
  | { ok: true; isError: boolean; text: string; usage?: UsageReading }
  | { ok: false; reason: 'unparseable' }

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
export interface MessageEnvelope {
  kind: string
  /** One line. */
  title: string
  /** The sender's origin alias. */
  origin: string
  id: string
}

export type DeliveryResult =
  { outcome: 'delivered' } | { outcome: 'queued' } | { outcome: 'refused'; reason: string }

/** A logger that scrubs every `secretEnv` value before it writes. */
export interface AdapterLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/** What the settings of a set of checkouts say about publishing to the CLI's cloud ("Keep artifacts local"). */
export interface CloudPublishGuardState {
  /** True only while every checkout asked about blocks it. */
  on: boolean
  /** Checkouts whose settings are readable and do not block it. */
  missing: string[]
  /** Checkouts whose settings cannot be read or must not be written through. */
  unreadable: string[]
  /** The settings file, relative to a checkout, for a message that names it. */
  file: string
}

export type CloudPublishGuardResult =
  { ok: true } | { ok: false; reason: 'unreadable' | 'write-failed'; failed: string[] }

/** The folder menu's "Keep artifacts local", as main reports it across the adapters that can do it. */
export interface KeepLocalState {
  /** False when no adapter has the two methods: the item does not show. */
  available: boolean
  on: boolean
  /** The clients the option covers, by display name. */
  clients: string[]
}

export type KeepLocalResult =
  | { ok: true }
  | {
      ok: false
      reason: 'unreadable' | 'write-failed' | 'unavailable'
      /** The settings files that stopped it (`unreadable`), or the checkouts left out (`write-failed`). */
      paths: string[]
    }

/**
 * What Harnu hands an adapter at `start`. `runFile` is the shared spawn runner's (P11), for probes.
 * The runner's `spawnChild` is left out until an adapter needs a long-lived child: its stream
 * types are Node types this module cannot import.
 */
export interface AdapterContext {
  emit(event: AdapterEvent): void
  dataDir: string
  log: AdapterLogger
  runFile(
    file: string,
    args: readonly string[],
    opts?: { cwd?: string; env?: Record<string, string>; timeout?: number; stdin?: string }
  ): Promise<{ stdout: string; stderr: string }>
}

export interface AgentAdapter {
  readonly id: ProviderId
  readonly displayName: string

  /** Resolve the manifest. Cached per installed CLI version (P12); never per session or per tick. */
  probe(): Promise<CapabilityManifest>
  /**
   * The manifest for a caller that must not wait, such as a spawn (T200 §3.3): the last answer of
   * {@link probe}, else what the adapter declares. Runs no CLI.
   */
  manifestNow(): CapabilityManifest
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

  /** Release provider-side resources after the PTY host closed the session's PTY. */
  release(ref: SessionRef, why: 'stop' | 'park' | 'archive'): Promise<void>

  runHeadless?(req: HeadlessRequest): Promise<ProcessSpec>
  parseHeadlessOutput?(stdout: string): HeadlessResult
  listSessions?(req: {
    cwd?: string
    cursor?: string
  }): Promise<{ sessions: SessionSummary[]; cursor: string }>
  sessionExists?(ref: SessionRef): Promise<boolean | 'unknown'>
  deliverMessage?(ref: SessionRef, envelope: MessageEnvelope): Promise<DeliveryResult>

  /**
   * For a CLI that can publish a project's files to its own cloud: whether the settings of these
   * checkouts block it. An adapter has both of these or neither.
   */
  readCloudPublishGuard?(checkouts: string[]): Promise<CloudPublishGuardState>
  /** Block it in every checkout, or remove exactly what blocking added. Writes nothing if one is unreadable. */
  setCloudPublishGuard?(checkouts: string[], on: boolean): Promise<CloudPublishGuardResult>
}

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
  /**
   * What a registered connection proves (ADR-0031). `session`: each process holds its own
   * connection, so a credential per spawn names the calling session. `shared`: one server serves many
   * sessions, so the connection keeps the shared credential and proves nothing.
   */
  mcpIdentity: 'session' | 'shared'
  headless: boolean
  /** Harnu can answer an approval out of band (hook or protocol). Was `hooksAnswerPermissions`. */
  answersApprovals: boolean
  externalSessions: 'all' | 'own-server' | 'none'
  receivesMessages: boolean
  subagents: 'children' | 'none'
  liveness: { firstEventMs: number }
  launch: {
    models: string[] | 'free-text'
    effort: boolean
    postures: Posture[]
  }
  extensions: AdapterExtension[]
}
