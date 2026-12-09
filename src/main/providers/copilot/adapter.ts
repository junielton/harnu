/**
 * The Copilot CLI adapter (T545 D1, ADR-0028 and its Copilot column, A4 study). Experimental: the
 * registry offers it only while the `experimentalClients` flag names `copilot`
 * (`../../experimental-clients.ts`), so with the flag off nothing here runs.
 *
 * Like every adapter it returns process specs and never spawns (P11). Launch and resume carry an id
 * Harnu minted, so the row is bound at launch (ADR-0028 §2); the hook plugin and session listing
 * land in the next D1 units.
 *
 * Not claimed, on purpose: `fork` (Copilot forks only from its own UI), `answerApproval` (approvals
 * are answered on the hook bridge, with the hook's own reply), `applyToolPolicy` (D2),
 * `deliverMessage` (D7) and a headless run (D6).
 */
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  AdapterContext,
  AdapterEvent,
  AgentAdapter,
  CapabilityManifest,
  LaunchRequest,
  LaunchResult,
  ProcessSpec
} from '../../../shared/agent-adapter'
import { sanitizeSpawnEnv } from '../../appimage-env'
import { runFile } from '../../spawn-runner'
import { providerProbeStore } from '../probe-store'
import { resolveCopilotPath, resolveCopilotVersion } from './cli'
import { COPILOT_TESTED_RANGE } from './contract/contract'
import { assertCopilotSessionId, copilotLaunchArgs, type CopilotSessionStart } from './launch-args'
import { copilotSessionStateRoot } from './paths'
import { COPILOT_PROVIDER_ID } from './provider-id'
import {
  createCopilotHookFold,
  normalizeCopilotHook,
  serializeCopilotDecision
} from './hook-events'
import type { HookSource } from '../../hook-source'
import { copilotHookLaunch, type CopilotHookLaunchFiles } from './hook-launch'
import { createCopilotProber, type ManifestDefaults, type ProbeStore } from './probe'

export { COPILOT_PROVIDER_ID } from './provider-id'

/**
 * What the A4 study and ADR-0028's Copilot column expect. `probe()` starts from these and only
 * switches capabilities off.
 */
export const COPILOT_MANIFEST_DEFAULTS: ManifestDefaults = {
  provider: COPILOT_PROVIDER_ID,
  testedRange: { ...COPILOT_TESTED_RANGE },
  withinTestedRange: true,
  // `--session-id <uuid>` starts a session under an id Harnu chose.
  mintsSessionId: true,
  resume: true,
  // Copilot forks only from its own UI: there is no flag.
  fork: false,
  // Harnu reads Copilot's event log for listing, not as the transcript of record.
  transcriptTruth: false,
  usage: 'none',
  // `--available-tools` is an exact allowlist, MCP tools included (A4, check 2).
  toolRestriction: 'allowlist',
  toolRestrictionExact: true,
  // A command preToolUse hook gates every call (A4, check 3).
  toolCallGate: 'per-call',
  instructionInjection: 'none',
  mcpRegistration: 'none',
  headless: false,
  answersApprovals: true,
  externalSessions: 'all',
  receivesMessages: false,
  subagents: 'none',
  // Measured 2026-12-09 (1.0.124, ten cold launches): print mode's first hook arrives 2.9 s after
  // spawn (max 3.1 s), but an interactive session, the way Harnu launches it, sends no hook at all
  // until the operator's first prompt. Any short M would call every idle session "no signal", so M
  // is the ceiling.
  liveness: { firstEventMs: 60_000 },
  launch: { models: 'free-text', effort: true, postures: ['ask', 'plan', 'bypass'] },
  extensions: []
}

const HELP_TIMEOUT_MS = 10_000

async function runCopilotHelp(bin: string, args: string[]): Promise<string> {
  const { stdout } = await runFile(bin, args, {
    cwd: homedir(),
    timeout: HELP_TIMEOUT_MS,
    maxBuffer: 1 << 20,
    env: {
      ...sanitizeSpawnEnv(process.env, { execPath: process.execPath }),
      COPILOT_AUTO_UPDATE: 'false'
    }
  })
  return String(stdout)
}

export { copilotLaunchArgs } from './launch-args'

/** Whether Copilot already has a session under `id` (its `session-state/<id>/` folder). */
async function sessionStateExists(id: string): Promise<boolean> {
  try {
    await stat(join(copilotSessionStateRoot(), id))
    return true
  } catch {
    return false
  }
}

export interface CopilotAdapterDeps {
  resolveCommand: () => Promise<string | null>
  resolveVersion: () => Promise<string | null>
  runHelp?: (bin: string, args: string[]) => Promise<string>
  probeStore?: ProbeStore
  /** Defaults to a `stat` under `$COPILOT_HOME/session-state`. */
  sessionStateExists?: (id: string) => Promise<boolean>
  /** `$COPILOT_HOME/session-state`. Defaults to the environment's. */
  sessionStateRoot?: () => string
  /** How the boot signal watches the event log. Defaults: every 250 ms, for up to 60 s. */
  bootSignal?: { pollMs: number; timeoutMs: number }
  /**
   * The plugin and endpoint file for Harnu's hooks, or null to launch with none. Absent (tests):
   * none.
   */
  hookLaunch?: () => Promise<CopilotHookLaunchFiles | null>
  log?: (line: string) => void
}

const DEFAULT_DEPS: CopilotAdapterDeps = {
  resolveCommand: () => resolveCopilotPath(),
  resolveVersion: () => resolveCopilotVersion(),
  hookLaunch: () => copilotHookLaunch(),
  log: (line) => console.log(line)
}

const BOOT_SIGNAL_DEFAULT = { pollMs: 250, timeoutMs: 60_000 }

async function sizeOf(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch {
    return null
  }
}

const MISSING_CLI = 'Copilot CLI is not installed, or Harnu cannot find it on your PATH.'

export function createCopilotAdapter(
  deps: CopilotAdapterDeps = DEFAULT_DEPS
): AgentAdapter & HookSource {
  const prober = createCopilotProber({
    resolveCommand: deps.resolveCommand,
    resolveVersion: deps.resolveVersion,
    runHelp: deps.runHelp ?? runCopilotHelp,
    store: deps.probeStore ?? providerProbeStore,
    log: deps.log
  })
  const stateExists = deps.sessionStateExists ?? sessionStateExists
  const fold = createCopilotHookFold()
  const stateRoot = deps.sessionStateRoot ?? (() => copilotSessionStateRoot())
  const bootSignal = deps.bootSignal ?? BOOT_SIGNAL_DEFAULT
  /** Native id → stops that session's boot watch. */
  const bootWatches = new Map<string, () => void>()

  /**
   * The boot signal (live, 1.0.124): an interactive session sends no hook until the operator's
   * first prompt, but Copilot writes `session.start` to `events.jsonl` as it boots, prompt or not.
   * So once the log appears (a new session) or grows (a resumed one), the session is up and waiting:
   * `idle`, as Claude's SessionStart says. A hook first, a release or the timeout ends the watch
   * quietly; a session that never writes its log (not signed in, crashed at boot) stays unheard,
   * and the router's "no signal" is then the truth.
   */
  async function watchBoot(req: LaunchRequest, nativeId: string): Promise<void> {
    bootWatches.get(nativeId)?.()
    const log = join(stateRoot(), nativeId, 'events.jsonl')
    const baseline = (await sizeOf(log)) ?? 0
    const deadline = Date.now() + bootSignal.timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      if (bootWatches.get(nativeId) === stop) bootWatches.delete(nativeId)
    }
    bootWatches.set(nativeId, stop)
    const tick = async (): Promise<void> => {
      if (bootWatches.get(nativeId) !== stop) return
      const size = await sizeOf(log)
      if (bootWatches.get(nativeId) !== stop) return
      if (size !== null && size > baseline) {
        stop()
        ctx?.emit({
          ref: { harnuSessionId: req.harnuSessionId, nativeId },
          at: Date.now(),
          type: 'state.changed',
          state: 'idle'
        })
        return
      }
      if (Date.now() >= deadline) return stop()
      timer = setTimeout(() => void tick(), bootSignal.pollMs)
      timer.unref?.()
    }
    timer = setTimeout(() => void tick(), bootSignal.pollMs)
    timer.unref?.()
  }
  let ctx: AdapterContext | null = null

  /** The minted path (ADR-0028 §2): the row's native id is known at launch. */
  function announce(req: LaunchRequest, nativeId: string): void {
    if (!ctx) return
    const ref = { harnuSessionId: req.harnuSessionId, nativeId }
    const at = Date.now()
    const events: AdapterEvent[] = [
      { ref, at, type: 'session.started', provider: COPILOT_PROVIDER_ID, cwd: req.cwd },
      { ref, at, type: 'identity.bound', harnuSessionId: req.harnuSessionId, nativeId }
    ]
    for (const ev of events) ctx.emit(ev)
  }

  async function spec(start: CopilotSessionStart, req: LaunchRequest): Promise<ProcessSpec> {
    const command = await deps.resolveCommand()
    if (!command) throw new Error(MISSING_CLI)
    const hooks = (await deps.hookLaunch?.()) ?? null
    const args = copilotLaunchArgs(start, req, hooks ? { pluginDir: hooks.pluginDir } : null)
    // Hooks inherit the launch env (A4 check 13). The variable names a file; the port and token
    // stay in that 0600 file, never in the spec.
    const env: Record<string, string> = { COPILOT_AUTO_UPDATE: 'false' }
    if (hooks) env.HARNU_COPILOT_ENDPOINT = hooks.endpointFile
    return { command, args, cwd: req.cwd, env, secretEnv: [] }
  }

  return {
    id: COPILOT_PROVIDER_ID,
    displayName: 'Copilot CLI',

    probe(): Promise<CapabilityManifest> {
      return prober.probe(COPILOT_MANIFEST_DEFAULTS)
    },
    async start(context): Promise<void> {
      ctx = context
    },
    async dispose(): Promise<void> {
      for (const stop of [...bootWatches.values()]) stop()
      ctx = null
    },

    async launch(req): Promise<LaunchResult> {
      const nativeId = req.nativeId
      if (!nativeId) throw new Error('A Copilot CLI session needs an id Harnu minted')
      assertCopilotSessionId(nativeId)
      // A reused --session-id resumes that session instead of starting a new one (A4).
      if (await stateExists(nativeId)) {
        throw new Error(`A Copilot CLI session ${nativeId} already exists`)
      }
      const s = await spec({ kind: 'new', nativeId }, req)
      announce(req, nativeId)
      await watchBoot(req, nativeId)
      return { spec: s, nativeId }
    },
    async resume(req): Promise<LaunchResult> {
      const s = await spec({ kind: 'resume', nativeId: req.nativeId }, req)
      announce(req, req.nativeId)
      await watchBoot(req, req.nativeId)
      return { spec: s, nativeId: req.nativeId }
    },

    foldHook: (input) => {
      // A hook is the better signal: the boot watch has nothing left to say.
      bootWatches.get(input.sessionId)?.()
      return fold.fold(input)
    },
    forgetHook: (nativeId) => fold.forget(nativeId),
    normalizeHook: normalizeCopilotHook,
    serializeDecision: serializeCopilotDecision,

    async release(ref): Promise<void> {
      if (ref.nativeId !== undefined) bootWatches.get(ref.nativeId)?.()
    }
  }
}
