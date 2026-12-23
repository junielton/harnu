/**
 * A folder with session digests off (O1, O4): one test per path that writes a digest, each over
 * the real engine and the real switch, with a folder that is on as the control.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  ipcMain: { handle: (): void => {} }
}))

import { digestRefusal, setSessionDigests } from '../src/main/session-digests'
import {
  createDigestEngine,
  LONG_IDLE_MS,
  type DigestEngineDeps
} from '../src/main/mcp/digest-engine'
import { emptyFacts, type TranscriptFacts } from '../src/main/mcp/digest-transcript'
import { deriveTranscriptTruth } from '../src/main/transcript-truth'
import type { HookTaskEvent } from '../src/main/detect/task-state-hub'

const NOW = Date.parse('2026-12-23T12:00:00.000Z')
const LAST_AT = '2026-12-23T11:00:00.000Z'

let tmp: string
let offFolder: string
let onFolder: string

beforeEach(async () => {
  tmp = mkRealTmp('digest-capture-')
  userData.dir = join(tmp, 'userData')
  offFolder = join(tmp, 'quiet')
  onFolder = join(tmp, 'loud')
  mkdirSync(offFolder)
  mkdirSync(onFolder)
  await setSessionDigests(offFolder, false)
})

afterEach(() => rmSync(tmp, { recursive: true, force: true }))

/** Sessions whose id starts with `off` ran in the folder that is off. */
const folderOf = (id: string): string => (id.startsWith('off') ? offFolder : onFolder)

function engine(over: Partial<DigestEngineDeps> = {}) {
  const facts: TranscriptFacts = {
    ...emptyFacts(),
    userTurns: 3,
    firstAt: '2026-12-23T10:00:00.000Z',
    lastAt: LAST_AT
  }
  const written: string[] = []
  const handoffs: string[] = []
  const timers: Array<() => unknown> = []
  const e = createDigestEngine({
    resolveSession: async (id) => ({ transcriptPath: `/t/${id}.jsonl`, folder: folderOf(id) }),
    readFacts: async () => ({ facts, offset: 1 }),
    readTruth: async () => deriveTranscriptTruth([]),
    gatherGit: async () => ({ kind: 'no-git' }),
    writeDigest: async (_folder, _page, _entry, id) => {
      written.push(id)
      return { ok: true }
    },
    writeHandoff: async (folder) => void handoffs.push(folder),
    memoryCheckout: async (folder) => folder,
    captureRefusal: digestRefusal,
    now: () => NOW,
    setTimer: (fn, ms) => {
      if (ms === LONG_IDLE_MS) timers.push(fn)
      return timers.length
    },
    clearTimer: () => undefined,
    ...over
  })
  return { e, written, handoffs, timers }
}

const edge = (sessionId: string, event: string, taskState: string): HookTaskEvent =>
  ({ sessionId, event, taskState, ts: NOW, source: 'hook' }) as HookTaskEvent

describe('session digests off for a folder', () => {
  it('writes none when the session ends, and still asks for the handoff', async () => {
    const { e, written, handoffs } = engine()
    await e.onTaskEdge(edge('off-1', 'SessionEnd', 'completed'))
    await e.onTaskEdge(edge('on-1', 'SessionEnd', 'completed'))
    expect(written).toEqual(['on-1'])
    expect(handoffs).toEqual([offFolder, onFolder])
  })

  it('writes none when the session compacts', async () => {
    const { e, written } = engine()
    await e.onTaskEdge(edge('off-1', 'PreCompact', 'working'))
    await e.onTaskEdge(edge('on-1', 'PreCompact', 'working'))
    expect(written).toEqual(['on-1'])
  })

  it('writes none when the session sits idle', async () => {
    const { e, written, timers } = engine()
    void e.onTaskEdge(edge('off-1', 'Stop', 'idle'))
    void e.onTaskEdge(edge('on-1', 'Stop', 'idle'))
    expect(timers).toHaveLength(2)
    for (const fire of [...timers]) await fire()
    expect(written).toEqual(['on-1'])
  })

  const candidate = (id: string, ageMs = 3_600_000) => ({
    sessionId: id,
    folder: folderOf(id),
    transcriptPath: `/t/${id}.jsonl`,
    mtimeMs: NOW - ageMs
  })

  it('writes none in the catch-up sweep', async () => {
    const { e, written } = engine()
    await e.catchUp([candidate('off-1'), candidate('on-1')])
    expect(written).toEqual(['on-1'])
  })

  // The pass takes the ten oldest: sessions it would refuse must not take those places.
  it('does not let refused sessions fill a catch-up pass', async () => {
    const { e, written } = engine()
    const off = Array.from({ length: 12 }, (_, i) => candidate(`off-${i}`, 7_200_000))
    await e.catchUp([...off, candidate('on-1')])
    expect(written).toEqual(['on-1'])
  })

  // Cleanup's digest of a removed worktree's sessions, into the repository that owns it.
  it('writes none for a removed worktree into its owning repository', async () => {
    const { e, written } = engine()
    const orphan = (id: string, folder: string) => ({
      sessionId: id,
      transcriptPath: `/t/${id}.jsonl`,
      folder,
      memoryFolder: onFolder,
      branch: null
    })
    const goneOff = join(tmp, 'gone-off')
    await setSessionDigests(goneOff, false)
    await e.digestTranscriptInto(orphan('a', goneOff))
    await e.digestTranscriptInto(orphan('b', join(tmp, 'gone-on')))
    expect(written).toEqual(['b'])
  })

  it('writes none when the switch goes off while the digest is being built', async () => {
    const { e, written } = engine({
      readTruth: async () => {
        await setSessionDigests(onFolder, false)
        return deriveTranscriptTruth([])
      }
    })
    await e.digestNow('on-1', 'ended')
    expect(written).toEqual([])
  })

  it('writes none, once turned back on, for a session that ran before', async () => {
    await setSessionDigests(offFolder, true, Date.parse(LAST_AT) + 1_000)
    const { e, written } = engine()
    await e.digestNow('off-1', 'ended')
    await e.catchUp([candidate('off-2', NOW - Date.parse(LAST_AT))])
    await e.digestNow('on-1', 'ended')
    expect(written).toEqual(['on-1'])
  })

  it('writes one, once turned back on, for a session active since', async () => {
    await setSessionDigests(offFolder, true, Date.parse(LAST_AT) - 1_000)
    const { e, written } = engine()
    await e.digestNow('off-1', 'ended')
    expect(written).toEqual(['off-1'])
  })
})
