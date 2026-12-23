/**
 * A folder with session digests off (O1, O4): one test per path that writes a digest, each over
 * the real engine and the real switch, with a folder that is on as the control.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, rmSync } from 'node:fs'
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
import { readTranscriptFacts } from '../src/main/mcp/digest-io'
import { serializeDigestState, type DigestState } from '../src/main/mcp/digest-state'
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

// The state file keeps what each digest saw, so it may hold only what a written digest held (V1).
describe('the engine state of a folder that goes off', () => {
  const ON_WORDS = 'SAID-WHILE-ON'
  const OFF_WORDS = 'SAID-WHILE-OFF'

  /** Appends one exchange: a user turn and what the assistant answered. */
  function say(id: string, words: string, at: string): void {
    const turn = (type: 'user' | 'assistant', content: unknown): string =>
      `${JSON.stringify({ type, timestamp: at, message: { role: type, id: `m-${words}`, content } })}\n`
    appendFileSync(
      join(tmp, `${id}.jsonl`),
      turn('user', `${words}: please`) +
        turn('assistant', [{ type: 'text', text: `${words}: done` }])
    )
  }

  /** The real reader over real files, so what is saved is what was really read. */
  async function digestedWhileOn(state?: DigestState) {
    for (const id of ['on-said', 'on-other'])
      for (let i = 0; i < 3; i++) say(id, ON_WORDS, `2026-12-23T10:0${i}:00.000Z`)
    const saved: DigestState[] = []
    const reads: Array<number | undefined> = []
    const { e, written } = engine({
      resolveSession: async (id) => ({
        transcriptPath: join(tmp, `${id}.jsonl`),
        folder: offFolder
      }),
      readFacts: (path, from) => {
        reads.push(from?.offset)
        return readTranscriptFacts(path, from)
      },
      saveState: (s) => void saved.push(s)
    })
    await setSessionDigests(offFolder, true, Date.parse('2026-12-23T09:00:00.000Z'))
    await e.digestNow('on-said', 'compact')
    expect(written).toEqual(['on-said'])
    const stored = (): string => serializeDigestState(saved[saved.length - 1])
    return { e, written, saved, reads, stored }
  }

  /** Another folder's digest, which writes the whole state again. */
  async function anotherDigests(e: ReturnType<typeof engine>['e']): Promise<void> {
    await setSessionDigests(offFolder, true, Date.parse('2026-12-23T09:00:00.000Z'))
    await e.digestNow('on-other', 'compact')
  }

  it('saves none of what was said after the switch went off', async () => {
    const { e, written, stored } = await digestedWhileOn()
    await setSessionDigests(offFolder, false)
    say('on-said', OFF_WORDS, '2026-12-23T10:30:00.000Z')
    await e.digestNow('on-said', 'compact')
    await anotherDigests(e)
    expect(written).toEqual(['on-said', 'on-other'])
    expect(stored()).not.toContain(OFF_WORDS)
    // What the written digest held is still there, so a restart does not digest it twice.
    expect(Object.keys(JSON.parse(stored()).sessions).sort()).toEqual(['on-other', 'on-said'])
    expect(stored()).toContain(ON_WORDS)
  })

  it('saves none of what a session said before digests came back on', async () => {
    const { e, written, stored } = await digestedWhileOn()
    await setSessionDigests(offFolder, false)
    say('on-said', OFF_WORDS, '2026-12-23T10:30:00.000Z')
    await setSessionDigests(offFolder, true, Date.parse('2026-12-23T10:45:00.000Z'))
    await e.digestNow('on-said', 'compact')
    expect(written).toEqual(['on-said'])
    // The other session is older than the switch-on too, so it says something new first.
    say('on-other', ON_WORDS, '2026-12-23T11:00:00.000Z')
    await e.digestNow('on-other', 'compact')
    expect(written).toEqual(['on-said', 'on-other'])
    expect(stored()).not.toContain(OFF_WORDS)
  })

  // The read cursor stays in memory, so a session that is off is not read from the start each time.
  it('reads a session that is off whole only once, however often it goes idle', async () => {
    for (let i = 0; i < 3; i++) say('on-quiet', OFF_WORDS, `2026-12-23T10:0${i}:00.000Z`)
    const reads: Array<number | undefined> = []
    const { e, written } = engine({
      resolveSession: async (id) => ({
        transcriptPath: join(tmp, `${id}.jsonl`),
        folder: offFolder
      }),
      readFacts: (path, from) => {
        reads.push(from?.offset)
        return readTranscriptFacts(path, from)
      }
    })
    for (let i = 0; i < 10; i++) await e.digestNow('on-quiet', 'idle')
    expect(written).toEqual([])
    expect(reads).toHaveLength(10)
    expect(reads.filter((offset) => offset === undefined)).toHaveLength(1)
  })
})
