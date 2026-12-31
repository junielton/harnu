/**
 * BUG-6 — which sessions Harnu started for one step of a mission, so a RESUME keeps its credential.
 *
 * A worker or a verifier gets its scoped credential at its first spawn (`pty.ts`, `claude-new`), from the
 * one-shot note `create_session` or a card's dispatch left (`scope.ts`'s pending spawns). The note is
 * taken once, so a session that is parked, killed by a usage-limit pause, or outlives an app restart came
 * back as a plain `claude --resume` with no credential: either no Harnu server at all, or the operator's
 * main one, where every v4 verb asks for a `sessionId` the worker was told never to pass.
 *
 * This registry remembers, per session id, what the session was started as (role, mission, step) and the
 * folder it was bound to, so a resume of that exact id is given the same scope again. The bearer itself
 * is never stored: it is minted fresh from the server secret at every spawn, as for a first spawn.
 *
 * A Claude session is kept under its bare id, another client's under its address (T545 F7).
 *
 * In memory first; persisted (0600, `<userData>/scoped-sessions.json`) once the server has told it where,
 * so an app restart does not forget it. A broken file never breaks a spawn: it reads as empty.
 */

import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { canonicalSessionId, isProviderSessionId } from '../../shared/session-id'
import { atomicWriteFile } from './atomic-write'
import type { PendingSpawn } from './scope'

const STORE_FILE = 'scoped-sessions.json'
const STORE_MODE = 0o600
/** Enough for months of dispatches; the oldest are dropped first. */
const MAX_ENTRIES = 1000

/** What a session was started as: the step it holds and the folder its credential is bound to. */
export interface ScopedSessionEntry {
  spawn: PendingSpawn
  folder: string
  /** When it was remembered (ms): the order the oldest are dropped in. */
  at: number
}

let entries = new Map<string, ScopedSessionEntry>()
let storeDir: string | undefined
let loaded: Promise<void> | undefined
/** Writes run one after another, so the file is never a mix of two of them. */
let writing: Promise<void> = Promise.resolve()

function parseEntry(raw: unknown): ScopedSessionEntry | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const spawn = r.spawn as Record<string, unknown> | undefined
  if (!spawn || typeof spawn !== 'object') return undefined
  const { role, missionId, stepId } = spawn
  if (role !== 'worker' && role !== 'verifier') return undefined
  if (typeof missionId !== 'string' || missionId === '') return undefined
  if (typeof stepId !== 'string' || stepId === '') return undefined
  if (typeof r.folder !== 'string' || r.folder === '') return undefined
  const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0
  return { spawn: { role, missionId, stepId }, folder: r.folder, at }
}

async function load(dir: string): Promise<void> {
  let raw: string
  try {
    raw = await fs.readFile(path.join(dir, STORE_FILE), 'utf8')
  } catch {
    return
  }
  try {
    const parsed = JSON.parse(raw) as { sessions?: Record<string, unknown> }
    for (const [id, value] of Object.entries(parsed.sessions ?? {})) {
      if (!isKey(id) || entries.has(id)) continue
      const entry = parseEntry(value)
      if (entry) entries.set(id, entry)
    }
  } catch {
    // A corrupt store reads as empty: the sessions it named spawn as they would have before BUG-6.
  }
}

/** A real session's id in the form it is kept under: bare for Claude, an address for another client. */
const isKey = (id: string): boolean => isProviderSessionId(id) && canonicalSessionId(id) === id

const ready = (): Promise<void> => loaded ?? Promise.resolve()

function persist(): Promise<void> {
  const dir = storeDir
  if (!dir) return Promise.resolve()
  const body = JSON.stringify({ sessions: Object.fromEntries(entries) }, null, 2) + '\n'
  writing = writing
    .then(async () => {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      await atomicWriteFile(path.join(dir, STORE_FILE), body, STORE_MODE)
    })
    .catch((err) => console.warn('[scoped-sessions] could not persist:', err))
  return writing
}

/** Persist to `<dir>/scoped-sessions.json`, reading what an earlier run left there first. */
export function configureScopedSessionStore(dir: string): Promise<void> {
  storeDir = dir
  loaded = load(dir)
  return loaded
}

/** Remember that `sessionId` was started as `spawn`, bound to `folder`. */
export async function rememberScopedSession(
  sessionId: string,
  spawn: PendingSpawn,
  folder: string,
  now = Date.now()
): Promise<void> {
  if (!isKey(sessionId) || folder === '') return
  await ready()
  entries.delete(sessionId)
  entries.set(sessionId, {
    spawn: { role: spawn.role, missionId: spawn.missionId, stepId: spawn.stepId },
    folder,
    at: now
  })
  if (entries.size > MAX_ENTRIES) {
    const oldest = [...entries]
      .sort((a, b) => a[1].at - b[1].at)
      .slice(0, entries.size - MAX_ENTRIES)
    for (const [id] of oldest) entries.delete(id)
  }
  await persist()
}

/** What `sessionId` was started as, or `undefined` for a session Harnu never started for a step. */
export async function scopedSessionFor(sessionId: string): Promise<ScopedSessionEntry | undefined> {
  await ready()
  const entry = entries.get(sessionId)
  return entry ? { ...entry, spawn: { ...entry.spawn } } : undefined
}

/** Test seam: forget everything, in memory and where the store points. */
export function resetScopedSessionsForTest(): void {
  entries = new Map()
  storeDir = undefined
  loaded = undefined
  writing = Promise.resolve()
}
