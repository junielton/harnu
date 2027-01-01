/**
 * Choosing the client a new session runs on (T545 D4, spec §5.14, D-8).
 *
 * The New session dialog preselects the folder's last-used client, else the folder's default client
 * (the Startup dialog's `client`), else the default client, each only while it is enabled. The
 * last-used choice is a per-folder map in `localStorage`. A client's chip lists what it lacks, read
 * from its gates, in the order Settings → Clients draws its capability matrix.
 */
import type { ClientInfo, ProviderId } from '../../../shared/agent-adapter'
import type { CapabilityGates, Gate } from '../../../shared/capability-gates'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/** Per-folder last-used client: `{ [folderPath]: providerId }`. */
export const LAST_CLIENT_KEY = 'om2tab.lastClient'

/** The provider id rule of `parseSessionId`. */
const PROVIDER_RE = /^[a-z][a-z0-9-]*$/

/**
 * The capabilities an operator sees differ between clients, in display order. Settings → Clients
 * draws one matrix row per entry; a chip's hover lists the ones that are off. Labels live under
 * `clients.feature.<key>`.
 */
export const CLIENT_FEATURES = [
  'approvalInbox',
  'fork',
  'resume',
  'usagePanels',
  'observeWorker',
  'actWorker',
  'messageSession',
  'orchestratorGuard',
  'environmentDoc',
  'mcpVerbs',
  'activeElsewhere'
] as const satisfies readonly (keyof CapabilityGates)[]

export type ClientFeature = (typeof CLIENT_FEATURES)[number]

/**
 * Whether a client can be preselected or started now. Another client counts only once its check
 * says installed: one not checked yet (`installed: null`) is not ready, as the client menu treats
 * it. The default client has no version check of its own and reads `null` until its manifest loads,
 * so it counts unless that manifest says it is not installed.
 */
export function isPickableClient(c: Pick<ClientInfo, 'provider' | 'installed'>): boolean {
  if (c.provider === DEFAULT_SESSION_PROVIDER) return c.installed !== false
  return c.installed === true
}

/** Why a client cannot start on this system (BUG-43), in the operator's language, or null. */
export function unsupportedText(
  c: Pick<ClientInfo, 'displayName' | 'unsupportedHere'> | undefined,
  t: (key: string, params: Record<string, unknown>) => string
): string | null {
  return c?.unsupportedHere
    ? t('clients.unsupportedHere', { client: c.displayName, system: c.unsupportedHere })
    : null
}

/**
 * The clients no automation can run on by design (T545 F9): a sandbox holds back what a client's
 * commands do, but is no exact list of read-only tools, whatever a check of the installed CLI finds.
 */
export function withoutAutomations<C extends Pick<ClientInfo, 'manifest'>>(
  enabled: readonly C[]
): C[] {
  return enabled.filter((c) => c.manifest?.toolRestriction === 'sandbox')
}

/** The client to preselect for `folder`: last-used, then the folder default, then the default (or the first in `enabled` when the default is not in it). */
export function preselectClient(
  folder: string,
  enabled: readonly ProviderId[],
  lastUsed: Readonly<Record<string, ProviderId>>,
  folderDefault?: ProviderId
): ProviderId {
  const last = lastUsed[folder]
  if (last && enabled.includes(last)) return last
  if (folderDefault && enabled.includes(folderDefault)) return folderDefault
  // The default client, unless it cannot run here (not installed): then the first one that can.
  if (enabled.length === 0 || enabled.includes(DEFAULT_SESSION_PROVIDER)) {
    return DEFAULT_SESSION_PROVIDER
  }
  return enabled[0]
}

/** The remembered last-used clients; anything malformed reads as nothing remembered. */
export function readLastClients(storage: Storage = localStorage): Record<string, ProviderId> {
  let parsed: unknown
  try {
    parsed = JSON.parse(storage.getItem(LAST_CLIENT_KEY) ?? '{}')
  } catch {
    return {}
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const out: Record<string, ProviderId> = {}
  for (const [folder, id] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof id === 'string' && PROVIDER_RE.test(id)) out[folder] = id
  }
  return out
}

/** Remember `provider` as `folder`'s last-used client. A storage failure is not an error. */
export function rememberClient(
  folder: string,
  provider: ProviderId,
  storage: Storage = localStorage
): void {
  try {
    storage.setItem(
      LAST_CLIENT_KEY,
      JSON.stringify({ ...readLastClients(storage), [folder]: provider })
    )
  } catch {
    // A full or blocked storage only costs the preselection.
  }
}

/**
 * The sidebar's client icon title for a row (design.md §6 "Client icon"): null for the default
 * client, "{client} · Experimental" for an experimental one, else the client's name.
 */
export function clientIconTitle(
  provider: ProviderId | undefined,
  info: Pick<ClientInfo, 'displayName' | 'experimental'> | undefined,
  t: (key: string, params?: Record<string, unknown>) => string
): string | null {
  if (provider === undefined || provider === DEFAULT_SESSION_PROVIDER) return null
  const name = info?.displayName ?? provider
  return info?.experimental === false ? name : t('clients.icon.title', { client: name })
}

/** The labels of the features `gates` turns off, in {@link CLIENT_FEATURES} order. */
export function missingFeatures(
  gates: CapabilityGates,
  t: (key: string) => string,
  provider: string = DEFAULT_SESSION_PROVIDER
): string[] {
  // T545 stp-18: Claude's approvals are always asked in Claude's own UI, so its chip does not list the
  // Approval Inbox as missing (the same exception as the preview's limits line, `sessionLimits`);
  // the Settings → Clients matrix still shows it.
  return CLIENT_FEATURES.filter(
    (k) =>
      !(gates[k] as Gate).on && !(k === 'approvalInbox' && provider === DEFAULT_SESSION_PROVIDER)
  ).map((k) => t(`clients.feature.${k}`))
}

/**
 * Enabled clients that declare a config file, the default client first (T545 D5). Two or more and
 * the config tab is "Client config", with a chip per client; one and it is "Claude config".
 */
export function configurableClients<
  T extends Pick<ClientInfo, 'provider' | 'enabled' | 'settings'>
>(infos: readonly T[]): T[] {
  return infos
    .filter((c) => c.enabled && (c.settings?.config?.files.length ?? 0) > 0)
    .sort((a, b) =>
      a.provider === DEFAULT_SESSION_PROVIDER ? -1 : b.provider === DEFAULT_SESSION_PROVIDER ? 1 : 0
    )
}
