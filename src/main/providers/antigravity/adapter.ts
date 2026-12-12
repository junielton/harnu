/**
 * The Antigravity CLI adapter (T545 E2, ADR-0028 and its Antigravity column, the A6 study and the
 * E0 probes of 1.5.30). Experimental, and hidden while off: the registry lists it only while the
 * `experimentalClients` flag names `antigravity` (`../../experimental-clients.ts`), so with the flag
 * off nothing here runs.
 *
 * This unit is the contract and the probed manifest only. Like every adapter it returns process
 * specs and never spawns (P11); launching and resuming land in E3, hooks and approvals in E4,
 * listing and liveness in E5. Until then the manifest claims nothing that is not wired (the D1 rule).
 *
 * `agy` cannot take an id Harnu minted (ADR-0028 §2): a new conversation's id is known only when its
 * first hook posts it, at the first prompt, so `mintsSessionId` is false for good (E1's returned-id
 * path). Fork is not possible (only `/fork` in the TUI, or ACP).
 */
import type {
  AdapterContext,
  AgentAdapter,
  CapabilityManifest,
  ClientStatics,
  LaunchResult
} from '../../../shared/agent-adapter'
import { providerProbeStore } from '../probe-store'
import { agyBinaryStamp, readAgyVersion, resolveAgyPath, runAgy } from './cli'
import { ANTIGRAVITY_TESTED_RANGE } from './contract/contract'
import { ANTIGRAVITY_PROVIDER_ID } from './provider-id'
import { createAntigravityProber, type AntigravityProbeDeps, type ManifestDefaults } from './probe'

export { ANTIGRAVITY_PROVIDER_ID } from './provider-id'

/**
 * What the client list says about Antigravity before any probe. The install and resume commands and
 * the launch catalog and config descriptor come with E7 (and resume itself with E3).
 */
export const ANTIGRAVITY_CLIENT_STATICS: ClientStatics = {
  displayName: 'Antigravity CLI',
  installCommand: null,
  resumeCommand: null,
  settings: null
}

/**
 * Every gated capability off until its unit lands (plan E2). `probe()` starts from these and only
 * switches capabilities off.
 */
export const ANTIGRAVITY_MANIFEST_DEFAULTS: ManifestDefaults = {
  provider: ANTIGRAVITY_PROVIDER_ID,
  testedRange: { ...ANTIGRAVITY_TESTED_RANGE },
  withinTestedRange: true,
  // The id is returned by the first hook, never minted (ADR-0028 §2, A6 check 12).
  mintsSessionId: false,
  // `--conversation=<id>` (E3).
  resume: false,
  // No fork flag (1.5.30 help); fork only in the TUI or over ACP.
  fork: false,
  // Steps carry a `status`, but only DONE was seen (E0, P-11).
  transcriptTruth: false,
  usage: 'none',
  // No exact allowlist (A6, spec §5.9).
  toolRestriction: 'none',
  toolRestrictionExact: false,
  // A PreToolUse hook gates every call once E4's live check passes (plan D-7).
  toolCallGate: 'none',
  // SessionStart injectSteps (E8).
  instructionInjection: 'none',
  // Harnu's MCP only if E9 runs (plan D-2).
  mcpRegistration: 'none',
  headless: false,
  answersApprovals: false,
  // Harnu's own rows only: the folder is only in agy's SQLite (E0, P-10, plan D-11).
  externalSessions: 'none',
  receivesMessages: false,
  subagents: 'none',
  // Counted from the first prompt (ADR-0028 §5, plan D-4); provisional until E5 measures it.
  liveness: { firstEventMs: 30_000 },
  launch: { models: 'free-text', effort: false, postures: [] },
  extensions: []
}

export interface AntigravityAdapterDeps {
  /** The probe's dependencies; the real CLI, spawn runner and probe store by default. */
  prober?: AntigravityProbeDeps
  log?: (line: string) => void
}

function defaultProbeDeps(log: (line: string) => void): AntigravityProbeDeps {
  return {
    resolveCommand: () => resolveAgyPath(),
    stamp: (bin) => agyBinaryStamp(bin),
    readVersion: (bin) => readAgyVersion(bin),
    runHelp: (bin, args) => runAgy(bin, args),
    store: providerProbeStore,
    log
  }
}

const NOT_YET = 'Launching an Antigravity CLI session is not supported yet.'

export function createAntigravityAdapter(deps: AntigravityAdapterDeps = {}): AgentAdapter {
  const log = deps.log ?? ((line: string): void => console.log(line))
  const prober = createAntigravityProber(deps.prober ?? defaultProbeDeps(log))
  let ctx: AdapterContext | null = null

  return {
    id: ANTIGRAVITY_PROVIDER_ID,
    displayName: ANTIGRAVITY_CLIENT_STATICS.displayName,

    probe(): Promise<CapabilityManifest> {
      return prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    },
    async start(context): Promise<void> {
      ctx = context
    },
    async dispose(): Promise<void> {
      ctx = null
    },
    async launch(): Promise<LaunchResult> {
      ctx?.log.warn(`[antigravity adapter] ${NOT_YET}`)
      throw new Error(NOT_YET)
    },
    async release(): Promise<void> {
      // Nothing is held per session yet.
    }
  }
}
