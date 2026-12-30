/**
 * The sessions Harnu started for a client that lists only Harnu's own (T545 E5, plan D-11 (b)).
 *
 * Antigravity keeps a conversation's folder only in its own database, which Harnu never reads, so
 * Harnu cannot rediscover which of its conversations belong where. This ledger remembers it: for each
 * client whose manifest says `externalSessions: 'none'`, the native ids Harnu bound and the folder each
 * was launched in. It feeds two readers: the fleet source's "Harnu's own" filter, and the adapter's
 * listing (through `AdapterContext.ownSessions`). Clients that list outside sessions (Claude, Copilot)
 * are never recorded.
 *
 * Kept across restarts in one small JSON file under Harnu's data folder: ids, folders and bind times
 * only, never anything from the client's own files. Written atomically (temp file, then rename),
 * one write at a time. A missing file starts empty; a corrupt one starts empty and is logged once;
 * neither ever throws. The cap drops the oldest. At boot, a conversation whose folder is gone is
 * pruned through the adapter's own `sessionExists`; one that could not be checked is kept.
 */
import { promises as nodeFs } from 'node:fs'
import { dirname } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ProviderId } from '../shared/agent-adapter'
import { adapterOwner, withOwner } from './monitor/stall-owner'
import type { RoutedEvent } from './adapter-router'

/** The file's name under Harnu's data folder. */
export const OWN_LEDGER_FILE = 'own-sessions.json'
/** The most entries kept per client: the router's own binding cap. */
export const OWN_LEDGER_CAP = 4096
/**
 * The boot check asks about this many conversations at once, then pauses so the event loop goes idle
 * (P1): the cap's worth in one go held the main thread 79 ms on a CI machine.
 */
const CHECK_BATCH = 500
const CHECK_GAP_MS = 8

export interface OwnSessionEntry {
  nativeId: string
  /** The folder Harnu launched the session in. */
  cwd: string
  /** Epoch ms of the binding. */
  boundAt: number
}

export interface OwnSessionLedgerDeps {
  /** Where to keep it; absent: memory only. */
  file?: string
  /** Whether `provider` lists only Harnu's own sessions (its declared `externalSessions: 'none'`). */
  ownOnly(provider: ProviderId): boolean
  cap?: number
  now?: () => number
  log?: (line: string) => void
  /** The file system; tests inject a slow or failing one. */
  fs?: LedgerFs
}

/** The file calls the ledger makes. */
export type LedgerFs = Pick<typeof nodeFs, 'readFile' | 'writeFile' | 'rename' | 'mkdir' | 'rm'>

export interface OwnSessionLedger {
  /** Read the file. Missing or corrupt: empty. Never throws. */
  load(): Promise<void>
  /** A session of `provider` was bound to `nativeId` in `cwd`. Ignored for other clients. */
  note(provider: ProviderId, nativeId: string, cwd: string): void
  /** Every id kept for `provider`, as a copy. */
  ids(provider: ProviderId): ReadonlySet<string>
  /** Every entry kept for `provider`, oldest first, as a copy. */
  entries(provider: ProviderId): OwnSessionEntry[]
  /**
   * Drop the entries whose session `exists` says is gone (`false`). `unknown`, or a check that
   * throws, keeps the entry. Returns how many were dropped.
   */
  prune(
    provider: ProviderId,
    exists: (nativeId: string) => Promise<boolean | 'unknown'>
  ): Promise<number>
  /** Wait for the pending write, if any. */
  flush(): Promise<void>
}

const MAX_TEXT = 4096

function validEntry(x: unknown): x is OwnSessionEntry {
  const e = x as Partial<OwnSessionEntry> | null
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof e.nativeId === 'string' &&
    e.nativeId.length > 0 &&
    e.nativeId.length <= 200 &&
    typeof e.cwd === 'string' &&
    e.cwd.length > 0 &&
    e.cwd.length <= MAX_TEXT &&
    typeof e.boundAt === 'number' &&
    Number.isFinite(e.boundAt)
  )
}

export function createOwnSessionLedger(deps: OwnSessionLedgerDeps): OwnSessionLedger {
  const cap = Math.max(1, deps.cap ?? OWN_LEDGER_CAP)
  const now = deps.now ?? Date.now
  const log = deps.log ?? ((line: string): void => console.warn(line))
  const fs: LedgerFs = deps.fs ?? nodeFs
  /** provider → native id → entry, insertion-ordered (oldest first). */
  const byProvider = new Map<ProviderId, Map<string, OwnSessionEntry>>()
  let loggedCorrupt = false
  let writing: Promise<void> = Promise.resolve()
  let dirty = false
  /** The file exists but could not be read: what it holds is not in memory, so nothing replaces it. */
  let unread = false

  function table(provider: ProviderId): Map<string, OwnSessionEntry> {
    let t = byProvider.get(provider)
    if (!t) byProvider.set(provider, (t = new Map()))
    return t
  }

  function put(provider: ProviderId, e: OwnSessionEntry): void {
    const t = table(provider)
    t.delete(e.nativeId)
    t.set(e.nativeId, e)
    while (t.size > cap) t.delete(t.keys().next().value as string)
  }

  function serialize(): string {
    const providers: Record<string, OwnSessionEntry[]> = {}
    for (const [p, t] of byProvider) if (t.size > 0) providers[p] = [...t.values()]
    return JSON.stringify({ version: 1, providers }, null, 2) + '\n'
  }

  /** Read the file into memory, under what this run already noted. */
  async function readIn(file: string): Promise<void> {
    unread = false
    let text: string
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      unread = true
      logOnce(`[own-sessions] could not read ${file}, keeping it: ${(err as Error).message}`)
      return
    }
    // One file holds every client, so its owner names no adapter.
    if (withOwner('ledger:own-sessions.load', 'job', () => absorb(text))) return
    const aside = `${file}.broken-${now().toString(36)}`
    try {
      await fs.rename(file, aside)
      logOnce(`[own-sessions] ${file} is not a ledger: moved to ${aside}, starting empty`)
    } catch (err) {
      unread = true
      logOnce(`[own-sessions] ${file} is not a ledger, keeping it: ${(err as Error).message}`)
    }
  }

  /** Put the file's text in the tables, under what this run already noted. False: not a ledger. */
  function absorb(text: string): boolean {
    let parsed: { providers?: Record<string, unknown> } | null = null
    try {
      parsed = JSON.parse(text) as { providers?: Record<string, unknown> }
    } catch {
      parsed = null
    }
    const providers = parsed?.providers
    if (!providers || typeof providers !== 'object') return false
    const noted = [...byProvider].map(([p, t]) => [p, [...t.values()]] as const)
    for (const [p, list] of Object.entries(providers)) {
      if (!deps.ownOnly(p) || !Array.isArray(list)) continue
      for (const e of list) {
        if (validEntry(e)) put(p, { nativeId: e.nativeId, cwd: e.cwd, boundAt: e.boundAt })
      }
    }
    for (const [p, list] of noted) for (const e of list) put(p, e)
    return true
  }

  function logOnce(line: string): void {
    if (loggedCorrupt) return
    loggedCorrupt = true
    log(line)
  }

  async function writeNow(file: string, provider: ProviderId): Promise<void> {
    dirty = false
    // A file that could not be read at load may hold earlier rows: read it now, or leave it alone.
    if (unread) await readIn(file)
    if (unread) return
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`
    try {
      await fs.mkdir(dirname(file), { recursive: true })
      // The save's synchronous work, named (P9) after the client whose change queued it.
      const text = withOwner(adapterOwner(provider, 'ledger-save'), 'job', serialize)
      await fs.writeFile(tmp, text, { mode: 0o600 })
      await fs.rename(tmp, file)
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined)
      log(`[own-sessions] could not save ${file}: ${(err as Error).message}`)
    }
  }

  function save(provider: ProviderId): void {
    const file = deps.file
    if (!file || dirty) return
    dirty = true
    // One write at a time; notes that land while one runs ride the next.
    writing = writing.then(() => writeNow(file, provider))
  }

  return {
    async load() {
      if (deps.file) await readIn(deps.file)
    },
    note(provider, nativeId, cwd) {
      if (!deps.ownOnly(provider)) return
      put(provider, { nativeId, cwd, boundAt: now() })
      save(provider)
    },
    ids: (provider) => new Set(byProvider.get(provider)?.keys() ?? []),
    entries: (provider) => [...(byProvider.get(provider)?.values() ?? [])].map((e) => ({ ...e })),
    async prune(provider, exists) {
      const t = byProvider.get(provider)
      if (!t || t.size === 0) return 0
      const kept = [...t.values()]
      const gone: OwnSessionEntry[] = []
      for (let at = 0; at < kept.length; at += CHECK_BATCH) {
        if (at > 0) await sleep(CHECK_GAP_MS)
        // Issuing a batch of checks is the synchronous work here (P9).
        const checks = withOwner(adapterOwner(provider, 'boot-check'), 'job', () =>
          kept.slice(at, at + CHECK_BATCH).map(async (e) => {
            try {
              if ((await exists(e.nativeId)) === false) gone.push(e)
            } catch {
              // Could not check: keep it.
            }
          })
        )
        await Promise.all(checks)
      }
      let dropped = 0
      for (const e of gone) {
        // Bound again while the check ran: a new entry, which the answer was not about.
        if (t.get(e.nativeId) !== e) continue
        t.delete(e.nativeId)
        dropped++
      }
      if (dropped > 0) save(provider)
      return dropped
    },
    async flush() {
      // A save queued while one runs rides the next write: wait until nothing new is queued.
      let seen: Promise<void>
      do {
        seen = writing
        await seen
      } while (seen !== writing)
    }
  }
}

/** The most launched rows remembered while their identity is pending. */
const PENDING_CAP = 4096

/**
 * Feed `ledger` from the router (T545 E5): a launch's `session.started` names its folder, and its
 * `identity.bound` (at spawn for a resume, from the first hook for a new launch) names the session.
 * Only clients that list only their own sessions are followed. Returns the unsubscribe.
 */
export function recordOwnSessions(
  ledger: OwnSessionLedger,
  addSink: (sink: (routed: RoutedEvent) => void) => () => void,
  ownOnly: (provider: ProviderId) => boolean,
  ready: Promise<void> = Promise.resolve()
): () => void {
  /** Row → the folder its launch named, until its identity arrives. */
  const launchedIn = new Map<string, string>()
  return addSink(({ provider, event }) => {
    if (!ownOnly(provider)) return
    if (event.type === 'session.started') {
      const row = event.ref.harnuSessionId
      if (row === undefined) return
      launchedIn.delete(row)
      launchedIn.set(row, event.cwd)
      if (launchedIn.size > PENDING_CAP) launchedIn.delete(launchedIn.keys().next().value as string)
      return
    }
    if (event.type !== 'identity.bound') return
    const cwd = launchedIn.get(event.harnuSessionId)
    if (cwd === undefined) return
    launchedIn.delete(event.harnuSessionId)
    // Never before the file is read, or a save would drop what it held.
    void ready.then(() => ledger.note(provider, event.nativeId, cwd))
  })
}

export interface OwnSessionBootDeps {
  ledger: OwnSessionLedger
  /** The ledger's `load()`, started early. */
  loaded: Promise<void>
  providers(): ProviderId[]
  ownOnly(provider: ProviderId): boolean
  /** The provider's one-stat existence check, if its adapter has one. */
  existsFor(provider: ProviderId): ((nativeId: string) => Promise<boolean | 'unknown'>) | undefined
  /** Start the adapter router; its adapters read the ledger. */
  startRouter(): Promise<void>
  log?: (line: string) => void
}

/**
 * The boot order the first listing depends on (T545 E5): the ledger is read before the router
 * starts and before anything is listed, so the first listing already holds the sessions Harnu
 * started in earlier runs; then conversations whose folder is gone are pruned. A prune that fails
 * keeps everything.
 */
export async function bootOwnSessions(deps: OwnSessionBootDeps): Promise<void> {
  await deps.loaded
  await deps.startRouter()
  try {
    await Promise.all(
      deps
        .providers()
        .filter(deps.ownOnly)
        .map((provider) => {
          const exists = deps.existsFor(provider)
          return exists ? deps.ledger.prune(provider, exists) : 0
        })
    )
  } catch (err) {
    ;(deps.log ?? console.warn)(`[own-sessions] prune failed: ${(err as Error).message}`)
  }
}
