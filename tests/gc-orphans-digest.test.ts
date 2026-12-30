import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  digestOrphans,
  fsOrphanSessions,
  inspectOrphanTranscript,
  ownerRepoFor,
  type OrphanDigestDeps,
  type OrphanSessionFile
} from '../src/main/gc/gc-orphan-digest'
import { orphanTranscriptId, type OrphanTranscriptItem } from '../src/main/gc/gc-orphan-transcripts'
import { slugOfPath } from '../src/main/gc/gc-transcripts'
import {
  createDigestEngine,
  type DigestEngine,
  type DigestEngineDeps
} from '../src/main/mcp/digest-engine'
import {
  findBriefEntry,
  branchTip,
  commitFileStats,
  gatherGitEvidence,
  hasSessionDigest,
  listSubagentTranscripts,
  readTranscriptFacts,
  readTranscriptTruth
} from '../src/main/mcp/digest-io'
import { memoryDirFor, resolveMemoryCheckout } from '../src/main/mcp/memory-core'
import { appendMemoryEntry } from '../src/main/mcp/memory-store'
import { probeGitMeta } from '../src/main/git-probe'
import { atMinute, buildMemoryU1Home, type MemoryU1Home } from './helpers/memory-u1-fixture'
import { SECRET_FIXTURES } from './helpers/secret-fixtures'
import { secretTranscriptLines } from './helpers/secret-transcript'
import { realTmpdir } from './helpers/tmp'

/**
 * Memory U1 S-5: the sessions of orphaned transcripts are digested into their owning repo's memory
 * at Cleanup gather time, before the row is shown, so trashing the transcripts loses nothing.
 */

const REPLAY = atMinute(2 * 24 * 60)
const id = (id8: string): string => `${id8}-0000-4000-8000-000000000000`

/** Makes the next `left` git queries that hold `query` time out, as a git that fails does. */
const broken = vi.hoisted(() => ({ query: '', left: 0 }))
vi.mock('../src/main/spawn-runner', async (original) => {
  const real = await original<typeof import('../src/main/spawn-runner')>()
  return {
    ...real,
    runFile: (...args: Parameters<typeof real.runFile>) => {
      const [, argv] = args
      if (broken.left === 0 || !argv.includes(broken.query) || argv.includes('--quiet')) {
        return real.runFile(...args)
      }
      broken.left--
      return Promise.reject(Object.assign(new Error('timed out'), { killed: true, code: null }))
    }
  }
})

// Every read of a transcript goes through this one function: counted, never changed.
vi.mock('../src/main/mcp/digest-io', async (original) => {
  const real = await original<typeof import('../src/main/mcp/digest-io')>()
  return { ...real, readTranscriptFacts: vi.fn(real.readTranscriptFacts) }
})

let tmp: string
let fx: MemoryU1Home

beforeAll(async () => {
  tmp = await mkdtemp(join(realTmpdir(), 'memory-u1-'))
  fx = await buildMemoryU1Home(tmp)
}, 60_000)

// Each test starts with the owning repo's memory empty.
afterEach(async () => {
  await rm(join(fx.repo, '.harnu'), { recursive: true, force: true })
  // A digest that wrongly recreated the gone worktree must not poison the next test.
  await rm(join(fx.repo, '.claude'), { recursive: true, force: true })
})

afterAll(async () => {
  await rm(tmp, { recursive: true, force: true })
})

/** The real engine over the fixture, writing through the real memory store. */
const hotCalls: string[] = []

function engineOver(over: Partial<DigestEngineDeps> = {}): DigestEngine {
  return createDigestEngine({
    resolveSession: async () => null,
    readFacts: readTranscriptFacts,
    readTruth: readTranscriptTruth,
    gatherGit: gatherGitEvidence,
    writeDigest: (folder, page, entry, sessionId) =>
      appendMemoryEntry({
        memoryDir: memoryDirFor(folder),
        page,
        entry,
        author: 'agent',
        sessionId,
        now: REPLAY
      }),
    writeHandoff: async (folder) => void hotCalls.push(folder),
    captureRefusal: async () => null,
    memoryCheckout: async (folder) =>
      resolveMemoryCheckout(folder, (await probeGitMeta(folder)).repoId),
    subagentTranscripts: async (sid) => listSubagentTranscripts(fx.transcriptOf(sid), sid),
    commitFileStats,
    hasDigest: (folder, sid) => hasSessionDigest(memoryDirFor(folder), sid),
    now: () => REPLAY,
    setTimer: () => {
      throw new Error('no timer')
    },
    clearTimer: () => undefined,
    ...over
  })
}

function goneItem(sessionCount = 2): OrphanTranscriptItem {
  const slug = slugOfPath(fx.gone)
  return {
    id: orphanTranscriptId(slug),
    slug,
    folder: fx.gone,
    repoLabel: 'repo',
    bytes: 1,
    sessionCount,
    proof: 'proven',
    newestAt: null,
    hasMemory: false
  }
}

function realDeps(engine: DigestEngine, calls: string[] = []): OrphanDigestDeps {
  return {
    repoPaths: [fx.repo],
    probe: {
      exists: async (p) => existsSync(p),
      isCheckout: async (p) => existsSync(join(p, '.git'))
    },
    sessionsOf: fsOrphanSessions(join(fx.home, '.claude', 'projects')),
    inspect: inspectOrphanTranscript,
    hasDigest: (home, sid) => hasSessionDigest(memoryDirFor(home), sid),
    digest: async (args) => {
      calls.push(args.sessionId)
      await engine.digestTranscriptInto(args)
    }
  }
}

describe('ownerRepoFor', () => {
  const REPO = '/w/org/proj'
  const exists = (...present: string[]) => ({
    exists: async (p: string) => present.includes(p),
    isCheckout: async (p: string) => present.includes(p)
  })

  it('resolves the owning repo and never writes under the gone folder', async () => {
    const gone = `${REPO}/.claude/worktrees/feature-x`
    // The longest existing known repo that contains the folder.
    expect(await ownerRepoFor(gone, ['/w/org', REPO, '/other'], exists('/w/org', REPO))).toBe(REPO)
    expect(await ownerRepoFor(gone, ['/w/org', REPO], exists('/w/org'))).toBe('/w/org')
    // A known repo that no longer exists is skipped; the `.claude/worktrees` parent answers.
    expect(await ownerRepoFor(gone, [REPO], exists(REPO))).toBe(REPO)
    expect(await ownerRepoFor(gone, [], exists(REPO))).toBe(REPO)
    // The parent must be a git checkout.
    expect(
      await ownerRepoFor(gone, [], {
        exists: async () => true,
        isCheckout: async () => false
      })
    ).toBeNull()
    // The `<repo>-worktrees` and `<repo>.worktrees` siblings.
    expect(await ownerRepoFor('/w/org/proj-worktrees/PROJ-1', [], exists('/w/org/proj'))).toBe(
      '/w/org/proj'
    )
    expect(await ownerRepoFor('/w/org/proj.worktrees/PROJ-1', [], exists('/w/org/proj'))).toBe(
      '/w/org/proj'
    )
    // Nothing known and nothing named: none.
    expect(await ownerRepoFor('/elsewhere/gone', [], exists())).toBeNull()
    // The gone folder, or a path under it, is never the answer, even when known and "existing".
    const inside = `${gone}/sub`
    expect(await ownerRepoFor(gone, [gone, inside], exists(gone, inside))).toBeNull()
    expect(await ownerRepoFor(gone, [gone, REPO], exists(gone, REPO))).toBe(REPO)

    // And the engine, over the fixture's gone worktree, writes into the owning repo only.
    expect(await ownerRepoFor(fx.gone, [fx.repo], realDeps(engineOver()).probe)).toBe(fx.repo)
    const engine = engineOver()
    await engine.digestTranscriptInto({
      folder: fx.gone,
      sessionId: id('a1000009'),
      transcriptPath: fx.transcriptOf(id('a1000009')),
      memoryFolder: fx.repo,
      branch: 'feature-x'
    })
    expect(existsSync(fx.gone)).toBe(false)
    expect(existsSync(join(fx.repo, '.claude', 'worktrees'))).toBe(false)
    const files = await fs.readdir(join(memoryDirFor(fx.repo), 'sessions'))
    expect(files.some((n) => /^\d{4}-\d{2}-\d{2}-a1000009\.md$/.test(n))).toBe(true)
    engine.close()
  })
})

describe('digestTranscriptInto', () => {
  const args = (branch: string | null) => ({
    sessionId: id('a1000009'),
    transcriptPath: fx.transcriptOf(id('a1000009')),
    memoryFolder: fx.repo,
    branch
  })
  const digestText = async (): Promise<string> => {
    const dir = join(memoryDirFor(fx.repo), 'sessions')
    const [name] = (await fs.readdir(dir)).filter((n) => /-a1000009\.md$/.test(n))
    return fs.readFile(join(dir, name!), 'utf8')
  }

  it('reads a branch that resolves in the owning repo, claims no other session commits, and writes no hot.md', async () => {
    hotCalls.length = 0
    const engine = engineOver()
    await engine.digestTranscriptInto(args('main'))
    const text = await digestText()
    // The token stays `orphan` whatever the git evidence; main's commits belong to other sessions.
    expect(text).toMatch(
      /branch `main` · recovered from a removed folder · auto-digest · evidence: orphan_/
    )
    expect(text).not.toContain('git evidence is not available')
    expect(text).not.toMatch(/c[1-4]\b/)
    expect(hotCalls).toEqual([])
    engine.close()
  })

  it('never hands an option-shaped branch to git', async () => {
    const seen: Array<string | undefined> = []
    const engine = createDigestEngine({
      resolveSession: async () => null,
      readFacts: readTranscriptFacts,
      readTruth: readTranscriptTruth,
      gatherGit: async (_f, _s, _b, rev) => {
        seen.push(rev)
        return { kind: 'unavailable' }
      },
      writeDigest: async () => ({ ok: true }),
      writeHandoff: async () => undefined,
      captureRefusal: async () => null,
      memoryCheckout: async () => fx.repo,
      now: () => REPLAY,
      setTimer: () => undefined,
      clearTimer: () => undefined
    })
    for (const b of ['--output=/tmp/x', '-x', 'a b', 'a..b ', '']) {
      await engine.digestTranscriptInto(args(b))
    }
    expect(seen).toEqual([])
    engine.close()
  })

  it('writes a brief page, once, for a one-turn transcript', async () => {
    const engine = engineOver()
    const one = {
      folder: fx.gone,
      ...args('feature-x'),
      sessionId: id('a100000a'),
      transcriptPath: fx.transcriptOf(id('a100000a'))
    }
    const dir = join(memoryDirFor(fx.repo), 'sessions')
    await engine.digestTranscriptInto(one)
    const [name] = await fs.readdir(dir)
    const page = await fs.readFile(join(dir, name!), 'utf8')
    expect(page).toContain(' · brief · recovered from a removed folder · ')
    await engine.digestTranscriptInto(one)
    expect(await fs.readFile(join(dir, name!), 'utf8')).toBe(page)
    engine.close()
  })
})

describe('a digest never recreates a removed folder', () => {
  const sid = id('a1000009')
  const hookOver = (writes: string[]) =>
    createDigestEngine({
      resolveSession: async (sessionId) =>
        sessionId === sid
          ? { transcriptPath: fx.transcriptOf(sid), folder: fx.gone, branch: 'feature-x' }
          : {
              transcriptPath: fx.transcriptOf(sessionId),
              folder: fx.repo,
              branch: 'main'
            },
      readFacts: readTranscriptFacts,
      readTruth: readTranscriptTruth,
      gatherGit: gatherGitEvidence,
      writeDigest: (folder, page, entry, sessionId) => {
        writes.push(folder)
        return appendMemoryEntry({
          memoryDir: memoryDirFor(folder),
          page,
          entry,
          author: 'agent',
          sessionId,
          now: REPLAY
        })
      },
      writeHandoff: async (folder) => void writes.push(folder),
      captureRefusal: async () => null,
      memoryCheckout: async (folder) => folder,
      folderExists: async (folder) => existsSync(folder),
      hasDigest: async () => false,
      now: () => REPLAY,
      setTimer: () => undefined,
      clearTimer: () => undefined
    })

  it('skips a hook or catch-up digest for a session whose folder is gone', async () => {
    const writes: string[] = []
    const engine = hookOver(writes)
    await engine.digestNow(sid, 'ended')
    const picked = await engine.catchUp([
      {
        sessionId: sid,
        folder: fx.gone,
        transcriptPath: fx.transcriptOf(sid),
        mtimeMs: REPLAY - 3_600_000
      }
    ])
    expect(picked).toEqual([])
    expect(writes).toEqual([])
    expect(existsSync(fx.gone)).toBe(false)
    expect(existsSync(join(fx.repo, '.claude'))).toBe(false)

    // A folder that exists is digested as before.
    const other = id('a1000002')
    await engine.digestNow(other, 'ended')
    expect(writes.length).toBeGreaterThan(0)
    expect(new Set(writes)).toEqual(new Set([fx.repo]))
    engine.close()
  })
})

describe('digestOrphans', () => {
  it('digests orphan sessions at gather time', async () => {
    const engine = engineOver()
    const calls: string[] = []
    const [out] = await digestOrphans([goneItem()], realDeps(engine, calls))

    // a1000009 (5 turns) gets a full page, then a100000a (1 turn) a brief one.
    expect(calls).toEqual([id('a1000009'), id('a100000a')])
    expect(out!.digest).toEqual({ done: 2, total: 2, home: fx.repo })
    const dir = join(memoryDirFor(fx.repo), 'sessions')
    const names = await fs.readdir(dir)
    const mine = names.filter((n) => /-a1000009\.md$/.test(n))
    expect(mine).toHaveLength(1)
    expect(names.filter((n) => /-a100000a\.md$/.test(n))).toHaveLength(1)
    const text = await fs.readFile(join(dir, mine[0]!), 'utf8')
    const header = text.split('\n').find((l) => l.startsWith('_Session `a1000009`'))
    expect(header).toMatch(/· evidence: orphan_$/)
    // The branch never existed in the owning repo, so no git evidence is claimed.
    expect(text).toContain('_The folder was removed; git evidence is not available._')
    expect(existsSync(fx.gone)).toBe(false)

    // A second gather finds the digest and writes nothing.
    const again: string[] = []
    const [second] = await digestOrphans([goneItem()], realDeps(engine, again))
    expect(again).toEqual([])
    expect(second!.digest).toEqual({ done: 2, total: 2, home: fx.repo })
    expect(await fs.readdir(dir)).toEqual(names)
    engine.close()
  })

  it.each(['2026-09-07-a1000009', '2026-09-07-a1000009-2'])(
    'counts a digest a weekly rollup moved to archive/%s as written',
    async (name) => {
      const archive = join(memoryDirFor(fx.repo), 'archive')
      await fs.mkdir(archive, { recursive: true })
      await fs.writeFile(join(archive, `${name}.md`), '# Rolled up\n')
      const engine = engineOver()
      const calls: string[] = []

      const [out] = await digestOrphans([goneItem()], realDeps(engine, calls))

      // Only the one-turn session is left to write.
      expect(calls).toEqual([id('a100000a')])
      expect(out!.digest).toEqual({ done: 2, total: 2, home: fx.repo })
      const written = await fs.readdir(join(memoryDirFor(fx.repo), 'sessions'))
      expect(written.filter((n) => /-a1000009\.md$/.test(n))).toEqual([])
      engine.close()
    }
  )

  it('digests at most 20 sessions per gather across all items, oldest first', async () => {
    const mk = (n: number, base: number): OrphanSessionFile[] =>
      Array.from({ length: n }, (_, i) => ({
        sessionId: `x${String(base + i).padStart(3, '0')}`.padEnd(36, '0'),
        transcriptPath: `/t/s${base + i}.jsonl`,
        mtimeMs: 1_000_000 - (base + i) * 1000 // higher index = older
      }))
    const files: Record<string, OrphanSessionFile[]> = { A: mk(15, 0), B: mk(10, 100) }
    const made = new Set<string>()
    const order: string[] = []
    const times: number[] = []
    const deps: OrphanDigestDeps = {
      repoPaths: ['/r'],
      probe: { exists: async () => true, isCheckout: async () => true },
      sessionsOf: async (it) => files[it.slug]!,
      inspect: async () => ({ userTurns: 3, gitBranch: null }),
      hasDigest: async (_h, sid) => made.has(sid),
      digest: async (a) => {
        times.push(a.mtimeMs)
        order.push(a.sessionId)
        made.add(a.sessionId)
      }
    }
    const item = (slug: string): OrphanTranscriptItem => ({
      ...goneItem(),
      id: orphanTranscriptId(slug),
      slug,
      folder: '/r/.claude/worktrees/' + slug
    })
    const out = await digestOrphans([item('A'), item('B')], deps)
    expect(order).toHaveLength(20)
    const all = [...files.A!, ...files.B!].sort((a, b) => a.mtimeMs - b.mtimeMs)
    expect(order).toEqual(all.slice(0, 20).map((f) => f.sessionId))
    // The transcript's time goes with it: it dates a page no line of the transcript does.
    expect(times).toEqual(all.slice(0, 20).map((f) => f.mtimeMs))
    const done = out.map((o) => o.digest!.done)
    expect(done.reduce((a, b) => a + b, 0)).toBe(20)
    expect(out.map((o) => o.digest!.total)).toEqual([15, 10])
    // The next gather continues with the rest.
    order.length = 0
    await digestOrphans([item('A'), item('B')], deps)
    expect(order).toHaveLength(5)
  })

  it('digests a full session before an older short one, whatever page the short one holds', async () => {
    const file = (n: string, mtimeMs: number): OrphanSessionFile => ({
      sessionId: n.padEnd(36, '0'),
      transcriptPath: `/t/${n}.jsonl`,
      mtimeMs
    })
    const short = file('short', 1)
    const long = file('long', 2)
    const order: string[] = []
    const made = new Map<string, true | 'brief'>([[long.sessionId, 'brief']])
    const deps: OrphanDigestDeps = {
      repoPaths: ['/r'],
      probe: { exists: async () => true, isCheckout: async () => true },
      sessionsOf: async () => [short, long],
      inspect: async (f) => ({ userTurns: f === long ? 3 : 1, gitBranch: null, answered: true }),
      hasDigest: async (_h, sid) => made.get(sid) ?? false,
      digest: async (a) => {
        order.push(a.sessionId)
        made.set(a.sessionId, true)
      },
      maxPerGather: 1
    }
    const item = { ...goneItem(), folder: '/r/.claude/worktrees/x' }
    const [out] = await digestOrphans([item], deps)
    expect(order).toEqual([long.sessionId])
    expect(out!.digest).toMatchObject({ done: 1, total: 2 })
  })

  it('counts an item with no owning repo as undigested and writes nothing', async () => {
    const engine = engineOver()
    const calls: string[] = []
    const deps = {
      ...realDeps(engine, calls),
      repoPaths: [],
      probe: { exists: async () => false, isCheckout: async () => false }
    }
    const [out] = await digestOrphans([goneItem()], deps)
    expect(calls).toEqual([])
    expect(out!.digest).toEqual({ done: 0, total: 2, home: null })
  })
})

describe('a scan that finds nothing new', () => {
  it('opens no transcript that did not change, and reads again one that grew', async () => {
    const root = join(tmp, 'scan-projects')
    await fs.mkdir(join(root, 'short'), { recursive: true })
    const git = (...args: string[]): void =>
      void execFileSync('git', ['-C', fx.repo, ...args], { stdio: 'ignore' })
    git('branch', 'scan-branch')
    const sid = (n: number): string => `c000000${n}-0000-4000-8000-000000000000`
    const path = (n: number): string => join(root, 'short', `${sid(n)}.jsonl`)
    const at = new Date('2026-11-20T10:00:00.000Z')
    const write = async (n: number, lines: object[]): Promise<void> => {
      const base = { sessionId: sid(n), cwd: fx.gone, gitBranch: 'scan-branch' }
      const text = lines.map((l, i) =>
        JSON.stringify({ ...base, uuid: `${n}-${i}`, timestamp: at.toISOString(), ...l })
      )
      await fs.writeFile(path(n), text.join('\n') + '\n')
      // The same time throughout: only the size says that a file grew.
      await fs.utimes(path(n), at, at)
    }
    const asked = (more: object = {}): object => ({
      type: 'user',
      message: { role: 'user', content: 'Where is the limit set?' },
      ...more
    })
    const said = (text: string): object => ({
      type: 'assistant',
      message: { id: text, content: [{ type: 'text', text }] }
    })
    const ran = [
      {
        type: 'assistant',
        message: {
          id: 'g',
          content: [
            { type: 'tool_use', id: 'g1', name: 'Bash', input: { command: 'git commit -m x' } }
          ]
        }
      },
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'g1' }] }
      }
    ]
    const first = [asked(), said('In the config.')]
    await write(1, first)
    // A program's prompt and a git call that committed nothing: worth no page.
    await write(2, [asked({ turnOrigin: 'scheduled' }), ...ran, said('Nothing to commit.')])
    await write(3, [asked(), ...ran, said('Nothing to commit.')])

    const engine = engineOver({
      subagentTranscripts: async () => [],
      heldBrief: (folder, id) => findBriefEntry(memoryDirFor(folder), id)
    })
    const deps: OrphanDigestDeps = {
      ...realDeps(engine),
      sessionsOf: fsOrphanSessions(root),
      heldBrief: (home, id) => findBriefEntry(memoryDirFor(home), id),
      worth: (a) => engine.orphanWorth(a),
      tip: branchTip
    }
    const item = { ...goneItem(), id: orphanTranscriptId('short'), slug: 'short' }
    const reads = async (): Promise<{ done: number; total: number; opened: string[] }> => {
      vi.mocked(readTranscriptFacts).mockClear()
      const [out] = await digestOrphans([item], deps)
      const opened = vi.mocked(readTranscriptFacts).mock.calls.map((c) => c[0])
      return { ...out!.digest!, opened: [...new Set(opened)].sort() }
    }

    expect(await reads()).toMatchObject({ done: 2, total: 2 })
    expect(await reads()).toMatchObject({ done: 2, total: 2, opened: [] })

    await write(1, [...first, said('It moved to limits.ts.')])
    expect(await reads()).toMatchObject({ done: 2, total: 2, opened: [path(1)] })

    // The commits are still asked after: without its branch a git call stands for one.
    git('branch', '-D', 'scan-branch')
    const gone = await reads()
    expect(gone).toMatchObject({ done: 3, total: 3 })
    expect(gone.opened).toEqual([path(2), path(3)])
    engine.close()
  })
})

/** A removed worktree's short sessions, written as the test goes. */
async function shortWorld(name: string, branch: string) {
  const root = join(tmp, `scan-${name}`)
  await fs.mkdir(join(root, 'short'), { recursive: true })
  const git = (...args: string[]): void =>
    void execFileSync('git', ['-C', fx.repo, ...args], { stdio: 'ignore' })
  git('branch', branch)
  const at = new Date('2026-11-20T10:00:00.000Z')
  const sid = (n: number): string => `d000000${n}-${name.length}000-4000-8000-000000000000`
  const path = (n: number): string => join(root, 'short', `${sid(n)}.jsonl`)
  const lines = (n: number, of: object[]): string =>
    of
      .map((l, i) => {
        const base = { sessionId: sid(n), cwd: fx.gone, gitBranch: branch, uuid: `${n}-${i}` }
        return JSON.stringify({ ...base, timestamp: at.toISOString(), ...l })
      })
      .join('\n') + '\n'
  /** The same time at every write: only the size says that a file grew. */
  const write = async (n: number, of: object[]): Promise<void> => {
    await fs.writeFile(path(n), lines(n, of))
    await fs.utimes(path(n), at, at)
  }
  const engine = engineOver({
    subagentTranscripts: async (id) =>
      listSubagentTranscripts(join(root, 'short', `${id}.jsonl`), id),
    heldBrief: (folder, id) => findBriefEntry(memoryDirFor(folder), id)
  })
  const deps: OrphanDigestDeps = {
    ...realDeps(engine),
    sessionsOf: fsOrphanSessions(root),
    heldBrief: (home, id) => findBriefEntry(memoryDirFor(home), id),
    worth: (a) => engine.orphanWorth(a),
    tip: branchTip
  }
  const item = { ...goneItem(), id: orphanTranscriptId('short'), slug: 'short' }
  return {
    root,
    git,
    at,
    sid,
    lines,
    write,
    engine,
    scan: async () => (await digestOrphans([item], deps))[0]!.digest!,
    pages: async (n: number): Promise<string[]> => {
      const names = await fs.readdir(join(memoryDirFor(fx.repo), 'sessions')).catch(() => [])
      return (names as string[]).filter((x) => x.includes(sid(n).slice(0, 8)))
    }
  }
}

const userSays = (text: string, more: object = {}): object => ({
  type: 'user',
  message: { role: 'user', content: text },
  ...more
})
const modelSays = (text: string): object => ({
  type: 'assistant',
  message: { id: text, content: [{ type: 'text', text }] }
})
const committing = [
  {
    type: 'assistant',
    message: {
      id: 'g',
      content: [{ type: 'tool_use', id: 'g1', name: 'Bash', input: { command: 'git commit -m x' } }]
    }
  },
  {
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'g1' }] }
  }
]
/** A program's prompt that ran git: worth a page only for a commit. */
const program = [
  userSays('Where is the limit set?', { turnOrigin: 'scheduled' }),
  ...committing,
  modelSays('Done.')
]

describe('what a scan remembers', () => {
  it.each([
    { fails: 'log', times: 1, commit: true, later: { done: 1, total: 1 } },
    { fails: 'rev-parse', times: 1, commit: false, later: { done: 0, total: 0 } },
    { fails: 'rev-parse', times: 99, commit: false, later: { done: 0, total: 0 } }
  ])(
    'nothing from a `git $fails` that failed $times time(s)',
    async ({ fails, times, commit, later }) => {
      const w = await shortWorld(`fail-${fails}-${times}`, `b-${fails}-${times}`)
      if (commit) {
        const date = { ...process.env, GIT_COMMITTER_DATE: w.at.toISOString() }
        const by = ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid']
        const run = (...args: string[]): void =>
          void execFileSync('git', ['-C', fx.repo, ...by, ...args], { env: date, stdio: 'ignore' })
        run('checkout', '-q', `b-${fails}-${times}`)
        run('commit', '-q', '--allow-empty', '-m', 'fix: the limit')
        run('checkout', '-q', '-')
      }
      await w.write(1, program)
      Object.assign(broken, { query: fails === 'log' ? 'log' : '--verify', left: times })
      await w.scan()
      Object.assign(broken, { left: 0 })

      expect(await w.scan()).toMatchObject(later)
      expect(await w.pages(1)).toHaveLength(later.done)
      w.engine.close()
    }
  )

  it('not the answer for a file that has grown since, its time unchanged', async () => {
    const w = await shortWorld('grown', 'b-grown')
    await w.write(1, program)
    expect(await w.scan()).toMatchObject({ done: 0, total: 0 })

    await w.write(1, [...program, userSays('And where is it read?'), modelSays('In io.ts.')])
    expect(await w.scan()).toMatchObject({ done: 1, total: 1 })
    w.engine.close()
  })

  it('a session whose subagent alone ran git is asked about', async () => {
    const w = await shortWorld('agents', 'b-agents')
    await w.write(1, [
      userSays('Fix it.', { turnOrigin: 'scheduled' }),
      modelSays('A subagent did it.')
    ])
    const dir = join(w.root, 'short', w.sid(1), 'subagents')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(join(dir, 'agent-a.jsonl'), w.lines(1, committing))
    // Without its branch the subagent's git call stands for a commit.
    w.git('branch', '-D', 'b-agents')

    expect(await w.scan()).toMatchObject({ done: 1, total: 1 })
    w.engine.close()
  })

  it('above 2,000 sessions, all but what does not fit: the longest unused goes first', async () => {
    let asked = 0
    const files = (from: number, n: number): OrphanSessionFile[] =>
      Array.from({ length: n }, (_, i) => ({
        sessionId: `many-${from + i}`,
        transcriptPath: `/many/${from + i}.jsonl`,
        mtimeMs: 1,
        size: 1
      }))
    let list = files(0, 2100)
    const deps: OrphanDigestDeps = {
      repoPaths: ['/r'],
      probe: { exists: async () => true, isCheckout: async () => true },
      sessionsOf: async () => list,
      inspect: async () => ({ userTurns: 1, gitBranch: null, ranGit: true, source: 's' }),
      hasDigest: async () => 'brief',
      heldBrief: async () => ({ from: 's', full: false, before: '', page: 'p' }),
      worth: async () => (asked++, 'brief')
    }
    const scan = async (): Promise<number> => {
      asked = 0
      await digestOrphans([{ ...goneItem(), folder: '/r/.claude/worktrees/x' }], deps)
      return asked
    }
    expect(await scan()).toBe(2100)
    expect(await scan()).toBe(100)
    list = files(5000, 10)
    expect(await scan()).toBe(10)
    expect(await scan()).toBe(0)
  })
})

describe('the orphan digest redacts secrets (S-1b, AC-R7)', () => {
  it('writes the digest with each secret replaced by its marker, and the value nowhere', async () => {
    const fixture = (kind: string): string => SECRET_FIXTURES.find(([k]) => k === kind)![1]
    const key = fixture('anthropic-key')
    const pem = fixture('private-key-block')
    const sid = id('b5ec2e70')
    const transcriptPath = join(tmp, `${sid}.jsonl`)
    await fs.writeFile(
      transcriptPath,
      secretTranscriptLines({
        title: `Rotate ${key}`,
        lastText: `The key was:\n${pem}\nShould I delete it\u0007 now?`
      }).join('\n') + '\n'
    )
    const engine = engineOver()
    await engine.digestTranscriptInto({
      folder: fx.gone,
      sessionId: sid,
      transcriptPath,
      memoryFolder: fx.repo,
      branch: null
    })
    engine.close()
    const dir = join(memoryDirFor(fx.repo), 'sessions')
    const [name] = (await fs.readdir(dir)).filter((n) => n.endsWith('-b5ec2e70.md'))
    expect(name).toBeDefined()
    const text = await fs.readFile(join(dir, name!), 'utf8')
    expect(text).toMatch(/· evidence: orphan_$/m)
    expect(text).toContain('[redacted:anthropic-key]')
    expect(text).toContain('[redacted:private-key-block]')
    expect(text).not.toContain(key)
    expect(text).not.toContain('PRIVATE KEY')
    expect(text).not.toContain('\u0007')
  })
})
