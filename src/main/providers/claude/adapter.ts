/**
 * The Claude Code adapter (T545 C2, ADR-0028).
 *
 * It answers the commands that produce a process: `launch`, `resume` and `fork` return a
 * {@link ProcessSpec} for an interactive `claude`, and `runHeadless` one for a `claude -p` run built
 * by `headlessArgv` (B5). It never spawns: the PTY host and the spawn runner do (P11). `probe`
 * returns the static defaults below, with each capability the installed CLI no longer supports
 * switched off (`probe.ts`, C7).
 *
 * Events (C4): Harnu mints every native id it launches (`--session-id`, a fork included), so
 * `launch`, `resume` and `fork` emit `session.started` and `identity.bound` through the context
 * `start` handed over, before the PTY host spawns the spec: the minted path of ADR-0028 §2, which
 * never needs the pre-binding buffer. The hook bridge's POSTs reach it as a {@link HookSource}
 * (`providers/claude/hook-events.ts`). `dispose` and `release` do nothing.
 *
 * Approvals: `answersApprovals` is false. Harnu never answers Claude Code's permission prompts (native
 * interception was removed from `/hook`); they are asked in Claude's own UI, and only Copilot and
 * Antigravity gates reach the Approval Inbox (T545 stp-18). `toolCallGate: 'per-call'` stays: Claude
 * gates every tool call, which the orchestrator guard relies on. This adapter has no `answerApproval`
 * or `applyToolPolicy`; the tool policy is reached through the launch flags, so a caller must not
 * invoke them through the adapter until they are added here. `tests/claude-adapter.test.ts` pins that they
 * are absent. `deliverMessage` (T545 D7) is the cross-session socket write `message_session` has
 * always made, body inline, moved behind the adapter unchanged.
 *
 * `sessionExists` (C6) answers the orchestrator guard's boot sweep: a session exists while its
 * transcript, `<nativeId>.jsonl`, is anywhere under `~/.claude/projects`. Concurrent calls share
 * one scan of that tree, so a sweep over N armed sessions reads it once.
 *
 * The session-identity part of the argv (`--session-id`, `--resume`, `--fork-session`) is built here
 * and nowhere else: `createPty` takes it from {@link claudeSessionArgs}, then composes Harnu's own
 * injectors (boot config, MCP, hooks, plugins) around it exactly as before. `tests/launch-argv-
 * characterization.test.ts` pins the result.
 */
import { promises as fs } from 'node:fs'
import { basename } from 'node:path'
import type {
  AdapterContext,
  AdapterEvent,
  AgentAdapter,
  CapabilityManifest,
  HeadlessRequest,
  HeadlessResult,
  LaunchRequest,
  LaunchResult,
  Posture,
  ProcessSpec,
  SessionRef,
  ClientStatics,
  DeliveryResult
} from '../../../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER, isBareSessionUuid } from '../../../shared/session-id'
import { homedir } from 'node:os'
import { sanitizeSpawnEnv } from '../../appimage-env'
import { buildClaudeArgs, forceReadOnlyPermission, type ClaudeBootConfig } from '../../claude-args'
import { resolveClaudePath, resolveClaudeVersion } from '../../claude-cli'
import type { ClaudeVersion } from '../../claude-cli-version'
import { headlessArgv } from '../../claude-headless'
import { claudeTickArgv } from '../../scheduler-core'
import { runFile } from '../../spawn-runner'
import { providerProbeStore } from '../probe-store'
import { CLAUDE_TESTED_RANGE } from './contract/contract'
import { createClaudeProber, type ProbeStore } from './probe'
import type { HookSource } from '../../hook-source'
import { createClaudeHookFold } from './hook-events'
import { claudeProjectsRoot } from './paths'
import { CLAUDE_LAUNCH_CATALOG } from './launch-catalog'
import { claudeConfigDescriptor } from './config-descriptor'

/** The Claude provider id: the provider a bare session id belongs to (`parseSessionId`). */
export const CLAUDE_PROVIDER_ID = DEFAULT_SESSION_PROVIDER

/** What the client list says about Claude Code before any probe (T545 D2). */
export const CLAUDE_CLIENT_STATICS: ClientStatics = {
  displayName: 'Claude Code',
  installCommand: 'npm install -g @anthropic-ai/claude-code',
  resumeCommand: 'claude --resume {id}',
  settings: { launch: CLAUDE_LAUNCH_CATALOG, config: claudeConfigDescriptor() }
}

const MISSING_CLI =
  'Could not find the `claude` CLI on PATH or in common install locations. ' +
  'Install it via `npm install -g @anthropic-ai/claude-code` (or your preferred method) and restart the app.'

/**
 * What ADR-0028 §9 expects the Claude adapter to declare. `probe()` starts from these and switches
 * off what the installed CLI no longer lists (`probe.ts`, against `contract/contract.ts`).
 * `testedRange` is the contract's; `withinTestedRange` is true here and computed by the probe.
 */
export const CLAUDE_MANIFEST_DEFAULTS: Omit<CapabilityManifest, 'cliVersion'> = {
  provider: CLAUDE_PROVIDER_ID,
  testedRange: { ...CLAUDE_TESTED_RANGE },
  withinTestedRange: true,
  mintsSessionId: true,
  resume: true,
  fork: true,
  transcriptTruth: true,
  usage: 'history',
  toolRestriction: 'allowlist',
  toolRestrictionExact: true,
  toolCallGate: 'per-call',
  instructionInjection: 'append',
  mcpRegistration: 'launch',
  headless: true,
  // T545 stp-18: Harnu does not answer Claude's permission prompts (`/hook` answers no decision).
  answersApprovals: false,
  externalSessions: 'all',
  receivesMessages: true,
  subagents: 'children',
  liveness: { firstEventMs: 30_000 },
  launch: {
    // Claude takes an alias (`opus`, `sonnet`, …) or a full model id.
    models: 'free-text',
    effort: true,
    postures: ['ask', 'accept-edits', 'auto', 'read-only', 'plan', 'bypass']
  },
  extensions: ['companion-mod', 'bundled-skills', 'mods-audit', 'status-line']
}

/**
 * How a session is started: fresh, resumed, or forked. A fresh or forked session takes the id
 * Harnu minted when there is one (`--session-id`; on a fork it names the copy, probed on Claude
 * Code 2.1.337: `--resume A --fork-session --session-id B` writes `B.jsonl`).
 */
export type ClaudeSessionStart =
  | { kind: 'new'; nativeId?: string }
  | { kind: 'resume'; nativeId: string }
  | { kind: 'fork'; fromNativeId: string; nativeId?: string }

/**
 * The session-identity argv of an interactive `claude`. The only place these flags are spelled.
 * Throws on an id that is not a bare session uuid, with the message `createPty` has always thrown.
 */
export function claudeSessionArgs(start: ClaudeSessionStart): string[] {
  const ids = start.kind === 'fork' ? [start.fromNativeId, start.nativeId] : [start.nativeId]
  if (ids.some((id) => id !== undefined && !isBareSessionUuid(id))) {
    throw new Error(`Invalid claudeSessionId (expected a session uuid)`)
  }
  switch (start.kind) {
    case 'new':
      return start.nativeId ? ['--session-id', start.nativeId] : []
    case 'resume':
      return ['--resume', start.nativeId]
    case 'fork':
      return [
        '--resume',
        start.fromNativeId,
        '--fork-session',
        ...(start.nativeId ? ['--session-id', start.nativeId] : [])
      ]
  }
}

/** `--permission-mode` per posture; `read-only` is the read-only shape, not a mode alone. */
const PERMISSION_MODE: Record<Exclude<Posture, 'read-only'>, string> = {
  ask: 'manual',
  'accept-edits': 'acceptEdits',
  auto: 'auto',
  plan: 'plan',
  bypass: 'bypassPermissions'
}

/** The argv of an interactive `claude` for one request, after its session-identity part. */
export function claudeLaunchArgs(start: ClaudeSessionStart, req: LaunchRequest): string[] {
  if (req.mcp) {
    throw new Error(
      'LaunchRequest.mcp is not applied by the Claude adapter yet: the PTY host registers Harnu’s MCP server until C4.'
    )
  }
  if (req.toolPolicy) {
    throw new Error(
      'LaunchRequest.toolPolicy is not applied by the Claude adapter yet: Claude enforces a policy per call through the orchestrator guard (C4, C6).'
    )
  }
  const readOnly = req.posture === 'read-only'
  if (readOnly && req.extraArgs?.length) {
    // `extraArgs` are never parsed, so one of them could undo the read-only shape.
    throw new Error('A read-only launch takes no extra arguments.')
  }
  let cfg: ClaudeBootConfig = {
    model: req.model,
    effort: req.effort,
    appendSystemPrompt: req.instructions,
    ...(req.posture && req.posture !== 'read-only'
      ? { permissionMode: PERMISSION_MODE[req.posture] }
      : {})
  }
  if (readOnly) cfg = forceReadOnlyPermission(cfg)
  return [...buildClaudeArgs(claudeSessionArgs(start), cfg), ...(req.extraArgs ?? [])]
}

/** Roll Claude's `permission_denials` up as "Tool ×N", in first-seen order. */
function rollupDenials(raw: unknown[]): string[] {
  const counts = new Map<string, number>()
  for (const d of raw) {
    const name = (d as { tool_name?: unknown } | null)?.tool_name
    if (typeof name !== 'string') continue
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return [...counts].map(([tool, n]) => `${tool} ×${n}`)
}

/** Read the `--output-format json` envelope of a `claude -p` run: the last line of stdout. */
export function parseClaudeHeadlessOutput(stdout: string): HeadlessResult {
  let doc: unknown
  try {
    doc = JSON.parse(stdout.trim().split('\n').pop() ?? '')
  } catch {
    return { ok: false, reason: 'unparseable' }
  }
  // Only the envelope counts: a stray JSON log line on the last line is not a successful empty run.
  if (
    !doc ||
    typeof doc !== 'object' ||
    Array.isArray(doc) ||
    !('result' in doc || 'is_error' in doc)
  )
    return { ok: false, reason: 'unparseable' }
  const d = doc as Record<string, unknown>
  const u = (d.usage && typeof d.usage === 'object' ? d.usage : {}) as Record<string, unknown>
  const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined)
  const usage = {
    scope: 'session' as const,
    inputTokens: num(u.input_tokens),
    outputTokens: num(u.output_tokens),
    cacheReadTokens: num(u.cache_read_input_tokens),
    cacheWriteTokens: num(u.cache_creation_input_tokens),
    costUsd: num(d.total_cost_usd)
  }
  const hasUsage = Object.entries(usage).some(([k, v]) => k !== 'scope' && v !== undefined)
  return {
    ok: true,
    isError: d.is_error === true,
    text: typeof d.result === 'string' ? d.result : '',
    ...(typeof d.num_turns === 'number' ? { turns: d.num_turns } : {}),
    ...(typeof d.terminal_reason === 'string' ? { stopReason: d.terminal_reason } : {}),
    ...(Array.isArray(d.permission_denials)
      ? { denials: rollupDenials(d.permission_denials) }
      : {}),
    ...(hasUsage
      ? {
          usage: Object.fromEntries(
            Object.entries(usage).filter(([, v]) => v !== undefined)
          ) as typeof usage
        }
      : {})
  }
}

/**
 * Every session id with a transcript under `root`: one `<id>.jsonl` per session, at any depth under
 * the per-project folders. Null when `root` cannot be read at all (missing, EACCES, …), which is
 * not the same as an empty set: "could not look" must never read as "nothing is alive".
 */
export async function listClaudeTranscriptIds(root: string): Promise<Set<string> | null> {
  try {
    const entries = await fs.readdir(root, { recursive: true })
    const ids = new Set<string>()
    for (const entry of entries) {
      if (typeof entry === 'string' && entry.endsWith('.jsonl')) ids.add(basename(entry, '.jsonl'))
    }
    return ids
  } catch {
    return null
  }
}

export interface ClaudeAdapterDeps {
  /** The `claude` binary, or null when none is installed. Cached by `claude-cli.ts`. */
  resolveCommand: () => Promise<string | null>
  /** The installed CLI's version, probed once per cache generation (P12). */
  resolveVersion: () => Promise<ClaudeVersion | null>
  /** Run the CLI for the capability probe; through the spawn runner (P11). */
  runHelp?: (bin: string, args: string[]) => Promise<string>
  /** Where the probe result is kept between boots. */
  probeStore?: ProbeStore
  log?: (line: string) => void
  /** Where the transcripts live; `~/.claude/projects` unless a test points elsewhere. */
  projectsRoot?: () => string
}

const HELP_TIMEOUT_MS = 10_000

async function runClaudeHelp(bin: string, args: string[]): Promise<string> {
  const { stdout } = await runFile(bin, args, {
    cwd: homedir(),
    timeout: HELP_TIMEOUT_MS,
    maxBuffer: 1 << 20,
    env: {
      ...sanitizeSpawnEnv(process.env, { execPath: process.execPath }),
      DISABLE_AUTOUPDATER: '1'
    }
  })
  return String(stdout)
}

/**
 * Read at call time, not at import: the hook bridge reaches this module through the router, so
 * every importer of the task-state hub loads it, often under a `claude-cli` mock that names only
 * what that importer uses.
 */
const DEFAULT_DEPS: ClaudeAdapterDeps = {
  resolveCommand: () => resolveClaudePath(),
  resolveVersion: () => resolveClaudeVersion(),
  runHelp: runClaudeHelp,
  probeStore: providerProbeStore,
  log: (line) => console.log(line)
}

export function createClaudeAdapter(
  deps: ClaudeAdapterDeps = DEFAULT_DEPS
): AgentAdapter & HookSource {
  const prober = createClaudeProber({
    resolveCommand: deps.resolveCommand,
    resolveVersion: deps.resolveVersion,
    runHelp: deps.runHelp ?? runClaudeHelp,
    store: deps.probeStore ?? providerProbeStore,
    log: deps.log
  })
  const hooks = createClaudeHookFold()
  let ctx: AdapterContext | null = null
  const projectsRoot = deps.projectsRoot ?? claudeProjectsRoot

  /** One scan in flight at a time; every caller that arrives meanwhile reads the same one. */
  let scan: Promise<Set<string> | null> | null = null
  function transcriptIds(): Promise<Set<string> | null> {
    if (!scan) {
      scan = listClaudeTranscriptIds(projectsRoot()).finally(() => {
        scan = null
      })
    }
    return scan
  }

  /**
   * The minted path (ADR-0028 §2): the row exists and its native id is known at launch, so
   * `identity.bound` follows `session.started` at once. Nothing is emitted before `start`.
   */
  function announce(req: LaunchRequest, nativeId: string | undefined): void {
    if (!ctx || !nativeId) return
    const ref = { harnuSessionId: req.harnuSessionId, nativeId }
    const at = Date.now()
    const events: AdapterEvent[] = [
      { ref, at, type: 'session.started', provider: CLAUDE_PROVIDER_ID, cwd: req.cwd },
      { ref, at, type: 'identity.bound', harnuSessionId: req.harnuSessionId, nativeId }
    ]
    for (const ev of events) ctx.emit(ev)
  }

  async function command(): Promise<string> {
    const bin = await deps.resolveCommand()
    if (!bin) throw new Error(MISSING_CLI)
    return bin
  }

  async function spec(start: ClaudeSessionStart, req: LaunchRequest): Promise<ProcessSpec> {
    const args = claudeLaunchArgs(start, req)
    return { command: await command(), args, cwd: req.cwd, env: {}, secretEnv: [] }
  }

  return {
    id: CLAUDE_PROVIDER_ID,
    displayName: CLAUDE_CLIENT_STATICS.displayName,

    probe(): Promise<CapabilityManifest> {
      return prober.probe(CLAUDE_MANIFEST_DEFAULTS)
    },
    async start(context): Promise<void> {
      // The hook bridge pushes its POSTs through `foldHook`; nothing to watch here.
      ctx = context
    },
    async dispose(): Promise<void> {
      ctx = null
    },

    async launch(req): Promise<LaunchResult> {
      const s = await spec({ kind: 'new', nativeId: req.nativeId }, req)
      announce(req, req.nativeId)
      return { spec: s, ...(req.nativeId ? { nativeId: req.nativeId } : {}) }
    },
    async resume(req): Promise<LaunchResult> {
      const s = await spec({ kind: 'resume', nativeId: req.nativeId }, req)
      announce(req, req.nativeId)
      return { spec: s, nativeId: req.nativeId }
    },
    async fork(req): Promise<LaunchResult> {
      // With a minted id the copy's id is known at launch; without one, Claude picks it on its
      // first write and the id is not known here.
      const s = await spec(
        { kind: 'fork', fromNativeId: req.fromNativeId, nativeId: req.nativeId },
        req
      )
      announce(req, req.nativeId)
      return { spec: s, ...(req.nativeId ? { nativeId: req.nativeId } : {}) }
    },

    foldHook: (input) => hooks.fold(input),
    forgetHook: (nativeId) => hooks.forget(nativeId),

    async release(): Promise<void> {
      // Claude holds no per-session client: closing the PTY is the whole release.
    },

    async sessionExists(ref: SessionRef): Promise<boolean | 'unknown'> {
      // For a Claude row the row id is the transcript id, so either names the file.
      const nativeId = ref.nativeId ?? ref.harnuSessionId
      if (!nativeId) return 'unknown'
      const ids = await transcriptIds()
      return ids === null ? 'unknown' : ids.has(nativeId)
    },

    async runHeadless(req: HeadlessRequest): Promise<ProcessSpec> {
      if (req.tick) {
        if (req.flags) throw new Error('A headless run takes flags or a tick plan, not both')
        // T545 D6: a Scheduler tick. The argv every Claude worker has always had.
        return {
          command: await command(),
          args: claudeTickArgv(req.tick),
          cwd: req.cwd,
          env: {},
          secretEnv: []
        }
      }
      const args = headlessArgv({
        model: req.model,
        effort: req.effort,
        prompt: req.prompt,
        flags: req.flags
      })
      return { command: await command(), args, cwd: req.cwd, env: {}, secretEnv: [] }
    },
    parseHeadlessOutput: parseClaudeHeadlessOutput,

    /**
     * T545 D7: Claude's inbox is a structured channel (its own cross-session socket), so the body
     * travels inline, framed exactly as before D7; the envelope adds nothing to it. A write that
     * fails is `refused` with the failure code `message_session` has always answered.
     */
    async deliverMessage(ref, _envelope, body): Promise<DeliveryResult> {
      const key = ref.harnuSessionId ?? ref.nativeId
      if (!key) return { outcome: 'refused', reason: 'PEER_NO_SOCKET' }
      // Loaded at call time: the socket shell imports the PTY host, which this module must not load
      // at import (the hook bridge reaches it through the router).
      const { sendPeerMessage } = await import('../../messaging')
      const sent = await sendPeerMessage(key, body)
      if (!sent.ok) return { outcome: 'refused', reason: sent.code }
      return {
        outcome: 'delivered',
        receipt: { pid: sent.pid, socket: sent.socket, bytes: sent.bytes }
      }
    }
  }
}
