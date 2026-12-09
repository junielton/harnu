/**
 * The router above the adapters (T545 C4, ADR-0028 §1 and §2).
 *
 * It owns what is Harnu's, not a provider's: which row a native id belongs to (the binding table,
 * filled by `identity.bound`), the pre-binding buffer, and fanning every adapter event out to the
 * parts of Harnu that act on it. Adapters emit through the context `startAdapterRouter` hands them;
 * the hook bridge's POSTs come in through {@link ingestHook}, which returns what it routed so the
 * task-state hub can fan it out with the bridge's own fields.
 *
 * **Addresses.** Every routed event names its session by an address: `provider:nativeId`, or the bare
 * native id for the provider a bare id means (today's convention, `parseSessionId`). An event that
 * knows only Harnu's row id (`session.started` at launch, before its `identity.bound`) is addressed
 * by that row id.
 *
 * **The pre-binding buffer** (ADR-0028 §2) holds an event that names only a native id while its
 * provider has a launch still waiting for its identity and that native id is not bound yet: a
 * provider that cannot take a minted id reports its own, and an event can outrun the handshake. It is
 * per provider, holds at most {@link EARLY_BUFFER_MAX_EVENTS} events or {@link EARLY_BUFFER_MAX_AGE_MS}
 * of them, and replays them in source order on `identity.bound`. An overflow or an expiry drops the
 * event and counts it ({@link droppedEarlyEvents}). An adapter that mints every id (Claude) binds
 * before its process exists, so for it the buffer stays empty and an unbound native id is a session
 * Harnu did not launch, routed by that id at once.
 *
 * Runtime cost (performance contract P1, P10): synchronous, no I/O, no timer. Expiry is swept on the
 * next event, every map is capped, and the work per event is a few map lookups.
 */
import type {
  AdapterContext,
  AdapterEvent,
  HarnuSessionId,
  ProviderId
} from '../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import { adapterFor, resetAdaptersForTests } from './adapter-registry'
import { isHookSource, type HookInput } from './hook-source'

export const EARLY_BUFFER_MAX_EVENTS = 512
export const EARLY_BUFFER_MAX_AGE_MS = 30_000
/** The most bindings kept; the oldest goes first. A binding is one launch. */
export const BINDINGS_CAP = 4096

/** An adapter event with the address of the session it names. */
export interface RoutedEvent {
  provider: ProviderId
  address: string
  event: AdapterEvent
}

export type RouterSink = (routed: RoutedEvent) => void
/** Told the row whose binding was just released. */
export type ReleaseSink = (harnuSessionId: HarnuSessionId) => void

export interface Binding {
  provider: ProviderId
  harnuSessionId: HarnuSessionId
  nativeId: string
}

export interface RouterDeps {
  now(): number
  /** The manifest's `mintsSessionId` for a provider (true: the buffer is never needed). */
  mintsSessionId(provider: ProviderId): boolean
}

export interface AdapterRouter {
  /** Route one adapter event. Returns what was delivered now (none while buffered; more on a replay). */
  route(provider: ProviderId, event: AdapterEvent): RoutedEvent[]
  /** Harnu is about to launch a row whose native id it does not know yet. */
  noteLaunch(provider: ProviderId, harnuSessionId: HarnuSessionId): void
  addSink(sink: RouterSink): () => void
  /**
   * The row's binding is spent: its row migrated to its transcript, or its process is gone. Drops
   * it and tells the release sinks. False when the row had none.
   */
  release(harnuSessionId: HarnuSessionId): boolean
  addReleaseSink(sink: ReleaseSink): () => void
  bindings(): Binding[]
  /** Events dropped from a provider's pre-binding buffer (overflow or expiry). */
  droppedEarlyEvents(provider: ProviderId): number
  /** Events waiting in a provider's pre-binding buffer. */
  bufferedEvents(provider: ProviderId): number
}

/** `provider:nativeId`, or the bare id for the provider a bare id means. */
export function sessionAddress(provider: ProviderId, nativeId: string): string {
  return provider === DEFAULT_SESSION_PROVIDER ? nativeId : `${provider}:${nativeId}`
}

export function createAdapterRouter(deps: RouterDeps): AdapterRouter {
  /** provider → native id → binding. Insertion-ordered for the cap. */
  const byNative = new Map<ProviderId, Map<string, Binding>>()
  const byRow = new Map<HarnuSessionId, Binding>()
  /** Rows launched without a known native id, per provider. */
  const awaiting = new Map<ProviderId, Set<HarnuSessionId>>()
  const buffers = new Map<ProviderId, Array<{ event: AdapterEvent; at: number }>>()
  const dropped = new Map<ProviderId, number>()
  const sinks = new Set<RouterSink>()
  const releaseSinks = new Set<ReleaseSink>()

  const drop = (provider: ProviderId, n = 1): void => {
    dropped.set(provider, (dropped.get(provider) ?? 0) + n)
  }

  function expire(provider: ProviderId): void {
    const buf = buffers.get(provider)
    if (!buf) return
    const cutoff = deps.now() - EARLY_BUFFER_MAX_AGE_MS
    let n = 0
    while (n < buf.length && buf[n].at < cutoff) n++
    if (n > 0) {
      buf.splice(0, n)
      drop(provider, n)
    }
  }

  function bind(provider: ProviderId, harnuSessionId: HarnuSessionId, nativeId: string): void {
    let natives = byNative.get(provider)
    if (!natives) byNative.set(provider, (natives = new Map()))
    const stale = byRow.get(harnuSessionId)
    if (stale) byNative.get(stale.provider)?.delete(stale.nativeId)
    const b: Binding = { provider, harnuSessionId, nativeId }
    natives.delete(nativeId)
    natives.set(nativeId, b)
    byRow.set(harnuSessionId, b)
    awaiting.get(provider)?.delete(harnuSessionId)
    if (byRow.size > BINDINGS_CAP) {
      const oldest = byRow.values().next().value as Binding
      byRow.delete(oldest.harnuSessionId)
      byNative.get(oldest.provider)?.delete(oldest.nativeId)
    }
  }

  function release(harnuSessionId: HarnuSessionId): boolean {
    const b = byRow.get(harnuSessionId)
    if (!b) return false
    byRow.delete(harnuSessionId)
    const natives = byNative.get(b.provider)
    if (natives?.get(b.nativeId) === b) natives.delete(b.nativeId)
    for (const sink of releaseSinks) {
      try {
        sink(harnuSessionId)
      } catch (err) {
        console.error('[adapter-router] a release sink threw', err)
      }
    }
    return true
  }

  function addressOf(provider: ProviderId, event: AdapterEvent): string {
    const { ref } = event
    if (ref.nativeId !== undefined) return sessionAddress(provider, ref.nativeId)
    const row = ref.harnuSessionId as HarnuSessionId
    const b = byRow.get(row)
    return b ? sessionAddress(provider, b.nativeId) : row
  }

  function shouldBuffer(provider: ProviderId, event: AdapterEvent): boolean {
    if (event.type === 'identity.bound') return false
    const { ref } = event
    if (ref.harnuSessionId !== undefined) return false
    if (byNative.get(provider)?.has(ref.nativeId)) return false
    if (deps.mintsSessionId(provider)) return false
    return (awaiting.get(provider)?.size ?? 0) > 0
  }

  function deliver(provider: ProviderId, event: AdapterEvent, out: RoutedEvent[]): void {
    const routed: RoutedEvent = { provider, address: addressOf(provider, event), event }
    out.push(routed)
    for (const sink of sinks) {
      try {
        sink(routed)
      } catch (err) {
        console.error('[adapter-router] a sink threw', err)
      }
    }
  }

  return {
    route(provider, event) {
      expire(provider)
      const out: RoutedEvent[] = []
      if (shouldBuffer(provider, event)) {
        let buf = buffers.get(provider)
        if (!buf) buffers.set(provider, (buf = []))
        buf.push({ event, at: deps.now() })
        if (buf.length > EARLY_BUFFER_MAX_EVENTS) {
          buf.shift()
          drop(provider)
        }
        return out
      }
      if (event.type === 'identity.bound') bind(provider, event.harnuSessionId, event.nativeId)
      deliver(provider, event, out)
      if (event.type === 'identity.bound') {
        const buf = buffers.get(provider)
        if (buf && buf.length > 0) {
          const mine = buf.filter((b) => b.event.ref.nativeId === event.nativeId)
          if (mine.length > 0) {
            buffers.set(
              provider,
              buf.filter((b) => b.event.ref.nativeId !== event.nativeId)
            )
            for (const b of mine) deliver(provider, b.event, out)
          }
        }
      }
      // A row's process ended (the PTY host's own `session.ended`): its binding is spent, after
      // the sinks read the event under the address it still had.
      if (event.type === 'session.ended' && event.ref.harnuSessionId !== undefined)
        release(event.ref.harnuSessionId as HarnuSessionId)
      return out
    },
    noteLaunch(provider, harnuSessionId) {
      let set = awaiting.get(provider)
      if (!set) awaiting.set(provider, (set = new Set()))
      set.add(harnuSessionId)
      if (set.size > BINDINGS_CAP) set.delete(set.values().next().value as string)
    },
    addSink(sink) {
      sinks.add(sink)
      return () => {
        sinks.delete(sink)
      }
    },
    release,
    addReleaseSink(sink) {
      releaseSinks.add(sink)
      return () => {
        releaseSinks.delete(sink)
      }
    },
    bindings: () => [...byRow.values()],
    droppedEarlyEvents: (provider) => dropped.get(provider) ?? 0,
    bufferedEvents: (provider) => buffers.get(provider)?.length ?? 0
  }
}

// ── The process-wide router ───────────────────────────────────────────────────────────────────────

/**
 * `mintsSessionId` per provider, from the manifest probed in the background at start. Until a probe
 * answers, a provider reads as minting, which routes every event at once: exactly what Harnu did
 * before the router existed.
 */
const MINTS = new Map<ProviderId, boolean>()
const mintsSessionId = (provider: ProviderId): boolean => MINTS.get(provider) ?? true

/**
 * `liveness.firstEventMs` per provider (M, ADR-0028 §5), from the same probe. Until it answers, a
 * provider reads Claude's declared 30 s, the value every hook-shaped adapter starts from.
 */
const FIRST_EVENT_MS = new Map<ProviderId, number>()
export const DEFAULT_FIRST_EVENT_MS = 30_000
export const firstEventMs = (provider: ProviderId): number =>
  FIRST_EVENT_MS.get(provider) ?? DEFAULT_FIRST_EVENT_MS

let router = createAdapterRouter({ now: () => Date.now(), mintsSessionId })

/** Test-only: a fresh router and fresh adapters (an adapter keeps its hook fold's memory). */
export function resetAdapterRouterForTests(): void {
  router = createAdapterRouter({ now: () => Date.now(), mintsSessionId })
  MINTS.clear()
  FIRST_EVENT_MS.clear()
  resetAdaptersForTests()
}

export const routeAdapterEvent = (provider: ProviderId, event: AdapterEvent): RoutedEvent[] =>
  router.route(provider, event)
export const addRouterSink = (sink: RouterSink): (() => void) => router.addSink(sink)
export const adapterBindings = (): Binding[] => router.bindings()
export const releaseAdapterBinding = (harnuSessionId: string): boolean =>
  router.release(harnuSessionId as HarnuSessionId)
export const addReleaseSink = (sink: ReleaseSink): (() => void) => router.addReleaseSink(sink)
export const droppedEarlyEvents = (provider: ProviderId): number =>
  router.droppedEarlyEvents(provider)

/**
 * One hook POST, through the adapter of the provider that posted it, then routed. Synchronous, so
 * the hub can fan the result out on the bridge's stack. Throws if the provider has no hook source.
 */
export function ingestHook(provider: ProviderId, input: HookInput): RoutedEvent[] {
  const adapter = adapterFor(provider)
  if (!isHookSource(adapter)) throw new Error(`The ${provider} adapter reads no hooks`)
  return adapter.foldHook(input).flatMap((ev) => router.route(provider, ev))
}

/** Drop what a provider's hook fold remembers for a native id (its process is gone). */
export function forgetHook(provider: ProviderId, nativeId: string): void {
  const adapter = adapterFor(provider)
  if (isHookSource(adapter)) adapter.forgetHook(nativeId)
}

/**
 * Start the adapters' event sources once, at boot. Each adapter's `emit` routes here. The manifest
 * is probed in the background (static defaults until C7, cached per CLI version, P12), so nothing
 * here waits on a CLI.
 */
export async function startAdapterRouter(
  providers: ProviderId[],
  context: Omit<AdapterContext, 'emit'>
): Promise<void> {
  for (const provider of providers) {
    const adapter = adapterFor(provider)
    await adapter.start({ ...context, emit: (ev) => void router.route(provider, ev) })
    void adapter
      .probe()
      .then((m) => {
        MINTS.set(provider, m.mintsSessionId)
        FIRST_EVENT_MS.set(provider, m.liveness.firstEventMs)
      })
      .catch(() => undefined)
  }
}
