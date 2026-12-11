/**
 * The PTY host's door to an agent client other than Claude Code (T545 D1). Provider-neutral: it
 * reaches the adapter through the registry, never a provider directory (ADR-0028 §1).
 *
 * It refuses a client the experimental-clients flag leaves off before any adapter is asked, mints
 * the session id Harnu launches the client under (ADR-0028 §2), and warns when the repository
 * switches every hook off. Copilot then runs no hook of Harnu's, so no approval can reach the
 * Inbox. The PTY host spawns the returned spec; nothing here spawns (P11).
 */
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LaunchRequest, Posture, ProcessSpec, ProviderId } from '../shared/agent-adapter'
import { adapterExists, adapterFor, clientInfos, launchCatalogFor } from './adapter-registry'
import { isClientEnabled } from './experimental-clients'
import { resolveClientLaunchConfig } from './claude-config'
import { tokenizeArgs } from './claude-args'
import {
  catalogRows,
  dropGatedOff,
  resolveLaunchPosture,
  type ClientLaunchConfig,
  type LaunchCatalog
} from '../shared/client-settings'
import { capabilityGates, type CapabilityGates } from '../shared/capability-gates'

export type AgentLaunchErrorCode = 'CLIENT_DISABLED' | 'UNKNOWN_PROVIDER' | 'NO_RESUME'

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
  model?: string
  effort?: string
  posture?: Posture
  /** T545 D3: a new session's first prompt (ignored on a resume). */
  prompt?: string
  /** T545 D5: a one-shot override of the client's launch options (the New session dialog). */
  options?: unknown
}

/** A client's saved launch defaults for one launch (T545 D5, D-2). */
export interface LaunchDefaults {
  catalog: LaunchCatalog
  /** Global ⊕ folder ⊕ the one-shot override, checked against the catalog. */
  resolved: ClientLaunchConfig
  /** The postures the client's manifest lists now. */
  postures: readonly Posture[]
  /** The client's gates now: a saved value whose field is gated off is not launched. */
  gates?: CapabilityGates
}

export interface AgentLaunch {
  spec: ProcessSpec
  nativeId: string
  /** The repository's settings switch every hook off, Harnu's included. */
  hooksDisabledByRepo: boolean
}

export interface AgentLaunchDeps {
  hasAdapter: (provider: ProviderId) => boolean
  isClientEnabled: (provider: ProviderId) => boolean
  adapterFor: typeof adapterFor
  repoDisablesHooks: (cwd: string) => Promise<boolean>
  warn: (message: string) => void
  /** The client's saved launch defaults; absent or null = none. */
  launchDefaults?: (
    provider: ProviderId,
    cwd: string,
    oneShot: unknown
  ) => Promise<LaunchDefaults | null>
}

async function savedLaunchDefaults(
  provider: ProviderId,
  cwd: string,
  oneShot: unknown
): Promise<LaunchDefaults | null> {
  const catalog = launchCatalogFor(provider)
  if (!catalog) return null
  const manifest = clientInfos().find((c) => c.provider === provider)?.manifest
  return {
    catalog,
    resolved: await resolveClientLaunchConfig(provider, catalog, cwd, oneShot),
    postures: manifest?.launch.postures ?? [],
    ...(manifest ? { gates: capabilityGates(manifest) } : {})
  }
}

const DEFAULT_DEPS: AgentLaunchDeps = {
  hasAdapter: adapterExists,
  isClientEnabled,
  adapterFor,
  repoDisablesHooks,
  warn: (m) => console.warn(m),
  launchDefaults: savedLaunchDefaults
}

/** The value of the catalog row standing for a normalized field, when it is text. */
function normalizedText(d: LaunchDefaults, field: 'model' | 'effort'): string | undefined {
  const row = catalogRows(d.catalog).find((r) => r.normalized === field)
  const v = row ? d.resolved[row.key] : undefined
  return typeof v === 'string' && v ? v : undefined
}

/** Model, effort, posture, options and extra arguments from the saved defaults (explicit wins). */
function launchFields(
  opts: AgentLaunchOptions,
  d: LaunchDefaults | null
): Pick<LaunchRequest, 'model' | 'effort' | 'posture' | 'options' | 'extraArgs'> {
  // What the form hides is never launched either (review finding 1).
  if (d?.gates) d = { ...d, resolved: dropGatedOff(d.catalog, d.resolved, d.gates) }
  const rows = d ? catalogRows(d.catalog) : []
  const postureRow = rows.find((r) => r.normalized === 'posture')
  const extraRow = rows.find((r) => r.type === 'extra')
  const model = opts.model || (d && normalizedText(d, 'model'))
  const effort = opts.effort || (d && normalizedText(d, 'effort'))
  const posture =
    opts.posture ??
    (d && postureRow
      ? resolveLaunchPosture(d.catalog, d.resolved[postureRow.key], d.postures)
      : undefined)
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

export async function resolveAgentLaunch(
  opts: AgentLaunchOptions,
  deps: AgentLaunchDeps = DEFAULT_DEPS
): Promise<AgentLaunch> {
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
  const defaults = deps.launchDefaults
    ? await deps.launchDefaults(opts.provider, opts.cwd, opts.options)
    : null
  const req = {
    harnuSessionId: opts.harnuSessionId,
    cwd: opts.cwd,
    ...launchFields(opts, defaults)
  }
  let nativeId: string
  let spec: ProcessSpec
  if (opts.resumeNativeId) {
    if (!adapter.resume) {
      throw new AgentLaunchError('NO_RESUME', `${adapter.displayName} cannot resume a session`)
    }
    nativeId = opts.resumeNativeId
    spec = (await adapter.resume({ ...req, nativeId })).spec
  } else {
    nativeId = randomUUID()
    spec = (
      await adapter.launch({ ...req, nativeId, ...(opts.prompt ? { prompt: opts.prompt } : {}) })
    ).spec
  }
  const hooksDisabledByRepo = await deps.repoDisablesHooks(opts.cwd)
  if (hooksDisabledByRepo) {
    deps.warn(
      `[agent-launch] ${opts.cwd} sets disableAllHooks: ${adapter.displayName} runs no Harnu hook there, so its tool calls never reach the Approval Inbox.`
    )
  }
  return { spec, nativeId, hooksDisabledByRepo }
}
