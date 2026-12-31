/**
 * The Antigravity CLI adapter (T545 E2, ADR-0028 and its Antigravity column, the A6 study and the
 * E0 probes of 1.5.30). Experimental: with the flag off the registry only lists it (T545 E7), and
 * builds the adapter only while `experimentalClients` names `antigravity`
 * (`../../experimental-clients.ts`), so with the flag off nothing here reads or writes `~/.gemini`.
 *
 * Like every adapter it returns process specs and never spawns (P11). E2 brought the contract and
 * the probed manifest; E3 launches and resumes (`launch-args.ts`). Hooks and approvals land in E4,
 * listing and liveness in E5; until then the manifest claims nothing that is not wired (the D1 rule).
 * E8: Harnu's environment doc waits here, in memory, for the row's first `SessionStart`. The text is
 * Antigravity's own (`docs/harnu-features-antigravity.md`): Claude's describes verbs and commands an
 * `agy` session does not have, and `agy` 1.6.2 kept only its first 48,692 characters.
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
  ClientHookFile,
  ClientStatics,
  LaunchRequest,
  LaunchResult,
  ProcessSpec
} from '../../../shared/agent-adapter'
import rawEnvironmentDoc from '../../../../docs/harnu-features-antigravity.md?raw'
import { homedir } from 'node:os'
import { sep } from 'node:path'
import { providerProbeStore } from '../probe-store'
import { adapterOwner, withOwner } from '../../monitor/stall-owner'
import { agyBinaryStamp, readAgyVersion, resolveAgyPath, runAgy } from './cli'
import { ANTIGRAVITY_TESTED_RANGE } from './contract/contract'
import { compareAntigravityVersions } from './version'
import { ANTIGRAVITY_PROVIDER_ID } from './provider-id'
import { antigravityBrainDir } from './paths'
import { ANTIGRAVITY_LAUNCH_CATALOG } from './launch-catalog'
import { antigravityConfigDescriptor } from './config-descriptor'
import {
  antigravitySessionExists,
  createConversationIndex,
  listAntigravitySessions,
  type OwnedConversation
} from './session-store'
import { createAntigravityProber, type AntigravityProbeDeps, type ManifestDefaults } from './probe'
import {
  ANTIGRAVITY_POSTURES,
  antigravityLaunchArgs,
  type AntigravitySessionStart
} from './launch-args'
import { ANTIGRAVITY_ROW_ENV } from './hook-script'
import type { HookSource } from '../../hook-source'
import {
  antigravityInjectReply,
  antigravityUnreadableReply,
  checkAntigravityShape,
  createAntigravityHookFold,
  normalizeAntigravityHook,
  objectOf,
  serializeAntigravityDecision
} from './hook-events'
import {
  antigravityHookEnv,
  antigravityScriptPath,
  prepareAntigravityHooks,
  removeAntigravityHooks,
  type AntigravityHookDeps
} from './hook-launch'
import { HARNU_ANTIGRAVITY_ENDPOINT_ENV } from './hook-script'
import {
  checkHarnuGroup,
  unwritableReason,
  windowsHookArgv,
  type HookGroupState
} from './hook-file'
import { createHookCheck, runHookOnce, type HookCheckState } from './hook-check'
import { createUnreadableNotice } from './unreadable-notice'

export { ANTIGRAVITY_PROVIDER_ID } from './provider-id'
export { ANTIGRAVITY_ROW_ENV } from './hook-script'

/** The vendor's installer (antigravity.google, read 2026-12-21): PowerShell on Windows. */
export function antigravityInstallCommand(platform: NodeJS.Platform): string {
  return platform === 'win32'
    ? 'irm https://antigravity.google/cli/install.ps1 | iex'
    : 'curl -fsSL https://antigravity.google/cli/install.sh | bash'
}

/** What the client list says about Antigravity before any probe. */
export const ANTIGRAVITY_CLIENT_STATICS: ClientStatics = {
  displayName: 'Antigravity CLI',
  installCommand: antigravityInstallCommand(process.platform),
  // E0, P-9: the conversation id is named with `--conversation`.
  resumeCommand: 'agy --conversation={id}',
  settings: {
    launch: ANTIGRAVITY_LAUNCH_CATALOG,
    config: antigravityConfigDescriptor()
  },
  // D-13: until docs/dev/windows-check-T545-antigravity.md has been run on Windows.
  unverifiedPlatforms: ['win32']
}

/**
 * M, the "no signal" deadline, counted from the first prompt (T545 E5, plan D-4 (b)).
 *
 * Measured: E4's live check (docs/studies/T545-E4-antigravity-live-check.md, PR #590 at 124a9d21,
 * agy 1.5.30, 2026-12-13) timed ten cold launches from ptyCreate to the first hook at the bridge:
 * min 1987 ms, median 2115 ms, max/p99 2381 ms, no misses. ADR-0028 §5's rule (3 × p99, rounded up
 * to 5 s, floor 5 s) gives 10 s.
 */
export const ANTIGRAVITY_FIRST_EVENT_MS = 10_000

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
  // Harnu's PreToolUse hook gates every call, so the Sentinel can deny through it. On since E4's
  // live check (plan D-7, docs/studies/T545-E4-antigravity-live-check.md). Like `answersApprovals`,
  // `probe()` turns it off while the group is not installed.
  toolCallGate: 'per-call',
  // `SessionStart`'s `injectSteps` (E8), answered by the bridge through Harnu's hook group, so
  // `overrides()` says `none` while the group is not installed.
  instructionInjection: 'append',
  // Harnu's MCP only if E9 runs (plan D-2).
  mcpRegistration: 'none',
  headless: false,
  // PreToolUse through Harnu's hook group (E4). `probe()` turns it off while the group is not
  // installed (missing, switched off, unparseable), since the group is global (plan D-1, D-7).
  answersApprovals: true,
  // Harnu's own rows only: the folder is only in agy's SQLite (E0, P-10, plan D-11).
  externalSessions: 'none',
  receivesMessages: false,
  subagents: 'none',
  // `SessionStart` fires on the first prompt and nothing is written at spawn (A6, E0 P-7), so M
  // counts from the first Enter Harnu writes, or from launch with a prompt on the command line
  // (ADR-0028 §5, plan D-4 (b)). M is measured: see ANTIGRAVITY_FIRST_EVENT_MS.
  liveness: { firstEventMs: ANTIGRAVITY_FIRST_EVENT_MS, countsFrom: 'first-prompt' },
  // The effort flag, and --mode, --dangerously-skip-permissions or (ask) --settings (1.5.30 help).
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
  /**
   * Harnu's hook group (T545 E4). Absent: no hook file is read or written and approvals stay in the
   * client. Only the adapter registry passes the real paths (`defaultAntigravityHookDeps`), so a
   * test never reaches the operator's `~/.gemini`.
   */
  hooks?: AntigravityHookDeps
  /** The home folder shown as `~` in the hooks file's path; the OS's by default. */
  homedir?: () => string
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

const MISSING_CLI = 'Antigravity CLI is not installed, or Harnu cannot find it on your PATH.'

/** The most launched rows the adapter remembers a folder for: the router's own binding cap. */
export const ANTIGRAVITY_ROWS_CAP = 4096

/** The most rows whose environment doc waits for a first prompt (T545 E8). */
export const ANTIGRAVITY_DOCS_CAP = 32

export function createAntigravityAdapter(
  deps: AntigravityAdapterDeps = {}
): AgentAdapter & HookSource {
  const log = deps.log ?? ((line: string): void => console.log(line))
  const probeDeps = deps.prober ?? defaultProbeDeps(log)
  const prober = createAntigravityProber(probeDeps)
  const resolveCommand = deps.resolveCommand ?? probeDeps.resolveCommand
  const storeRoot = deps.storeRoot ?? (() => antigravityBrainDir())
  /** What the last listing found, so the next one asks about less (`session-store.ts`). */
  const index = createConversationIndex()
  let ctx: AdapterContext | null = null
  /**
   * T545 E5 (plan D-11 (b)): the folder of every row this adapter launched or resumed. `agy` keeps a
   * conversation's folder only in its SQLite, which Harnu never reads, so the listing joins these
   * with the router's bindings. Insertion-ordered for the cap.
   */
  const rows = new Map<
    string,
    { cwd: string; startedAt: number; version: string | null; nativeId?: string }
  >()
  /** `version`: the `agy` this row's process runs, which a later probe does not change (T545 E6). */
  function remember(req: LaunchRequest, version: string | null, nativeId?: string): void {
    rows.delete(req.harnuSessionId)
    rows.set(req.harnuSessionId, {
      cwd: req.cwd,
      version,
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
   * T545 E8: Harnu's environment doc for each row still before its first `SessionStart`. In memory
   * only, never logged, insertion-ordered for the cap.
   */
  const docs = new Map<string, string>()
  /** Tell the host a row started without its doc, so that session's hover can say it. */
  function docMissed(row: string): void {
    ctx?.emit({
      ref: { harnuSessionId: row },
      at: Date.now(),
      type: 'session.metadata.updated',
      metadata: { environmentDoc: 'missed' }
    })
  }
  function hold(row: string, doc: string): void {
    docs.set(row, doc)
    if (docs.size <= ANTIGRAVITY_DOCS_CAP) return
    const oldest = docs.keys().next().value as string
    docs.delete(oldest)
    log(`[antigravity] environment doc dropped for ${oldest}: ${ANTIGRAVITY_DOCS_CAP} waiting`)
    docMissed(oldest)
  }
  /**
   * T545 E10: a process started without Harnu's endpoint is never heard from, for its whole life, so
   * its row says approvals are the client's whatever the client claims later.
   */
  function markUnanswerable(row: string, env: ProcessSpec['env']): void {
    if (!deps.hooks || HARNU_ANTIGRAVITY_ENDPOINT_ENV in env!) return
    ctx?.emit({
      ref: { harnuSessionId: row },
      at: Date.now(),
      type: 'session.metadata.updated',
      metadata: { approvals: 'client' }
    })
  }

  const fold = createAntigravityHookFold()
  /** The group's state as last read; Harnu answers approvals only while it is `installed` (D-7). */
  let groupState: HookGroupState | null = null
  /** A new reading; Settings → Clients shows it, so a change is announced (T545 E7). */
  function readGroup(state: HookGroupState): void {
    if (state === groupState) return
    groupState = state
    ctx?.clientChanged?.()
  }
  function tildify(path: string): string {
    const home = (deps.homedir ?? homedir)()
    return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path
  }

  /** The last probe's result, before {@link overrides}: what they are applied to. */
  let lastManifest: CapabilityManifest | null = null
  /** T545 E6: the last `PreToolUse` body could not be read, so its calls are asked in `agy`. */
  let unreadableGate = false

  /** The `agy` version Harnu's hooks were last settled for; undefined before the first time. */
  let settledFor: string | null | undefined
  let settling: Promise<void> = Promise.resolve()

  /**
   * Put Harnu's group in the global `hooks.json` only for an `agy` that reads `{}` as "no decision"
   * (review of #528). Below the tested minimum `{}` denies the call (vendor changelog, 1.5.30), so the
   * group would deny every tool call, outside Harnu too: there it is not installed, and one Harnu left
   * from a newer `agy` is removed. A version Harnu cannot read installs nothing and removes nothing.
   */
  function settleHooks(version: string | null): Promise<void> {
    const hooks = deps.hooks
    if (!hooks) return Promise.resolve()
    settling = settling.then(async () => {
      if (settledFor === version) return
      settledFor = version
      if (version === null) return
      if (hooksFit(version)) {
        readGroup(await prepareAntigravityHooks(hooks, log))
        return
      }
      log(
        `[antigravity] agy ${version} is older than ${ANTIGRAVITY_TESTED_RANGE.min}: no hook group, approvals stay in the client`
      )
      await removeAntigravityHooks(hooks.markerFile).catch((err) =>
        log(`[antigravity] the hook group could not be removed (${String(err)})`)
      )
      readGroup('missing')
    })
    return settling
  }

  /** Whether the group may be used by an `agy` of this version. */
  const hooksFit = (version: string | null): boolean =>
    version !== null && compareAntigravityVersions(version, ANTIGRAVITY_TESTED_RANGE.min) >= 0

  /** Read when used, like every other value of `deps.hooks`. */
  const hookPlatform = (): NodeJS.Platform => deps.hooks?.platform ?? process.platform
  /**
   * T545 E10: on Windows a group can read `installed` while its script never runs, so Harnu claims
   * nothing until the hook has run once (`hook-check.ts`). Elsewhere there is nothing to check.
   */
  const hookCheck = createHookCheck({
    run: (file, args, opts) => (deps.hooks?.run ?? runHookOnce)(file, args, opts),
    settled: () => {
      ctx?.clientChanged?.()
      announce()
    },
    log
  })
  const selfCheck = (): HookCheckState =>
    hookPlatform() === 'win32' ? hookCheck.state() : 'passed'

  /** Start the self-check when one is due; returns at once. `retryNow`: a launch is asking. */
  function checkHook(retryNow: boolean): void {
    if (!deps.hooks || hookPlatform() !== 'win32' || groupState !== 'installed') return
    const argv = windowsHookArgv(
      antigravityScriptPath(deps.hooks),
      'PreToolUse',
      deps.hooks.systemRoot
    )
    if (argv) hookCheck.request(argv, deps.hooks.scriptDir, retryNow)
  }

  /** Why the file's state alone would mislead Settings → Clients, or undefined. */
  function hookProblem(hooks: AntigravityHookDeps): ClientHookFile['problem'] {
    if (groupState === 'installed') {
      const check = selfCheck()
      return check === 'passed' ? undefined : `check-${check}`
    }
    if (groupState === 'missing' && settledFor && !hooksFit(settledFor)) return 'client-too-old'
    if (groupState !== 'missing' && groupState !== 'changed') return undefined
    const reason = unwritableReason(antigravityScriptPath(hooks), hookPlatform(), hooks.systemRoot)
    return reason ?? undefined
  }

  /**
   * What the adapter declares, from a probe result. While Harnu's group is not installed, its script
   * is not known to run, or a gate body cannot be read, approvals go back to the client and nothing
   * gates a call, so the Sentinel cannot deny one either. Without the group, or with a script that
   * failed its check, no reply can carry the environment doc (T545 E8).
   */
  function overrides(m: CapabilityManifest): CapabilityManifest {
    const installed = groupState === 'installed'
    const check = selfCheck()
    if (installed && check === 'passed' && !unreadableGate) return m
    return {
      ...m,
      answersApprovals: false,
      toolCallGate: 'none',
      ...(installed && check !== 'failed' ? {} : { instructionInjection: 'none' as const })
    }
  }

  /** Tell the host the manifest as it is now; before any probe there is none to tell. */
  function announce(): void {
    if (lastManifest) ctx?.manifestChanged?.(overrides(lastManifest))
  }

  const unreadable = createUnreadableNotice({
    ...(deps.hooks ? { dir: deps.hooks.scriptDir } : {}),
    tested: ANTIGRAVITY_MANIFEST_DEFAULTS.testedRange.max,
    log
  })

  /** A body Harnu cannot read belongs to its own folder, else its row's, else the latest row's. */
  function noteUnreadable(event: string, body: Record<string, unknown>): void {
    const ev = objectOf(body.event)
    const named = typeof body.harnuRow === 'string' ? rows.get(body.harnuRow) : undefined
    const cwd = typeof ev?.cwd === 'string' && ev.cwd !== '' ? ev.cwd : undefined
    unreadable.note(
      {
        event,
        field: ev ? (checkAntigravityShape(event, ev) ?? 'conversationId') : 'event',
        version: named?.version ?? null,
        folderPath: cwd ?? named?.cwd ?? [...rows.values()].at(-1)?.cwd ?? null,
        ...(named ? { sessionId: body.harnuRow as string } : {})
      },
      ctx
    )
  }

  async function manifest(): Promise<CapabilityManifest> {
    const m = await prober.probe(ANTIGRAVITY_MANIFEST_DEFAULTS)
    await settleHooks(m.cliVersion)
    lastManifest = m
    // The group as it is now: the operator may have switched it since the last launch (T545 E8).
    if (deps.hooks && hooksFit(m.cliVersion)) {
      readGroup(
        await checkHarnuGroup(
          deps.hooks.hooksFile,
          antigravityScriptPath(deps.hooks),
          deps.hooks.platform,
          deps.hooks.systemRoot
        )
      )
      checkHook(false)
    }
    return overrides(m)
  }

  /**
   * The spec for one launch, or a throw before anything starts. The probe runs first so a flag the
   * installed `agy` dropped refuses its capability (spec §5.11 layer 1).
   */
  async function spec(
    start: AntigravitySessionStart,
    req: LaunchRequest
  ): Promise<{ spec: ProcessSpec; version: string | null }> {
    const command = await resolveCommand()
    if (!command) throw new Error(MISSING_CLI)
    const { manifest: probed, missing } = await prober.probeDetailed(ANTIGRAVITY_MANIFEST_DEFAULTS)
    lastManifest = probed
    let hookEnv: Record<string, string> = {}
    await settleHooks(probed.cliVersion)
    if (deps.hooks && hooksFit(probed.cliVersion)) {
      const h = await antigravityHookEnv(deps.hooks, log)
      readGroup(h.state)
      checkHook(true)
      // No session starts on a pending answer: under a policy that stops the script, one that
      // had the endpoint would be denied every call for life. Without a pass it gets none.
      await hookCheck.wait()
      hookEnv = selfCheck() === 'passed' ? h.env : {}
    }
    // The launch's own synchronous work, named as such (P9). `withOwner` times no further than an
    // `await`, so it wraps this segment and not the async body around it.
    return withOwner(adapterOwner(ANTIGRAVITY_PROVIDER_ID, 'launch'), 'job', () => {
      // A binary replaced in place shows its new version from this launch on (T545 E6).
      announce()
      if (start.kind === 'resume' && !probed.resume) {
        throw new Error(
          'This Antigravity CLI cannot resume a conversation: its help no longer lists --conversation'
        )
      }
      if (req.posture && !probed.launch.postures.includes(req.posture)) {
        throw new Error(`Antigravity CLI has no "${req.posture}" posture`)
      }
      if (req.effort && !probed.launch.effort) {
        throw new Error('This Antigravity CLI takes no effort')
      }
      const args = antigravityLaunchArgs(start, req, {
        standalone: missing !== null && !missing.includes('--no-server')
      })
      return {
        spec: {
          command,
          args,
          cwd: req.cwd,
          env: { [ANTIGRAVITY_ROW_ENV]: req.harnuSessionId, ...hookEnv },
          secretEnv: []
        },
        version: probed.cliVersion
      }
    })
  }

  return {
    id: ANTIGRAVITY_PROVIDER_ID,
    displayName: ANTIGRAVITY_CLIENT_STATICS.displayName,
    environmentDoc: rawEnvironmentDoc.trim(),

    probe(): Promise<CapabilityManifest> {
      return manifest()
    },
    async start(context): Promise<void> {
      ctx = context
      // Only while the client is on: the registry starts no adapter for a client that is off.
      // Not awaited: the version check runs the CLI, and boot waits on no CLI. The probe settles the
      // group for that version, then starts the hook's self-check where one is due (T545 E10).
      settledFor = undefined
      if (deps.hooks) void manifest().catch((err) => log(`[antigravity] ${String(err)}`))
    },
    async dispose(): Promise<void> {
      await unreadable.settle()
      ctx = null
    },
    /** The returned-id path (ADR-0028 §2, E1): the row binds when the first hook posts the id. */
    async launch(req): Promise<LaunchResult> {
      const { spec: s, version } = await spec({ kind: 'new' }, req)
      remember(req, version)
      docs.delete(req.harnuSessionId)
      // The doc can only arrive through the hook: no group, or no bridge to name, and it cannot.
      const reachable = groupState === 'installed' && HARNU_ANTIGRAVITY_ENDPOINT_ENV in s.env!
      if (req.instructions && reachable) hold(req.harnuSessionId, req.instructions)
      ctx?.emit({
        ref: { harnuSessionId: req.harnuSessionId },
        at: Date.now(),
        type: 'session.started',
        provider: ANTIGRAVITY_PROVIDER_ID,
        cwd: req.cwd,
        // `--prompt-interactive` submitted it at spawn: "no signal" counts from now (plan D-3, D-4).
        ...(req.prompt ? { promptSubmitted: true as const } : {})
      })
      // After `session.started`: the host knows the row from there.
      if (req.instructionsWithheld || (req.instructions && !reachable)) {
        docMissed(req.harnuSessionId)
      }
      markUnanswerable(req.harnuSessionId, s.env)
      return { spec: s }
    },
    /** The id is named at launch, so the row binds now, like a minted id. */
    async resume(req): Promise<LaunchResult> {
      const { spec: s, version } = await spec({ kind: 'resume', nativeId: req.nativeId }, req)
      remember(req, version, req.nativeId)
      // `agy` fires no `SessionStart` on a resume (E0, P-9): nothing would take a doc.
      docs.delete(req.harnuSessionId)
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
      markUnanswerable(req.harnuSessionId, s.env)
      return { spec: s, nativeId: req.nativeId }
    },
    hookFile() {
      if (!deps.hooks || groupState === null) return null
      const problem = hookProblem(deps.hooks)
      return {
        path: tildify(deps.hooks.hooksFile),
        state: groupState,
        ...(problem ? { problem } : {})
      }
    },
    foldHook: (input) => fold.fold(input),
    forgetHook: (nativeId) => fold.forget(nativeId),
    /**
     * A `PreToolUse` it cannot read closes the gate until one it can: told before it returns, so the
     * bridge's next question to the operator reads the gate as it is now.
     */
    normalizeHook(event, body) {
      const n = normalizeAntigravityHook(event, body)
      if (n === null) noteUnreadable(event, body)
      if (event === 'PreToolUse' && unreadableGate !== (n === null)) {
        unreadableGate = n === null
        announce()
      }
      return n
    },
    /** T545 E8: the hook's reply proof is a hash made with a key that is never sent. */
    keyedReplyProof: true,
    unreadableReply: antigravityUnreadableReply,
    serializeDecision: serializeAntigravityDecision,
    /** T545 E8: a row's first `SessionStart` takes its environment doc; every other hook gets none. */
    replyTo(n) {
      const row = n.harnuSessionId
      if (n.event !== 'SessionStart' || row === undefined) return null
      const doc = docs.get(row)
      if (doc === undefined) return null
      docs.delete(row)
      log(`[antigravity] environment doc answered to ${row} (${doc.length} chars)`)
      return antigravityInjectReply(doc)
    },
    /**
     * Harnu's own bound conversations only (`externalSessions: 'none'`, plan D-11 (b)). A missing
     * store lists none; a store Harnu cannot read rejects, so the fleet keeps what it showed.
     */
    listSessions(req) {
      return listAntigravitySessions(storeRoot(), owned(), req, process.platform, index)
    },
    /** One `stat` of `brain/<id>/`; never the SQLite. */
    async sessionExists(ref): Promise<boolean | 'unknown'> {
      return ref.nativeId === undefined
        ? false
        : antigravitySessionExists(storeRoot(), ref.nativeId)
    },
    async release(ref): Promise<void> {
      if (ref.harnuSessionId === undefined) return
      rows.delete(ref.harnuSessionId)
      docs.delete(ref.harnuSessionId)
    }
  }
}
