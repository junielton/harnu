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
 * are answered on the hook bridge, with the hook's own reply) and `applyToolPolicy` (D2). A headless
 * run is a Scheduler `observe` tick only (D6). `deliverMessage` (D7) pastes a one-line notice at the
 * prompt of an idle session; the body is read through Harnu's `message_read`.
 */
import { COPILOT_LAUNCH_CATALOG } from './launch-catalog'
import { copilotConfigDescriptor } from './config-descriptor'
import { parseCopilotHeadlessOutput } from './headless-output'
import { access, readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  AdapterContext,
  AdapterEvent,
  AgentAdapter,
  CapabilityManifest,
  LaunchRequest,
  LaunchResult,
  ProcessSpec,
  ClientStatics,
  DeliveryResult
} from '../../../shared/agent-adapter'
import { sanitizeSpawnEnv } from '../../appimage-env'
import { runFile } from '../../spawn-runner'
import { CliNotInstalledError } from '../../cli-not-installed'
import { providerProbeStore } from '../probe-store'
import { resolveCopilotPath, resolveCopilotVersion } from './cli'
import { COPILOT_SESSION_LOCK, COPILOT_TESTED_RANGE } from './contract/contract'
import { assertCopilotSessionId, copilotLaunchArgs, type CopilotSessionStart } from './launch-args'
import { copilotSessionStateRoot } from './paths'
import { COPILOT_PROVIDER_ID } from './provider-id'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { copilotSessionExists, listCopilotSessions } from './session-store'
import {
  createCopilotHookFold,
  normalizeCopilotHook,
  serializeCopilotDecision
} from './hook-events'
import type { HookSource } from '../../hook-source'
import {
  copilotAutomationHome,
  copilotHookLaunch,
  type CopilotHookLaunchFiles
} from './hook-launch'
import { copilotTickArgs, validateCopilotModel } from './headless-args'
import { copilotMessageLine } from './message-line'
import { readCopilotComposer } from './composer-screen'
import { createCopilotProber, type ManifestDefaults, type ProbeStore } from './probe'

export { COPILOT_PROVIDER_ID } from './provider-id'
export { resolveCopilotVersion } from './cli'

/** What the client list says about Copilot before any probe (T545 D2). */
export const COPILOT_CLIENT_STATICS: ClientStatics = {
  displayName: 'Copilot CLI',
  installCommand: 'npm install -g @github/copilot',
  resumeCommand: 'copilot --resume {id}',
  // T545 D5: its launch options and its config file.
  settings: { launch: COPILOT_LAUNCH_CATALOG, config: copilotConfigDescriptor() }
}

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
  // T545 D6: `copilot -p` runs Scheduler observe ticks under the exact allowlist.
  headless: true,
  answersApprovals: true,
  externalSessions: 'all',
  // T545 D7: a one-line notice pasted at an idle prompt, the body read through `message_read` (a
  // per-session credential passed with --additional-mcp-config). `probe()` turns it off when that
  // flag or the hooks that report `idle` are missing.
  receivesMessages: true,
  subagents: 'none',
  // The first event is the adapter's boot signal (Copilot's session lock, pinned in the contract),
  // not a hook: an interactive session sends none until the first prompt. Spawn → lock, measured
  // 2026-12-09 (1.0.124, ten launches each): signed in through Harnu's PTY, median 1.13 s, max
  // 1.19 s; signed out under a pty, median 2.37 s, max 2.43 s. 3 × (2.43 s + the 250 ms poll),
  // rounded up: 10 s (ADR-0028 §5). A signed-out session waiting at /login is alive and idle too.
  liveness: { firstEventMs: 10_000 },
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

export { copilotLaunchArgs, COPILOT_PROMPT_ARGV_MAX_CHARS } from './launch-args'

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
  /** Whether the resolved binary is still there. Absent (tests): assumed to be. */
  binaryExists?: (bin: string) => Promise<boolean>
  runHelp?: (bin: string, args: string[]) => Promise<string>
  probeStore?: ProbeStore
  /** Defaults to a `stat` under `$COPILOT_HOME/session-state`. */
  sessionStateExists?: (id: string) => Promise<boolean>
  /** `$COPILOT_HOME/session-state`. Defaults to the environment's. */
  sessionStateRoot?: () => string
  /** How the boot watch and the first-prompt check poll. See {@link BOOT_SIGNAL_DEFAULT}. */
  bootSignal?: BootSignalTiming
  /**
   * The plugin and endpoint file for Harnu's hooks, or null to launch with none. Absent (tests):
   * none.
   */
  hookLaunch?: () => Promise<CopilotHookLaunchFiles | null>
  /** The `COPILOT_HOME` of an automation run. See {@link copilotAutomationHome}. */
  automationHome?: () => Promise<string>
  log?: (line: string) => void
}

const DEFAULT_DEPS: CopilotAdapterDeps = {
  resolveCommand: () => resolveCopilotPath(),
  resolveVersion: () => resolveCopilotVersion(),
  binaryExists: (bin) =>
    access(bin).then(
      () => true,
      () => false
    ),
  hookLaunch: () => copilotHookLaunch(),
  log: (line) => console.log(line)
}

export interface BootSignalTiming {
  /** How often the boot watch looks for Copilot's lock. */
  pollMs: number
  /** How long it looks before it gives up (the router's "no signal" then stands). */
  timeoutMs: number
  /** How often, after boot, the first-prompt check looks at the event log. */
  promptPollMs: number
  /** How long a first prompt may go unanswered by any hook before the session is `unknown`. */
  promptHookMs: number
}

const BOOT_SIGNAL_DEFAULT: BootSignalTiming = {
  pollMs: 250,
  timeoutMs: 60_000,
  promptPollMs: 1_000,
  // Live: the first hook lands ~80 ms after the prompt, the log ~250 ms after it.
  promptHookMs: 5_000
}

/** The `inuse.<pid>.lock` names in a session folder; empty when there is no folder. */
async function locksIn(dir: string): Promise<Set<string>> {
  try {
    return new Set((await readdir(dir)).filter((n) => COPILOT_SESSION_LOCK.pattern.test(n)))
  } catch {
    return new Set()
  }
}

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
    binaryExists: deps.binaryExists,
    runHelp: deps.runHelp ?? runCopilotHelp,
    store: deps.probeStore ?? providerProbeStore,
    log: deps.log
  })
  const stateExists = deps.sessionStateExists ?? sessionStateExists
  const fold = createCopilotHookFold()
  const stateRoot = deps.sessionStateRoot ?? (() => copilotSessionStateRoot())
  const bootSignal = deps.bootSignal ?? BOOT_SIGNAL_DEFAULT
  /** Native id → stops that session's watch (boot, then first prompt). */
  const watches = new Map<string, () => void>()

  /**
   * The event channel of an interactive Copilot session is silent until the operator's first
   * prompt (live, 1.0.124: no hook, and no `events.jsonl`, before it). So the watch has two parts:
   *
   *  1. **Boot.** Copilot claims `session-state/<id>/` with an `inuse.<pid>.lock` as it starts,
   *     signed in or not. A lock that was not there at launch means the CLI is up and waiting for
   *     the operator: `idle`, as Claude's SessionStart says. A session that never claims it (the CLI
   *     failed to start) stays unheard, and the router's "no signal" is the truth.
   *  2. **First prompt.** The deadline for the hooks counts from the first prompt, as ADR-0028 counts
   *     Antigravity's: once the log appears or grows, a prompt went in, and a working hook answers
   *     within ~80 ms. If none has within `promptHookMs`, the hooks are dark: `unknown`.
   *
   * Any hook ends the watch (the channel works); so do a release, `dispose`, and the boot timeout.
   */
  async function watchSession(req: LaunchRequest, nativeId: string): Promise<void> {
    watches.get(nativeId)?.()
    const dir = join(stateRoot(), nativeId)
    const log = join(dir, 'events.jsonl')
    const [staleLocks, logBaseline] = await Promise.all([locksIn(dir), sizeOf(log)])
    const ref = { harnuSessionId: req.harnuSessionId, nativeId }
    const deadline = Date.now() + bootSignal.timeoutMs
    let timer: ReturnType<typeof setTimeout> | undefined
    let phase: 'boot' | 'prompt' | 'answer' = 'boot'
    /** The lock this run of Copilot holds, once seen. */
    let ours: string | null = null
    /** Copilot drops its lock when it exits; a run that is gone says nothing more. */
    const holds = async (): Promise<boolean> => ours !== null && (await locksIn(dir)).has(ours)
    const live = (): boolean => watches.get(nativeId) === stop
    const stop = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      if (live()) watches.delete(nativeId)
    }
    const later = (ms: number): void => {
      // T545 D8: a `setTimeout` has no owner of its own; this one names the watch (P9).
      timer = setTimeout(
        () => withOwner(adapterOwner(COPILOT_PROVIDER_ID, 'boot-watch'), 'job', () => void tick()),
        ms
      )
      timer.unref?.()
    }
    const tick = async (): Promise<void> => {
      if (!live()) return
      if (phase === 'boot') {
        const locks = await locksIn(dir)
        if (!live()) return
        ours = [...locks].find((n) => !staleLocks.has(n)) ?? null
        if (ours !== null) {
          ctx?.emit({ ref, at: Date.now(), type: 'state.changed', state: 'idle' })
          phase = 'prompt'
          return later(bootSignal.promptPollMs)
        }
        if (Date.now() >= deadline) return stop()
        return later(bootSignal.pollMs)
      }
      if (phase === 'prompt') {
        const size = await sizeOf(log)
        if (!live()) return
        if (!(await holds())) return stop()
        if (size !== null && size > (logBaseline ?? 0)) {
          phase = 'answer'
          return later(bootSignal.promptHookMs)
        }
        return later(bootSignal.promptPollMs)
      }
      // A prompt went in and no hook answered it, unless the log grew because Copilot was exiting
      // (it flushes the log at shutdown, then drops its lock).
      if (!(await holds()) || !live()) return stop()
      stop()
      ctx?.emit({ ref, at: Date.now(), type: 'state.changed', state: 'unknown' })
    }
    watches.set(nativeId, stop)
    later(bootSignal.pollMs)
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
    displayName: COPILOT_CLIENT_STATICS.displayName,

    probe(): Promise<CapabilityManifest> {
      return prober.probe(COPILOT_MANIFEST_DEFAULTS)
    },
    async start(context): Promise<void> {
      ctx = context
    },
    async dispose(): Promise<void> {
      for (const stop of [...watches.values()]) stop()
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
      await watchSession(req, nativeId)
      return { spec: s, nativeId }
    },
    async resume(req): Promise<LaunchResult> {
      const s = await spec({ kind: 'resume', nativeId: req.nativeId }, req)
      announce(req, req.nativeId)
      await watchSession(req, req.nativeId)
      return { spec: s, nativeId: req.nativeId }
    },

    foldHook: (input) => {
      // A hook proves the channel: the watch has nothing left to say.
      watches.get(input.sessionId)?.()
      return fold.fold(input)
    },
    forgetHook: (nativeId) => fold.forget(nativeId),
    normalizeHook: normalizeCopilotHook,
    serializeDecision: serializeCopilotDecision,

    listSessions(req) {
      return listCopilotSessions(stateRoot(), req)
    },
    async sessionExists(ref): Promise<boolean | 'unknown'> {
      return ref.nativeId === undefined ? false : copilotSessionExists(stateRoot(), ref.nativeId)
    },

    async release(ref): Promise<void> {
      if (ref.nativeId !== undefined) watches.get(ref.nativeId)?.()
    },

    async runHeadless(req): Promise<ProcessSpec> {
      // T545 D6: only a Scheduler tick, which the adapter spells itself; raw flags are Claude's.
      if (!req.tick) throw new Error('A Copilot CLI headless run takes a tick plan')
      const command = await deps.resolveCommand()
      if (!command) throw new CliNotInstalledError(MISSING_CLI)
      return {
        command,
        args: copilotTickArgs(req.tick),
        cwd: req.cwd,
        env: {
          COPILOT_AUTO_UPDATE: 'false',
          COPILOT_HOME: await (deps.automationHome ?? copilotAutomationHome)(),
          // `true` in the operator's environment would trust the folder, and load its hooks.
          COPILOT_ALLOW_ALL: 'false'
        },
        secretEnv: []
      }
    },
    validateModel: validateCopilotModel,
    parseHeadlessOutput: (stdout) =>
      withOwner(adapterOwner(COPILOT_PROVIDER_ID, 'headless-parse'), 'job', () =>
        parseCopilotHeadlessOutput(stdout)
      ),

    /**
     * T545 D7 (plan D-6, D-10): paste the notice only while a hook last said `idle`. Working, a
     * permission prompt (`needs-input`, where a paste would answer it), `unknown` and no state at all
     * queue it. `body` is never written: the session reads it with `message_read`.
     */
    async deliverMessage(ref, envelope): Promise<DeliveryResult> {
      const line = copilotMessageLine(envelope)
      const prompt = ctx?.prompt
      if (!prompt) return { outcome: 'refused', reason: 'no prompt port' }
      if (prompt.stateOf(ref) !== 'idle') return { outcome: 'queued' }
      const pasted = await prompt.paste(ref, line)
      if (pasted === 'pasted') return { outcome: 'delivered' }
      if (pasted === 'no-pty' || pasted === 'busy') return { outcome: 'queued' }
      if (pasted === 'stranded')
        return {
          outcome: 'refused',
          reason:
            'the notice was typed at the prompt but could not be submitted, and may still be there',
          // If the operator sends it later, message_read must still find the body.
          keepBody: true
        }
      return { outcome: 'refused', reason: 'the paste was refused' }
    },

    readComposer: readCopilotComposer
  }
}
