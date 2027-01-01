/**
 * The event channel's liveness, per launched session (T545 C5, ADR-0028 §3 and §5).
 *
 * Three facts the renderer cannot derive on its own:
 *
 * - **No signal** is the router's verdict, not a state: Harnu launched a session and the adapter's
 *   event channel said nothing within M (the manifest's `liveness.firstEventMs`, clamped to
 *   {@link NO_SIGNAL_FLOOR_MS}..{@link NO_SIGNAL_CEILING_MS}). It never fails, kills or reaps the
 *   session; the first event clears it.
 * - **Unknown** is a state an adapter emits (`state.changed { state: 'unknown' }`) when it cannot
 *   know. It holds until the adapter reports a state it does know.
 *
 * - **No environment doc** (T545 E8) is an adapter saying a session started without Harnu's
 *   environment doc (`session.metadata.updated`). It is not a signal and never counts as heard; it
 *   holds until the session ends or its row is launched again.
 * - **The tool-call gate** (T545 F6) is an adapter saying Harnu is asked before each tool call of a
 *   session, or no longer. Like the one above it is no signal, but it can come and go.
 *
 * - **A model answers** (T545 stp-10) is the client saying who answers the session's requests. Unlike
 *   the environment doc it can change back while the session runs. So can what Harnu saw of them, and
 *   whether a session started read-only can write.
 *
 * A row's terminal can go on with another conversation. What was shown goes with it: the ids it left are
 * cleared, unless another session runs one of them again.
 *
 * The monitor is fed every routed event (a router sink) plus a bare sign of life for an event the
 * hub saw but did not route (a hook the arbiter recorded only). It keeps the router itself free of
 * timers (performance contract P1): one timer per launch in flight, cleared on the first event, the
 * session's end, or the cap.
 */
import type { HarnuSessionId, ProviderId, SessionMetadata } from '../shared/agent-adapter'
import type { RoutedEvent } from './adapter-router'
import { adapterOwner, withOwner } from './monitor/stall-owner'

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
  /** T545 E8: the session started without Harnu's environment doc. Absent otherwise. */
  noDoc?: true
  /** T545 E10: the session's approvals are answered in the client for as long as it lives. */
  approvalsInClient?: true
  /** T545 F6: Harnu is asked before each tool call of this session, so the guard can hold it. */
  toolGate?: true
  /** T545 stp-10: a model answers the session's requests, not the operator. */
  modelAnswers?: true
  /** T545 stp-11: a model answers, as a session an agent started is meant to. A fact, not a warning. */
  autoMode?: true
  /** T545 stp-11: no model could, so the operator answers from the next turn on. */
  autoModeFailed?: true
  /** T545 stp-15: there was no model from the start, so the operator answers every request. */
  noReviewer?: true
  /** T545 stp-10: started read-only. A fact, not a warning. */
  readOnly?: true
  /** T545 stp-10: started read-only, in a conversation that can write. */
  canWrite?: true
  /** T545 stp-10: started read-only, and something may have run before Harnu could set that. */
  mayHaveWritten?: true
  /** T545 stp-10: a model may have answered, or answers yet, and nobody can say. */
  modelMayHaveAnswered?: true
  /** T545 stp-10: Harnu no longer sees what the session asks. */
  requestsUnseen?: true
}

export interface SignalMonitorDeps {
  /** M for a provider, already clamped (see {@link noSignalDeadlineMs}). */
  deadlineMs(provider: ProviderId): number
  /**
   * T545 E5: where a provider's M starts (the manifest's `liveness.countsFrom`). Absent: every
   * provider counts from launch, as before E5.
   */
  countsFrom?(provider: ProviderId): 'launch' | 'first-prompt'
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
   * T545 E5 (plan D-4 (b)): Harnu wrote an Enter into this row's PTY. For a row whose M counts from
   * the first prompt and is not armed or heard yet, M starts now. Anything else: nothing.
   */
  noteSubmit(harnuSessionId: string): void
  /** BUG-24: the row's process ended and no `session.ended` says so: drop its own entry. */
  forget(harnuSessionId: string): void
  /** T545 stp-10: the row `from` is `to` now (`pty:rekey`): what it showed goes with it. */
  noteRowMoved(from: string, to: string): void
  /**
   * T545 E1: the router dropped an early event while these rows awaited their identity (ADR-0028
   * §2): it may have been theirs, so each shows "no signal" now. Their next event clears it.
   */
  noteDropped(harnuSessionIds: readonly string[]): void
  /** Every session with a flag set (re-hydrates a reloaded renderer). */
  snapshot(): SessionSignalWire[]
  /** T545 E5: whether `provider`'s M waits for the first prompt, so its PTY input is worth a look. */
  countsFromPrompt(provider: ProviderId): boolean
}

interface Entry {
  harnuSessionId: string
  nativeId?: string
  timer?: unknown
  /** T545 E5: M waits for the first prompt (the provider counts from it, and none was sent yet). */
  awaitingPrompt?: { provider: ProviderId }
  /** Any event arrived after the launch. */
  heard: boolean
  noSignal: boolean
  unknown: boolean
  noDoc?: boolean
  approvalsInClient?: boolean
  toolGate?: boolean
  requestsAnsweredBy?: SessionMetadata['requestsAnsweredBy']
  readOnly?: boolean
  canWrite?: boolean
  mayHaveWritten?: boolean
  requestsSeen?: 'all' | 'not-all' | 'none'
  /** Native ids its terminal had before. A row can still show one of them. */
  left: Set<string>
  /** The id its row has now, once the row left the one it was launched under (a conversation it opened). */
  row?: string
}

const wireOf = (e: Entry): SessionSignalWire => ({
  harnuSessionId: e.row ?? e.harnuSessionId,
  ...(e.nativeId !== undefined ? { nativeId: e.nativeId } : {}),
  noSignal: e.noSignal,
  unknown: e.unknown,
  ...(e.noDoc ? { noDoc: true as const } : {}),
  ...(e.approvalsInClient ? { approvalsInClient: true as const } : {}),
  ...(e.toolGate ? { toolGate: true as const } : {}),
  ...(e.requestsAnsweredBy === 'model' ? { modelAnswers: true as const } : {}),
  ...(e.requestsAnsweredBy === 'auto' ? { autoMode: true as const } : {}),
  ...(e.requestsAnsweredBy === 'auto-failed' ? { autoModeFailed: true as const } : {}),
  ...(e.requestsAnsweredBy === 'no-reviewer' ? { noReviewer: true as const } : {}),
  ...(e.readOnly ? { readOnly: true as const } : {}),
  ...(e.canWrite ? { canWrite: true as const } : {}),
  ...(e.mayHaveWritten ? { mayHaveWritten: true as const } : {}),
  ...(e.requestsSeen === 'not-all' ? { modelMayHaveAnswered: true as const } : {}),
  ...(e.requestsSeen === 'none' ? { requestsUnseen: true as const } : {})
})

const flagged = (e: Entry): boolean =>
  e.noSignal ||
  e.unknown ||
  e.noDoc === true ||
  e.approvalsInClient === true ||
  e.toolGate === true ||
  (e.requestsAnsweredBy ?? 'operator') !== 'operator' ||
  e.readOnly === true ||
  e.canWrite === true ||
  e.mayHaveWritten === true ||
  (e.requestsSeen ?? 'all') !== 'all'

export function createSignalMonitor(deps: SignalMonitorDeps): SignalMonitor {
  /** Row id → entry. Insertion-ordered for the cap. */
  const byRow = new Map<string, Entry>()
  const byNative = new Map<string, Entry>()

  const send = (wire: SessionSignalWire): void => {
    try {
      deps.onChange(wire)
    } catch (err) {
      console.error('[session-signal] a change sink threw', err)
    }
  }

  const emit = (e: Entry): void => {
    // First the ids it left: the row may still be one of them, and what follows marks it again.
    for (const id of e.left) {
      const launched = byRow.get(id)
      if (launched && launched !== e) continue
      if ((byNative.get(id) ?? e) !== e) continue
      send({ harnuSessionId: id, nativeId: id, noSignal: false, unknown: false })
    }
    send(wireOf(e))
  }

  function stopClock(e: Entry): void {
    if (e.timer !== undefined) deps.clearTimer(e.timer)
    e.timer = undefined
  }

  function drop(e: Entry): void {
    stopClock(e)
    byRow.delete(e.harnuSessionId)
    if (e.nativeId !== undefined && byNative.get(e.nativeId) === e) byNative.delete(e.nativeId)
    if (flagged(e)) {
      e.noSignal = false
      e.unknown = false
      e.noDoc = false
      e.approvalsInClient = false
      e.toolGate = false
      e.requestsAnsweredBy = 'operator'
      e.readOnly = false
      e.canWrite = false
      e.mayHaveWritten = false
      e.requestsSeen = 'all'
      emit(e)
    }
  }

  /**
   * `e` is the session `nativeId` names from now on. A row that moved to its native id can be
   * launched again before its old process ended: the old entry then speaks for its own row only, or
   * its end would clear what the new one shows. True when the old one had left flags under the id.
   */
  function own(e: Entry, nativeId: string): boolean {
    const before = byNative.get(nativeId)
    e.nativeId = nativeId
    byNative.set(nativeId, e)
    if (before === undefined || before === e) return false
    before.nativeId = undefined
    return flagged(before)
  }

  function track(e: Entry): void {
    byRow.set(e.harnuSessionId, e)
    if (e.nativeId !== undefined && own(e, e.nativeId)) emit(e)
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

  /** Start M for `e`: the router's verdict if nothing is heard before it runs out. */
  function arm(e: Entry, provider: ProviderId, owner: string | null): void {
    const row = e.harnuSessionId
    const verdict = (): void => {
      e.timer = undefined
      if (e.heard || byRow.get(row) !== e) return
      e.noSignal = true
      emit(e)
    }
    e.timer = deps.setTimer(
      owner === null ? verdict : () => withOwner(owner, 'job', verdict),
      deps.deadlineMs(provider)
    )
  }

  function heard(e: Entry): void {
    e.heard = true
    e.awaitingPrompt = undefined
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
            unknown: false,
            left: new Set()
          }
          const fromPrompt = deps.countsFrom?.(provider) === 'first-prompt'
          if (!fromPrompt) arm(e, provider, null)
          else if (event.promptSubmitted === true)
            arm(e, provider, adapterOwner(provider, 'boot-watch'))
          else e.awaitingPrompt = { provider }
          track(e)
          return
        }
        case 'identity.bound': {
          // Harnu's launch path, not the event channel: it binds, it does not count as heard.
          const e = byRow.get(event.harnuSessionId as HarnuSessionId)
          if (!e) return
          if (e.nativeId !== undefined && e.nativeId !== event.nativeId) {
            if (byNative.get(e.nativeId) === e) byNative.delete(e.nativeId)
            e.left.add(e.nativeId)
          }
          e.left.delete(event.nativeId)
          const leftFlags = own(e, event.nativeId)
          if (leftFlags || flagged(e)) emit(e)
          return
        }
        case 'session.ended': {
          const e = find(ref)
          if (e) drop(e)
          return
        }
        default: {
          // T545 E8, E10: Harnu's own facts about the launch, not a word from the client.
          if (event.type === 'session.metadata.updated') {
            const gate = event.metadata.toolCallGate
            if (gate !== undefined) {
              const row = find(ref)
              if (row && (row.toolGate === true) !== (gate === 'per-call')) {
                row.toolGate = gate === 'per-call'
                emit(row)
              }
              return
            }
            const noDoc = event.metadata.environmentDoc === 'missed'
            const inClient = event.metadata.approvals === 'client'
            if (noDoc || inClient) {
              const row = find(ref)
              if (row && ((noDoc && !row.noDoc) || (inClient && !row.approvalsInClient))) {
                if (noDoc) row.noDoc = true
                if (inClient) row.approvalsInClient = true
                emit(row)
              }
              return
            }
            const { requestsAnsweredBy, readOnly, requestsSeen, readOnlySoFar } = event.metadata
            if (requestsAnsweredBy ?? readOnly ?? requestsSeen ?? readOnlySoFar) {
              const row = find(ref)
              if (!row) return
              const before = JSON.stringify(wireOf(row))
              if (requestsAnsweredBy) row.requestsAnsweredBy = requestsAnsweredBy
              if (readOnly) {
                row.readOnly = true
                row.canWrite = readOnly === 'can-write'
              }
              if (requestsSeen) row.requestsSeen = requestsSeen
              if (readOnlySoFar) row.mayHaveWritten = readOnlySoFar === 'maybe-not'
              if (JSON.stringify(wireOf(row)) !== before) emit(row)
              return
            }
          }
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
              unknown: false,
              left: new Set()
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
    noteSubmit(harnuSessionId) {
      const e = byRow.get(harnuSessionId) ?? byNative.get(harnuSessionId)
      const waiting = e?.awaitingPrompt
      if (!e || !waiting || e.heard || e.timer !== undefined) return
      e.awaitingPrompt = undefined
      arm(e, waiting.provider, adapterOwner(waiting.provider, 'boot-watch'))
    },
    forget(harnuSessionId) {
      const e = byRow.get(harnuSessionId)
      if (e) drop(e)
    },
    noteRowMoved(from, to) {
      const e = byNative.get(to)
      if (!e?.left.has(from)) return
      e.row = to
      if (flagged(e)) emit(e)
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
    snapshot: () => [...byRow.values()].filter(flagged).map(wireOf),
    countsFromPrompt: (provider) => deps.countsFrom?.(provider) === 'first-prompt'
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

/** Rows whose line being typed starts with `/`: how many characters it holds. Cleared at the Enter. */
const slashLines = new Map<string, number>()
/** Rows with another kind of line begun, so a later `/` is not its first character. */
const plainLines = new Set<string>()

/**
 * T545 E5 (plan D-4 (b)): bytes Harnu wrote into an agent's PTY. Looked at only for a provider whose
 * M counts from the first prompt; an Enter in them starts that row's M, unless the line is a `/`
 * command, which the client answers itself with no hook (review of #528). Nothing of the bytes is
 * logged or kept but that one fact and the command's length, until the Enter.
 */
export function noteAgentInput(
  agent: { provider: ProviderId; harnuSessionId: string } | undefined,
  data: string
): void {
  if (!agent || !monitor || !monitor.countsFromPrompt(agent.provider)) return
  const row = agent.harnuSessionId
  // eslint-disable-next-line no-control-regex -- escape sequences (keys, paste marks) are not text
  for (const ch of data.replace(/\x1b(?:\[[0-9;?<]*[ -/]*[@-~]|O.|.)?/g, '')) {
    const slash = slashLines.get(row)
    if (ch === '\r') {
      slashLines.delete(row)
      plainLines.delete(row)
      if (slash !== undefined) continue
      monitor.noteSubmit(row)
      return
    }
    if (ch === '\x7f' || ch === '\b') {
      if (slash !== undefined && slash > 1) slashLines.set(row, slash - 1)
      else slashLines.delete(row)
    } else if (ch === '\x03' || ch === '\x15') {
      slashLines.delete(row)
      plainLines.delete(row)
    } else if (ch >= ' ') {
      if (slash !== undefined) slashLines.set(row, slash + 1)
      else if (ch === '/' && !plainLines.has(row)) slashLines.set(row, 1)
      else plainLines.add(row)
    }
  }
}

/** BUG-24: a row's process ended without a `session.ended`: stop watching that row alone. */
export function forgetSessionSignal(harnuSessionId: string): void {
  monitor?.forget(harnuSessionId)
}

/** T545 stp-10: a row was re-keyed (`pty:rekey`): what it showed goes with it. */
export function moveSessionSignal(from: string, to: string): void {
  monitor?.noteRowMoved(from, to)
}

export function signalSnapshot(): SessionSignalWire[] {
  return monitor?.snapshot() ?? []
}
