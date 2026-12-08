/**
 * The Claude Code adapter (T545 C2, ADR-0028).
 *
 * In C2 it answers the commands that produce a process: `launch`, `resume` and `fork` return a
 * {@link ProcessSpec} for an interactive `claude`, and `runHeadless` one for a `claude -p` run built
 * by `headlessArgv` (B5). It never spawns: the PTY host and the spawn runner do (P11). Events
 * (`start`) come through the adapter in C4 and `sessionExists` in C6; until then `start`, `dispose`
 * and `release` do nothing. `probe` returns the static defaults below, with each capability the
 * installed CLI no longer supports switched off (`probe.ts`, C7).
 *
 * The session-identity part of the argv (`--session-id`, `--resume`, `--fork-session`) is built here
 * and nowhere else: `createPty` takes it from {@link claudeSessionArgs}, then composes Harnu's own
 * injectors (boot config, MCP, hooks, plugins) around it exactly as before. `tests/launch-argv-
 * characterization.test.ts` pins the result.
 */
import type {
  AgentAdapter,
  CapabilityManifest,
  HeadlessRequest,
  HeadlessResult,
  LaunchRequest,
  LaunchResult,
  Posture,
  ProcessSpec
} from '../../../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER, isBareSessionUuid } from '../../../shared/session-id'
import { homedir } from 'node:os'
import { sanitizeSpawnEnv } from '../../appimage-env'
import { buildClaudeArgs, forceReadOnlyPermission, type ClaudeBootConfig } from '../../claude-args'
import { resolveClaudePath, resolveClaudeVersion } from '../../claude-cli'
import type { ClaudeVersion } from '../../claude-cli-version'
import { headlessArgv } from '../../claude-headless'
import { runFile } from '../../spawn-runner'
import { providerProbeStore } from '../probe-store'
import { CLAUDE_TESTED_RANGE } from './contract/contract'
import { createClaudeProber, type ProbeStore } from './probe'

/** The Claude provider id: the provider a bare session id belongs to (`parseSessionId`). */
export const CLAUDE_PROVIDER_ID = DEFAULT_SESSION_PROVIDER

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
  answersApprovals: true,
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

/** How a session is started: fresh (with an id Harnu minted, or none), resumed, or forked. */
export type ClaudeSessionStart =
  | { kind: 'new'; nativeId?: string }
  | { kind: 'resume'; nativeId: string }
  | { kind: 'fork'; fromNativeId: string }

/**
 * The session-identity argv of an interactive `claude`. The only place these flags are spelled.
 * Throws on an id that is not a bare session uuid, with the message `createPty` has always thrown.
 */
export function claudeSessionArgs(start: ClaudeSessionStart): string[] {
  const id = start.kind === 'fork' ? start.fromNativeId : start.nativeId
  if (id !== undefined && !isBareSessionUuid(id)) {
    throw new Error(`Invalid claudeSessionId (expected a session uuid)`)
  }
  switch (start.kind) {
    case 'new':
      return start.nativeId ? ['--session-id', start.nativeId] : []
    case 'resume':
      return ['--resume', start.nativeId]
    case 'fork':
      return ['--resume', start.fromNativeId, '--fork-session']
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
    ...(hasUsage
      ? {
          usage: Object.fromEntries(
            Object.entries(usage).filter(([, v]) => v !== undefined)
          ) as typeof usage
        }
      : {})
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

const DEFAULT_DEPS: ClaudeAdapterDeps = {
  resolveCommand: resolveClaudePath,
  resolveVersion: resolveClaudeVersion,
  runHelp: runClaudeHelp,
  probeStore: providerProbeStore,
  log: (line) => console.log(line)
}

export function createClaudeAdapter(deps: ClaudeAdapterDeps = DEFAULT_DEPS): AgentAdapter {
  const prober = createClaudeProber({
    resolveCommand: deps.resolveCommand,
    resolveVersion: deps.resolveVersion,
    runHelp: deps.runHelp ?? runClaudeHelp,
    store: deps.probeStore ?? providerProbeStore,
    log: deps.log
  })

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
    displayName: 'Claude Code',

    probe(): Promise<CapabilityManifest> {
      return prober.probe(CLAUDE_MANIFEST_DEFAULTS)
    },
    async start(): Promise<void> {
      // Claude's events reach Harnu through the hook bridge and the watcher until C4 routes them here.
    },
    async dispose(): Promise<void> {
      // Nothing is held until `start` watches a source (C4).
    },

    async launch(req): Promise<LaunchResult> {
      const s = await spec({ kind: 'new', nativeId: req.nativeId }, req)
      return { spec: s, ...(req.nativeId ? { nativeId: req.nativeId } : {}) }
    },
    async resume(req): Promise<LaunchResult> {
      return {
        spec: await spec({ kind: 'resume', nativeId: req.nativeId }, req),
        nativeId: req.nativeId
      }
    },
    async fork(req): Promise<LaunchResult> {
      // Claude writes the fork under a fresh id on its first event: not known at launch.
      return { spec: await spec({ kind: 'fork', fromNativeId: req.fromNativeId }, req) }
    },

    async release(): Promise<void> {
      // Claude holds no per-session client: closing the PTY is the whole release.
    },

    async runHeadless(req: HeadlessRequest): Promise<ProcessSpec> {
      const args = headlessArgv({
        model: req.model,
        effort: req.effort,
        prompt: req.prompt,
        flags: req.flags
      })
      return { command: await command(), args, cwd: req.cwd, env: {}, secretEnv: [] }
    },
    parseHeadlessOutput: parseClaudeHeadlessOutput
  }
}
