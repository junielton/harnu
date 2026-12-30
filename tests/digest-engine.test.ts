import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile
} from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import * as os from 'node:os'
import { join } from 'node:path'
import {
  addTaskEventObserver,
  configureHub,
  ingest,
  resetHubForTests,
  type HookTaskEvent
} from '../src/main/detect/task-state-hub'
import {
  createDigestEngine,
  LONG_IDLE_MS,
  type CatchUpSession,
  type DigestEngineDeps
} from '../src/main/mcp/digest-engine'
import type { DigestState } from '../src/main/mcp/digest-state'
import { emptyFacts, type TranscriptFacts } from '../src/main/mcp/digest-transcript'
import {
  sealBriefEntry,
  shouldNotifyDigestFailure,
  type DigestCommit,
  type GitEvidence
} from '../src/main/mcp/digest-core'
import {
  gatherGitEvidence,
  hasSessionDigest,
  findBriefEntry,
  holdsDigest,
  readTranscriptFacts,
  replaceBriefEntry
} from '../src/main/mcp/digest-io'
import { digestMark } from '../src/main/mcp/handoff-core'
import { renderProvenance, memoryDirFor } from '../src/main/mcp/memory-core'
import { digestOrphans, inspectOrphanTranscript } from '../src/main/gc/gc-orphan-digest'
import type { OrphanTranscriptItem } from '../src/main/gc/gc-orphan-transcripts'
import { createHandoffWriter } from '../src/main/memory-handoff'
import { deriveTranscriptTruth } from '../src/main/transcript-truth'
import { mkRealTmpAsync, realTmpdir } from './helpers/tmp'

/** Where the handoff writer looks for the app's settings. */
const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir, getVersion: () => '0.0.0', on: (): void => {} },
  ipcMain: { handle: (): void => {}, on: (): void => {} },
  BrowserWindow: { getAllWindows: (): unknown[] => [] }
}))

/**
 * Every `git` command `digest-io.ts` spawns, recorded by wrapping `execFile`'s promisified
 * form (the one `promisify(execFile)` picks up) around the real one.
 */
const gitCalls = vi.hoisted(() => [] as string[][])
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  const realAsync = promisify(real.execFile)
  const execFile = ((...args: Parameters<typeof real.execFile>) =>
    real.execFile(...args)) as typeof real.execFile
  Object.defineProperty(execFile, promisify.custom, {
    value: (file: string, args: string[], opts: object) => {
      if (file === 'git') gitCalls.push(args)
      return realAsync(file, args, opts)
    }
  })
  return { ...real, execFile }
})

/**
 * Memory U1 S-2: the digest engine's control flow with every I/O dep faked
 * (`src/main/mcp/digest-engine.ts`; spec "The engine").
 */

const NOW = Date.parse('2026-11-03T12:00:00.000Z')
const HEAD = 'a'.repeat(40)

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

/** Fakes for every dep, plus a hand-driven timer table. */
function fakes(over: Partial<DigestEngineDeps> = {}): {
  deps: DigestEngineDeps & Record<string, ReturnType<typeof vi.fn>>
  timers: Map<number, { fn: () => unknown; ms: number }>
  fire(handle: number): Promise<void>
} {
  const facts: TranscriptFacts = {
    ...emptyFacts(),
    userTurns: 3,
    firstAt: '2026-11-03T10:00:00.000Z',
    lastAt: '2026-11-03T11:00:00.000Z'
  }
  const git: GitEvidence = { kind: 'repo', head: HEAD, commits: [], fileStats: [], dirtyCount: 0 }
  const timers = new Map<number, { fn: () => unknown; ms: number }>()
  let next = 1
  const deps = {
    resolveSession: vi.fn(async (id: string) => ({
      transcriptPath: `/t/${id}.jsonl`,
      folder: '/repo',
      branch: 'main',
      created: '2026-11-03T09:00:00.000Z'
    })),
    readFacts: vi.fn(async () => ({ facts, offset: 100 })),
    readTruth: vi.fn(async () => deriveTranscriptTruth([])),
    gatherGit: vi.fn(async () => git),
    writeDigest: vi.fn(async () => ({ ok: true })),
    writeHandoff: vi.fn(async () => undefined),
    captureRefusal: async () => null,
    memoryCheckout: vi.fn(async (folder: string) => folder),
    now: vi.fn(() => NOW),
    setTimer: vi.fn((fn: () => void, ms: number) => {
      const h = next++
      timers.set(h, { fn, ms })
      return h
    }),
    clearTimer: vi.fn((h: unknown) => {
      timers.delete(h as number)
    }),
    ...over
  } as unknown as DigestEngineDeps & Record<string, ReturnType<typeof vi.fn>>
  return {
    deps,
    timers,
    async fire(handle: number) {
      const t = timers.get(handle)
      if (!t) throw new Error(`no timer ${handle}`)
      timers.delete(handle)
      await t.fn()
    }
  }
}

const edge = (sessionId: string, event: string, taskState: string): HookTaskEvent =>
  ({ sessionId, event, taskState, ts: NOW, source: 'hook' }) as HookTaskEvent

describe('createDigestEngine', () => {
  it('drives digests from hook edges', async () => {
    // A PreCompact edge writes once, as a compaction.
    {
      const f = fakes()
      const engine = createDigestEngine(f.deps)
      await engine.onTaskEdge(edge('s1', 'PreCompact', 'working'))
      expect(f.deps.writeDigest).toHaveBeenCalledTimes(1)
      const [folder, page, entry, sessionId] = f.deps.writeDigest.mock.calls[0]
      expect(folder).toBe('/repo')
      expect(page).toBe('sessions/2026-11-03-s1')
      expect(sessionId).toBe('s1')
      expect(entry).toContain(' · compacted · auto-digest · evidence: no-commits_')
      expect(f.deps.writeHandoff).toHaveBeenCalledTimes(1)
      engine.close()
    }

    // Two SessionEnd edges write once: the second reads and probes again, then plans unchanged.
    {
      const f = fakes()
      const engine = createDigestEngine(f.deps)
      await engine.onTaskEdge(edge('s2', 'SessionEnd', 'completed'))
      await engine.onTaskEdge(edge('s2', 'SessionEnd', 'completed'))
      expect(f.deps.readFacts).toHaveBeenCalledTimes(2)
      expect(f.deps.gatherGit).toHaveBeenCalledTimes(2)
      expect(f.deps.writeDigest).toHaveBeenCalledTimes(1)
      // The second read resumes from the first one's offset and facts.
      expect(f.deps.readFacts.mock.calls[1][1]).toMatchObject({ offset: 100 })
      // The second probe passes the first digest's head as the baseline.
      expect(f.deps.gatherGit.mock.calls[1][2]).toBe(HEAD)
      engine.close()
    }

    // Going idle arms the timer; working again cancels it, and nothing is written.
    {
      const f = fakes()
      const engine = createDigestEngine(f.deps)
      expect(engine.onTaskEdge(edge('s3', 'Stop', 'idle'))).toBeUndefined()
      expect(f.timers.size).toBe(1)
      const [handle, timer] = [...f.timers][0]
      expect(timer.ms).toBe(LONG_IDLE_MS)
      expect(engine.onTaskEdge(edge('s3', 'UserPromptSubmit', 'working'))).toBeUndefined()
      expect(f.deps.clearTimer).toHaveBeenCalledWith(handle)
      expect(f.timers.size).toBe(0)
      expect(f.deps.writeDigest).not.toHaveBeenCalled()
      engine.close()
    }

    // An idle session writes once when the timer fires after LONG_IDLE_MS.
    {
      const f = fakes()
      const engine = createDigestEngine(f.deps)
      engine.onTaskEdge(edge('s4', 'Stop', 'idle'))
      expect(f.deps.writeDigest).not.toHaveBeenCalled()
      const [handle, timer] = [...f.timers][0]
      expect(timer.ms).toBe(LONG_IDLE_MS)
      await f.fire(handle)
      expect(f.deps.writeDigest).toHaveBeenCalledTimes(1)
      expect(f.deps.writeDigest.mock.calls[0][2]).toContain(' · went idle · ')
      engine.close()
    }

    // A digest trigger while a digest is in flight does not start a second read.
    {
      const held = deferred<{ facts: TranscriptFacts; offset: number }>()
      const f = fakes({ readFacts: vi.fn(() => held.promise) })
      const engine = createDigestEngine(f.deps)
      const first = engine.onTaskEdge(edge('s5', 'SessionEnd', 'completed'))
      await Promise.resolve()
      await Promise.resolve()
      await engine.onTaskEdge(edge('s5', 'PreCompact', 'completed'))
      expect(f.deps.readFacts).toHaveBeenCalledTimes(1)
      held.resolve({ facts: { ...emptyFacts(), userTurns: 4 }, offset: 7 })
      await first
      expect(f.deps.readFacts).toHaveBeenCalledTimes(1)
      expect(f.deps.writeDigest).toHaveBeenCalledTimes(1)
      engine.close()
    }
  })

  it('skips a session too short to digest', async () => {
    const short = fakes({
      readFacts: vi.fn(async () => ({ facts: { ...emptyFacts(), userTurns: 2 }, offset: 1 }))
    })
    const a = createDigestEngine(short.deps)
    await a.digestNow('s6', 'ended')
    expect(short.deps.readTruth).not.toHaveBeenCalled()
    expect(short.deps.writeDigest).not.toHaveBeenCalled()
  })

  it('writes a non-git digest', async () => {
    // A real folder outside any git work tree, probed by the real git probe.
    const plain = await mkdtemp(join(realTmpdir(), 'memory-u1-plain-'))
    try {
      const f = fakes({
        resolveSession: vi.fn(async (id: string) => ({
          transcriptPath: `/t/${id}.jsonl`,
          folder: plain,
          branch: 'main'
        })),
        gatherGit: vi.fn(gatherGitEvidence)
      })
      const engine = createDigestEngine(f.deps)
      gitCalls.length = 0
      await engine.onTaskEdge(edge('s7', 'SessionEnd', 'completed'))

      // One probe, and no other git command after it.
      expect(gitCalls).toEqual([['-C', plain, 'rev-parse', '--is-inside-work-tree']])
      expect(f.deps.gatherGit).toHaveBeenCalledTimes(1)
      await expect(f.deps.gatherGit.mock.results[0].value).resolves.toEqual({
        kind: 'not-a-repo'
      })

      expect(f.deps.writeDigest).toHaveBeenCalledTimes(1)
      const [folder, page, entry] = f.deps.writeDigest.mock.calls[0]
      expect(folder).toBe(plain)
      expect(page).toBe('sessions/2026-11-03-s7')
      const header = (entry as string).split('\n')[2]
      expect(header).toBe('_Session `s7` · ended · auto-digest · evidence: no-git_')
      expect(header).not.toContain('branch')
      expect(entry).toContain('_Not a git repository: no git evidence._')
      expect(f.deps.writeHandoff).toHaveBeenCalledTimes(1)

      // The digest is remembered: a second end with nothing new plans `unchanged`.
      await engine.digestNow('s7', 'ended')
      expect(f.deps.writeDigest).toHaveBeenCalledTimes(1)
      engine.close()
    } finally {
      await rm(plain, { recursive: true, force: true })
    }
  })

  it('notifies a digest failure once per folder per hour', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      // The pure rule: undefined, or at least 3,600,000 ms ago.
      expect(shouldNotifyDigestFailure(undefined, NOW)).toBe(true)
      expect(shouldNotifyDigestFailure(NOW, NOW)).toBe(false)
      expect(shouldNotifyDigestFailure(NOW - 3_599_999, NOW)).toBe(false)
      expect(shouldNotifyDigestFailure(NOW - 3_600_000, NOW)).toBe(true)

      // A refused write notifies once with the folder and the reason; a second failure for the
      // same folder inside the hour does not, another folder does, and an hour later it does again.
      let clock = NOW
      const folders: Record<string, string> = { r1: '/repo', r2: '/repo', o1: '/other' }
      const f = fakes({
        resolveSession: vi.fn(async (id: string) => ({
          transcriptPath: `/t/${id}.jsonl`,
          folder: folders[id] ?? '/repo',
          branch: 'main'
        })),
        writeDigest: vi.fn(async () => ({
          ok: false,
          error: 'PAGE_TOO_BIG',
          detail: 'the page is full'
        })),
        notify: vi.fn(),
        now: vi.fn(() => clock)
      })
      const engine = createDigestEngine(f.deps)
      await engine.digestNow('r1', 'ended')
      expect(f.deps.notify).toHaveBeenCalledTimes(1)
      const [folder, reason] = f.deps.notify.mock.calls[0]
      expect(folder).toBe('/repo')
      expect(reason).toContain('PAGE_TOO_BIG')
      expect(reason).toContain('the page is full')

      await engine.digestNow('r2', 'ended')
      expect(f.deps.writeDigest).toHaveBeenCalledTimes(2)
      expect(f.deps.notify).toHaveBeenCalledTimes(1)

      await engine.digestNow('o1', 'ended')
      expect(f.deps.notify).toHaveBeenCalledTimes(2)
      expect(f.deps.notify.mock.calls[1][0]).toBe('/other')

      clock = NOW + 3_600_000
      await engine.digestNow('r1', 'ended')
      expect(f.deps.notify).toHaveBeenCalledTimes(3)
      expect(f.deps.notify.mock.calls[2][0]).toBe('/repo')
      engine.close()

      // A thrown write notifies once, with the error's message.
      const t = fakes({
        writeDigest: vi.fn(async () => {
          throw new Error('disk on fire')
        }),
        notify: vi.fn()
      })
      const thrown = createDigestEngine(t.deps)
      await thrown.digestNow('t1', 'ended')
      expect(t.deps.notify).toHaveBeenCalledTimes(1)
      expect(t.deps.notify.mock.calls[0][0]).toBe('/repo')
      expect(t.deps.notify.mock.calls[0][1]).toContain('disk on fire')
      thrown.close()

      // A skipped plan (too few turns) and an unsafe root are not failures: no notice.
      const s = fakes({
        readFacts: vi.fn(async () => ({ facts: { ...emptyFacts(), userTurns: 1 }, offset: 1 })),
        notify: vi.fn()
      })
      const skipped = createDigestEngine(s.deps)
      await skipped.digestNow('k1', 'ended')
      expect(s.deps.writeDigest).not.toHaveBeenCalled()
      expect(s.deps.notify).not.toHaveBeenCalled()
      skipped.close()
      const u = fakes({ memoryCheckout: vi.fn(async () => os.homedir()), notify: vi.fn() })
      const unsafe = createDigestEngine(u.deps)
      await unsafe.digestNow('u1', 'ended')
      expect(u.deps.writeDigest).not.toHaveBeenCalled()
      expect(u.deps.notify).not.toHaveBeenCalled()
      unsafe.close()

      // A successful write never notifies, and an engine without a notify dep still works.
      const ok = fakes({ notify: vi.fn() })
      const fine = createDigestEngine(ok.deps)
      await fine.digestNow('g1', 'ended')
      expect(ok.deps.writeDigest).toHaveBeenCalledTimes(1)
      expect(ok.deps.notify).not.toHaveBeenCalled()
      fine.close()
      const bare = fakes({ writeDigest: vi.fn(async () => ({ ok: false, error: 'X' })) })
      const quiet = createDigestEngine(bare.deps)
      await expect(quiet.digestNow('b1', 'ended')).resolves.toBeUndefined()
      quiet.close()
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it('picks the since time, the title, and survives a refused write or a throw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      // since: facts.firstAt, else created, else a day before now.
      const f = fakes({
        readFacts: vi.fn(async () => ({
          facts: { ...emptyFacts(), userTurns: 3 },
          offset: 1
        }))
      })
      const e = createDigestEngine(f.deps)
      await e.digestNow('s8', 'ended')
      expect(f.deps.gatherGit.mock.calls[0][1]).toBe(
        Math.floor(Date.parse('2026-11-03T09:00:00.000Z') / 1000)
      )
      f.deps.resolveSession.mockResolvedValueOnce({
        transcriptPath: '/t/x',
        folder: '/repo',
        summary: 'A summary title'
      })
      await e.digestNow('s9', 'ended')
      expect(f.deps.gatherGit.mock.calls[1][1]).toBe(Math.floor(NOW / 1000) - 86_400)
      expect(f.deps.writeDigest.mock.calls[1][2].split('\n')[0]).toBe('# A summary title')
      // The first digest had no title source: `Session <id8>`.
      expect(f.deps.writeDigest.mock.calls[0][2].split('\n')[0]).toBe('# Session s8')

      // A refused write logs.
      const refused = fakes({
        writeDigest: vi.fn(async () => ({ ok: false, error: 'BAD_ENTRY', detail: 'too long' }))
      })
      await createDigestEngine(refused.deps).digestNow('s10', 'ended')
      expect(warn).toHaveBeenCalledWith(
        '[memory-digest] digest write refused (BAD_ENTRY): too long'
      )

      // A throw is logged and swallowed, and the session is no longer in flight.
      const boom = fakes()
      boom.deps.gatherGit.mockRejectedValueOnce(new Error('boom'))
      const g = createDigestEngine(boom.deps)
      await expect(g.digestNow('s11', 'ended')).resolves.toBeUndefined()
      expect(error).toHaveBeenCalledWith('[memory-digest] digest failed', expect.any(Error))
      await g.digestNow('s11', 'ended')
      expect(boom.deps.writeDigest).toHaveBeenCalledTimes(1)

      // An unknown session does nothing.
      const none = fakes({ resolveSession: vi.fn(async () => null) })
      await createDigestEngine(none.deps).digestNow('s12', 'ended')
      expect(none.deps.readFacts).not.toHaveBeenCalled()

      // close() clears every armed timer, and later edges are ignored.
      const c = fakes()
      const ce = createDigestEngine(c.deps)
      ce.onTaskEdge(edge('s13', 'Stop', 'idle'))
      ce.close()
      expect(c.timers.size).toBe(0)
      expect(ce.onTaskEdge(edge('s13', 'SessionEnd', 'completed'))).toBeUndefined()
      expect(c.deps.readFacts).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })

  it('attributes commits through subagent windows and saves state after a write', async () => {
    const at = (iso: string): number => Math.floor(Date.parse(iso) / 1000)
    const c = (subject: string, iso: string): DigestCommit => ({
      hash: subject.padEnd(40, '0'),
      shortHash: subject.padEnd(8, '0'),
      committedAt: at(iso),
      subject
    })
    const own = c('own', '2026-11-03T10:10:01.000Z')
    const sub = c('sub', '2026-11-03T10:20:01.000Z')
    const other = c('other', '2026-11-03T10:30:01.000Z')
    const win = (iso: string): { startMs: number; endMs: number } => ({
      startMs: Date.parse(iso) - 2_000,
      endMs: Date.parse(iso) + 7_000
    })
    const main: TranscriptFacts = {
      ...emptyFacts(),
      userTurns: 3,
      firstAt: '2026-11-03T10:00:00.000Z',
      lastAt: '2026-11-03T11:00:00.000Z',
      gitCalls: [win('2026-11-03T10:10:00.000Z')]
    }
    const subFacts: TranscriptFacts = {
      ...emptyFacts(),
      gitCalls: [win('2026-11-03T10:20:00.000Z')]
    }
    const saved: unknown[] = []
    const f = fakes({
      readFacts: vi.fn(async (path: string) =>
        path.includes('/subagents/') ? { facts: subFacts, offset: 9 } : { facts: main, offset: 100 }
      ),
      gatherGit: vi.fn(async () => ({
        kind: 'repo' as const,
        head: HEAD,
        commits: [other, sub, own],
        fileStats: [{ file: 'range-wide.ts', added: 9, deleted: 9 }],
        dirtyCount: 0
      })),
      subagentTranscripts: vi.fn(async (id: string) => [`/t/${id}/subagents/agent-1.jsonl`]),
      commitFileStats: vi.fn(async () => [{ file: 'mine.ts', added: 2, deleted: 1 }]),
      saveState: vi.fn((s: unknown) => saved.push(s))
    })
    const engine = createDigestEngine(f.deps)
    await engine.digestNow('s20', 'ended')
    expect(f.deps.subagentTranscripts).toHaveBeenCalledWith('s20')
    expect(f.deps.readFacts).toHaveBeenCalledWith('/t/s20/subagents/agent-1.jsonl')
    expect(f.deps.commitFileStats).toHaveBeenCalledWith('/repo', [sub.hash, own.hash])
    const entry = f.deps.writeDigest.mock.calls[0][2] as string
    expect(entry).toContain('**Commits (2)**')
    expect(entry).toContain('`sub00000` sub')
    expect(entry).toContain('`own00000` own')
    expect(entry).not.toContain('`other000`')
    expect(entry).toContain('`mine.ts`')
    expect(entry).not.toContain('range-wide.ts')
    expect(entry).toContain(
      '_1 other commit landed on this checkout during the session (not attributed to it)._'
    )
    // State is saved once, after the write, with what the digest saw.
    expect(saved).toHaveLength(1)
    expect(saved[0]).toEqual({
      version: 1,
      sessions: {
        s20: {
          lastDigestAt: NOW,
          last: { head: HEAD, userTurns: 3 },
          scan: { offset: 100, facts: main }
        }
      }
    })
    // A skipped digest saves nothing.
    await engine.digestNow('s20', 'ended')
    expect(saved).toHaveLength(1)
    engine.close()

    // Without commitFileStats, a narrowed digest shows no files line rather than another's files.
    const bare = fakes({
      readFacts: f.deps.readFacts,
      gatherGit: f.deps.gatherGit,
      subagentTranscripts: f.deps.subagentTranscripts
    })
    await createDigestEngine(bare.deps).digestNow('s21', 'ended')
    const bareEntry = bare.deps.writeDigest.mock.calls[0][2] as string
    expect(bareEntry).toContain('**Commits (2)**')
    expect(bareEntry).not.toContain('**Files')
  })

  it('writes back the entries it loaded, not only the sessions digested since', async () => {
    const loaded = {
      lastDigestAt: NOW - 1000,
      last: { head: HEAD, userTurns: 3 },
      scan: { offset: 7, facts: { ...emptyFacts(), userTurns: 3 } }
    }
    const saved: { sessions: Record<string, unknown> }[] = []
    const f = fakes({ saveState: vi.fn((s) => void saved.push(s)) })
    const engine = createDigestEngine(f.deps, {
      state: { version: 1, sessions: { before: loaded } }
    })
    await engine.digestNow('s30', 'ended')
    expect(Object.keys(saved.at(-1)!.sessions).sort()).toEqual(['before', 's30'])
    expect(saved.at(-1)!.sessions.before).toEqual(loaded)
    engine.close()
  })

  it('catches up quiet undigested sessions one after another', async () => {
    const turns: Record<string, number> = { a: 5, b: 3, c: 1, d: 4, home: 6, done: 4 }
    let running = 0
    let overlapped = false
    const f = fakes({
      resolveSession: vi.fn(async (id: string) => ({
        transcriptPath: `/t/${id}.jsonl`,
        folder: id === 'home' ? os.homedir() : `/f/${id}`
      })),
      readFacts: vi.fn(async (path: string) => {
        const id = path.slice(3, -6)
        return {
          facts: {
            ...emptyFacts(),
            userTurns: turns[id] ?? 0,
            firstAt: '2026-11-03T10:00:00.000Z',
            lastAt: '2026-11-03T11:00:00.000Z'
          },
          offset: 1
        }
      }),
      writeDigest: vi.fn(async () => {
        running++
        if (running > 1) overlapped = true
        await Promise.resolve()
        running--
        return { ok: true }
      }),
      hasDigest: vi.fn(async (_folder: string, id: string) => id === 'done')
    })
    const engine = createDigestEngine(f.deps)
    const s = (id: string, ageMin: number): CatchUpSession => ({
      sessionId: id,
      folder: id === 'home' ? os.homedir() : `/f/${id}`,
      transcriptPath: `/t/${id}.jsonl`,
      mtimeMs: NOW - ageMin * 60_000
    })
    const list = [s('a', 30), s('b', 600), s('c', 60), s('d', 2), s('home', 90), s('done', 45)]
    const digested = await engine.catchUp(list)
    // b is oldest, then a; c has one turn, d is still live, home is an unsafe root, done has one.
    expect(digested).toEqual(['b', 'a'])
    expect(f.deps.writeDigest.mock.calls.map((c) => c[3])).toEqual(['b', 'a'])
    for (const call of f.deps.writeDigest.mock.calls) {
      expect(call[2]).toContain(' · caught up · ')
    }
    expect(overlapped).toBe(false)
    expect(f.deps.hasDigest).not.toHaveBeenCalledWith(os.homedir(), 'home')

    // A second pass digests nothing again: the digested sessions have state now.
    expect(await engine.catchUp(list)).toEqual([])
    expect(f.deps.writeDigest).toHaveBeenCalledTimes(2)
    engine.close()
  })
})

describe('through the task-state hub', () => {
  beforeEach(() => {
    resetHubForTests()
    configureHub({ isHibernated: () => false })
  })
  afterEach(() => resetHubForTests())

  it('a PreCompact hook event reaches the engine through the hub', async () => {
    const f = fakes()
    const engine = createDigestEngine(f.deps)
    const off = addTaskEventObserver(engine.onTaskEdge)
    try {
      ingest({ sessionId: 's14', event: 'PreCompact', ts: NOW, source: 'hook' }, () => null)
      await vi.waitFor(() => expect(f.deps.writeDigest).toHaveBeenCalledTimes(1))
      expect(f.deps.writeDigest.mock.calls[0][2]).toContain(' · compacted · ')
    } finally {
      off()
      engine.close()
    }
  })

  it('a resumed session left idle writes no digest and leaves the handoff alone', async () => {
    const f = fakes()
    const engine = createDigestEngine(f.deps)
    const off = addTaskEventObserver(engine.onTaskEdge)
    try {
      ingest({ sessionId: 's15', event: 'SessionStart', ts: NOW, source: 'hook' }, () => null)
      // Let every timer the event armed elapse, and the ones those arm in turn.
      for (let round = 0; round < 3; round++) {
        for (const handle of [...f.timers.keys()]) await f.fire(handle)
      }
      expect(f.deps.writeDigest).not.toHaveBeenCalled()
      expect(f.deps.writeHandoff).not.toHaveBeenCalled()
    } finally {
      off()
      engine.close()
    }
  })
})

// ---- Brief pages (memory chapter 6, capture gaps S-2) --------------------------

const sid = (n: number): string => `b${String(n).padStart(7, '0')}-0000-4000-8000-000000000000`
const COMMIT_AT = '2026-11-03T10:30:00.000Z'

interface Told {
  /** What the person typed, one user line each. Default: one question. */
  typed?: string[]
  /** Whether each line was answered. Default: yes. */
  answered?: boolean
  /** A `git commit` call, with its commit in the repository. */
  commit?: boolean
  /** A `git commit` call that left no commit behind. */
  ranGit?: true
  /** Another git command, run with no commit behind it. */
  command?: string
  /** A further answer at the end, with no prompt before it. */
  more?: string[]
  /** A typed prompt at the end that has no answer yet. */
  pending?: string
  /** Fields of every user line, as a program's prompt carries them. */
  by?: Record<string, unknown>
  branch?: string
  /** Minutes before now that the file last changed. */
  quiet?: number
}

/** A repository, real transcripts and a memory on disk, over the engine's fake deps. */
async function briefWorld(over: Partial<DigestEngineDeps> = {}) {
  const root = await mkRealTmpAsync('brief-pages-')
  userData.dir = join(root, 'userData')
  const repo = join(root, 'repo')
  const memory = memoryDirFor(repo)
  const transcripts = join(root, 't')
  await mkdir(repo)
  await mkdir(transcripts)
  const commits: DigestCommit[] = []
  const branches = new Map<string, string>()
  const file = (id: string): string => join(transcripts, `${id}.jsonl`)
  const f = fakes({
    resolveSession: vi.fn(async (id: string) => ({
      transcriptPath: file(id),
      folder: repo,
      branch: branches.get(id) ?? 'main',
      created: '2026-11-03T09:00:00.000Z'
    })),
    readFacts: vi.fn(readTranscriptFacts),
    gatherGit: vi.fn(async () => ({
      kind: 'repo' as const,
      head: HEAD,
      commits: [...commits],
      fileStats: [],
      dirtyCount: 0
    })),
    writeDigest: vi.fn(async (_folder: string, page: string, entry: string, id: string) => {
      const branch = branches.get(id) ?? 'main'
      const by = { author: 'agent' as const, at: '2026-11-03', branch, sessionId: id }
      const stamp = renderProvenance(by)
      const sealed = sealBriefEntry(entry, stamp)
      if (await replaceBriefEntry(memory, page, sealed, by)) return { ok: true as const }
      await mkdir(join(memory, 'sessions'), { recursive: true })
      await appendFile(join(memory, `${page}.md`), `${sealed}\n${stamp}\n\n`)
      return { ok: true as const }
    }),
    hasDigest: vi.fn((_folder: string, id: string) => hasSessionDigest(memory, id)),
    heldBrief: vi.fn((_folder: string, id: string) => findBriefEntry(memory, id)),
    ...over
  })
  const engine = createDigestEngine(f.deps)

  /** Writes the session's transcript, and returns it as the catch-up is given it. */
  async function session(id: string, told: Told = {}): Promise<CatchUpSession> {
    const typed = told.typed ?? ['Where is the retry limit set?']
    branches.set(id, told.branch ?? 'main')
    const lines: unknown[] = []
    const base = { sessionId: id, cwd: repo, gitBranch: told.branch ?? 'main' }
    const at = (s: number): string => new Date(Date.parse(COMMIT_AT) + s * 1000).toISOString()
    const push = (type: string, message: unknown, s: number): void => {
      lines.push({ ...base, type, uuid: `${id}-${lines.length}`, timestamp: at(s), message })
    }
    typed.forEach((text, i) => {
      push('user', { role: 'user', content: text }, i * 10)
      Object.assign(lines.at(-1) as object, told.by)
      if (told.answered === false) return
      const answer = `Answer ${i} of ${id.slice(0, 8)}: it is set in the config.`
      push('assistant', { id: `m${i}`, content: [{ type: 'text', text: answer }] }, i * 10 + 1)
    })
    if (told.commit || told.ranGit || told.command) {
      const call = {
        type: 'tool_use',
        id: 'g1',
        name: 'Bash',
        input: { command: told.command ?? 'git commit -m x' }
      }
      push('assistant', { id: 'mg', content: [call] }, 0)
      push('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'g1' }] }, 0)
    }
    if (told.commit) {
      commits.push({
        hash: 'c'.repeat(40),
        shortHash: 'ccccccc',
        committedAt: Date.parse(COMMIT_AT) / 1000,
        subject: 'fix: the limit'
      })
    }
    for (const [i, text] of (told.more ?? []).entries()) {
      push('assistant', { id: `more${i}`, content: [{ type: 'text', text }] }, 900 + i)
    }
    if (told.pending) push('user', { role: 'user', content: told.pending }, typed.length * 10)
    await writeFile(file(id), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    const mtimeMs = NOW - (told.quiet ?? 30) * 60_000
    await utimes(file(id), mtimeMs / 1000, mtimeMs / 1000)
    return { sessionId: id, transcriptPath: file(id), folder: repo, mtimeMs }
  }

  /** The session's digest page, or '' when it has none. */
  async function page(id: string): Promise<string> {
    const names = await readdir(join(memory, 'sessions')).catch((): string[] => [])
    const name = names.find((n) => n.endsWith(`-${id.slice(0, 8)}.md`))
    return name ? readFile(join(memory, 'sessions', name), 'utf8') : ''
  }

  const importIt = (s: CatchUpSession) =>
    engine.importSession({
      sessionId: s.sessionId,
      transcriptPath: s.transcriptPath,
      folder: repo,
      memoryFolder: repo,
      gone: false,
      branch: 'main',
      title: 'A question',
      mtimeMs: s.mtimeMs
    })

  /** Cleanup's gather over sessions of a removed worktree. */
  async function orphans(sessions: CatchUpSession[]) {
    const item: OrphanTranscriptItem = {
      id: 'transcripts:gone',
      slug: 'gone',
      folder: join(repo, '.claude', 'worktrees', 'gone'),
      repoLabel: 'repo',
      bytes: 1,
      sessionCount: sessions.length,
      proof: 'proven',
      newestAt: null,
      hasMemory: false
    }
    const [out] = await digestOrphans([item], {
      repoPaths: [repo],
      probe: { exists: async (p) => p === repo, isCheckout: async (p) => p === repo },
      sessionsOf: async () => sessions,
      inspect: inspectOrphanTranscript,
      hasDigest: (home, id) => hasSessionDigest(memoryDirFor(home), id),
      heldBrief: (home, id) => findBriefEntry(memoryDirFor(home), id),
      digest: (a) => engine.digestTranscriptInto(a),
      worth: (a) => engine.orphanWorth(a)
    })
    return out!.digest
  }

  return {
    ...f,
    root,
    repo,
    memory,
    engine,
    session,
    page,
    importIt,
    orphans,
    async done() {
      engine.close()
      await rm(root, { recursive: true, force: true })
    }
  }
}

const header = (page: string): string =>
  page
    .split('\n')
    .filter((l) => l.startsWith('_Session '))
    .at(-1) ?? ''

describe('brief pages: a short session leaves a digest too', () => {
  it('a short session leaves a brief page', async () => {
    const w = await briefWorld()
    try {
      // The end edge.
      await w.session(sid(1))
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      expect(header(await w.page(sid(1)))).toContain(' · brief · ended · auto-digest · ')
      expect(await w.page(sid(1))).toContain('it is set in the config.')
      // The catch-up.
      const second = await w.session(sid(2))
      expect(await w.engine.catchUp([second])).toEqual([sid(2)])
      expect(header(await w.page(sid(2)))).toContain(' · brief · caught up · ')
      // The import.
      expect(await w.importIt(await w.session(sid(3)))).toBe('written')
      expect(header(await w.page(sid(3)))).toContain(' · brief · imported, last active ')
      // Cleanup's orphan digest.
      expect(await w.orphans([await w.session(sid(4))])).toMatchObject({ done: 1, total: 1 })
      expect(header(await w.page(sid(4)))).toContain(
        ' · brief · recovered from a removed folder · '
      )
    } finally {
      await w.done()
    }

    // With a commit: a full page.
    const full = await briefWorld()
    try {
      await full.session(sid(5), { commit: true })
      await full.engine.onTaskEdge(edge(sid(5), 'SessionEnd', 'completed'))
      expect(header(await full.page(sid(5)))).toContain('evidence: commits')
      expect(header(await full.page(sid(5)))).not.toContain('brief')
      const caught = await full.session(sid(6), { commit: true })
      expect(await full.engine.catchUp([caught])).toEqual([sid(6)])
      expect(header(await full.page(sid(6)))).not.toContain('brief')
    } finally {
      await full.done()
    }

    // Nothing the operator typed, or no answer to it: nothing, by any path.
    const none = await briefWorld()
    try {
      const cases: Told[] = [
        { typed: ['<command-name>/clear</command-name>', '<bash-input>ls</bash-input>'] },
        { by: { turnOrigin: 'sdk' } },
        { by: { turnOrigin: 'scheduled' } },
        { by: { origin: { kind: 'task-notification' } } },
        { answered: false }
      ]
      for (const [i, told] of cases.entries()) {
        const s = await none.session(sid(10 + i), told)
        await none.engine.onTaskEdge(edge(s.sessionId, 'SessionEnd', 'completed'))
        expect(await none.engine.catchUp([s])).toEqual([])
        expect(await none.importIt(s)).toBe('too-short')
        expect(await none.orphans([s])).toMatchObject({ done: 0, total: 0 })
        expect(await none.page(s.sessionId)).toBe('')
      }
    } finally {
      await none.done()
    }
  })

  it('a brief page moves and sends nothing', async () => {
    const write = createHandoffWriter({
      now: () => NOW,
      locale: () => 'en',
      prs: async () => null,
      log: () => undefined
    })
    const w = await briefWorld({ writeHandoff: vi.fn(write) })
    try {
      execFileSync('git', ['-C', w.repo, 'init', '-q', '-b', 'main'])
      const hot = (): Promise<string> => readFile(join(w.memory, 'hot.md'), 'utf8')
      await w.session(sid(1), { typed: ['One', 'Two', 'Three'] })
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      const before = await hot()
      expect(before).toContain('of b0000001')

      // A short session on another branch: a page, and hot.md byte for byte as it was.
      await w.session(sid(2), { branch: 'feat/other' })
      await w.engine.onTaskEdge(edge(sid(2), 'SessionEnd', 'completed'))
      await w.engine.onTaskEdge(edge(sid(2), 'PreCompact', 'completed'))
      // The mark consolidation reads to leave the page out (tests/memory-runner/runtime.test.ts).
      expect(digestMark(await w.page(sid(2)))).toBe('brief')
      expect(await hot()).toBe(before)
      expect(w.deps.writeHandoff).toHaveBeenCalledTimes(1)

      // A short session going idle leaves the write another session is waiting for.
      await w.session(sid(3), { typed: ['One', 'Two', 'Three'] })
      await w.engine.onTaskEdge(edge(sid(3), 'Stop', 'idle'))
      for (const [handle, t] of [...w.timers]) if (t.ms === LONG_IDLE_MS) await w.fire(handle)
      const waiting = [...w.timers.keys()]
      expect(waiting).toHaveLength(1)
      await w.session(sid(4))
      await w.engine.onTaskEdge(edge(sid(4), 'Stop', 'idle'))
      for (const [handle, t] of [...w.timers]) if (t.ms === LONG_IDLE_MS) await w.fire(handle)
      expect([...w.timers.keys()]).toEqual(waiting)
      await w.fire(waiting[0]!)
      const third = await hot()
      expect(third).toContain('of b0000003')

      // A later handoff of another session quotes no brief page, nor lists its branch.
      await w.session(sid(5), { typed: [] })
      await w.engine.onTaskEdge(edge(sid(5), 'SessionEnd', 'completed'))
      expect(await hot()).not.toMatch(/of b0000002|of b0000004|feat\/other/)
    } finally {
      await w.done()
    }
  })

  it('full sessions are caught up first', async () => {
    const w = await briefWorld()
    try {
      // Twelve short sessions, all older than the two full ones.
      const short: CatchUpSession[] = []
      for (let n = 1; n <= 12; n++) short.push(await w.session(sid(n), { quiet: 100 - n }))
      const full = [
        await w.session(sid(21), { typed: ['One', 'Two', 'Three'], quiet: 20 }),
        await w.session(sid(22), { typed: ['One', 'Two', 'Three'], quiet: 10 })
      ]
      const taken = await w.engine.catchUp([...short, ...full])
      expect(taken).toEqual([sid(21), sid(22), ...short.slice(0, 8).map((s) => s.sessionId)])
    } finally {
      await w.done()
    }
  })

  it('a brief page does not block the full one', async () => {
    const w = await briefWorld()
    const saved: DigestState[] = []
    w.deps.saveState = (state) => void saved.push(state)
    try {
      // By the catch-up: the state file remembers the brief digest.
      await w.session(sid(1))
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      expect(header(await w.page(sid(1)))).toContain(' · brief · ')
      // And a brief page an import wrote, which leaves no state entry.
      expect(await w.importIt(await w.session(sid(2)))).toBe('written')
      const unchanged = await w.page(sid(2))
      // Nothing new: neither path writes it again.
      expect(await w.importIt(await w.session(sid(2)))).toBe('has-digest')
      expect(await w.page(sid(2))).toBe(unchanged)

      // Harnu was closed, and both sessions went on to three turns.
      const grown = { typed: ['Where is the retry limit set?', 'Two', 'Three'] }
      const first = await w.session(sid(1), grown)
      const second = await w.session(sid(2), grown)
      const reopened = createDigestEngine(w.deps, { state: saved.at(-1) })
      expect(await reopened.catchUp([{ ...first, mtimeMs: NOW - 10 * 60_000 }])).toEqual([sid(1)])
      expect(header(await w.page(sid(1)))).not.toContain('brief')
      expect(await w.importIt(second)).toBe('written')
      expect(header(await w.page(sid(2)))).not.toContain('brief')
      // A full page is never followed by a brief one, and is a digest the import counts.
      expect(await w.importIt(second)).toBe('has-digest')
      reopened.close()
    } finally {
      await w.done()
    }
  })

  it('a catch-up pass asks again about a session whose git failed', async () => {
    const w = await briefWorld()
    try {
      const real = w.deps.gatherGit
      let fail = 1
      const failed = {
        kind: 'repo' as const,
        head: HEAD,
        commits: [],
        fileStats: [],
        dirtyCount: 0
      }
      w.deps.gatherGit = async (...args) =>
        fail-- > 0 ? { ...failed, failed: true as const } : real(...args)
      const s = await w.session(sid(1), { commit: true, by: { turnOrigin: 'scheduled' } })
      expect(await w.engine.catchUp([s])).toEqual([])
      expect(await w.engine.catchUp([s])).toEqual([sid(1)])
    } finally {
      await w.done()
    }
  })

  it('the catch-up does not repeat a brief page an import wrote', async () => {
    const w = await briefWorld()
    try {
      // A git call stands for a commit until git is read, so the catch-up picks the session.
      const s = await w.session(sid(1), { ranGit: true })
      expect(await w.importIt(s)).toBe('written')
      const once = await w.page(sid(1))
      expect(header(once)).toContain(' · brief · ')
      await w.engine.catchUp([s])
      expect(await w.page(sid(1))).toBe(once)
    } finally {
      await w.done()
    }
  })

  const three = { typed: ['Where is the retry limit set?', 'Two', 'Three'] }
  const entries = (page: string): number => page.match(/^_Session /gm)?.length ?? 0
  /** Sessions a program prompted, which ran git and committed nothing: worth no page. */
  const scheduled = { ranGit: true as const, by: { turnOrigin: 'scheduled' } }

  it('one run comes back to a brief session that grew or committed', async () => {
    const w = await briefWorld()
    try {
      const a = await w.session(sid(1), { quiet: 40 })
      const b = await w.session(sid(2), { quiet: 39 })
      expect(await w.engine.catchUp([a, b])).toEqual([sid(1), sid(2)])
      expect(await w.engine.catchUp([a, b])).toEqual([])
      const grown = await w.session(sid(1), { ...three, quiet: 10 })
      const committed = await w.session(sid(2), { commit: true, quiet: 9 })
      expect(await w.engine.catchUp([grown, committed])).toEqual([sid(1), sid(2)])
      expect(header(await w.page(sid(1)))).not.toContain('brief')
      expect(header(await w.page(sid(2)))).not.toContain('brief')
    } finally {
      await w.done()
    }
  })

  it('places of a catch-up pass go to what a session will really get', async () => {
    const w = await briefWorld()
    try {
      const list: CatchUpSession[] = []
      // Older than the full one: ten that read git only, ten that are worth nothing.
      for (let n = 1; n <= 10; n++) {
        const command = 'git merge-base main HEAD'
        list.push(await w.session(sid(n), { command, quiet: 300 - n }))
      }
      for (let n = 11; n <= 20; n++) {
        list.push(await w.session(sid(n), { ...scheduled, quiet: 200 - n }))
      }
      list.push(await w.session(sid(30), { ...three, quiet: 20 }))
      const nine = Array.from({ length: 9 }, (_, i) => sid(i + 1))
      expect(await w.engine.catchUp(list)).toEqual([sid(30), ...nine])
      expect(await w.engine.catchUp(list)).toEqual([sid(10)])
      expect(await w.page(sid(11))).toBe('')
    } finally {
      await w.done()
    }
  })

  it('Cleanup gives a session with nothing to write no place and no count', async () => {
    const w = await briefWorld()
    try {
      const list: CatchUpSession[] = []
      for (let n = 1; n <= 20; n++) {
        list.push(await w.session(sid(n), { ...scheduled, quiet: 500 - n }))
      }
      list.push(await w.session(sid(30), { ...three, quiet: 20 }))
      expect(await w.orphans(list)).toMatchObject({ done: 1, total: 1 })
      expect(await w.page(sid(30))).not.toBe('')
    } finally {
      await w.done()
    }
  })

  it('Cleanup writes the full page of a session that committed after its brief one', async () => {
    const w = await briefWorld()
    try {
      await w.session(sid(1))
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      const grown = await w.session(sid(1), { commit: true })
      expect(await w.orphans([grown])).toMatchObject({ done: 1, total: 1 })
      expect(header(await w.page(sid(1)))).not.toContain('brief')
    } finally {
      await w.done()
    }
  })

  it('a git call stands for a commit where the commit cannot be read', async () => {
    const w = await briefWorld()
    try {
      // The removed worktree's branch no longer resolves.
      w.deps.gatherGit = async () => ({
        kind: 'repo',
        head: null,
        commits: [],
        fileStats: [],
        dirtyCount: 0
      })
      const s = await w.session(sid(1), scheduled)
      expect(await w.orphans([s])).toMatchObject({ done: 1, total: 1 })
      expect(header(await w.page(sid(1)))).not.toContain('brief')
      // A command that only reads is no commit, read or not.
      const read = await w.session(sid(2), { command: 'git merge-base main HEAD' })
      expect(await w.orphans([read])).toMatchObject({ done: 1, total: 1 })
      expect(header(await w.page(sid(2)))).toContain(' · brief · ')
    } finally {
      await w.done()
    }
  })

  it('`!` lines alone leave nothing', async () => {
    const w = await briefWorld()
    try {
      const bang = (c: string): string[] => [
        `<bash-input>${c}</bash-input>`,
        '<bash-stdout>ok</bash-stdout><bash-stderr></bash-stderr>'
      ]
      const typed = [...bang('ls'), ...bang('pwd'), ...bang('date')]
      const s = await w.session(sid(1), { typed, answered: false })
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      expect(await w.engine.catchUp([s])).toEqual([])
      expect(await w.importIt(s)).toBe('too-short')
      expect(await w.orphans([s])).toMatchObject({ done: 0, total: 0 })
      expect(await w.page(sid(1))).toBe('')
    } finally {
      await w.done()
    }
  })

  it('a brief page holds one brief entry', async () => {
    const w = await briefWorld()
    try {
      await w.session(sid(1))
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      // Others commit: HEAD moves, and nothing new was typed here.
      w.deps.gatherGit = async () => ({
        kind: 'repo',
        head: 'd'.repeat(40),
        commits: [],
        fileStats: [],
        dirtyCount: 0
      })
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      expect(entries(await w.page(sid(1)))).toBe(1)
    } finally {
      await w.done()
    }
  })

  it('a full page gets no brief entry on top', async () => {
    const w = await briefWorld()
    try {
      await w.session(sid(1), three)
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      const full = await w.page(sid(1))
      // An app whose state file is gone reads a transcript that looks short.
      const fresh = createDigestEngine(w.deps)
      await w.session(sid(1))
      await fresh.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      expect(await w.page(sid(1))).toBe(full)
      fresh.close()
    } finally {
      await w.done()
    }
  })

  it('an unreadable page counts as a digest, and only brief pages as none', async () => {
    const w = await briefWorld()
    try {
      expect(await holdsDigest(w.memory)).toBe(false)
      await w.session(sid(1))
      await w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      expect(await holdsDigest(w.memory)).toBe(false)
      await mkdir(join(w.memory, 'sessions', '2026-11-03-b0000002.md'))
      expect(await hasSessionDigest(w.memory, sid(2))).toBe(true)
      expect(await holdsDigest(w.memory)).toBe(true)
    } finally {
      await w.done()
    }
  })

  const second = 'Where is the second limit set?'
  const two = { typed: ['Where is the retry limit set?', second] }

  it('a brief page tells the session as it is now, by every path', async () => {
    const w = await briefWorld()
    try {
      const edgeOf = (s: CatchUpSession, event: string, state: string) =>
        w.engine.onTaskEdge(edge(s.sessionId, event, state))
      const paths: [string, (s: CatchUpSession) => unknown][] = [
        ['end', (s) => edgeOf(s, 'SessionEnd', 'completed')],
        ['compaction', (s) => edgeOf(s, 'PreCompact', 'completed')],
        [
          'idle',
          async (s) => {
            await edgeOf(s, 'Stop', 'idle')
            for (const [handle, t] of [...w.timers]) {
              if (t.ms === LONG_IDLE_MS) await w.fire(handle)
            }
          }
        ],
        ['catch-up', (s) => w.engine.catchUp([s])],
        ['import', (s) => w.importIt(s)],
        ['Cleanup', (s) => w.orphans([s])]
      ]
      for (const [i, [name, write]] of paths.entries()) {
        const id = sid(i + 1)
        await edgeOf(await w.session(id), 'SessionEnd', 'completed')
        const grown = await w.session(id, two)
        await write(grown)
        const page = await w.page(id)
        expect(entries(page), name).toBe(1)
        expect(page, name).toContain('Answer 1 of')
        await write(grown)
        expect(await w.page(id), name).toBe(page)
      }
    } finally {
      await w.done()
    }
  })

  it('a brief page is rewritten for a new prompt or answer, and for nothing else', async () => {
    const w = await briefWorld()
    try {
      const end = () => w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      const files = () => readdir(join(w.memory, 'sessions'))
      await w.session(sid(1))
      await end()
      const first = await w.page(sid(1))
      await w.session(sid(1), { pending: second })
      await end()
      const asked = await w.page(sid(1))
      expect(asked).not.toBe(first)
      expect(entries(asked)).toBe(1)
      await w.session(sid(1), two)
      await end()
      const answered = await w.page(sid(1))
      expect(entries(answered)).toBe(1)
      expect(answered).toContain('Answer 1 of')

      // A day later: nothing new writes nothing, and something new stays on the same page.
      w.deps.now = () => NOW + 24 * 3_600_000
      await end()
      expect(await w.page(sid(1))).toBe(answered)
      await w.session(sid(1), { ...two, more: ['It moved to limits.ts.'] })
      await end()
      expect(await w.page(sid(1))).toContain('It moved to limits.ts.')
      expect(entries(await w.page(sid(1)))).toBe(1)
      expect(await files()).toHaveLength(1)
    } finally {
      await w.done()
    }
  })

  it('a brief entry a person edited is kept, and the new one goes below', async () => {
    const w = await briefWorld()
    try {
      const end = () => w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      const pageFile = async (): Promise<string> => {
        const [name] = await readdir(join(w.memory, 'sessions'))
        return join(w.memory, 'sessions', name!)
      }
      await w.session(sid(1))
      await end()
      const file = await pageFile()
      const mine = (await readFile(file, 'utf8')).replace('set in the config', 'set in limits.ts')
      await writeFile(file, mine)

      await w.session(sid(1), two)
      await end()
      let page = await w.page(sid(1))
      expect(entries(page)).toBe(2)
      expect(page.startsWith(mine.trimEnd())).toBe(true)

      // The entry added below is as Harnu wrote it, so it is the one rewritten.
      await w.session(sid(1), { ...two, more: ['And it is three.'] })
      await end()
      page = await w.page(sid(1))
      expect(entries(page)).toBe(2)
      expect(page).toContain('set in limits.ts')
      expect(page).toContain('And it is three.')

      // A note a person wrote under it keeps it too.
      await appendFile(await pageFile(), 'My own note.\n')
      await w.session(sid(1), { ...two, more: ['And it is three.', 'And now four.'] })
      await end()
      page = await w.page(sid(1))
      expect(entries(page)).toBe(3)
      expect(page).toContain('My own note.')
    } finally {
      await w.done()
    }
  })

  it('a page that holds a full entry is never rewritten', async () => {
    const w = await briefWorld()
    try {
      const end = () => w.engine.onTaskEdge(edge(sid(1), 'SessionEnd', 'completed'))
      await w.session(sid(1))
      await end()
      const [name] = await readdir(join(w.memory, 'sessions'))
      const file = join(w.memory, 'sessions', name!)
      const full = '_Session `b0000001` · ended · auto-digest · evidence: commits_'
      const both = `# Before\n\n${full}\n\n${await readFile(file, 'utf8')}`
      await writeFile(file, both)
      await w.session(sid(1), two)
      await end()
      expect(await readFile(file, 'utf8')).toBe(both)
    } finally {
      await w.done()
    }
  })
})
