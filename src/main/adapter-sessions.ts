/**
 * Other clients' own sessions in the fleet model (T545 D2, D-1).
 *
 * Claude's sessions come from its transcript reader and the chokidar watcher. A client behind the
 * adapter seam lists its sessions through `AgentAdapter.listSessions`; this source asks each enabled
 * client for its listing and hands the rows to the fleet model, which keeps every provider in its own
 * partition. It runs on a slow timer, on `identity.bound` for that client (a fresh launch lands at
 * once), and on a Rescan. One refresh per provider is in flight at a time.
 *
 * The rows point no reader at the client's own log: `fullPath` stays empty and the transcript fields
 * keep their neutral defaults, so the preview, the digest and the transcript-truth readers, which all
 * parse Claude's JSONL, never read another client's file (Review Focus 5).
 */
import type { CapabilityManifest, ProviderId, SessionSummary } from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import { capabilityGates } from '../shared/capability-gates'
import type { FleetSessionEntry } from './fleet-model-core'
import { adapterOwner, withOwner } from './monitor/stall-owner'

/** How often the listing is refreshed with nothing else asking. */
export const ADAPTER_SESSIONS_INTERVAL_MS = 30_000
/**
 * At most this many sessions per refresh, asked for in ONE listing call: a client's store is read
 * once per refresh, not once per page (review I-2).
 */
export const MAX_SESSIONS = 1_000

export interface AdapterSourceDeps {
  /** The providers Harnu would build an adapter for now (the flag applied). */
  providers(): ProviderId[]
  manifest(provider: ProviderId): Promise<CapabilityManifest>
  /** Undefined when the provider's adapter has no `listSessions`. */
  list:
    | ((
        provider: ProviderId,
        req: { cursor?: string; limit?: number }
      ) => Promise<{ sessions: SessionSummary[]; cursor: string }>)
    | undefined
  /** Native ids of the sessions Harnu launched for `provider` and still holds. */
  liveNativeIds(provider: ProviderId): ReadonlySet<string>
  apply(provider: ProviderId, rows: FleetSessionEntry[]): void
}

/** The providers this source lists: every known one except Claude, which has its own reader. */
export function sourceProviders(known: readonly ProviderId[]): ProviderId[] {
  return known.filter((p) => p !== DEFAULT_SESSION_PROVIDER)
}

export function summaryToEntry(provider: ProviderId, s: SessionSummary): FleetSessionEntry {
  const iso = new Date(s.modifiedAt).toISOString()
  return {
    sessionId: s.nativeId,
    fullPath: '',
    fileMtime: s.modifiedAt,
    firstPrompt: '',
    summary: s.title ?? '',
    messageCount: 0,
    created: iso,
    modified: iso,
    gitBranch: s.branch ?? '',
    projectPath: s.cwd,
    isSidechain: false,
    status: 'idle',
    agents: [],
    resumable: s.resumable,
    bridged: false,
    transcriptState: 'unknown',
    awaySummary: '',
    stagnation: { stagnant: false, calls: 0, distinct: 0, topTarget: '', topCount: 0 },
    whatsHappening: '',
    ctxPct: null,
    teamName: '',
    agentName: '',
    provider
  }
}

/**
 * One refresh of one provider: one listing call (up to {@link MAX_SESSIONS} sessions), filtered by
 * what its manifest says Harnu may show, applied as that provider's whole partition. A listing that
 * throws applies nothing, so "could not look" never reads as "every session is gone".
 */
export async function refreshProviderSessions(
  provider: ProviderId,
  deps: AdapterSourceDeps
): Promise<void> {
  const list = deps.list
  if (!list) return
  let manifest: CapabilityManifest
  const summaries: SessionSummary[] = []
  try {
    manifest = await deps.manifest(provider)
    summaries.push(...(await list(provider, { limit: MAX_SESSIONS })).sessions)
  } catch {
    return
  }
  // T545 D8: the synchronous part of a refresh is the adapter's work, named as such (P9).
  withOwner(adapterOwner(provider, 'list'), 'job', () => {
    const live = deps.liveNativeIds(provider)
    // ADR-0028 §8 "Active elsewhere": a client that reports no outside sessions lists only Harnu's own.
    const shown = capabilityGates(manifest).activeElsewhere.on
      ? summaries
      : summaries.filter((s) => live.has(s.nativeId))
    const seen = new Set<string>()
    const rows: FleetSessionEntry[] = []
    for (const s of shown) {
      if (seen.has(s.nativeId)) continue
      seen.add(s.nativeId)
      rows.push(summaryToEntry(provider, s))
    }
    deps.apply(provider, rows)
  })
}

let installed: AdapterSourceDeps | null = null
const inFlight = new Map<ProviderId, Promise<void>>()
const again = new Set<ProviderId>()

/**
 * Refresh one provider now (single-flighted: a call during a refresh runs one more pass after it).
 * A no-op before {@link startAdapterSessionSource} or for a provider the source does not list.
 */
export function refreshAdapterSessions(provider: ProviderId): Promise<void> {
  const deps = installed
  if (!deps || !sourceProviders(deps.providers()).includes(provider)) return Promise.resolve()
  const running = inFlight.get(provider)
  if (running) {
    again.add(provider)
    return running
  }
  const run = (async () => {
    do {
      again.delete(provider)
      await refreshProviderSessions(provider, deps)
    } while (again.has(provider))
  })().finally(() => inFlight.delete(provider))
  inFlight.set(provider, run)
  return run
}

/** Refresh every provider the source lists. */
export function refreshAllAdapterSessions(): Promise<void> {
  const deps = installed
  if (!deps) return Promise.resolve()
  return Promise.all(sourceProviders(deps.providers()).map(refreshAdapterSessions)).then(
    () => undefined
  )
}

/**
 * Install the source and start its timer (`unref`'d, so it never holds the process open). The first
 * pass runs right away. Returns the stop function.
 */
export function startAdapterSessionSource(
  deps: AdapterSourceDeps,
  intervalMs = ADAPTER_SESSIONS_INTERVAL_MS
): () => void {
  installed = deps
  void refreshAllAdapterSessions()
  const timer = setInterval(() => void refreshAllAdapterSessions(), intervalMs)
  timer.unref?.()
  return () => {
    clearInterval(timer)
    if (installed === deps) installed = null
  }
}

/** The most native ids the ledger keeps per provider: the router's own binding cap. */
export const OWN_LEDGER_CAP = 4096

export interface OwnSessionLedger {
  /** A row Harnu launched for `provider` was bound to `nativeId`. */
  note(provider: ProviderId, nativeId: string): void
  /** Every id noted for `provider` in this run, as a copy. */
  ids(provider: ProviderId): ReadonlySet<string>
}

/**
 * T545 E5: the native ids Harnu bound in this run, per provider. For a client that reports no outside
 * sessions (`externalSessions: 'none'`) the fleet source shows only these and the live bindings. A
 * binding alone is not enough: the router drops it once the row's synthetic migrates to the listed
 * row, so the row would leave the fleet at the next refresh. In memory only, capped; a restart
 * forgets it (plan D-11 (b): Harnu's own rows, from the binding).
 */
export function createOwnSessionLedger(cap = OWN_LEDGER_CAP): OwnSessionLedger {
  const byProvider = new Map<ProviderId, Set<string>>()
  return {
    note(provider, nativeId) {
      let ids = byProvider.get(provider)
      if (!ids) byProvider.set(provider, (ids = new Set()))
      ids.delete(nativeId)
      ids.add(nativeId)
      if (ids.size > cap) ids.delete(ids.values().next().value as string)
    },
    ids: (provider) => new Set(byProvider.get(provider) ?? [])
  }
}
