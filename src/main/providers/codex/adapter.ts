/**
 * The Codex CLI adapter (T545 F4, ADR-0028 and the Codex plan). Experimental, and hidden while off:
 * the registry lists it only while the `experimentalClients` flag names `codex`, so with the flag
 * off nothing here runs.
 *
 * F4 brought the contract, the probed manifest and the protocol client (`rpc-client.ts`). It
 * launches nothing: F5 does, and until then the manifest claims nothing that is not wired (the D1
 * rule). Codex returns its own thread id (`thread/start`), so `mintsSessionId` is false for good.
 */
import { app } from 'electron'
import type {
  AdapterContext,
  AgentAdapter,
  CapabilityManifest,
  ClientStatics,
  LaunchResult
} from '../../../shared/agent-adapter'
import { providerProbeStore } from '../probe-store'
import { codexBinaryStamp, resolveCodexPath, runCodex } from './cli'
import { CODEX_TESTED_RANGE } from './contract/contract'
import { codexProbeHome } from './paths'
import { createCodexProber, type CodexProbeDeps, type ManifestDefaults } from './probe'
import { CODEX_PROVIDER_ID } from './provider-id'
import { parseCodexVersion } from './version'

export { CODEX_PROVIDER_ID } from './provider-id'

/** What the client list says about Codex before any probe. The settings descriptor comes with F8. */
export const CODEX_CLIENT_STATICS: ClientStatics = {
  displayName: 'Codex CLI',
  installCommand: 'npm install -g @openai/codex',
  resumeCommand: 'codex resume {id}',
  settings: null
}

/** Every gated capability off until its unit lands (plan F4). `probe()` only switches things off. */
export const CODEX_MANIFEST_DEFAULTS: ManifestDefaults = {
  provider: CODEX_PROVIDER_ID,
  testedRange: { ...CODEX_TESTED_RANGE },
  withinTestedRange: true,
  mintsSessionId: false, // no id on thread/start's request; Harnu binds from its answer (F3, F5)
  resume: false, // F5
  fork: false, // F5 tests it
  transcriptTruth: false,
  usage: 'none', // 'live' after F5
  toolRestriction: 'none', // 'sandbox' after F5
  toolRestrictionExact: false,
  toolCallGate: 'none', // 'per-call' after F6
  instructionInjection: 'none', // 'append' after F5
  mcpRegistration: 'none', // 'launch' after F5
  headless: false, // F9
  answersApprovals: false, // F5, through F2's event rows
  externalSessions: 'none', // 'all' after F5 (D-7)
  receivesMessages: false, // F10
  subagents: 'none',
  liveness: { firstEventMs: 10_000, countsFrom: 'launch' }, // provisional; measured in F5
  launch: { models: 'free-text', effort: false, postures: [] }, // effort and postures after F5
  extensions: []
}

export interface CodexAdapterDeps {
  /** The probe's dependencies; the real CLI, spawn runner and probe store by default. */
  prober?: CodexProbeDeps
  log?: (line: string) => void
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

export function createCodexAdapter(deps: CodexAdapterDeps = {}): AgentAdapter {
  const log = deps.log ?? ((line: string): void => console.log(line))
  const prober = createCodexProber(deps.prober ?? defaultProbeDeps(log))
  let ctx: AdapterContext | null = null

  return {
    id: CODEX_PROVIDER_ID,
    displayName: CODEX_CLIENT_STATICS.displayName,
    probe(): Promise<CapabilityManifest> {
      return prober.probe(CODEX_MANIFEST_DEFAULTS)
    },
    async start(context): Promise<void> {
      ctx = context
      ctx.log.info('[codex adapter] started; sessions come with F5')
    },
    async dispose(): Promise<void> {
      ctx = null
    },
    async launch(): Promise<LaunchResult> {
      throw new Error('Codex CLI sessions are not available yet.')
    },
    async release(): Promise<void> {
      // Nothing is launched, so there is nothing to release.
    }
  }
}
