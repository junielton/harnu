/**
 * S-3 (spec 2026-12-01-fast-cold-boot, AC-24, AC-25, AC-27, AC-28): the first chunk of the boot stream
 * is built from 64 KB head reads of every transcript that is not known live, and the same slugs are fully
 * scraped right after, as a later chunk. Real fixture roots: the scan under test is the one production
 * runs through the fleet model, only the root differs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { mkRealTmpAsync, realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({ userDataDir: '' }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [] })
}))

import {
  scanFoldersUncached,
  markSessionLive,
  __resetHeaderCacheForTests,
  __resetSubagentHeaderCacheForTests,
  __resetLiveSessionsForTests,
  __jsonlBytesReadForTests,
  __subagentHeaderReadsForTests,
  __subagentMetaReadsForTests,
  setLiveSeed,
  LIVE_SEED_WAIT_MS,
  __lastLiveSeedWaitForTests,
  type FoldersChunk,
  type SessionEntry
} from '../src/main/claude-reader'
import {
  getFleetFolders,
  openFoldersStream,
  __setRootDirForTests,
  __resetFleetModelForTests,
  __setCompletionDepsForTests
} from '../src/main/fleet-model'
import type { FolderEntry } from '../src/main/folder-model'
import { startSessionRegistryWatcher } from '../src/main/session-registry-watch'
import { handleToolCall } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'

const DAY = 86_400_000
const HEAD = 64 * 1024

let root: string
let made: string[]
beforeEach(async () => {
  h.userDataDir = await mkRealTmpAsync('harnu-s3-ud-')
  root = await mkRealTmpAsync('harnu-s3-')
  made = []
  __resetHeaderCacheForTests()
  __resetSubagentHeaderCacheForTests()
  __resetLiveSessionsForTests()
  await __resetFleetModelForTests()
  __setRootDirForTests(root)
  __setCompletionDepsForTests({ autoStart: false })
})
afterEach(async () => {
  vi.restoreAllMocks()
  __resetLiveSessionsForTests()
  await __resetFleetModelForTests()
  await fs.rm(root, { recursive: true, force: true })
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  for (const d of made) await fs.rm(d, { recursive: true, force: true })
})

async function existingCwd(): Promise<string> {
  const d = await mkRealTmpAsync('harnu-s3-cwd-')
  made.push(d)
  return d
}
const goneCwd = (name: string): string => path.join(realTmpdir(), `harnu-s3-gone-${name}`)

const env = (sid: string, cwd: string): object => ({
  sessionId: sid,
  cwd,
  gitBranch: 'main',
  entrypoint: 'cli',
  isSidechain: false
})
const userL = (sid: string, cwd: string, text: string): string =>
  JSON.stringify({
    ...env(sid, cwd),
    type: 'user',
    uuid: `u-${sid}-${text}`,
    message: { role: 'user', content: text }
  })
const asstL = (sid: string, cwd: string, stop: string): string =>
  JSON.stringify({
    ...env(sid, cwd),
    type: 'assistant',
    uuid: `a-${sid}-${stop}`,
    message: {
      role: 'assistant',
      model: 'm',
      stop_reason: stop,
      content:
        stop === 'tool_use'
          ? [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]
          : [{ type: 'text', text: 'done' }],
      usage: { input_tokens: 1000, cache_read_input_tokens: 2000 }
    }
  })
const padL = (sid: string, bytes: number): string =>
  JSON.stringify({ type: 'attachment', sessionId: sid, pad: 'x'.repeat(bytes) })

interface Fx {
  sid: string
  cwd: string
  /** Bytes of padding between the first turn and the title + closing tool_use. */
  pad?: number
  /** Bytes of cwd-less lines BEFORE the first turn: a header the 64 KB window cannot identify (AC-3). */
  lead?: number
  ageDays?: number
  /** Subagent transcripts to write under `<sid>/subagents/`. */
  agents?: number
  /** Directory age of the slug, in seconds (slugs rank by transcript activity; ties by this). */
  rankAgeSec?: number
}

interface Written {
  slug: string
  file: string
  size: number
}

/**
 * One slug per transcript, named after its cwd. The custom title sits past the padding, so a head read
 * gives a provisional title and the full scrape the real one; the tail says `working`.
 */
async function write(fx: Fx): Promise<Written> {
  const slug = fx.cwd.replace(/[^a-zA-Z0-9]/g, '-')
  const dir = path.join(root, slug)
  await fs.mkdir(dir, { recursive: true })
  const lines: string[] = []
  for (let n = 0; n < (fx.lead ?? 0); n += 1900) lines.push(padL(fx.sid, 1900))
  lines.push(userL(fx.sid, fx.cwd, `prompt of ${fx.sid}`), asstL(fx.sid, fx.cwd, 'end_turn'))
  for (let n = 0; n < (fx.pad ?? 0); n += 1900) lines.push(padL(fx.sid, 1900))
  lines.push(
    JSON.stringify({ type: 'custom-title', customTitle: `title ${fx.sid}`, sessionId: fx.sid })
  )
  lines.push(userL(fx.sid, fx.cwd, 'go on'), asstL(fx.sid, fx.cwd, 'tool_use'))
  const file = path.join(dir, `${fx.sid}.jsonl`)
  await fs.writeFile(file, lines.join('\n') + '\n')
  for (let i = 0; i < (fx.agents ?? 0); i++) {
    const sub = path.join(dir, fx.sid, 'subagents')
    await fs.mkdir(sub, { recursive: true })
    await fs.writeFile(
      path.join(sub, `agent-${fx.sid.slice(-4)}${i}.jsonl`),
      JSON.stringify({
        type: 'user',
        isSidechain: true,
        agentId: `${fx.sid.slice(-4)}${i}`,
        sessionId: fx.sid,
        cwd: fx.cwd,
        message: { role: 'user', content: 'do a thing' }
      }) + '\n'
    )
  }
  const t = new Date(Date.now() - (fx.ageDays ?? 0) * DAY - (fx.rankAgeSec ?? 0) * 1000)
  await fs.utimes(file, t, t)
  await fs.utimes(dir, t, t)
  return { slug, file, size: (await fs.stat(file)).size }
}

const sid = (n: number): string => `cccc0000-0000-4000-8000-${String(n).padStart(12, '0')}`
const rowsOf = (folders: FolderEntry[]): SessionEntry[] => folders.flatMap((f) => f.sessions)
const rowOf = (folders: FolderEntry[], id: string): SessionEntry | undefined =>
  rowsOf(folders).find((s) => s.sessionId === id)

/** The mixed first batch: every tier, every kind of transcript the first chunk can meet. */
async function mixedBatch(): Promise<{
  fx: Record<string, Written & { sid: string; full: boolean; live: boolean }>
}> {
  const ex1 = await existingCwd()
  const ex2 = await existingCwd()
  const ex3 = await existingCwd()
  const spec: Array<[string, Fx, { full: boolean; live: boolean }]> = [
    // recent, cwd exists, large, with subagents: full tier, but not live
    [
      'recentExists',
      { sid: sid(1), cwd: ex1, pad: 300_000, agents: 2 },
      { full: true, live: false }
    ],
    // recent, cwd gone, large: full tier (recent)
    ['recentGone', { sid: sid(2), cwd: goneCwd('b'), pad: 200_000 }, { full: true, live: false }],
    // old, cwd exists, large: full tier (cwd exists)
    [
      'oldExists',
      { sid: sid(3), cwd: ex2, pad: 150_000, ageDays: 30 },
      { full: true, live: false }
    ],
    // old, cwd gone, large: head tier
    [
      'oldGone',
      { sid: sid(4), cwd: goneCwd('d'), pad: 150_000, ageDays: 30 },
      { full: false, live: false }
    ],
    // small: a 64 KB read covers it whole
    ['small', { sid: sid(5), cwd: goneCwd('e') }, { full: true, live: false }],
    // a header the window cannot identify: escalates to a full scrape (AC-3)
    [
      'escalates',
      { sid: sid(6), cwd: goneCwd('f'), lead: 90_000, pad: 50_000 },
      { full: true, live: false }
    ],
    // live, large, with a subagent
    ['live', { sid: sid(7), cwd: ex3, pad: 250_000, agents: 1 }, { full: true, live: true }]
  ]
  const fx: Record<string, Written & { sid: string; full: boolean; live: boolean }> = {}
  let i = 0
  for (const [name, f, meta] of spec) {
    fx[name] = { ...(await write({ ...f, rankAgeSec: ++i })), sid: f.sid, ...meta }
  }
  return { fx }
}

describe('S-3 a short first chunk (spec 2026-12-01-fast-cold-boot)', () => {
  it('first chunk reads only the head of non-live transcripts', async () => {
    const { fx } = await mixedBatch()
    markSessionLive(fx.live.sid)

    const chunks: FoldersChunk[] = []
    let bytesAtFirst = -1
    let subHeadersAtFirst = -1
    let subMetaAtFirst = -1
    await openFoldersStream((c) => {
      if (c.seq === 1) {
        bytesAtFirst = __jsonlBytesReadForTests()
        subHeadersAtFirst = __subagentHeaderReadsForTests()
        subMetaAtFirst = __subagentMetaReadsForTests()
      }
      chunks.push(c)
    })

    // At most 64 KB of each non-live transcript; the live one and the escalating one are read whole.
    let bound = 0
    for (const f of Object.values(fx)) {
      bound += f.live || f === fx.escalates ? f.size : Math.min(f.size, HEAD)
    }
    expect(bytesAtFirst).toBeGreaterThan(0)
    expect(bytesAtFirst).toBeLessThanOrEqual(bound)
    // No subagent file of a non-live transcript: only the live session's one.
    expect(subHeadersAtFirst).toBe(1)
    expect(subMetaAtFirst).toBe(0)

    const first = chunks[0].folders
    // Every large non-live transcript is a head row with no subagents...
    for (const name of ['recentExists', 'recentGone', 'oldExists', 'oldGone']) {
      const r = rowOf(first, fx[name].sid)!
      expect(r.derivation, name).toBe('head')
      expect(r.agents, name).toEqual([])
      expect(r.firstPrompt, name).toBe(`prompt of ${fx[name].sid}`) // identity and a provisional title
    }
    // ...a small one is read whole, and one whose head cannot identify it escalates to a full scrape.
    expect(rowOf(first, fx.small.sid)).not.toHaveProperty('derivation')
    expect(rowOf(first, fx.escalates.sid)).not.toHaveProperty('derivation')
    expect(rowOf(first, fx.escalates.sid)!.summary).toBe(`title ${fx.escalates.sid}`)
  })

  it('the complete list equals a full first chunk', async () => {
    const { fx } = await mixedBatch()
    markSessionLive(fx.live.sid)

    const chunks: FoldersChunk[] = []
    const streamed = await openFoldersStream((c) => chunks.push(c))
    expect(streamed.ok).toBe(true)

    // The reference: the same root scanned in one batch, no short first read, from cold caches.
    __resetHeaderCacheForTests()
    __resetSubagentHeaderCacheForTests()
    const reference = await scanFoldersUncached({ rootDir: root })

    // `diskExists` and `gitState` are raw-scan fields the model does not keep; `provider` is a field the model stamps on
    // every session (T545 C3) and the raw scan does not carry; a subagent's `status` is seeded from the
    // clock (a 15 s window), not from the transcript.
    const norm = (folders: FolderEntry[]): unknown =>
      folders.map(({ diskExists: _disk, gitState: _git, ...f }) => ({
        ...f,
        sessions: f.sessions.map(
          ({
            provider: _provider,
            ...s
          }: FolderEntry['sessions'][number] & { provider?: string }) => ({
            ...s,
            agents: s.agents.map(({ status: _status, ...a }) => a)
          })
        )
      }))
    expect(norm(streamed.folders)).toEqual(norm(reference))

    // The scan itself, raw: streamed with its short first chunk, it resolves with the same list.
    __resetHeaderCacheForTests()
    __resetSubagentHeaderCacheForTests()
    const rawChunks: FoldersChunk[] = []
    const raw = await scanFoldersUncached({ rootDir: root }, { onChunk: (c) => rawChunks.push(c) })
    expect(rawChunks.length).toBeGreaterThanOrEqual(1)
    const strip = (folders: FolderEntry[]): unknown =>
      folders.map((f) => ({
        ...f,
        sessions: f.sessions.map((s) => ({
          ...s,
          agents: s.agents.map(({ status: _status, ...a }) => a)
        }))
      }))
    expect(strip(raw)).toEqual(strip(reference))

    // No head marker on a full-tier session; the head tier keeps it, exactly as a full first chunk does.
    for (const f of Object.values(fx)) {
      const r = rowOf(streamed.folders, f.sid)!
      if (f.full) expect(r, f.slug).not.toHaveProperty('derivation')
      else expect(r.derivation, f.slug).toBe('head')
    }
    expect(rowOf(streamed.folders, fx.recentExists.sid)!.summary).toBe(
      `title ${fx.recentExists.sid}`
    )
    expect(rowOf(streamed.folders, fx.recentExists.sid)!.agents).toHaveLength(2)

    // The full scrape of the first slugs reached the renderer as a later chunk, before `done`.
    const firstPaths = chunks[0].folders.map((f) => f.path).sort()
    const later = chunks.slice(1).flatMap((c) => c.folders)
    for (const p of firstPaths) expect(later.map((f) => f.path)).toContain(p)
    const upgraded = rowOf(later, fx.recentExists.sid)!
    expect(upgraded).not.toHaveProperty('derivation')
    expect(upgraded.summary).toBe(`title ${fx.recentExists.sid}`)
  })

  it('live sessions are fully read in the first chunk', async () => {
    const { fx } = await mixedBatch()
    markSessionLive(fx.live.sid) // known live at boot (a registry entry or an open PTY)

    const chunks: FoldersChunk[] = []
    const sealed = await openFoldersStream((c) => {
      // oldGone turns live between its head read and its full scrape.
      if (c.seq === 1) markSessionLive(fx.oldGone.sid)
      chunks.push(c)
    })

    const liveFirst = rowOf(chunks[0].folders, fx.live.sid)!
    expect(liveFirst).not.toHaveProperty('derivation')
    expect(liveFirst.transcriptState).toBe('working') // its status is right from the first rows on
    expect(liveFirst.summary).toBe(`title ${fx.live.sid}`)
    expect(liveFirst.agents).toHaveLength(1)

    // The session that turned live in between is the head row in chunk 1, fully read in a later chunk...
    expect(rowOf(chunks[0].folders, fx.oldGone.sid)!.derivation).toBe('head')
    const laterRows = chunks.slice(1).flatMap((c) => c.folders)
    const turned = rowOf(laterRows, fx.oldGone.sid)!
    expect(turned).not.toHaveProperty('derivation')
    expect(turned.transcriptState).toBe('working')
    // ...and in the sealed list.
    const end = rowOf(sealed.folders, fx.oldGone.sid)!
    expect(end).not.toHaveProperty('derivation')
    expect(end.transcriptState).toBe('working')
    expect(rowOf(sealed.folders, fx.live.sid)!.transcriptState).toBe('working')
  })

  it('main consumers never see the short read', async () => {
    const { fx } = await mixedBatch()
    // 22 slugs in all: the two oldest are slow, so the scan is provably still running after the first slugs.
    const slow: string[] = []
    // Older than every fixture of the mixed batch (the oldest of which is 30 days old), so the two slow
    // ones rank last, outside the first batch.
    for (let i = 0; i < 15; i++) {
      const w = await write({
        sid: sid(100 + i),
        cwd: goneCwd(`pad${i}`),
        ageDays: 60,
        rankAgeSec: 100 + i
      })
      if (i >= 13) slow.push(w.slug)
    }
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    const real = fs.readdir.bind(fs)
    vi.spyOn(fs, 'readdir').mockImplementation(((p: string, o?: unknown) => {
      const name = String(p).split('/').pop() ?? ''
      if (slow.includes(name)) return gate.then(() => real(p, o as never))
      return real(p, o as never)
    }) as never)

    const call = async (op: string, args: Record<string, unknown>): Promise<CallToolResult> =>
      handleToolCall(
        WIRED_TOOLS.find((t) => t.op === op)!,
        args
      )
    const text = (r: CallToolResult): Record<string, unknown> => {
      const first = r.content[0]
      if (!first || first.type !== 'text') throw new Error('expected text content')
      return JSON.parse(first.text)
    }

    const chunks: FoldersChunk[] = []
    const stream = openFoldersStream((c) => chunks.push(c))
    await vi.waitFor(() => expect(chunks.length).toBeGreaterThanOrEqual(2), { timeout: 8000 })
    expect(rowOf(chunks[0].folders, fx.recentExists.sid)!.derivation).toBe('head')

    // Main consumers ask while the short read and its upgrade are out.
    let model: FolderEntry[] | null = null
    let fleet: Record<string, unknown> | null = null
    const asked = getFleetFolders().then((f) => (model = f))
    const mcp = call('get_fleet', {}).then((r) => (fleet = text(r)))
    await new Promise((r) => setTimeout(r, 80))
    expect(model).toBeNull()
    expect(fleet).toBeNull()

    open()
    const [sealed] = await Promise.all([stream, asked, mcp])
    expect(model).toBe(sealed.folders)
    expect(rowsOf(model!)).toHaveLength(22)
    for (const f of Object.values(fx)) {
      if (f.full) expect(rowOf(model!, f.sid), f.slug).not.toHaveProperty('derivation')
    }
    const fleetRows = ((fleet as Record<string, unknown> | null)?.sessions ?? []) as Array<
      Record<string, unknown>
    >
    for (const f of Object.values(fx)) {
      const r = fleetRows.find((s) => s.sessionId === f.sid)
      if (r && f.full) expect(r, f.slug).not.toHaveProperty('derivation')
    }
    expect(fleetRows.some((s) => s.sessionId === fx.recentExists.sid)).toBe(true)
    expect(rowOf(model!, fx.recentExists.sid)!.summary).toBe(`title ${fx.recentExists.sid}`)
  })
})

/**
 * Delta 1 of S-3 (AC-30): the registry watcher marks live sessions from an asynchronous first read. A boot
 * scan started before that read must still fully read the registry's live sessions in chunk 1, so the
 * streamed boot scan waits for it, up to a bound that never holds the first chunk back for long.
 */
describe('S-3 the first chunk waits for the registry (spec 2026-12-01-fast-cold-boot)', () => {
  it("a boot scan started before the registry's first read fully reads its live sessions", async () => {
    const { fx } = await mixedBatch()
    // About 20 registered `claude` processes: one is the live fixture, the rest are sessions not on disk.
    const regDir = await mkRealTmpAsync('harnu-s3-reg-')
    made.push(regDir)
    const ids = [fx.live.sid, ...Array.from({ length: 19 }, (_, i) => sid(900 + i))]
    for (const [i, id] of ids.entries()) {
      await fs.writeFile(
        path.join(regDir, `${4_190_000 + i}.json`),
        JSON.stringify({ pid: 4_190_000 + i, sessionId: id, cwd: '/nowhere', status: 'busy' })
      )
    }

    const chunks: FoldersChunk[] = []
    // The boot scan starts first; the watcher is registered right after, as when a main consumer reads
    // the fleet before `index.ts` reaches the watcher.
    const stream = openFoldersStream((c) => chunks.push(c))
    const watcher = startSessionRegistryWatcher(() => {}, { dir: regDir })
    try {
      const sealed = await stream
      const liveFirst = rowOf(chunks[0].folders, fx.live.sid)!
      expect(liveFirst).not.toHaveProperty('derivation')
      expect(liveFirst.transcriptState).toBe('working')
      expect(liveFirst.summary).toBe(`title ${fx.live.sid}`)
      expect(liveFirst.agents).toHaveLength(1)
      // The rest of the short read is unchanged: a large session that is not registered stays a head row.
      expect(rowOf(chunks[0].folders, fx.recentExists.sid)!.derivation).toBe('head')
      expect(rowOf(sealed.folders, fx.live.sid)).not.toHaveProperty('derivation')
      // The scan waited for the registry's read, not for the bound.
      const wait = __lastLiveSeedWaitForTests()!
      expect(wait.timedOut).toBe(false)
      expect(wait.waitedMs).toBeLessThan(LIVE_SEED_WAIT_MS)
    } finally {
      await watcher.close()
    }
  })

  it('chunk 1 is still sent once the registry wait bound passes', async () => {
    const { fx } = await mixedBatch()
    // A registry read that never finishes.
    setLiveSeed(new Promise<void>(() => {}))

    const t0 = Date.now()
    let firstAt = -1
    const chunks: FoldersChunk[] = []
    const sealed = await openFoldersStream((c) => {
      if (c.seq === 1) firstAt = Date.now() - t0
      chunks.push(c)
    })

    expect(LIVE_SEED_WAIT_MS).toBeLessThanOrEqual(500)
    expect(firstAt).toBeGreaterThanOrEqual(LIVE_SEED_WAIT_MS - 20)
    expect(firstAt).toBeLessThan(LIVE_SEED_WAIT_MS + 5_000)
    // Nothing was marked live, so the large rows are short reads in chunk 1, fully read later.
    expect(rowOf(chunks[0].folders, fx.live.sid)!.derivation).toBe('head')
    expect(
      rowOf(
        chunks.slice(1).flatMap((c) => c.folders),
        fx.live.sid
      )
    ).not.toHaveProperty('derivation')
    expect(rowOf(sealed.folders, fx.live.sid)).not.toHaveProperty('derivation')

    // The wait is spent once: a later boot scan does not wait again.
    await __resetFleetModelForTests()
    __setRootDirForTests(root)
    __setCompletionDepsForTests({ autoStart: false })
    const t1 = Date.now()
    let secondAt = -1
    await openFoldersStream((c) => {
      if (c.seq === 1 && secondAt < 0) secondAt = Date.now() - t1
    })
    expect(secondAt).toBeGreaterThanOrEqual(0)
    expect(secondAt).toBeLessThan(LIVE_SEED_WAIT_MS - 20)
  })
})
