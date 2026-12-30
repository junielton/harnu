import { readFile, writeFile } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import {
  foldFleetTelemetry,
  LAST_KNOWN_RETENTION_MS,
  TELEMETRY_TTL_MS,
  type FleetTelemetry,
  type SessionTelemetry
} from './statusline-parse'
import { captureFleet as captureFleetToHistory } from './usage-history'
import { compose, mergePart, type CompanionPart } from './telemetry-compose-core'
import type { AdapterEvent, TelemetryReading } from '../shared/agent-adapter'

/**
 * The neutral per-session telemetry store (T389 P1W6 §7.3). Two writers feed a Claude session's record: the statusLine
 * blob (`ingestStatusline`) and the companion mod's readings (`ingestCompanion`). The pure
 * composition (`telemetry-compose-core.ts`) decides which writer owns which field; this shell
 * keeps the maps, the cache, the debounced renderer push, and runs one **commit** per accepted
 * write: compose, set, persist, feed usage history, emit.
 *
 * A client behind the adapter seam is the third writer (T545 F5, `ingestAdapter`). Its records are kept
 * apart: they reach the footer, and never the fleet figure, usage history or the cache, which are all
 * about the Claude account (ADR-0028 §8: rate limits are account-wide per client).
 *
 * `captureFleet` is in the commit and not in a writer, so usage history is fed whichever source
 * wrote (R14). This module imports nothing from `src/main/companion` and nothing that edits
 * `~/.claude/settings.json`: the statusLine's install, self-heal and exit cleanup cannot depend
 * on companion state (lesson framework/005). The companion adapter calls in, never the reverse.
 */

export interface TelemetryPayload {
  /** LIVE records only: updated within {@link TELEMETRY_TTL_MS}. */
  perSession: SessionTelemetry[]
  /**
   * Records older than the TTL, kept (up to {@link LAST_KNOWN_RETENTION_MS}) so the footer can show
   * a session's last known values, dimmed and aged, instead of going blank (BUG-196). Never to be
   * presented as live and never part of `fleet`.
   */
  lastKnown: SessionTelemetry[]
  fleet: FleetTelemetry
}

export interface TelemetryStoreDeps {
  now(): number
  /** Usage history's capture (issue #19); fire-and-forget, it swallows its own errors. */
  captureFleet(fleet: FleetTelemetry, now: number): void | Promise<void>
  /** Where the composed map is persisted; `null` for none. */
  cachePath(): string | null
  /** The debounced push to the renderer. */
  send(payload: TelemetryPayload): void
}

export interface TelemetryStore {
  ingestStatusline(t: SessionTelemetry): void
  /**
   * One companion reading (`part` holds only the groups it carried). `owned` is the arbiter's
   * answer for the `telemetry` family now: not owned drops whatever the companion held for the
   * session, so the statusLine record passes through untouched.
   */
  ingestCompanion(sid: string, part: CompanionPart, owned: boolean): void
  /** Lease loss, session end, kill switch: every group returns to the statusLine at once. */
  dropCompanion(sid: string): void
  /**
   * T545 F5: one event of a session whose client reports through its adapter. `key` is the key its row
   * has now. A reading adds to what is held, and the tokens of a turn are computed here, above the
   * adapter line (ADR-0028 §3): the session's total less the total when the turn started.
   */
  ingestAdapter(key: string, event: AdapterEvent): void
  /** T545 F5: that session's row has another key now; its numbers move with it. */
  rekeyAdapter(from: string, to: string): void
  getTelemetryPayload(): TelemetryPayload
  /** The last `context.tokens` a session reported, or null. */
  lastContextTokens(sid: string): number | null
  /** Sessions the companion currently writes for. */
  companionSids(): string[]
  /** Raw statusLine blobs, for the parity ledger. Returns the unsubscribe. */
  onStatusline(fn: (t: SessionTelemetry) => void): () => void
  hydrate(): Promise<void>
  flushSync(): void
  close(): void
}

const DEBOUNCE_MS = 150
/** Debounce for persisting the telemetry map to disk (survives app restarts). */
const CACHE_WRITE_MS = 1_000

/** What the store holds for one session of a client behind the adapter seam. */
interface AdapterSession {
  reading: TelemetryReading
  inTurn: boolean
  /** The client's own id of the session the numbers are of. */
  nativeId?: string
  /** The session's total when its last turn started; absent when no turn started or it was not known. */
  turnBase?: number
  /** When the last reading came; absent until one does, and then there is nothing to show. */
  atMs?: number
}

function adapterTelemetry(key: string, s: AdapterSession, atMs: number): SessionTelemetry {
  const { reading, turnBase } = s
  const { sessionTokens, contextPercent } = reading
  return {
    sessionId: key,
    // Never the folder: another client's new session there would borrow this record by it.
    cwd: null,
    modelId: reading.modelId ?? '',
    modelName: reading.modelName ?? '',
    costUsd: null,
    linesAdded: null,
    linesRemoved: null,
    durationMs: null,
    contextPercent: contextPercent !== undefined ? Math.round(contextPercent) : null,
    contextWindowSize: reading.contextWindowSize ?? null,
    turnTokens:
      sessionTokens !== undefined && turnBase !== undefined && reading.turnTokensKnown !== false
        ? Math.max(0, sessionTokens - turnBase)
        : null,
    exceeds200k: false,
    effortLevel: reading.effortLevel ?? null,
    thinkingEnabled: false,
    outputStyle: null,
    pr: null,
    rateLimits: { fiveHour: null, sevenDay: null },
    updatedAtMs: atMs
  }
}

export function createTelemetryStore(deps: TelemetryStoreDeps): TelemetryStore {
  /** What `getTelemetryPayload` serves: the composed record per session. */
  const telemetry = new Map<string, SessionTelemetry>()
  /** The statusLine's own record per session (or the last restored one after a restart). */
  const statusline = new Map<string, SessionTelemetry>()
  /** What the companion holds for sessions it owns; presence means "owned". */
  const parts = new Map<string, CompanionPart>()
  const tokens = new Map<string, number>()
  /** Sessions of clients behind the adapter seam, by their row's key. */
  const adapterSessions = new Map<string, AdapterSession>()
  const statuslineListeners = new Set<(t: SessionTelemetry) => void>()
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let cacheTimer: ReturnType<typeof setTimeout> | null = null

  const payload = (): TelemetryPayload => {
    const now = deps.now()
    const perSession: SessionTelemetry[] = []
    const lastKnown: SessionTelemetry[] = []
    for (const t of telemetry.values()) {
      if (now - t.updatedAtMs <= TELEMETRY_TTL_MS) perSession.push(t)
      else if (now - t.updatedAtMs <= LAST_KNOWN_RETENTION_MS) lastKnown.push(t)
    }
    for (const [key, s] of adapterSessions) {
      if (s.atMs !== undefined && now - s.atMs <= TELEMETRY_TTL_MS)
        perSession.push(adapterTelemetry(key, s, s.atMs))
    }
    return { perSession, lastKnown, fleet: foldFleetTelemetry(telemetry, now) }
  }

  /** Persisted: every record still inside the last-known retention, expired ones included. */
  const serialize = (): string => {
    const now = deps.now()
    return JSON.stringify(
      [...telemetry.values()].filter((t) => now - t.updatedAtMs <= LAST_KNOWN_RETENTION_MS)
    )
  }

  function scheduleCacheWrite(): void {
    if (cacheTimer) clearTimeout(cacheTimer)
    cacheTimer = setTimeout(() => {
      cacheTimer = null
      const path = deps.cachePath()
      if (path) void writeFile(path, serialize(), 'utf8').catch(() => {})
    }, CACHE_WRITE_MS)
  }

  function scheduleEmit(): void {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      try {
        deps.send(payload())
      } catch {
        // the renderer may be gone: it pulls the payload again at store init
      }
    }, DEBOUNCE_MS)
  }

  /** compose → set → persist → feed usage history → emit. */
  function commit(sid: string): void {
    const composed = compose(
      statusline.get(sid) ?? null,
      parts.get(sid) ?? null,
      parts.has(sid),
      sid
    )
    if (composed) telemetry.set(sid, composed)
    else telemetry.delete(sid)
    scheduleCacheWrite()
    // Fire-and-forget and fail-safe: the capture layer swallows its own errors, so it can never
    // block or break either writer.
    const now = deps.now()
    try {
      void Promise.resolve(deps.captureFleet(foldFleetTelemetry(telemetry, now), now)).catch(
        () => {}
      )
    } catch {
      // history is evidence, never a dependency of the footer
    }
    scheduleEmit()
  }

  return {
    ingestStatusline(t) {
      statusline.set(t.sessionId, t)
      for (const fn of [...statuslineListeners]) {
        try {
          fn(t)
        } catch {
          // a listener's failure never stops the ingest
        }
      }
      commit(t.sessionId)
    },

    ingestCompanion(sid, part, owned) {
      if (part.context?.tokens !== undefined) tokens.set(sid, part.context.tokens)
      if (!owned) {
        // Shadow, no lease, unproven: the statusLine record passes through untouched.
        if (parts.delete(sid)) commit(sid)
        return
      }
      parts.set(sid, mergePart(parts.get(sid) ?? null, part))
      commit(sid)
    },

    dropCompanion(sid) {
      tokens.delete(sid)
      if (parts.delete(sid)) commit(sid)
    },

    ingestAdapter(key, event) {
      if (event.type === 'session.ended') {
        if (adapterSessions.delete(key)) scheduleEmit()
        return
      }
      if (event.type === 'session.started') {
        adapterSessions.set(key, { reading: {}, inTurn: false })
        return
      }
      if (event.type === 'identity.bound') {
        // T545 F5: the row went on with another session of its client: none of its numbers are that one's.
        const known = adapterSessions.get(key)
        if (known?.nativeId !== undefined && known.nativeId !== event.nativeId) {
          adapterSessions.set(key, { reading: {}, inTurn: false, nativeId: event.nativeId })
          scheduleEmit()
        } else if (known) known.nativeId = event.nativeId
        return
      }
      if (event.type !== 'state.changed' && event.type !== 'telemetry.updated') return
      const s = adapterSessions.get(key) ?? { reading: {}, inTurn: false }
      adapterSessions.set(key, s)
      if (event.type === 'telemetry.updated') {
        s.reading = { ...s.reading, ...event.telemetry }
        s.atMs = deps.now()
      } else {
        const running = event.state === 'working' || event.state === 'needs-input'
        if (running && !s.inTurn) {
          s.turnBase = s.reading.sessionTokens
          delete s.reading.turnTokensKnown
        }
        s.inTurn = running
      }
      if (s.atMs !== undefined) scheduleEmit()
    },

    rekeyAdapter(from, to) {
      const s = adapterSessions.get(from)
      if (!s || from === to) return
      adapterSessions.delete(from)
      adapterSessions.set(to, s)
      scheduleEmit()
    },

    getTelemetryPayload: payload,
    lastContextTokens: (sid) => tokens.get(sid) ?? null,
    companionSids: () => [...parts.keys()],

    onStatusline(fn) {
      statuslineListeners.add(fn)
      return () => void statuslineListeners.delete(fn)
    },

    /**
     * Seed the maps from the persisted cache. Without this every restart blanked the per-session
     * HUD until each session's NEXT turn. Records past the TTL are restored too (up to the
     * last-known retention) but are served only as `lastKnown`, never as live. A restored record
     * stands in for the statusLine's, so a lease loss falls back to the last known values; the
     * companion groups re-prove after the re-hello.
     */
    async hydrate() {
      const path = deps.cachePath()
      if (!path) return
      try {
        const arr: unknown = JSON.parse(await readFile(path, 'utf8'))
        if (!Array.isArray(arr)) return
        const now = deps.now()
        for (const entry of arr) {
          if (!entry || typeof entry !== 'object') continue
          const t = entry as SessionTelemetry
          if (typeof t.sessionId !== 'string' || typeof t.updatedAtMs !== 'number') continue
          if (now - t.updatedAtMs > LAST_KNOWN_RETENTION_MS) continue
          telemetry.set(t.sessionId, t)
          statusline.set(t.sessionId, t)
        }
      } catch {
        /* no/unreadable cache — cold start */
      }
    },

    flushSync() {
      if (cacheTimer) {
        clearTimeout(cacheTimer)
        cacheTimer = null
      }
      const path = deps.cachePath()
      if (!path) return
      try {
        writeFileSync(path, serialize(), 'utf8')
      } catch {
        /* best-effort cache */
      }
    },

    close() {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = null
      if (cacheTimer) clearTimeout(cacheTimer)
      cacheTimer = null
    }
  }
}

// ---- The app's one store -------------------------------------------------------------------

const config: Pick<TelemetryStoreDeps, 'cachePath' | 'send'> = {
  cachePath: () => null,
  send: () => {}
}

const store = createTelemetryStore({
  now: () => Date.now(),
  captureFleet: (fleet, now) => captureFleetToHistory(fleet, now),
  cachePath: () => config.cachePath(),
  send: (p) => config.send(p)
})

/** Called once by `statusline.ts`, which owns the Electron side (the userData path, the window). */
export function configureTelemetryStore(c: Pick<TelemetryStoreDeps, 'cachePath' | 'send'>): void {
  config.cachePath = c.cachePath
  config.send = c.send
}

export const telemetryStore = (): TelemetryStore => store
export const ingestStatusline: TelemetryStore['ingestStatusline'] = (t) => store.ingestStatusline(t)
export const ingestCompanion: TelemetryStore['ingestCompanion'] = (sid, part, owned) =>
  store.ingestCompanion(sid, part, owned)
export const ingestAdapterTelemetry: TelemetryStore['ingestAdapter'] = (key, event) =>
  store.ingestAdapter(key, event)
export const rekeyAdapterTelemetry: TelemetryStore['rekeyAdapter'] = (from, to) =>
  store.rekeyAdapter(from, to)
export const dropCompanion: TelemetryStore['dropCompanion'] = (sid) => store.dropCompanion(sid)
export const getTelemetryPayload: TelemetryStore['getTelemetryPayload'] = () =>
  store.getTelemetryPayload()
export const lastContextTokens: TelemetryStore['lastContextTokens'] = (sid) =>
  store.lastContextTokens(sid)
