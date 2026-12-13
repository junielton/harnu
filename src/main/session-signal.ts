/**
 * The event channel's liveness, per launched session (T545 C5, ADR-0028 §3 and §5).
 *
 * Two facts the renderer cannot derive on its own:
 *
 * - **No signal** is the router's verdict, not a state: Harnu launched a session and the adapter's
 *   event channel said nothing within M (the manifest's `liveness.firstEventMs`, clamped to
 *   {@link NO_SIGNAL_FLOOR_MS}..{@link NO_SIGNAL_CEILING_MS}). It never fails, kills or reaps the
 *   session; the first event clears it.
 * - **Unknown** is a state an adapter emits (`state.changed { state: 'unknown' }`) when it cannot
 *   know. It holds until the adapter reports a state it does know.
 *
 * The monitor is fed every routed event (a router sink) plus a bare sign of life for an event the
 * hub saw but did not route (a hook the arbiter recorded only). It keeps the router itself free of
 * timers (performance contract P1): one timer per launch in flight, cleared on the first event, the
 * session's end, or the cap.
 */
import type { HarnuSessionId, ProviderId } from '../shared/agent-adapter'
import type { RoutedEvent } from './adapter-router'

/** ADR-0028 §5: M is never shorter than this… */
export const NO_SIGNAL_FLOOR_MS = 5_000
/** …nor longer, so "no signal" shows before `create_session`'s own deadline. */
export const NO_SIGNAL_CEILING_MS = 60_000
/** The most sessions tracked; the oldest goes first. */
export const SIGNAL_CAP = 4096

/** M for a manifest's `liveness.firstEventMs`, inside the floor and the ceiling. */
export function noSignalDeadlineMs(firstEventMs: number): number {
  if (!Number.isFinite(firstEventMs)) return NO_SIGNAL_CEILING_MS
  return Math.min(NO_SIGNAL_CEILING_MS, Math.max(NO_SIGNAL_FLOOR_MS, Math.round(firstEventMs)))
}

/** One session's signal, as the renderer reads it. Both ids name the same row. */
export interface SessionSignalWire {
  /** Harnu's row id (a `synthetic-<uuid>` row until its transcript lands). */
  harnuSessionId: string
  /** The native id, once bound. */
  nativeId?: string
  /** The event channel missed its deadline M and has said nothing since. */
  noSignal: boolean
  /** The adapter's last state was `unknown`. */
  unknown: boolean
}

export interface SignalMonitorDeps {
  /** M for a provider, already clamped (see {@link noSignalDeadlineMs}). */
  deadlineMs(provider: ProviderId): number
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(handle: unknown): void
  /** Told every time a session's `noSignal` or `unknown` flips. */
  onChange(wire: SessionSignalWire): void
}

export interface SignalMonitor {
  observe(routed: RoutedEvent): void
  /** A sign of life for a native id that was not routed (the hub recorded it only). */
  noteSign(nativeId: string): void
  /**
   * T545 E1: the router dropped an early event while these rows awaited their identity (ADR-0028
   * §2): it may have been theirs, so each shows "no signal" now. Their next event clears it.
   */
  noteDropped(harnuSessionIds: readonly string[]): void
  /** Every session whose `noSignal` or `unknown` is set (re-hydrates a reloaded renderer). */
  snapshot(): SessionSignalWire[]
}

interface Entry {
  harnuSessionId: string
  nativeId?: string
  timer?: unknown
  /** Any event arrived after the launch. */
  heard: boolean
  noSignal: boolean
  unknown: boolean
}

const wireOf = (e: Entry): SessionSignalWire => ({
  harnuSessionId: e.harnuSessionId,
  ...(e.nativeId !== undefined ? { nativeId: e.nativeId } : {}),
  noSignal: e.noSignal,
  unknown: e.unknown
})

export function createSignalMonitor(deps: SignalMonitorDeps): SignalMonitor {
  /** Row id → entry. Insertion-ordered for the cap. */
  const byRow = new Map<string, Entry>()
  const byNative = new Map<string, Entry>()

  const emit = (e: Entry): void => {
    try {
      deps.onChange(wireOf(e))
    } catch (err) {
      console.error('[session-signal] a change sink threw', err)
    }
  }

  function stopClock(e: Entry): void {
    if (e.timer !== undefined) deps.clearTimer(e.timer)
    e.timer = undefined
  }

  function drop(e: Entry): void {
    stopClock(e)
    byRow.delete(e.harnuSessionId)
    if (e.nativeId !== undefined && byNative.get(e.nativeId) === e) byNative.delete(e.nativeId)
    if (e.noSignal || e.unknown) {
      e.noSignal = false
      e.unknown = false
      emit(e)
    }
  }

  function track(e: Entry): void {
    byRow.set(e.harnuSessionId, e)
    if (e.nativeId !== undefined) byNative.set(e.nativeId, e)
    if (byRow.size > SIGNAL_CAP) drop(byRow.values().next().value as Entry)
  }

  function find(ref: { harnuSessionId?: string; nativeId?: string }): Entry | undefined {
    if (ref.harnuSessionId !== undefined) {
      // A row that migrated to its transcript is named by its native id from then on.
      const e = byRow.get(ref.harnuSessionId) ?? byNative.get(ref.harnuSessionId)
      if (e) return e
    }
    return ref.nativeId !== undefined ? byNative.get(ref.nativeId) : undefined
  }

  function heard(e: Entry): void {
    e.heard = true
    stopClock(e)
    if (e.noSignal) {
      e.noSignal = false
      emit(e)
    }
  }

  return {
    observe({ provider, event }) {
      const ref = event.ref as { harnuSessionId?: string; nativeId?: string }
      switch (event.type) {
        case 'session.started': {
          const row = ref.harnuSessionId
          if (row === undefined) return
          const old = byRow.get(row)
          if (old) drop(old)
          const e: Entry = {
            harnuSessionId: row,
            ...(ref.nativeId !== undefined ? { nativeId: ref.nativeId } : {}),
            heard: false,
            noSignal: false,
            unknown: false
          }
          e.timer = deps.setTimer(() => {
            e.timer = undefined
            if (e.heard || byRow.get(row) !== e) return
            e.noSignal = true
            emit(e)
          }, deps.deadlineMs(provider))
          track(e)
          return
        }
        case 'identity.bound': {
          // Harnu's launch path, not the event channel: it binds, it does not count as heard.
          const e = byRow.get(event.harnuSessionId as HarnuSessionId)
          if (!e) return
          if (e.nativeId !== undefined && byNative.get(e.nativeId) === e)
            byNative.delete(e.nativeId)
          e.nativeId = event.nativeId
          byNative.set(event.nativeId, e)
          if (e.noSignal || e.unknown) emit(e)
          return
        }
        case 'session.ended': {
          const e = find(ref)
          if (e) drop(e)
          return
        }
        default: {
          let e = find(ref)
          if (!e) {
            // A session Harnu did not launch has no clock; it is tracked only to carry `unknown`.
            if (!(event.type === 'state.changed' && event.state === 'unknown')) return
            const row = ref.harnuSessionId ?? ref.nativeId
            if (row === undefined) return
            e = {
              harnuSessionId: row,
              ...(ref.nativeId !== undefined ? { nativeId: ref.nativeId } : {}),
              heard: true,
              noSignal: false,
              unknown: false
            }
            track(e)
          }
          heard(e)
          if (event.type === 'state.changed') {
            const unknown = event.state === 'unknown'
            if (unknown !== e.unknown) {
              e.unknown = unknown
              emit(e)
            }
          }
        }
      }
    },
    noteSign(nativeId) {
      const e = byNative.get(nativeId) ?? byRow.get(nativeId)
      if (e) heard(e)
    },
    noteDropped(rows) {
      for (const row of rows) {
        const e = byRow.get(row)
        if (!e || e.noSignal) continue
        stopClock(e)
        e.noSignal = true
        emit(e)
      }
    },
    snapshot: () => [...byRow.values()].filter((e) => e.noSignal || e.unknown).map(wireOf)
  }
}

// ── The process-wide monitor ─────────────────────────────────────────────────────────────────────

let monitor: SignalMonitor | null = null

/** Installed once by the router's IPC shell; until then a sign of life goes nowhere. */
export function installSignalMonitor(m: SignalMonitor | null): void {
  monitor = m
}

/** A hook the hub saw for a native id: the channel is alive, whatever the arbiter decided. */
export function noteSessionSign(nativeId: string): void {
  monitor?.noteSign(nativeId)
}

export function signalSnapshot(): SessionSignalWire[] {
  return monitor?.snapshot() ?? []
}
