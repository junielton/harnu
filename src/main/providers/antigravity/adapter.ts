/**
 * The Antigravity CLI adapter (T545 E2, ADR-0028 and its Antigravity column, the A6 study and the
 * E0 probes of 1.5.30). Experimental, and hidden while off: the registry lists it only while the
 * `experimentalClients` flag names `antigravity` (`../../experimental-clients.ts`), so with the flag
 * off nothing here runs.
 *
 * Like every adapter it returns process specs and never spawns (P11). E2 brought the contract and
 * the probed manifest; E3 launches and resumes (`launch-args.ts`). Hooks and approvals land in E4,
 * listing and liveness in E5; until then the manifest claims nothing that is not wired (the D1 rule).
 *
 * Each launch probes first: one async `stat` of the binary, the help only when it changed (P-13).
 * What the probed manifest does not list (a posture, an effort, resume) is refused before a spec is
 * built, so nothing starts and nothing is announced.
 *
 * `agy` cannot take an id Harnu minted (ADR-0028 §2): a new conversation's id is known only when its
 * first hook posts it, at the first prompt, so `mintsSessionId` is false for good (E1's returned-id
 * path). Fork is not possible (only `/fork` in the TUI, or ACP).
 */
import type {
  AdapterContext,
  AdapterEvent,
  AgentAdapter,
  CapabilityManifest,
  ClientStatics,
  LaunchRequest,
  LaunchResult,
  ProcessSpec
} from '../../../shared/agent-adapter'
import { providerProbeStore } from '../probe-store'
import { agyBinaryStamp, readAgyVersion, resolveAgyPath, runAgy } from './cli'
import { ANTIGRAVITY_TESTED_RANGE } from './contract/contract'
import { ANTIGRAVITY_PROVIDER_ID } from './provider-id'
import { antigravityBrainDir } from './paths'
import {
  antigravitySessionExists,
  listAntigravitySessions,
  type OwnedConversation
} from './session-store'
import { createAntigravityProber, type AntigravityProbeDeps, type ManifestDefaults } from './probe'
import {
  ANTIGRAVITY_POSTURES,
  antigravityLaunchArgs,
  type AntigravitySessionStart
} from './launch-args'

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
 * M, the "no signal" deadline, counted from the first prompt (T545 E5, plan D-4 (b)).
 *
 * PROVISIONAL: 30 s is ADR-0028 §5's provisional figure for Antigravity, not a measurement. The plan
 * sets M from ten cold launches measured in E4's live check, by ADR-0028 §5's rule; that check needs
 * the operator's signed-in `agy` and has not run. When it has, its figure replaces this one constant
 * and nothing else.
 */
export const ANTIGRAVITY_FIRST_EVENT_MS = 30_000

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
  // `--conversation=<id>` (E0, P-9); the id is known at spawn, so a resume binds at launch.
  resume: true,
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
  // `SessionStart` fires on the first prompt and nothing is written at spawn (A6, E0 P-7), so M
  // counts from the first Enter Harnu writes, or from launch with a prompt on the command line
  // (ADR-0028 §5, plan D-4 (b)). M itself is provisional: see ANTIGRAVITY_FIRST_EVENT_MS.
  liveness: { firstEventMs: ANTIGRAVITY_FIRST_EVENT_MS, countsFrom: 'first-prompt' },
  // The effort flag, and --mode or --dangerously-skip-permissions (1.5.30 help); `ask` waits for E4.
  launch: { models: 'free-text', effort: true, postures: [...ANTIGRAVITY_POSTURES] },
  extensions: []
}

export interface AntigravityAdapterDeps {
  /** The probe's dependencies; the real CLI, spawn runner and probe store by default. */
  prober?: AntigravityProbeDeps
  /** Where `agy` is; the probe's own lookup by default. */
  resolveCommand?: () => Promise<string | null>
  /** `agy`'s conversation store (`brain/`); `~/.gemini/antigravity-cli/brain` by default (E5). */
  storeRoot?: () => string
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

/**
 * The variable that carries the row id into `agy`'s environment (T545 E3). E4's hook reads it and
 * wraps each hook body with it, so the first hook binds the row (E1). Not a secret: the bridge token
 * stays in the endpoint file and never enters a spec.
 */
export const ANTIGRAVITY_ROW_ENV = 'HARNU_ANTIGRAVITY_ROW'

const MISSING_CLI = 'Antigravity CLI is not installed, or Harnu cannot find it on your PATH.'

/** The most launched rows the adapter remembers a folder for: the router's own binding cap. */
export const ANTIGRAVITY_ROWS_CAP = 4096

export function createAntigravityAdapter(deps: AntigravityAdapterDeps = {}): AgentAdapter {
  const log = deps.log ?? ((line: string): void => console.log(line))
  const probeDeps = deps.prober ?? defaultProbeDeps(log)
  const prober = createAntigravityProber(probeDeps)
  const resolveCommand = deps.resolveCommand ?? probeDeps.resolveCommand
  const storeRoot = deps.storeRoot ?? (() => antigravityBrainDir())
  let ctx: AdapterContext | null = null
  /**
   * T545 E5 (plan D-11 (b)): the folder of every row this adapter launched or resumed. `agy` keeps a
   * conversation's folder only in its SQLite, which Harnu never reads, so the listing joins these
   * with the router's bindings. Insertion-ordered for the cap.
   */
  const rows = new Map<string, { cwd: string; startedAt: number; nativeId?: string }>()
  function remember(req: LaunchRequest, nativeId?: string): void {
    rows.delete(req.harnuSessionId)
    rows.set(req.harnuSessionId, {
      cwd: req.cwd,
      startedAt: Date.now(),
      ...(nativeId !== undefined ? { nativeId } : {})
    })
    if (rows.size > ANTIGRAVITY_ROWS_CAP) rows.delete(rows.keys().next().value as string)
  }
  /**
   * The conversations Harnu bound to a row this adapter launched. A row keeps its id once a binding
   * named it: the router drops the binding when the row migrates, and the row must stay listed.
   */
  function owned(): OwnedConversation[] {
    for (const b of ctx?.bindings?.() ?? []) {
      const row = rows.get(b.harnuSessionId)
      if (row) row.nativeId = b.nativeId
    }
    // Kept across restarts by Harnu's own-session ledger; a row of this run (below) wins on the same id.
    const out: OwnedConversation[] = (ctx?.ownSessions?.() ?? []).map((e) => ({
      nativeId: e.nativeId,
      cwd: e.cwd,
      boundAt: e.boundAt
    }))
    for (const row of rows.values()) {
      if (row.nativeId !== undefined) {
        out.push({ nativeId: row.nativeId, cwd: row.cwd, boundAt: row.startedAt })
      }
    }
    return out
  }

  /**
   * The spec for one launch, or a throw before anything starts. The probe runs first so a flag the
   * installed `agy` dropped refuses its capability (spec §5.11 layer 1).
   */
  async function spec(start: AntigravitySessionStart, req: LaunchRequest): Promise<ProcessSpec> {
    const command = await resolveCommand()
    if (!command) throw new Error(MISSING_CLI)
    const manifest = await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    if (start.kind === 'resume' && !manifest.resume) {
      throw new Error(
        'This Antigravity CLI cannot resume a conversation: its help no longer lists --conversation'
      )
    }
    if (req.posture && !manifest.launch.postures.includes(req.posture)) {
      throw new Error(`Antigravity CLI has no "${req.posture}" posture`)
    }
    if (req.effort && !manifest.launch.effort) {
      throw new Error('This Antigravity CLI takes no effort')
    }
    const args = antigravityLaunchArgs(start, req)
    return {
      command,
      args,
      cwd: req.cwd,
      env: { [ANTIGRAVITY_ROW_ENV]: req.harnuSessionId },
      secretEnv: []
    }
  }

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
    /** The returned-id path (ADR-0028 §2, E1): the row binds when the first hook posts the id. */
    async launch(req): Promise<LaunchResult> {
      const s = await spec({ kind: 'new' }, req)
      remember(req)
      ctx?.emit({
        ref: { harnuSessionId: req.harnuSessionId },
        at: Date.now(),
        type: 'session.started',
        provider: ANTIGRAVITY_PROVIDER_ID,
        cwd: req.cwd,
        // `--prompt-interactive` submitted it at spawn: "no signal" counts from now (plan D-3, D-4).
        ...(req.prompt ? { promptSubmitted: true as const } : {})
      })
      return { spec: s }
    },
    /** The id is named at launch, so the row binds now, like a minted id. */
    async resume(req): Promise<LaunchResult> {
      const s = await spec({ kind: 'resume', nativeId: req.nativeId }, req)
      remember(req, req.nativeId)
      if (ctx) {
        const ref = { harnuSessionId: req.harnuSessionId, nativeId: req.nativeId }
        const at = Date.now()
        const events: AdapterEvent[] = [
          { ref, at, type: 'session.started', provider: ANTIGRAVITY_PROVIDER_ID, cwd: req.cwd },
          {
            ref,
            at,
            type: 'identity.bound',
            harnuSessionId: req.harnuSessionId,
            nativeId: req.nativeId
          }
        ]
        for (const ev of events) ctx.emit(ev)
      }
      return { spec: s, nativeId: req.nativeId }
    },
    /**
     * Harnu's own bound conversations only (`externalSessions: 'none'`, plan D-11 (b)). A missing
     * store lists none; a store Harnu cannot read rejects, so the fleet keeps what it showed.
     */
    listSessions(req) {
      return listAntigravitySessions(storeRoot(), owned(), req)
    },
    /** One `stat` of `brain/<id>/`; never the SQLite. */
    async sessionExists(ref): Promise<boolean | 'unknown'> {
      return ref.nativeId === undefined
        ? false
        : antigravitySessionExists(storeRoot(), ref.nativeId)
    },
    async release(ref): Promise<void> {
      if (ref.harnuSessionId !== undefined) rows.delete(ref.harnuSessionId)
    }
  }
}
