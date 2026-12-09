/**
 * The Copilot CLI adapter (T545 D1, ADR-0028 and its Copilot column, A4 study). Experimental: the
 * registry offers it only while the `experimentalClients` flag names `copilot`
 * (`../../experimental-clients.ts`), so with the flag off nothing here runs.
 *
 * Like every adapter it returns process specs and never spawns (P11). This unit carries the
 * manifest; launch, resume, the hook plugin and session listing land in the next D1 units, so
 * until then `launch` refuses with a plain error.
 *
 * Not claimed, on purpose: `fork` (Copilot forks only from its own UI), `answerApproval` (approvals
 * are answered on the hook bridge, with the hook's own reply), `applyToolPolicy` (D2),
 * `deliverMessage` (D7) and a headless run (D6).
 */
import { homedir } from 'node:os'
import type { AgentAdapter, CapabilityManifest, LaunchResult } from '../../../shared/agent-adapter'
import { sanitizeSpawnEnv } from '../../appimage-env'
import { runFile } from '../../spawn-runner'
import { providerProbeStore } from '../probe-store'
import { resolveCopilotPath, resolveCopilotVersion } from './cli'
import { COPILOT_TESTED_RANGE } from './contract/contract'
import { createCopilotProber, type ManifestDefaults, type ProbeStore } from './probe'

export const COPILOT_PROVIDER_ID = 'copilot'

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
  liveness: { firstEventMs: 30_000 },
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

export interface CopilotAdapterDeps {
  resolveCommand: () => Promise<string | null>
  resolveVersion: () => Promise<string | null>
  runHelp?: (bin: string, args: string[]) => Promise<string>
  probeStore?: ProbeStore
  log?: (line: string) => void
}

const DEFAULT_DEPS: CopilotAdapterDeps = {
  resolveCommand: () => resolveCopilotPath(),
  resolveVersion: () => resolveCopilotVersion(),
  log: (line) => console.log(line)
}

export function createCopilotAdapter(deps: CopilotAdapterDeps = DEFAULT_DEPS): AgentAdapter {
  const prober = createCopilotProber({
    resolveCommand: deps.resolveCommand,
    resolveVersion: deps.resolveVersion,
    runHelp: deps.runHelp ?? runCopilotHelp,
    store: deps.probeStore ?? providerProbeStore,
    log: deps.log
  })
  return {
    id: COPILOT_PROVIDER_ID,
    displayName: 'Copilot CLI',

    probe(): Promise<CapabilityManifest> {
      return prober.probe(COPILOT_MANIFEST_DEFAULTS)
    },
    async start(): Promise<void> {
      // Nothing to watch until the hook plugin and session listing land.
    },
    async dispose(): Promise<void> {
      // Nothing started, nothing to stop.
    },

    async launch(): Promise<LaunchResult> {
      throw new Error('Launching Copilot CLI from Harnu is not built yet.')
    },

    async release(): Promise<void> {
      // Nothing held per session yet.
    }
  }
}
