/**
 * The PTY host's door to an agent client other than Claude Code (T545 D1). Provider-neutral: it
 * reaches the adapter through the registry, never a provider directory (ADR-0028 §1).
 *
 * It refuses a client the experimental-clients flag leaves off before any adapter is asked, mints
 * the session id Harnu launches the client under (ADR-0028 §2) — or, for a client that returns its
 * own id (T545 E1, `mintsSessionId: false`), mints nothing: that row binds when its first hook posts
 * the id — and warns when the repository
 * switches every hook off. Copilot then runs no hook of Harnu's, so no approval can reach the
 * Inbox. The PTY host spawns the returned spec; nothing here spawns (P11).
 *
 * A returned-id client may also learn its id inside `launch`, from its own handshake (T545 F3), so the
 * router's buffer is armed before `launch` runs and disarmed if it throws.
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  AgentAdapter,
  CapabilityManifest,
  LaunchRequest,
  LaunchResult,
  Posture,
  ProcessSpec,
  ProviderId
} from '../shared/agent-adapter'
import {
  adapterExists,
  adapterFor,
  clientInfos,
  declaresInstructionInjection,
  launchCatalogFor,
  mintsSessionIdFor,
  probeManifest,
  registersMcpAtLaunch,
  unsupportedReason
} from './adapter-registry'
import { cancelAdapterLaunch, noteAdapterLaunch, releaseAdapterSession } from './adapter-router'
import { isClientEnabled } from './experimental-clients'
import { resolveClientLaunchConfig } from './claude-config'
import { tokenizeArgs } from './claude-args'
import {
  catalogRows,
  dropForStart,
  dropGatedOff,
  resolveLaunchPosture,
  type ClientLaunchConfig,
  type LaunchCatalog,
  type LaunchRow,
  type NormalizedField
} from '../shared/client-settings'
import { capabilityGates, type CapabilityGates } from '../shared/capability-gates'

export type AgentLaunchErrorCode =
  | 'CLIENT_UNSUPPORTED_HERE'
  | 'CLIENT_DISABLED'
  | 'UNKNOWN_PROVIDER'
  | 'NO_RESUME'
  | 'NO_FORK'
  | 'POSTURE_UNSURE'

export class AgentLaunchError extends Error {
  constructor(
    readonly code: AgentLaunchErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'AgentLaunchError'
  }
}

export interface AgentLaunchOptions {
  provider: ProviderId
  cwd: string
  harnuSessionId: string
  /** Resume this native session instead of starting a new one. */
  resumeNativeId?: string
  /** T545 F5: start with a copy of this native session, which stays as it is. */
  forkFromNativeId?: string
  model?: string
  effort?: string
  posture?: Posture
  /**
   * T545 D3: a new session's first prompt. On a resume it reaches the adapter too (T545 E3), which
   * decides: Copilot ignores it, Antigravity refuses it (`RESUME_PROMPT_UNSUPPORTED`).
   */
  prompt?: string
  /** T545 D5: a one-shot override of the client's launch options (the New session dialog). */
  options?: unknown
  /** T545 F8: an agent asked for this session, so a saved choice that is the operator's alone stays out. */
  startedByAgent?: boolean
  /** T545 stp-11: this is the one start Harnu makes for an agent's request (`agent-start.ts`). */
  unattended?: boolean
  /**
   * T545 D7: write the config that lets this session read its own messages, for the session's address
   * (`provider:nativeId`), and return its path; undefined when it cannot (the control server is off).
   * Passed only for a session Harnu starts for an agent.
   */
  messageTool?: (address: string) => Promise<string | undefined>
  /**
   * T545 E8: Harnu's instructions for the session ('' = none), built from the client's own text when it
   * brings one (`AgentAdapter.environmentDoc`). Read and forwarded only when the client's manifest
   * says `instructionInjection: 'append'`, so no other client's launch asks for it; on a resume, only
   * for a client that takes them then too (`AgentAdapter.instructionsOnResume`).
   */
  instructions?: (clientDoc?: AgentAdapter['environmentDoc']) => string | Promise<string>
  /** T545 F5: Harnu's MCP server for this one session, or none. Asked only for a client that takes it. */
  mcp?: () => Promise<LaunchRequest['mcp']>
  /**
   * BUG-24: asked once, if this launch fails: whether no other launch or live PTY holds the row. False
   * leaves what the adapter and the router hold for it, which is the other one's. Absent: true.
   */
  endsRow?: () => boolean
}

/** A client's saved launch defaults for one launch (T545 D5, D-2). */
export interface LaunchDefaults {
  catalog: LaunchCatalog
  /** Global ⊕ folder ⊕ the one-shot override, checked against the catalog. */
  resolved: ClientLaunchConfig
  /** The postures the client's manifest lists now. Null: it could not be probed, so nobody knows. */
  postures: readonly Posture[] | null
  /** The client's gates now: a saved value whose field is gated off is not launched. */
  gates?: CapabilityGates
}

export interface AgentLaunch {
  spec: ProcessSpec
  /**
   * The native id the session runs under. Null for a new session of a client that returns its own
   * id in its first hook (T545 E1): the row is bound when that posts it (`identity.bound`). A client
   * that learned its id inside `launch` returns it here (T545 F3).
   */
  nativeId: string | null
  /** The repository's settings switch every hook off, Harnu's included. */
  hooksDisabledByRepo: boolean
  /** T545 D7: the session was launched with Harnu's message tool. */
  messageTool: boolean
}

export interface AgentLaunchDeps {
  hasAdapter: (provider: ProviderId) => boolean
  isClientEnabled: (provider: ProviderId) => boolean
  adapterFor: typeof adapterFor
  repoDisablesHooks: (cwd: string) => Promise<boolean>
  warn: (message: string) => void
  /** T545 E1: whether Harnu mints the client's session id (absent: it does). */
  mintsSessionId?: (provider: ProviderId) => boolean
  /** T545 F3: a new launch of a returned-id client is about to run: hold its early events. */
  noteLaunch?: (provider: ProviderId, harnuSessionId: string) => void
  /** T545 F3: that launch threw: the row awaits nothing. */
  cancelLaunch?: (provider: ProviderId, harnuSessionId: string) => void
  /** T545 F3: a launch or resume threw: the adapter lets go of what it acquired for the row. */
  releaseLaunch?: (provider: ProviderId, harnuSessionId: string) => void
  /** T545 D7: whether the client's manifest (probed) says it can receive a message. */
  receivesMessages?: (provider: ProviderId) => boolean | Promise<boolean>
  /** T545 E8: whether the client's manifest (probed) says it takes appended instructions. */
  injectsInstructions?: (provider: ProviderId) => boolean | Promise<boolean>
  /** T545 E8: whether the client can take instructions at all, whatever it takes now. */
  declaresInjection?: (provider: ProviderId) => boolean
  /** T545 F5: whether the client's manifest takes Harnu's MCP server at launch (absent: it does not). */
  registersMcp?: (provider: ProviderId) => boolean
  /** The client's saved launch defaults; absent or null = none. */
  launchDefaults?: (
    provider: ProviderId,
    cwd: string,
    oneShot: unknown,
    /** T545 stp-11: for a session an agent started. */
    byAgent: boolean
  ) => Promise<LaunchDefaults | null>
}

async function savedLaunchDefaults(
  provider: ProviderId,
  cwd: string,
  oneShot: unknown,
  byAgent: boolean
): Promise<LaunchDefaults | null> {
  const catalog = launchCatalogFor(provider)
  if (!catalog) return null
  const resolved = await resolveClientLaunchConfig(provider, catalog, cwd, oneShot, byAgent)
  // T545 F8: Harnu's first seconds have no manifest yet, and a saved choice must not be left out then.
  const manifest = Object.keys(resolved).length > 0 ? await manifestFor(provider) : null
  return {
    catalog,
    resolved,
    postures: manifest?.launch.postures ?? null,
    ...(manifest ? { gates: capabilityGates(manifest) } : {})
  }
}

/**
 * The client's probed manifest. Before the boot-time warm probe has run there is none yet, so this
 * probes once (cached per CLI version): otherwise a session started in Harnu's first seconds would
 * launch without what the manifest grants, and stay that way for its whole life.
 */
async function manifestFor(provider: ProviderId): Promise<CapabilityManifest | null> {
  const kept = clientInfos().find((c) => c.provider === provider)?.manifest
  return kept ?? (await probeManifest(provider).catch(() => null))
}

/** T545 D7: the probed manifest's `receivesMessages`. */
export async function manifestReceivesMessages(provider: ProviderId): Promise<boolean> {
  return (await manifestFor(provider))?.receivesMessages === true
}

/**
 * T545 E8: whether the client takes Harnu's environment doc now. Asked of a fresh probe, never the
 * kept manifest: what Antigravity takes follows its hook group, which the operator can switch between
 * two launches. A client that declares no injection is not probed.
 */
export async function manifestInjectsInstructions(provider: ProviderId): Promise<boolean> {
  if (!declaresInstructionInjection(provider)) return false
  const manifest = await probeManifest(provider).catch(() => null)
  return manifest?.instructionInjection === 'append'
}

const DEFAULT_DEPS: AgentLaunchDeps = {
  hasAdapter: adapterExists,
  isClientEnabled,
  adapterFor,
  repoDisablesHooks,
  warn: (m) => console.warn(m),
  mintsSessionId: mintsSessionIdFor,
  noteLaunch: noteAdapterLaunch,
  cancelLaunch: cancelAdapterLaunch,
  releaseLaunch: (provider, harnuSessionId) =>
    releaseAdapterSession(provider, { harnuSessionId }, 'stop'),
  receivesMessages: manifestReceivesMessages,
  injectsInstructions: manifestInjectsInstructions,
  declaresInjection: declaresInstructionInjection,
  registersMcp: registersMcpAtLaunch,
  launchDefaults: savedLaunchDefaults
}

/** The value of the catalog row standing for a normalized field, when it is text. */
function normalizedText(d: LaunchDefaults, field: 'model' | 'effort'): string | undefined {
  const row = catalogRows(d.catalog).find((r) => r.normalized === field)
  const v = row ? d.resolved[row.key] : undefined
  return typeof v === 'string' && v ? v : undefined
}

/**
 * The saved posture, when the client has it now. A session never starts without it while nobody knows
 * whether the client has it, nor without a saved Read only at all (T545 F8): it could do more then than
 * the operator chose.
 */
function savedPosture(d: LaunchDefaults, row: LaunchRow, client: string): Posture | undefined {
  const value = d.resolved[row.key]
  if (value === undefined) return undefined
  if (d.postures === null) {
    throw new AgentLaunchError(
      'POSTURE_UNSURE',
      `Harnu could not find out what ${client} can do, so it did not start the session without the posture you chose. Try again.`
    )
  }
  const posture = resolveLaunchPosture(d.catalog, value, d.postures)
  if (!posture && row.options?.find((o) => o.value === value)?.posture === 'read-only') {
    throw new AgentLaunchError(
      'POSTURE_UNSURE',
      `Harnu cannot start this version of ${client} read-only, as you chose, so it did not start the session. A newer Harnu may know it.`
    )
  }
  return posture
}

/** Model, effort, posture, options and extra arguments from the saved defaults (explicit wins). */
function launchFields(
  opts: AgentLaunchOptions,
  d: LaunchDefaults | null,
  client: string
): Pick<LaunchRequest, 'model' | 'effort' | 'posture' | 'options' | 'extraArgs'> {
  // What the form hides is never launched either (review finding 1).
  if (d?.gates) d = { ...d, resolved: dropGatedOff(d.catalog, d.resolved, d.gates) }
  const fresh = opts.resumeNativeId === undefined && opts.forkFromNativeId === undefined
  if (d) {
    const byAgent = opts.startedByAgent === true
    d = { ...d, resolved: dropForStart(d.catalog, d.resolved, { fresh, byAgent }) }
  }
  const rows = d ? catalogRows(d.catalog) : []
  const postureRow = rows.find((r) => r.normalized === 'posture')
  const extraRow = rows.find((r) => r.type === 'extra')
  // A row that is opened again names once more what it was started with. A client that keeps that itself
  // has a newer one when the operator changed it in the terminal.
  const asked = (field: NormalizedField): boolean =>
    fresh || !rows.some((r) => r.normalized === field && r.newOnly)
  const model = (asked('model') && opts.model) || (d && normalizedText(d, 'model'))
  const effort = (asked('effort') && opts.effort) || (d && normalizedText(d, 'effort'))
  const posture =
    (asked('posture') && opts.posture) || (d && postureRow && savedPosture(d, postureRow, client))
  const extra = d && extraRow ? d.resolved[extraRow.key] : undefined
  const extraArgs = typeof extra === 'string' ? tokenizeArgs(extra) : []
  const options = d ? { ...d.resolved } : {}
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(posture ? { posture } : {}),
    ...(Object.keys(options).length ? { options } : {}),
    ...(extraArgs.length ? { extraArgs } : {})
  }
}

/** The repository settings files that can carry `disableAllHooks` (`copilot help config`). */
const HOOK_SWITCH_FILES = [
  '.github/copilot/settings.json',
  '.github/copilot/settings.local.json',
  '.claude/settings.json'
]

/** Whether a settings file in `cwd` sets `disableAllHooks: true`. Async and tolerant. */
export async function repoDisablesHooks(cwd: string): Promise<boolean> {
  for (const rel of HOOK_SWITCH_FILES) {
    try {
      const doc = JSON.parse(await readFile(join(cwd, rel), 'utf8')) as unknown
      if (
        doc &&
        typeof doc === 'object' &&
        (doc as { disableAllHooks?: unknown }).disableAllHooks === true
      ) {
        return true
      }
    } catch {
      // Missing or unreadable: it switches nothing off.
    }
  }
  return false
}

/** BUG-43: throw when `provider` does not run on this system, before anything is started or written. */
export function assertClientRunsHere(provider: ProviderId): void {
  const reason = unsupportedReason(provider)
  if (reason !== null) throw new AgentLaunchError('CLIENT_UNSUPPORTED_HERE', `${reason}.`)
}

export async function resolveAgentLaunch(
  opts: AgentLaunchOptions,
  deps: AgentLaunchDeps = DEFAULT_DEPS
): Promise<AgentLaunch> {
  assertClientRunsHere(opts.provider)
  if (!deps.hasAdapter(opts.provider)) {
    throw new AgentLaunchError('UNKNOWN_PROVIDER', `Harnu has no adapter for "${opts.provider}"`)
  }
  if (!deps.isClientEnabled(opts.provider)) {
    throw new AgentLaunchError(
      'CLIENT_DISABLED',
      `The experimental client "${opts.provider}" is off. Turn it on with experimentalClients in Harnu's settings.json.`
    )
  }
  const adapter = deps.adapterFor(opts.provider)
  let nativeId: string | null
  let configPath: string | undefined
  let hooksDisabledByRepo: boolean
  let result: LaunchResult
  /** The router's buffer waits for this launch. */
  let armed = false
  // T545 F3: whatever throws from here on, the adapter lets go of what it holds for the row.
  try {
    const defaults = deps.launchDefaults
      ? await deps.launchDefaults(
          opts.provider,
          opts.cwd,
          opts.options,
          opts.startedByAgent === true
        )
      : null
    if (opts.resumeNativeId && !adapter.resume) {
      throw new AgentLaunchError('NO_RESUME', `${adapter.displayName} cannot resume a session`)
    }
    // T545 E8: a resume gets no doc where the client already holds it in the conversation.
    const offer =
      opts.resumeNativeId && adapter.instructionsOnResume !== true ? undefined : opts.instructions
    const takes = offer !== undefined && (await deps.injectsInstructions?.(opts.provider)) === true
    const compose = async (): Promise<string> => (await offer?.(adapter.environmentDoc)) ?? ''
    const instructions = takes ? await compose() : ''
    // A client that could take the doc but cannot now (its hook group is off) is told, so the session
    // says what it misses. With the setting off there is no doc to miss.
    const withheld =
      !takes && deps.declaresInjection?.(opts.provider) === true && (await compose()) !== ''
    const mcp = deps.registersMcp?.(opts.provider) ? await opts.mcp?.() : undefined
    // T545 stp-11: opened again or copied, a session has a person there. So has an agent's request that
    // the operator starts with a click.
    const fresh = opts.resumeNativeId === undefined && opts.forkFromNativeId === undefined
    const unattended = fresh && opts.startedByAgent === true && opts.unattended === true
    const askedByAgent = fresh && opts.startedByAgent === true && !unattended
    const req = {
      harnuSessionId: opts.harnuSessionId,
      cwd: opts.cwd,
      ...launchFields(opts, defaults, adapter.displayName),
      ...(unattended ? { unattended: true as const } : {}),
      ...(askedByAgent ? { askedByAgent: true as const } : {}),
      ...(instructions ? { instructions } : {}),
      ...(withheld ? { instructionsWithheld: true as const } : {}),
      ...(mcp ? { mcp } : {})
    }
    const { forkFromNativeId } = opts
    if (forkFromNativeId && !adapter.fork) {
      throw new AgentLaunchError('NO_FORK', `${adapter.displayName} cannot fork a session`)
    }
    const mints = deps.mintsSessionId?.(opts.provider) ?? true
    // T545 E1: a client that returns its own id starts a new session under none; the row binds later.
    nativeId = opts.resumeNativeId ?? (mints ? randomUUID() : null)
    // T545 D7: the credential names the session, so it is written once the native id is known. A new
    // session of a returned-id client has no address yet, so it starts without the tool. A client that
    // takes Harnu's server at launch reads with that server's key and gets no file (T545 F10).
    configPath =
      nativeId !== null &&
      opts.messageTool &&
      !deps.registersMcp?.(opts.provider) &&
      (await deps.receivesMessages?.(opts.provider))
        ? await opts.messageTool(`${opts.provider}:${nativeId}`)
        : undefined
    const withTool = configPath ? { ...req, messageTool: { configPath } } : req
    // Read before the adapter is called: it says what the row is as it launches it, and the PTY host
    // takes the launch as the row's only when this returns. No file read may sit between the two.
    hooksDisabledByRepo = await deps.repoDisablesHooks(opts.cwd)
    if (opts.resumeNativeId && adapter.resume) {
      result = await adapter.resume({
        ...withTool,
        nativeId: opts.resumeNativeId,
        ...(opts.prompt ? { prompt: opts.prompt } : {})
      })
    } else {
      // T545 F3: armed first, since an event can race the handshake `launch` waits for.
      if (nativeId === null) {
        armed = true
        deps.noteLaunch?.(opts.provider, opts.harnuSessionId)
      }
      const started = {
        ...withTool,
        ...(nativeId !== null ? { nativeId } : {}),
        ...(opts.prompt ? { prompt: opts.prompt } : {})
      }
      result =
        forkFromNativeId && adapter.fork
          ? await adapter.fork({ ...started, fromNativeId: forkFromNativeId })
          : await adapter.launch(started)
    }
  } catch (err) {
    if (opts.endsRow?.() ?? true) {
      if (armed) deps.cancelLaunch?.(opts.provider, opts.harnuSessionId)
      deps.releaseLaunch?.(opts.provider, opts.harnuSessionId)
    }
    throw err
  }
  if (hooksDisabledByRepo) {
    deps.warn(
      `[agent-launch] ${opts.cwd} sets disableAllHooks: ${adapter.displayName} runs no Harnu hook there, so its tool calls never reach the Approval Inbox.`
    )
  }
  return {
    spec: result.spec,
    // Minted and resumed launches keep the id Harnu named; a returned-id one may bring its own.
    nativeId: nativeId ?? result.nativeId ?? null,
    hooksDisabledByRepo,
    messageTool: configPath !== undefined
  }
}
