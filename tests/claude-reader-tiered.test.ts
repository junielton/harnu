import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  scanFolders,
  scanFoldersUncached,
  __resetHeaderCacheForTests,
  __jsonlBytesReadForTests,
  __headerCacheSizeForTests,
  __headerCacheGenForTests,
  __scanGenerationForTests,
  __readHeadForTests,
  __scrapeFullForTests,
  type SessionEntry
} from '../src/main/claude-reader'
import {
  getFleetFolders,
  __setRootDirForTests,
  __resetFleetModelForTests,
  __setCompletionDepsForTests,
  __flushCompletionForTests
} from '../src/main/fleet-model'
import { createTypingSignal } from '../src/shared/operator-input'
import { realTmpdir } from './helpers/tmp'

/**
 * S-1 tiered scrape (spec 2026-12-01-fast-cold-boot, AC-1..AC-6). Real fixture roots, like
 * `claude-reader-incremental.test.ts`: the scan under test is the same `scanFoldersUncached`
 * production runs, only the root differs. "Gone cwd" is a path that does not exist; "old" is an
 * mtime pushed 30 days back with `utimes`.
 */

const DAY = 86_400_000
const HEAD = 64 * 1024

let root: string
let live: string[] // real directories used as an existing cwd
beforeEach(async () => {
  __resetHeaderCacheForTests()
  await __resetFleetModelForTests()
  root = await fs.mkdtemp(join(realTmpdir(), 'harnu-tiered-'))
  live = []
})
afterEach(async () => {
  await __resetFleetModelForTests()
  await fs.rm(root, { recursive: true, force: true })
  for (const d of live) await fs.rm(d, { recursive: true, force: true })
})

async function existingCwd(): Promise<string> {
  const d = await fs.mkdtemp(join(realTmpdir(), 'harnu-tiered-cwd-'))
  live.push(d)
  return d
}

const env = (sid: string, cwd: string, extra: object = {}): object => ({
  sessionId: sid,
  cwd,
  gitBranch: 'main',
  entrypoint: 'cli',
  isSidechain: false,
  ...extra
})
const userL = (sid: string, cwd: string, text: string, extra: object = {}): string =>
  JSON.stringify({
    ...env(sid, cwd, extra),
    type: 'user',
    uuid: `u-${text}`,
    message: { role: 'user', content: text }
  })
const asstL = (sid: string, cwd: string, stop: string, extra: object = {}): string =>
  JSON.stringify({
    ...env(sid, cwd, extra),
    type: 'assistant',
    uuid: `a-${stop}-${Math.random()}`,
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
/** A line the folds count in the ring but that carries nothing the head needs. */
const padL = (sid: string, bytes: number): string =>
  JSON.stringify({ type: 'attachment', sessionId: sid, pad: 'x'.repeat(bytes) })

interface Fx {
  slug: string
  sid: string
  cwd: string
  /** Bytes of padding between the first turn and the closing tool_use. */
  pad?: number
  /** Days since the last write. */
  ageDays?: number
  title?: string
}

/** A transcript whose tail says `working` and whose first prompt sits at the top. */
async function writeFx(fx: Fx): Promise<string> {
  const dir = join(root, fx.slug)
  await fs.mkdir(dir, { recursive: true })
  const lines = [userL(fx.sid, fx.cwd, `prompt of ${fx.sid}`), asstL(fx.sid, fx.cwd, 'end_turn')]
  if (fx.title)
    lines.push(JSON.stringify({ type: 'custom-title', customTitle: fx.title, sessionId: fx.sid }))
  const pad = fx.pad ?? 0
  for (let n = 0; n < pad; n += 1900) lines.push(padL(fx.sid, 1900))
  lines.push(userL(fx.sid, fx.cwd, 'go on'), asstL(fx.sid, fx.cwd, 'tool_use'))
  const file = join(dir, `${fx.sid}.jsonl`)
  await fs.writeFile(file, lines.join('\n') + '\n')
  if (fx.ageDays) {
    const t = new Date(Date.now() - fx.ageDays * DAY)
    await fs.utimes(file, t, t)
  }
  return file
}

async function scanSlug(slug: string, fullScrape = false): Promise<SessionEntry[]> {
  const folders = await scanFolders({ rootDir: root, slugsFilter: [slug], fullScrape })
  return folders.flatMap((f) => f.sessions)
}

const SID_A = 'aaaa0000-0000-4000-8000-000000000001'
const SID_B = 'aaaa0000-0000-4000-8000-000000000002'
const SID_C = 'aaaa0000-0000-4000-8000-000000000003'

describe('tiered scrape — which files get a full scrape (AC-1)', () => {
  it('tiers by recency and cwd', async () => {
    const goneCwd = '/definitely/gone/harnu-tiered-a'
    const existing = await existingCwd()
    const fileA = await writeFx({ slug: '-s-recent', sid: SID_A, cwd: goneCwd, pad: 150_000 })
    const fileB = await writeFx({
      slug: '-s-exists',
      sid: SID_B,
      cwd: existing,
      pad: 150_000,
      ageDays: 30
    })
    await writeFx({
      slug: '-s-gone',
      sid: SID_C,
      cwd: '/definitely/gone/harnu-tiered-c',
      pad: 150_000,
      ageDays: 30,
      title: 'the old title'
    })
    const sizeA = (await fs.stat(fileA)).size
    const sizeB = (await fs.stat(fileB)).size
    expect(sizeA).toBeGreaterThan(HEAD * 2)

    // recent file: today's full scrape
    let before = __jsonlBytesReadForTests()
    const [a] = await scanSlug('-s-recent')
    expect(__jsonlBytesReadForTests() - before).toBe(sizeA)
    expect(a.derivation).toBeUndefined()
    expect(a.transcriptState).toBe('working')

    // old file whose cwd exists: also a full scrape, finished from the head read (no re-read)
    before = __jsonlBytesReadForTests()
    const [b] = await scanSlug('-s-exists')
    expect(__jsonlBytesReadForTests() - before).toBeLessThanOrEqual(sizeB)
    expect(b.derivation).toBeUndefined()
    expect(b.transcriptState).toBe('working')

    // old file whose cwd is gone: one 64 KB head read, identity and a title, marked partial
    before = __jsonlBytesReadForTests()
    const [c] = await scanSlug('-s-gone')
    expect(__jsonlBytesReadForTests() - before).toBeLessThanOrEqual(HEAD)
    expect(c.derivation).toBe('head')
    expect(c.sessionId).toBe(SID_C)
    expect(c.projectPath).toBe('/definitely/gone/harnu-tiered-c')
    expect(c.summary).toBe('the old title')
    expect(c.firstPrompt).toBe(`prompt of ${SID_C}`)
    expect(c.transcriptState).toBe('unknown')
    expect(c.ctxPct).toBeNull()
    expect(c.awaySummary).toBe('')
  })
})

describe('tiered scrape — one parser (AC-2)', () => {
  const FIELDS = [
    'sessionId',
    'projectPath',
    'gitBranch',
    'teamName',
    'agentName',
    'firstPrompt'
  ] as const

  async function corpus(): Promise<string[]> {
    const gone = '/definitely/gone/harnu-tiered-corpus'
    const files: string[] = []
    // plain
    files.push(
      await writeFx({ slug: '-c-plain', sid: SID_A, cwd: gone, pad: 120_000, ageDays: 30 })
    )
    // teammate transcript: teamName + agentName on every line
    const dir = join(root, '-c-team')
    await fs.mkdir(dir, { recursive: true })
    const team = { teamName: 'session-abcd1234', agentName: 'spec-ui' }
    const tl = [
      userL(SID_B, gone, 'teammate prompt', team),
      asstL(SID_B, gone, 'end_turn', team),
      ...Array.from({ length: 80 }, () => padL(SID_B, 1900)),
      asstL(SID_B, gone, 'tool_use', team)
    ]
    const tf = join(dir, `${SID_B}.jsonl`)
    await fs.writeFile(tf, tl.join('\n') + '\n')
    await fs.utimes(tf, new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY))
    files.push(tf)
    // bridge-style header: ~60 KB of metadata before the first user turn, which still ends inside 64 KB
    const bdir = join(root, '-c-bridge')
    await fs.mkdir(bdir, { recursive: true })
    const bl = [
      JSON.stringify({ type: 'bridge-session', sessionId: SID_C, entrypoint: 'cli', cwd: gone }),
      ...Array.from({ length: 30 }, () => padL(SID_C, 1900)),
      JSON.stringify({ type: 'ai-title', aiTitle: 'bridged title', sessionId: SID_C }),
      userL(SID_C, gone, 'bridge prompt'),
      ...Array.from({ length: 80 }, () => padL(SID_C, 1900)),
      asstL(SID_C, gone, 'tool_use')
    ]
    const bf = join(bdir, `${SID_C}.jsonl`)
    await fs.writeFile(bf, bl.join('\n') + '\n')
    expect(bl.slice(0, 32).join('\n').length).toBeGreaterThan(58_000)
    expect(bl.slice(0, 33).join('\n').length).toBeLessThan(HEAD)
    await fs.utimes(bf, new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY))
    files.push(bf)
    return files
  }

  it('head fold equals the full fold prefix', async () => {
    const files = await corpus()
    for (const file of files) {
      const head = await __readHeadForTests(file)
      const full = await __scrapeFullForTests(file)
      expect(head).not.toBeNull()
      expect(full).not.toBeNull()
      for (const k of [
        'sessionId',
        'cwd',
        'gitBranch',
        'entrypoint',
        'teamName',
        'agentName',
        'firstPrompt'
      ] as const)
        expect(head![k], `${file} ${k}`).toEqual(full![k])
    }
    // The same through a whole scan: the tiered rows agree with the full-scrape rows on those fields.
    __resetHeaderCacheForTests()
    const tiered = (await scanFolders({ rootDir: root })).flatMap((f) => f.sessions)
    __resetHeaderCacheForTests()
    const fullRows = (await scanFolders({ rootDir: root, fullScrape: true })).flatMap(
      (f) => f.sessions
    )
    expect(tiered.every((s) => s.derivation === 'head')).toBe(true)
    for (const row of tiered) {
      const twin = fullRows.find((s) => s.sessionId === row.sessionId)!
      for (const k of FIELDS) expect(row[k], `${row.sessionId} ${k}`).toEqual(twin[k])
    }
  })

  it('adds no parser: the head path is the shared fold', () => {
    const src = readFileSync(join(__dirname, '../src/main/claude-reader.ts'), 'utf8')
    const start = src.indexOf('async function scrapeJsonlHead(')
    expect(start).toBeGreaterThan(0)
    const body = src.slice(start, src.indexOf('\n}\n', start))
    expect(body).toContain('newFold()')
    expect(body).toContain('readInto(')
    expect(body).not.toContain('JSON.parse')
    expect(body).not.toContain("split('\\n')")
  })
})

describe('tiered scrape — a head that is not enough (AC-3)', () => {
  it('escalates when the header is longer', async () => {
    const gone = '/definitely/gone/harnu-tiered-long'
    // 100 KB of lines that carry no cwd and no entrypoint before the first real turn.
    const dir = join(root, '-long')
    await fs.mkdir(dir, { recursive: true })
    const lines = [
      ...Array.from({ length: 55 }, () =>
        JSON.stringify({ type: 'bridge-session', pad: 'y'.repeat(1900) })
      ),
      userL(SID_A, gone, 'late first turn'),
      asstL(SID_A, gone, 'tool_use')
    ]
    const file = join(dir, `${SID_A}.jsonl`)
    await fs.writeFile(file, lines.join('\n') + '\n')
    await fs.utimes(file, new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY))
    const size = (await fs.stat(file)).size
    expect(size).toBeGreaterThan(HEAD)

    const before = __jsonlBytesReadForTests()
    const [row] = await scanSlug('-long')
    expect(row.derivation).toBeUndefined()
    expect(row.projectPath).toBe(gone)
    expect(row.transcriptState).toBe('working')
    expect(__jsonlBytesReadForTests() - before).toBeLessThanOrEqual(size)

    __resetHeaderCacheForTests()
    const [full] = await scanSlug('-long', true)
    expect(row).toEqual(full)
  })

  it('filters an SDK session exactly as a full scan does, whichever tier read it', async () => {
    const gone = '/definitely/gone/harnu-tiered-sdk'
    // (a) entrypoint inside the head window
    const a = await writeFx({ slug: '-sdk-a', sid: SID_A, cwd: gone, pad: 120_000, ageDays: 30 })
    const sdkA = (await fs.readFile(a, 'utf8')).replaceAll(
      '"entrypoint":"cli"',
      '"entrypoint":"sdk-py"'
    )
    await fs.writeFile(a, sdkA)
    await fs.utimes(a, new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY))
    // (b) a header longer than the window whose first entrypoint line is an SDK one
    const dir = join(root, '-sdk-b')
    await fs.mkdir(dir, { recursive: true })
    const b = join(dir, `${SID_B}.jsonl`)
    await fs.writeFile(
      b,
      [
        ...Array.from({ length: 55 }, () =>
          JSON.stringify({ type: 'bridge-session', pad: 'y'.repeat(1900) })
        ),
        userL(SID_B, gone, 'sdk late', { entrypoint: 'sdk-py' }),
        asstL(SID_B, gone, 'end_turn', { entrypoint: 'sdk-py' })
      ].join('\n') + '\n'
    )
    await fs.utimes(b, new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY))

    const bytesBefore = __jsonlBytesReadForTests()
    expect(await scanSlug('-sdk-a')).toHaveLength(0)
    expect(__jsonlBytesReadForTests() - bytesBefore).toBeLessThanOrEqual(HEAD)
    __resetHeaderCacheForTests()
    const tieredRows = (await scanFolders({ rootDir: root })).flatMap((f) => f.sessions)
    __resetHeaderCacheForTests()
    const fullRows = (await scanFolders({ rootDir: root, fullScrape: true })).flatMap(
      (f) => f.sessions
    )
    expect(fullRows).toHaveLength(0)
    expect(tieredRows).toHaveLength(0)
  })
})

describe('tiered scrape — same membership, same order (AC-4)', () => {
  it('membership and order match a full scan', async () => {
    const existing = await existingCwd()
    const gone = '/definitely/gone/harnu-tiered-m'
    await writeFx({ slug: '-m-1', sid: SID_A, cwd: gone, pad: 90_000, ageDays: 40 })
    await writeFx({ slug: '-m-2', sid: SID_B, cwd: existing, pad: 90_000, ageDays: 20 })
    await writeFx({
      slug: '-m-3',
      sid: SID_C,
      cwd: '/definitely/gone/other',
      pad: 90_000,
      ageDays: 2
    })
    await writeFx({
      slug: '-m-4',
      sid: 'aaaa0000-0000-4000-8000-000000000004',
      cwd: '/definitely/gone/old2',
      pad: 90_000,
      ageDays: 25
    })

    const key = (rows: SessionEntry[]): string[] =>
      rows.map((s) => `${s.projectPath}|${s.sessionId}|${s.fullPath}`).sort()
    const tiered = await scanFolders({ rootDir: root })
    __resetHeaderCacheForTests()
    const full = await scanFolders({ rootDir: root, fullScrape: true })
    expect(tiered.map((f) => f.path)).toEqual(full.map((f) => f.path))
    expect(key(tiered.flatMap((f) => f.sessions))).toEqual(key(full.flatMap((f) => f.sessions)))
    for (const f of tiered)
      expect(f.sessions.map((s) => s.sessionId)).toEqual(
        full.find((x) => x.path === f.path)!.sessions.map((s) => s.sessionId)
      )
    expect(tiered.flatMap((f) => f.sessions).some((s) => s.derivation === 'head')).toBe(true)
  })
})

describe('tiered scrape — git meta (AC-4 clarification, stp-3 delta 1)', () => {
  it('git meta per folder matches a full scan', async () => {
    const { execFileSync } = await import('node:child_process')
    const git = (cwd: string, ...args: string[]): void => {
      execFileSync(
        'git',
        [
          '-c',
          'user.name=t',
          '-c',
          'user.email=t@example.com',
          '-c',
          'commit.gpgsign=false',
          ...args
        ],
        { cwd, stdio: 'ignore' }
      )
    }
    // a real repo, a linked worktree of it, and a plain (non-git) folder: all with a cwd that exists
    const main = await existingCwd()
    git(main, 'init', '-q', '-b', 'trunk')
    git(main, 'commit', '-q', '--allow-empty', '-m', 'init')
    const linked = join(await existingCwd(), 'wt')
    git(main, 'worktree', 'add', '-q', '-b', 'feature', linked)
    live.push(linked)
    const plain = await existingCwd()
    await writeFx({ slug: '-g-main', sid: SID_A, cwd: main, pad: 90_000, ageDays: 40 })
    await writeFx({ slug: '-g-linked', sid: SID_B, cwd: linked, pad: 90_000, ageDays: 40 })
    await writeFx({ slug: '-g-plain', sid: SID_C, cwd: plain, pad: 90_000, ageDays: 40 })
    // and an old gone-cwd session, which stays head-only in the tiered scan
    await writeFx({
      slug: '-g-gone',
      sid: 'aaaa0000-0000-4000-8000-000000000009',
      cwd: '/definitely/gone/g',
      pad: 90_000,
      ageDays: 40
    })

    const meta = (folders: Awaited<ReturnType<typeof scanFolders>>): unknown[] =>
      folders.map((f) => ({
        path: f.path,
        gitBranch: f.gitBranch,
        repoId: f.repoId,
        isMainWorktree: f.isMainWorktree
      }))
    const tiered = await scanFolders({ rootDir: root })
    __resetHeaderCacheForTests()
    const full = await scanFolders({ rootDir: root, fullScrape: true })
    expect(meta(tiered)).toEqual(meta(full))
    // a skipped or reordered probe would leave these empty or different: the meta is real
    const byPath = new Map(tiered.map((f) => [f.path, f]))
    expect(byPath.get(main)?.gitBranch).toBe('trunk')
    expect(byPath.get(linked)?.gitBranch).toBe('feature')
    expect(byPath.get(linked)?.repoId).toBe(byPath.get(main)?.repoId)
    expect(byPath.get(main)?.isMainWorktree).toBe(true)
    expect(byPath.get(linked)?.isMainWorktree).toBe(false)
    expect(byPath.get(plain)?.gitBranch).toBeUndefined()
  })
})

describe('tiered scrape — the completion job (AC-5)', () => {
  const SIDS = [SID_A, SID_B, SID_C]
  async function bootWithHeadOnly(): Promise<{ cwds: string[] }> {
    const cwds = SIDS.map((_, i) => join(realTmpdir(), `harnu-tiered-job-${process.pid}-${i}`))
    for (const [i, sid] of SIDS.entries())
      await writeFx({ slug: `-j-${i}`, sid, cwd: cwds[i], pad: 150_000, ageDays: 30 + i })
    // a subagent of the first session, so completion has something to attach
    const sub = join(root, '-j-0', SID_A, 'subagents')
    await fs.mkdir(sub, { recursive: true })
    const subFile = join(sub, 'agent-ab12.jsonl')
    await fs.writeFile(
      subFile,
      JSON.stringify({
        type: 'user',
        agentId: 'ab12',
        message: { role: 'user', content: 'sub task' }
      }) + '\n'
    )
    await fs.utimes(subFile, new Date(Date.now() - 30 * DAY), new Date(Date.now() - 30 * DAY))
    return { cwds }
  }

  it('completion pauses while typing and equals a full scrape', async () => {
    const { cwds } = await bootWithHeadOnly()
    let t = 1_000_000
    const typing = createTypingSignal(() => t)
    const keystrokes: number[] = []
    const type = (): void => {
      typing.note('a')
      keystrokes.push(t)
    }
    const started: Array<{ sessionId: string; at: number; sinceKeystroke: number }> = []
    __setCompletionDepsForTests({
      autoStart: false,
      now: () => t,
      isQuiet: () => typing.isQuiet(),
      waitMs: async (ms) => {
        t += ms
      },
      onStart: (s) => {
        // quiet time since the last keystroke BEFORE this file started
        started.push({ sessionId: s.sessionId, at: t, sinceKeystroke: t - Math.max(...keystrokes) })
        // the operator keeps typing while the job runs: it must pause again
        if (started.length === 1) type()
      },
      batchWindowMs: 1_000_000
    })
    __setRootDirForTests(root)
    type() // typing the instant the model boots
    const folders = await getFleetFolders()
    expect(folders.flatMap((f) => f.sessions).every((s) => s.derivation === 'head')).toBe(true)
    // The cwd of the OLDEST session comes back after boot: it must be finished first.
    await fs.mkdir(cwds[2], { recursive: true })
    live.push(cwds[2])
    await __flushCompletionForTests()

    expect(started.length).toBe(3)
    // no file started within 1.5 s of an operator keystroke
    for (const s of started) expect(s.sinceKeystroke).toBeGreaterThanOrEqual(1500)
    // cwd-exists first, then newest first (ages 30, 31, 32 days → A, B, C)
    expect(started.map((s) => s.sessionId)).toEqual([SID_C, SID_A, SID_B])

    const after = (await getFleetFolders()).flatMap((f) => f.sessions)
    expect(after.every((s) => s.derivation === undefined)).toBe(true)

    // each result equals a fresh full scrape
    __resetHeaderCacheForTests()
    const fresh = (await scanFoldersUncached({ rootDir: root, fullScrape: true })).flatMap(
      (f) => f.sessions
    )
    // The model's rows are the reader's rows plus the provider the fleet model stamps (T545 C3).
    for (const s of after) {
      expect(s).toEqual({ ...fresh.find((x) => x.sessionId === s.sessionId), provider: 'claude' })
    }
    expect(after.find((s) => s.sessionId === SID_A)!.agents).toHaveLength(1)
  })

  it('a cache entry only upgrades, and a later scan never drops or downgrades it', async () => {
    await bootWithHeadOnly()
    __setCompletionDepsForTests({
      autoStart: false,
      isQuiet: () => true,
      waitMs: async () => {},
      batchWindowMs: 0
    })
    __setRootDirForTests(root)
    await getFleetFolders()
    await __flushCompletionForTests()
    const files = [0, 1, 2].map((i) => join(root, `-j-${i}`, `${SIDS[i]}.jsonl`))
    // stamped with the newest generation, so the prune of the scan in progress keeps it
    for (const f of files) expect(__headerCacheGenForTests(f)).toBe(__scanGenerationForTests())

    const bytes = __jsonlBytesReadForTests()
    const rows = (await scanFoldersUncached({ rootDir: root })).flatMap((f) => f.sessions)
    expect(__jsonlBytesReadForTests() - bytes).toBe(0)
    expect(rows.every((s) => s.derivation === undefined)).toBe(true)
    expect(__headerCacheSizeForTests()).toBe(3)
  })
})

describe('tiered scrape — watcher-driven slug scans (AC-6)', () => {
  it('slug scan leaves head-only files alone', async () => {
    const gone = '/definitely/gone/harnu-tiered-w'
    const headOnly = await writeFx({ slug: '-w', sid: SID_A, cwd: gone, pad: 200_000, ageDays: 30 })
    const recent = await writeFx({ slug: '-w', sid: SID_B, cwd: gone, pad: 0 })
    const recentSize = (await fs.stat(recent)).size

    const start = __jsonlBytesReadForTests()
    let rows = await scanSlug('-w')
    // the head-only file cost one head read, the recent one its own size
    expect(__jsonlBytesReadForTests() - start).toBeLessThanOrEqual(recentSize + HEAD)
    expect(rows.find((s) => s.sessionId === SID_A)!.derivation).toBe('head')

    // an append to the recent file and a brand-new old file in the same slug
    const extra = userL(SID_B, gone, 'more') + '\n' + asstL(SID_B, gone, 'end_turn') + '\n'
    await fs.appendFile(recent, extra)
    await writeFx({
      slug: '-w',
      sid: SID_C,
      cwd: '/definitely/gone/harnu-tiered-w2',
      pad: 200_000,
      ageDays: 40
    })
    const before = __jsonlBytesReadForTests()
    rows = await scanSlug('-w')
    expect(__jsonlBytesReadForTests() - before).toBeLessThanOrEqual(
      Buffer.byteLength(extra) + HEAD + 1
    )
    expect(rows.find((s) => s.sessionId === SID_A)!.derivation).toBe('head')
    expect(rows.find((s) => s.sessionId === SID_C)!.derivation).toBe('head')

    // a head-only file that gets written to is a recent file now: fully scraped
    await fs.appendFile(headOnly, extra.replaceAll(SID_B, SID_A))
    rows = await scanSlug('-w')
    const a = rows.find((s) => s.sessionId === SID_A)!
    expect(a.derivation).toBeUndefined()
    expect(a.transcriptState).toBe('idle')
  })
})
