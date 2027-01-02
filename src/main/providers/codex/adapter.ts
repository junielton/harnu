/**
 * The Codex CLI adapter (T545 F4 and F5, ADR-0028 and the Codex plan). Experimental, and hidden while
 * off: the registry lists it only while the `experimentalClients` flag names `codex`, so with the flag
 * off nothing here runs.
 *
 * Every session runs on an app-server of its own, started through the host's `ServerPort`
 * (`server-spec.ts`). Harnu starts or resumes the thread there (`session.ts`), and the terminal is
 * Codex's own TUI attached to that server. Codex returns the thread's id, so `mintsSessionId` is
 * false for good and a row is bound from the answer of its own launch.
 *
 * The manifest claims nothing that is not wired (the D1 rule).
 */
import { randomUUID } from 'node:crypto'
import { chmod, mkdir } from 'node:fs/promises'
import { app } from 'electron'
import type {
  AdapterContext,
  AgentAdapter,
  CapabilityManifest,
  ClientStatics,
  DeliveryResult,
  LaunchRequest,
  LaunchResult,
  Posture
} from '../../../shared/agent-adapter'
import { CliNotInstalledError } from '../../cli-not-installed'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import type { ToolGuardSource } from '../../hook-source'
import { providerProbeStore } from '../probe-store'
import { createBorrowedServer, createServerLoan, type LoanDeps } from './borrowed-server'
import { codexBinaryStamp, resolveCodexPath, runCodex } from './cli'
import { codexConfigDescriptor } from './config-descriptor'
import { readCodexConfig } from './config-read'
import { CODEX_TESTED_RANGE } from './contract/contract'
import { createFolderTrust, type FolderTrust } from './folder-trust'
import { codexHeadlessArgs, validateCodexModel } from './headless-args'
import { parseCodexHeadlessOutput } from './headless-output'
import { guardReply, guardVerdict } from './guard'
import { GUARD_OFF, writeCodexGuardScript } from './guard-hook'
import { CODEX_LAUNCH_CATALOG, codexCatalogArgs } from './launch-catalog'
import { createCodexListing } from './listing'
import { codexMessageLine } from './message-line'
import { codexProbeHome } from './paths'
import { codexEnvironmentDoc, codexTopics } from './guide'
import { createCodexProber, type CodexProbeDeps, type ManifestDefaults } from './probe'
import { CODEX_PROVIDER_ID } from './provider-id'
import type { CodexSocket } from './rpc-client'
import { recordServers, stopLeftServers } from './left-servers'
import { codexSocketDir, codexSocketPath, codexTerminalArgs } from './server-spec'
import { createSavedSettings, type SavedSettings } from './saved-settings'
import { openCodexSession } from './session'
import { createCodexSessionRegistry } from './session-registry'
import { parseCodexVersion } from './version'

export { CODEX_PROVIDER_ID } from './provider-id'

/** What the client list says about Codex before any probe. */
export const CODEX_CLIENT_STATICS: ClientStatics = {
  displayName: 'Codex CLI',
  installCommand: 'npm install -g @openai/codex',
  resumeCommand: 'codex resume {id}',
  // T545 F8: its launch options, and its config file, which Harnu only shows.
  settings: { launch: CODEX_LAUNCH_CATALOG, config: codexConfigDescriptor() },
  // BUG-43: Node cannot open the Unix socket Codex's server listens on there (T144 adds another way in).
  unsupportedPlatforms: ['win32'],
  ...(process.platform === 'win32' ? {} : { hookNeedsTrust: true as const })
}

/** The postures Codex is offered with; `thread-params.ts` says what each one sends. */
const CODEX_POSTURES: Posture[] = ['ask', 'read-only', 'bypass']

/** Every gated capability off until its unit lands (plan F4). `probe()` only switches things off. */
export const CODEX_MANIFEST_DEFAULTS: ManifestDefaults = {
  provider: CODEX_PROVIDER_ID,
  testedRange: { ...CODEX_TESTED_RANGE },
  withinTestedRange: true,
  mintsSessionId: false, // no id on thread/start's request; Harnu binds from its answer
  resume: true,
  fork: true,
  transcriptTruth: false,
  usage: 'live',
  toolRestriction: 'sandbox',
  toolRestrictionExact: false,
  // Harnu's hook guards a session only while the operator trusts it, so it is that session's to say
  // (`toolGate`). It answers no approval either, which 'per-call' would claim.
  toolCallGate: 'none',
  instructionInjection: 'append', // developerInstructions, after the operator's own
  mcpRegistration: 'launch', // for a session the operator starts or of a mission step, by a token of its own
  headless: true, // the seam only: no automation may use it (D-9), and nothing else does yet
  answersApprovals: true, // from the Inbox, once each; the terminal keeps its own prompt
  externalSessions: 'all', // also those started in a plain terminal (D-7)
  receivesMessages: true, // one line with turn/start; the body by message_read, for an agent's session
  subagents: 'none',
  liveness: { firstEventMs: 5_000, countsFrom: 'launch' }, // ten cold launches, 492 ms at most
  launch: { models: 'free-text', effort: true, postures: CODEX_POSTURES },
  extensions: []
}

export interface CodexAdapterDeps {
  /** The probe's dependencies; the real CLI, spawn runner and probe store by default. */
  prober?: CodexProbeDeps
  log?: (line: string) => void
  openSocket?: (socketPath: string) => CodexSocket
  requestTimeoutMs?: number
  reconnectDelaysMs?: readonly number[]
  /** How long a session waits before it asks Codex again what it missed. */
  lookAgainMs?: number
  /** How long a resume waits for the row that still holds the thread. */
  handoverMs?: number
  /** Makes the sockets' folder, for the operator alone. */
  prepareSocketDir?: (dir: string) => Promise<void>
  /** Writes the guard hook's script into Harnu's data folder. */
  prepareGuardScript?: (dataDir: string) => Promise<void>
  /** Says whether a new session may start in its folder. */
  trust?: FolderTrust
  /** Stops the servers a crashed Harnu left running. */
  stopLeftServers?: typeof stopLeftServers
}

/** Whoever can connect to a session's socket drives that session, so only the operator can reach it. */
async function privateDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(dir, 0o700)
}

function defaultProbeDeps(log: (line: string) => void): CodexProbeDeps {
  const run = (bin: string, args: string[]): Promise<string> =>
    runCodex(bin, args, codexProbeHome(app.getPath('userData')))
  return {
    resolveCommand: () => resolveCodexPath(),
    stamp: (bin) => codexBinaryStamp(bin),
    readVersion: async (bin) => {
      try {
        return parseCodexVersion(await run(bin, ['--version']))
      } catch {
        return null
      }
    },
    runHelp: run,
    store: providerProbeStore,
    log
  }
}

/**
 * T545 F7: the installed Codex's version, null when there is none. For the client list while Codex is
 * off: it runs `codex --version` in the probe's home, never the operator's, and builds no adapter.
 */
export async function resolveCodexVersion(): Promise<string | null> {
  const { resolveCommand, readVersion } = defaultProbeDeps(() => {})
  const bin = await resolveCommand()
  return bin === null ? null : readVersion(bin)
}

export function createCodexAdapter(deps: CodexAdapterDeps = {}): AgentAdapter & ToolGuardSource {
  const log = deps.log ?? ((line: string): void => console.log(line))
  const probeDeps = deps.prober ?? defaultProbeDeps(log)
  const prober = createCodexProber(probeDeps)
  const prepareSocketDir = deps.prepareSocketDir ?? privateDir
  const prepareGuardScript = deps.prepareGuardScript ?? writeCodexGuardScript
  const sessions = createCodexSessionRegistry(
    deps.handoverMs !== undefined ? { handoverMs: deps.handoverMs } : {}
  )
  let ctx: AdapterContext | null = null
  const stopLeft = deps.stopLeftServers ?? stopLeftServers
  let swept = false
  let saved: SavedSettings | undefined
  /** What the operator was told of a thread already. */
  const told = new Set<string>()

  async function binary(): Promise<string> {
    const bin = await probeDeps.resolveCommand()
    if (bin) return bin
    throw new CliNotInstalledError(
      `Harnu could not find Codex CLI. Install it with "${CODEX_CLIENT_STATICS.installCommand}", then try again.`
    )
  }

  const loans: LoanDeps = {
    host: () => ctx,
    prepareSocketDir,
    clientVersion: () => app.getVersion(),
    ...(deps.openSocket ? { openSocket: deps.openSocket } : {}),
    ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
    ...(deps.reconnectDelaysMs ? { reconnectDelaysMs: deps.reconnectDelaysMs } : {})
  }
  const borrowed = createBorrowedServer({ ...loans, bin: binary })
  const trust =
    deps.trust ?? createFolderTrust({ host: () => ctx, bin: binary, lend: createServerLoan(loans) })
  const listing = createCodexListing({ running: () => sessions.ask(), borrow: borrowed.borrow })

  /** The binary to run, or a throw that says what is missing, before anything starts. */
  async function check(req: LaunchRequest): Promise<string> {
    const bin = await binary()
    const manifest = await prober.probe(CODEX_MANIFEST_DEFAULTS)
    if (!manifest.resume) {
      // A new session needs it too: the terminal attaches to the thread Harnu started.
      throw new Error(
        'This Codex CLI cannot open a session from Harnu: its help no longer lists `resume --remote`.'
      )
    }
    if (req.posture && !manifest.launch.postures.includes(req.posture)) {
      throw new Error(`Codex CLI has no "${req.posture}" posture in Harnu.`)
    }
    // `toolRestriction: 'sandbox'` is the posture's sandbox. Rules per tool have no Codex form.
    if (req.toolPolicy !== undefined) {
      throw new Error('Codex CLI sessions cannot start under a tool policy yet')
    }
    if (req.effort && !manifest.launch.effort) throw new Error('This Codex CLI takes no effort.')
    return bin
  }

  /** Whether this conversation is an orchestrator's; also true when Harnu cannot read who is one. */
  async function isArmed(host: AdapterContext, nativeId: string | undefined): Promise<boolean> {
    if (nativeId === undefined || !host.armedFolderOf) return false
    try {
      return (await host.armedFolderOf(`${CODEX_PROVIDER_ID}:${nativeId}`)) !== null
    } catch {
      return true
    }
  }

  /**
   * Whether the session gets the hook. A trusted hook whose script is missing denies every patch, so a
   * session goes without it when the script cannot be written, except an orchestrator's: that one must
   * not patch unchecked.
   */
  async function guardScript(host: AdapterContext, resumeId?: string): Promise<boolean> {
    if (process.platform === 'win32') return false
    try {
      await prepareGuardScript(host.dataDir)
      return true
    } catch (err) {
      const armed = await isArmed(host, resumeId)
      host.log.warn(
        armed
          ? `[codex] an orchestrator session starts with a hook that may deny every patch: ${String(err)}`
          : `[codex] a session starts without Harnu’s hook: ${String(err)}`
      )
      return armed
    }
  }

  async function open(
    req: LaunchRequest,
    { resumeId, forkId }: { resumeId?: string; forkId?: string } = {}
  ): Promise<LaunchResult> {
    const host = ctx
    const servers = host?.servers
    if (!host || !servers) throw new Error('Codex CLI sessions need a running Harnu.')
    // What this session does is not in an earlier answer.
    listing.forget()
    let terminal: { command: string; socketPath: string } | undefined
    const nativeId = await sessions.start(req.harnuSessionId, async (claim) => {
      const bin = await check(req)
      await claim.replaceEarlier(resumeId)
      if (resumeId !== undefined) await claim.thread(resumeId)
      // A new path each time: a socket a crash left behind is never in the way.
      const socketPath = codexSocketPath(host.dataDir, randomUUID())
      await prepareSocketDir(codexSocketDir(host.dataDir))
      const guarded = await guardScript(host, resumeId)
      terminal = { command: bin, socketPath }
      return openCodexSession(
        {
          servers,
          log: host.log,
          emit: (event) => host.emit(event),
          moveThread: (id) => claim.move(id),
          mayStart: (question) => trust.check(question),
          saved: (saved ??= createSavedSettings(host.dataDir, (line) => host.log.warn(line))),
          ...(host.notice ? { notice: (n) => host.notice!(n) } : {}),
          firstTime(id, what) {
            const key = `${what} ${id}`
            return !told.has(key) && !!told.add(key)
          },
          ...(guarded ? { guardDir: host.dataDir } : {}),
          clientVersion: app.getVersion(),
          ...(deps.openSocket ? { openSocket: deps.openSocket } : {}),
          ...(deps.requestTimeoutMs !== undefined
            ? { requestTimeoutMs: deps.requestTimeoutMs }
            : {}),
          ...(deps.reconnectDelaysMs ? { reconnectDelaysMs: deps.reconnectDelaysMs } : {}),
          ...(deps.lookAgainMs !== undefined ? { lookAgainMs: deps.lookAgainMs } : {})
        },
        {
          bin,
          socketPath,
          req,
          ...(resumeId !== undefined ? { resumeId } : {}),
          ...(forkId !== undefined ? { forkId } : {})
        }
      )
    })
    const { command, socketPath } = terminal!
    const unlisted = await prober.unlistedFlags()
    return withOwner(adapterOwner(CODEX_PROVIDER_ID, 'launch'), 'job', () => ({
      nativeId,
      spec: {
        command,
        args: codexTerminalArgs({
          socketPath,
          nativeId,
          options: codexCatalogArgs(req.options ?? {}, unlisted),
          ...(req.extraArgs ? { extraArgs: req.extraArgs } : {}),
          ...(req.prompt ? { prompt: req.prompt } : {})
        }),
        cwd: req.cwd,
        env: {},
        secretEnv: []
      }
    }))
  }

  return {
    id: CODEX_PROVIDER_ID,
    displayName: CODEX_CLIENT_STATICS.displayName,
    instructionsOnResume: true,
    environmentDoc: codexEnvironmentDoc,
    environmentTopics: codexTopics,
    probe(): Promise<CapabilityManifest> {
      return prober.probe(CODEX_MANIFEST_DEFAULTS)
    },
    async start(context): Promise<void> {
      // Once: at a later start this process has servers of its own. Nothing waits for it.
      if (!swept) void stopLeft(context.dataDir, context.log)
      swept = true
      trust.clear(context.dataDir)
      const { servers, log: line } = context
      ctx = servers ? { ...context, servers: recordServers(servers, line) } : context
    },
    async dispose(): Promise<void> {
      ctx = null
      saved = undefined
      await Promise.all([sessions.releaseAll(), borrowed.stop(), trust.stop()])
    },
    // An agent's prompt the operator started: they answer, whatever their config says of their own sessions.
    launch: (req) => open(req.askedByAgent && !req.posture ? { ...req, posture: 'ask' } : req),
    resume: (req) => open(req, { resumeId: req.nativeId }),
    fork: (req) => open(req, { forkId: req.fromNativeId }),
    async interrupt(ref): Promise<void> {
      await sessions.find(ref)?.interrupt()
    },
    async answerApproval(ref, requestId, answer) {
      return sessions.find(ref)?.answer(requestId, answer) ?? 'expired'
    },
    async toolGate(ref) {
      return (await sessions.find(ref)?.toolGate()) ?? { on: false, why: GUARD_OFF.closed }
    },
    async answerGuardHook(event, body, armedFolderOf) {
      return event === 'preToolUse' ? guardReply(await guardVerdict(body, armedFolderOf)) : null
    },
    async deliverMessage({ nativeId }, envelope): Promise<DeliveryResult> {
      const line = codexMessageLine(envelope)
      if (nativeId === undefined) return { outcome: 'refused', reason: 'no session id' }
      const said = await sessions.find({ nativeId })?.say(nativeId, line, envelope.id)
      switch (said) {
        case 'said':
          return { outcome: 'delivered' }
        case 'refused':
          return { outcome: 'refused', reason: 'Codex CLI did not accept the notice' }
        case 'unsure':
          return {
            outcome: 'refused',
            reason:
              'the connection to Codex CLI was lost while the notice was sent, and it may have arrived',
            keepBody: true
          }
        default:
          return { outcome: 'queued' }
      }
    },
    async release(ref) {
      try {
        await sessions.release(ref)
      } finally {
        // An answer borrowed while it started knows nothing of what it did.
        listing.forget()
      }
    },
    // T545 F8: a running session's server reads the file again too, so none is started then.
    readConfig: () => {
      const running = sessions.ask()
      return running ? readCodexConfig(running) : borrowed.borrow(readCodexConfig)
    },
    // Returns the command and starts nothing. No path in Harnu asks for it yet (T545 F9).
    async runHeadless(req) {
      const args = codexHeadlessArgs(req)
      return { command: await binary(), args, cwd: req.cwd, env: {}, secretEnv: [] }
    },
    validateModel: validateCodexModel,
    parseHeadlessOutput: (stdout) =>
      withOwner(adapterOwner(CODEX_PROVIDER_ID, 'headless-parse'), 'job', () =>
        parseCodexHeadlessOutput(stdout)
      ),
    // The whole list in one answer: there is no next page to ask for.
    listSessions: async (req) => ({ sessions: await listing.list(req), cursor: '' }),
    sessionExists: async ({ nativeId }) =>
      nativeId === undefined ? 'unknown' : listing.exists(nativeId)
  }
}
