import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearClaudePathCache } from '../../src/main/claude-cli'
import { ingest, resetHubForTests } from '../../src/main/detect/task-state-hub'
import {
  queryMemory,
  readMemoryDefault,
  readMemoryList,
  readMemoryPage,
  regenerateIndex,
  resolveMemoryLocation
} from '../../src/main/mcp/memory-store'
import { registerMemoryReadHandlers } from '../../src/main/memory-ipc'
import {
  closeMemoryRunner,
  setMemoryRunnerNoticeBridge,
  startMemoryRunner,
  type ConsolidationView,
  type TickReport
} from '../../src/main/memory-runner/runtime'
import { mkRealTmp } from '../helpers/tmp'

/**
 * Memory U3 S-6 — weekly rollups, driven through the real IPC with a fake clock, the task-state
 * hub fed through its real `ingest`, and a fake `claude` on PATH that records every call made.
 * Every digest here is invented (`tests/fixtures/memory-runner/rollup/`).
 */

const env = vi.hoisted(() => ({
  userData: '',
  projects: '',
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>()
}))
const fleet = vi.hoisted(() => ({ folders: [] as unknown[] }))
/** The turn of the event loop each digest was parsed in. */
const loop = vi.hoisted(() => ({ turn: 0, parsed: [] as number[] }))

vi.mock('electron', () => ({
  app: { getPath: () => env.userData },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown) => {
      env.handlers.set(channel, fn)
    },
    on: () => undefined
  },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../../src/main/mcp/memory-core', async (original) => {
  const real = await original<typeof import('../../src/main/mcp/memory-core')>()
  return {
    ...real,
    parseDigestMeta: (name: string, content: string) => {
      if (content) loop.parsed.push(loop.turn)
      return real.parseDigestMeta(name, content)
    }
  }
})
vi.mock('../../src/main/fleet-model', () => ({
  fleetProjectsRoot: () => env.projects,
  getFleetFolders: async () => fleet.folders
}))
vi.mock('../../src/main/claude-reader', async (original) => ({
  ...(await original<typeof import('../../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** 10:00 local. Weeks ending on or before 2026-10-10 are more than 30 days closed. */
const START = new Date(2026, 10, 10, 10, 0, 0).getTime()
const TODAY = '2026-11-10'
/** The most digests one pass moves. */
const PASS_MAX = 5_000

const FIXTURE = path.join(__dirname, '../fixtures/memory-runner/rollup')
const OLD = ['2026-09-07-1a1a1a1a', '2026-09-09-2b2b2b2b', '2026-09-22-3c3c3c3c']
const RECENT = '2026-11-04-4d4d4d4d'
const W37 = 'rollup-2026-W37'
const W39 = 'rollup-2026-W39'

const W37_PAGE = [
  '# Rollup 2026-W37 · 2 digests · 2 branches',
  '',
  '- 2026-09-07 · 1a1a1a1a · Store notes on disk · main · [[archive/2026-09-07-1a1a1a1a]]',
  '- 2026-09-09 · 2b2b2b2b · Search the notes · feature/search · [[archive/2026-09-09-2b2b2b2b]]',
  '',
  `> provenance: author=worker · at=${TODAY}`,
  ''
].join('\n')

const realDelay = setTimeout
const realPath = process.env.PATH

let root = ''
let records = ''
let counting = false

const write = (file: string, content: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

const advance = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
}

async function settle(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await new Promise((done) => realDelay(done, 5))
    await advance(0)
  }
}

/** Waits in real time, so a pass over thousands of files has the time it needs. */
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const give = performance.now() + 60_000
  while (performance.now() < give) {
    if (await cond()) return
    await new Promise((done) => realDelay(done, 5))
    await advance(0)
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function invoke<T>(channel: string, args: unknown): Promise<T> {
  const handler = env.handlers.get(channel)
  if (!handler) throw new Error(`no IPC handler for ${channel}`)
  return (await handler({}, args)) as T
}

// ---- the fake claude ---------------------------------------------------------

function fakeClaude(): void {
  const bin = path.join(root, 'bin')
  const reply = JSON.stringify({
    type: 'result',
    is_error: false,
    result: JSON.stringify({ proposals: [] }),
    usage: { input_tokens: 1000, output_tokens: 0 },
    total_cost_usd: 0.01
  })
  write(
    path.join(bin, 'claude'),
    `#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
process.stdin.resume()
process.stdin.on('end', () => {
  fs.writeFileSync(path.join(${JSON.stringify(records)}, 'call-' + process.pid), '')
  process.stdout.write(${JSON.stringify(reply)}, () => process.exit(0))
})
`
  )
  fs.chmodSync(path.join(bin, 'claude'), 0o755)
  process.env.PATH = `${bin}${path.delimiter}${realPath}`
  clearClaudePathCache()
}

const calls = (): number => fs.readdirSync(records).length

// ---- repositories and digests ------------------------------------------------

interface Repo {
  path: string
  memoryDir: string
}

async function repo(name: string): Promise<Repo> {
  const at = path.join(root, name)
  fs.mkdirSync(at, { recursive: true })
  return { path: at, memoryDir: (await resolveMemoryLocation(at)).memoryDir }
}

/** A repository holding the invented memory. */
async function fixtureRepo(name = 'example-web'): Promise<Repo> {
  const r = await repo(name)
  fs.cpSync(FIXTURE, r.memoryDir, { recursive: true })
  return r
}

async function turn(r: Repo, on: boolean): Promise<void> {
  const res = await invoke<{ ok: boolean }>('memory:consolidation:set', { folder: r.path, on })
  expect(res.ok).toBe(true)
}

async function pin(r: Repo, extra: Record<string, unknown> = {}): Promise<void> {
  write(
    path.join(env.userData, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: [{ path: r.path, alias: path.basename(r.path), ...extra }]
    })
  )
}

const digestText = (name: string, title = 'Store notes on disk'): string =>
  `# ${title}\n\n**Commits (1)**\n\n- ${title} (${name})\n\n> provenance: author=harnu · at=${name.slice(0, 10)} · branch=main\n`

const digest = (r: Repo, name: string, title?: string): string =>
  write(path.join(r.memoryDir, 'sessions', `${name}.md`), digestText(name, title))

/** A session of the fleet model whose transcript last moved `ago` milliseconds before now. */
function session(r: Repo, ago = HOUR): string {
  const id = '9e9e9e9e-0000-4000-8000-000000000001'
  const file = write(path.join(root, 'transcripts', `${id}.jsonl`), '{}\n')
  const entry = { sessionId: id, fullPath: file, fileMtime: Date.now() - ago, agents: [] }
  fleet.folders = [{ path: r.path, alias: path.basename(r.path), sessions: [entry] }]
  return id
}

const hook = (id: string, event: 'UserPromptSubmit' | 'Stop'): void => {
  ingest({ sessionId: id, event, ts: Date.now(), source: 'hook' }, () => null)
}

async function report(r: Repo): Promise<TickReport | null> {
  const res = await invoke<{ ok: true; data: ConsolidationView }>('memory:consolidation:view', {
    folder: r.path
  })
  expect(res.ok).toBe(true)
  return res.data.lastReport
}

/** The first look at a repository only dates it: waits it out, so the next beat is not lost. */
async function firstLook(): Promise<void> {
  await advance(5_000)
  await settle()
}

/** Moves to the runner's next look, `ms` from now, and returns what it reported for `r`. */
async function beat(r: Repo, ms = 5_000): Promise<TickReport> {
  const since = Date.now() + 1
  vi.setSystemTime(Date.now() + ms - 5_000)
  await advance(5_000)
  await until(
    async () => {
      const last = await report(r)
      return !!last && Date.parse(last.at) >= since
    },
    `a report of ${path.basename(r.path)}`
  )
  return (await report(r)) as TickReport
}

// ---- what is on disk ---------------------------------------------------------

const names = (r: Repo, sub: string): string[] => {
  try {
    return fs
      .readdirSync(path.join(r.memoryDir, sub))
      .filter((n) => n.endsWith('.md'))
      .map((n) => n.slice(0, -3))
      .sort()
  } catch {
    return []
  }
}

const read = (r: Repo, page: string): string =>
  fs.readFileSync(path.join(r.memoryDir, `${page}.md`), 'utf8')

const sha = (file: string): string =>
  createHash('sha256').update(fs.readFileSync(file)).digest('hex')

/** Every file under `dir`, relative, with the hash of its content. */
function hashes(dir: string, under = ''): Map<string, string> {
  const out = new Map<string, string>()
  for (const e of fs.readdirSync(path.join(dir, under), { withFileTypes: true })) {
    const rel = path.join(under, e.name)
    if (e.isDirectory()) hashes(dir, rel).forEach((hash, file) => out.set(file, hash))
    else out.set(rel, sha(path.join(dir, rel)))
  }
  return out
}

/** The memory without `index.md`, which is derived from the rest and rewritten from it. */
const kept = (r: Repo): Array<[string, string]> =>
  [...hashes(r.memoryDir)].filter(([file]) => file !== 'index.md').sort()

const linksOf = (page: string): string[] =>
  [...page.matchAll(/\[\[(archive\/[^\]]+)\]\]/g)].map((m) => m[1])

const state = (): {
  repos: Record<string, Record<string, unknown>>
  spentAll: { date: string; tokens: number }
} => JSON.parse(fs.readFileSync(path.join(env.userData, 'memory-runner', 'state.json'), 'utf8'))

/** Turns the pinned fixture repository on and waits for its first look. */
async function started(r: Repo): Promise<TickReport> {
  await pin(r)
  await turn(r, true)
  return beat(r)
}

beforeEach(() => {
  root = mkRealTmp('harnu-rollup-')
  records = path.join(root, 'records')
  fs.mkdirSync(records)
  env.userData = path.join(root, 'userData')
  fs.mkdirSync(env.userData)
  env.projects = path.join(root, 'projects')
  fs.mkdirSync(env.projects)
  fleet.folders = []
  loop.parsed = []
  loop.turn = 0
  counting = true
  const spin = (): void => {
    loop.turn++
    if (counting) setImmediate(spin)
  }
  spin()
  fakeClaude()
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
  vi.setSystemTime(START)
  registerMemoryReadHandlers()
  setMemoryRunnerNoticeBridge({ dispatch: async () => ({ ok: true }) })
  startMemoryRunner()
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeMemoryRunner()
  counting = false
  vi.useRealTimers()
  resetHubForTests()
  process.env.PATH = realPath
  clearClaudePathCache()
  fs.rmSync(root, { recursive: true, force: true })
})

/** Runs `after` once a digest has been linked into the archive. */
function afterEachMove(after: (n: number) => void | Promise<void>): void {
  const link = fs.promises.link.bind(fs.promises)
  let n = 0
  vi.spyOn(fs.promises, 'link').mockImplementation(async (from, to) => {
    await link(from, to)
    await after(++n)
  })
}

describe('rollup moves digests and loses nothing', () => {
  it('writes one page per eligible week and moves each digest byte for byte', async () => {
    const r = await fixtureRepo()
    await regenerateIndex(r.memoryDir, START)
    const before = new Map(kept(r))

    expect(await started(r)).toMatchObject({ skipped: 'nothing-new' })

    expect(names(r, 'sessions')).toEqual([RECENT, W37, W39])
    expect(names(r, 'archive')).toEqual(OLD)
    expect(read(r, `sessions/${W37}`)).toBe(W37_PAGE)
    expect(read(r, `sessions/${W39}`)).toContain('# Rollup 2026-W39 · 1 digest · 1 branch\n')
    for (const name of OLD) {
      expect(sha(path.join(r.memoryDir, 'archive', `${name}.md`))).toBe(
        before.get(path.join('sessions', `${name}.md`))
      )
    }
    const after = new Set(kept(r).map(([, hash]) => hash))
    expect([...before.values()].filter((hash) => !after.has(hash))).toEqual([])
  })

  it('spawns no model and spends no token', async () => {
    const r = await fixtureRepo()
    await started(r)

    expect(names(r, 'archive')).toEqual(OLD)
    expect(calls()).toBe(0)
    expect(state().spentAll.tokens).toBe(0)
  })

  it('moves the digests where the disk allows no hard link', async () => {
    const r = await fixtureRepo()
    const before = sha(path.join(r.memoryDir, 'sessions', `${OLD[0]}.md`))
    vi.spyOn(fs.promises, 'link').mockRejectedValue(
      Object.assign(new Error('no hard links here'), { code: 'EPERM' })
    )

    await started(r)

    expect(names(r, 'archive')).toEqual(OLD)
    expect(names(r, 'sessions')).toEqual([RECENT, W37, W39])
    expect(sha(path.join(r.memoryDir, 'archive', `${OLD[0]}.md`))).toBe(before)
  })

  it('writes nothing through an archive that is a link to somewhere else', async () => {
    const r = await fixtureRepo()
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    fs.symlinkSync(outside, path.join(r.memoryDir, 'archive'))

    await started(r)

    expect(fs.readdirSync(outside)).toEqual([])
    expect(names(r, 'sessions')).toEqual([...OLD, RECENT].sort())
  })
})

describe('rollup is idle-gated and its links resolve', () => {
  it('waits while a session is working, or moved in the last ten minutes', async () => {
    const r = await fixtureRepo()
    const id = session(r, 5 * MINUTE)
    expect((await started(r)).status).toBeUndefined()
    expect(await report(r)).toMatchObject({ skipped: 'repo-recently-active' })
    expect(names(r, 'archive')).toEqual([])

    session(r)
    hook(id, 'UserPromptSubmit')
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'repo-working' })
    expect(names(r, 'archive')).toEqual([])

    hook(id, 'Stop')
    await beat(r, HOUR)
    expect(names(r, 'archive')).toEqual(OLD)
  })

  it('runs at most once a day, a restart included', async () => {
    const r = await fixtureRepo()
    await started(r)
    digest(r, '2026-09-23-5e5e5e5e', 'Pin a note')

    await beat(r, HOUR)
    await closeMemoryRunner()
    startMemoryRunner()
    await firstLook()
    await beat(r, HOUR)
    expect(names(r, 'sessions')).toContain('2026-09-23-5e5e5e5e')

    await beat(r, DAY)
    expect(names(r, 'archive')).toContain('2026-09-23-5e5e5e5e')
  })

  it('links every archived digest so that memory_read returns it', async () => {
    const r = await fixtureRepo()
    const before = OLD.map((name) => read(r, `sessions/${name}`))
    await started(r)

    const links = [W37, W39].flatMap((week) => linksOf(read(r, `sessions/${week}`)))
    expect(links).toEqual(OLD.map((name) => `archive/${name}`))
    const answers = await Promise.all(links.map((link) => readMemoryPage(r.memoryDir, link)))
    expect(answers.map((a) => (a.ok ? a.content : a.error))).toEqual(before)
  })
})

/** Every notice of the runner from now on. */
function notices(): Array<Record<string, unknown>> {
  const told: Array<Record<string, unknown>> = []
  setMemoryRunnerNoticeBridge({
    dispatch: async (_command, payload) => {
      told.push(payload as Record<string, unknown>)
      return { ok: true }
    }
  })
  return told
}

const moved = (r: Repo, digests: string, pages: string): Record<string, unknown> => ({
  folderPath: r.path,
  title: 'Old session digests moved into weekly pages',
  description: `${digests} went into ${pages}. Nothing was deleted; the originals are in ${path.join(
    '.harnu',
    'memory',
    'archive'
  )}.`,
  kind: 'info'
})

describe('the operator is told once that digests moved', () => {
  it('says how many went into how many pages, and nothing on a later pass', async () => {
    const r = await fixtureRepo()
    const told = notices()
    await started(r)
    expect(told).toEqual([moved(r, '3 session digests', '2 weekly pages')])

    digest(r, '2026-09-23-5e5e5e5e', 'Pin a note')
    await beat(r, DAY)

    expect(names(r, 'archive')).toContain('2026-09-23-5e5e5e5e')
    expect(told).toHaveLength(1)
  })

  it('speaks at the first pass that moves something, after one that found nothing', async () => {
    const r = await repo('example-web')
    digest(r, RECENT)
    const told = notices()
    await started(r)
    expect(told).toEqual([])

    digest(r, '2026-09-23-5e5e5e5e', 'Pin a note')
    await beat(r, DAY)

    expect(told).toEqual([moved(r, '1 session digest', '1 weekly page')])
  })

  it('waits for a pass that was stopped to finish, and counts what both moved', async () => {
    const r = await fixtureRepo()
    const told = notices()
    let id = ''
    afterEachMove((n) => {
      if (n !== 1) return
      // The person comes back between two files; the runner looks again two seconds later.
      id = session(r)
      hook(id, 'UserPromptSubmit')
      vi.setSystemTime(Date.now() + 3_000)
    })
    expect(await started(r)).toMatchObject({ skipped: 'repo-working' })
    expect(names(r, 'archive')).toHaveLength(1)
    expect(told).toEqual([])

    hook(id, 'Stop')
    fleet.folders = []
    await beat(r, HOUR)

    expect(told).toEqual([moved(r, '3 session digests', '2 weekly pages')])
  })
})

describe('a digest that arrives after its week rolled up', () => {
  it('gains a line in that page, the counts follow and no line is lost', async () => {
    const r = await fixtureRepo()
    await started(r)
    const before = read(r, `sessions/${W37}`)
    digest(r, '2026-09-08-6f6f6f6f', 'Sort the notes')

    await beat(r, DAY)

    const page = read(r, `sessions/${W37}`)
    expect(page.split('\n')[0]).toBe('# Rollup 2026-W37 · 3 digests · 2 branches')
    for (const line of before.split('\n').slice(1)) expect(page.split('\n')).toContain(line)
    expect(page).toContain(
      '- 2026-09-08 · 6f6f6f6f · Sort the notes · main · [[archive/2026-09-08-6f6f6f6f]]'
    )
    expect(names(r, 'sessions').filter((n) => n.startsWith('rollup-'))).toEqual([W37, W39])
  })
})

describe('a digest that grew after it was consolidated', () => {
  it('stays in sessions/, while the rest of its week moves', async () => {
    const r = await repo('example-web')
    const grown = `${TODAY}-1a1a1a1a`
    const same = `${TODAY}-2b2b2b2b`
    digest(r, grown)
    digest(r, same)
    expect((await started(r)).status).toBe('ok')
    expect((await beat(r, 2 * MINUTE)).status).toBe('ok')
    const file = path.join(r.memoryDir, 'sessions', `${grown}.md`)
    fs.appendFileSync(file, '\n## Later\n\nThe note store now keeps a journal.\n')

    await beat(r, 40 * DAY)

    expect(names(r, 'archive')).toEqual([same])
    expect(names(r, 'sessions')).toEqual([grown, 'rollup-2026-W46'])
    expect(linksOf(read(r, 'sessions/rollup-2026-W46'))).toEqual([`archive/${same}`])
    expect(calls()).toBe(2)

    const page = read(r, 'sessions/rollup-2026-W46')
    await beat(r, DAY)
    expect(read(r, 'sessions/rollup-2026-W46')).toBe(page)
    expect(names(r, 'sessions')).toContain(grown)
  })
})

describe('nothing is lost, whatever happens halfway', () => {
  it('finishes the week after a stop that follows any single step', async () => {
    const reference = await fixtureRepo('reference')
    await started(reference)
    const expected = kept(reference)

    let step = 0
    let stopAt = 0
    let dead = false
    const guard = async (target: unknown, run: () => Promise<void>): Promise<void> => {
      const mine = String(target).includes(`${path.sep}.harnu${path.sep}memory${path.sep}`)
      if (mine && dead) throw new Error('the app stopped')
      await run()
      if (mine && !String(target).endsWith('.tmp') && ++step === stopAt) dead = true
    }
    const real = {
      link: fs.promises.link.bind(fs.promises),
      unlink: fs.promises.unlink.bind(fs.promises),
      rename: fs.promises.rename.bind(fs.promises),
      writeFile: fs.promises.writeFile.bind(fs.promises)
    }
    vi.spyOn(fs.promises, 'link').mockImplementation((a, b) => guard(b, () => real.link(a, b)))
    vi.spyOn(fs.promises, 'unlink').mockImplementation((a) => guard(a, () => real.unlink(a)))
    vi.spyOn(fs.promises, 'rename').mockImplementation((a, b) => guard(b, () => real.rename(a, b)))
    vi.spyOn(fs.promises, 'writeFile').mockImplementation((...args) =>
      guard(args[0], () => real.writeFile(...args))
    )

    let tried = 0
    for (let n = 1; n < 40; n++) {
      const r = await fixtureRepo(`stop-${n}`)
      step = 0
      stopAt = n
      dead = false
      await started(r)
      const stopped = dead
      await closeMemoryRunner()
      dead = false
      stopAt = 0
      startMemoryRunner()
      await firstLook()
      await beat(r, 65_000)

      expect(kept(r), `stopped after step ${n}`).toEqual(expected)
      expect(read(r, 'index'), `stopped after step ${n}`).toContain('session digests. 1 files.')
      await turn(r, false)
      if (!stopped) break
      tried++
    }
    // Two pages, three digests linked and unlinked, and the index at least.
    expect(tried).toBeGreaterThanOrEqual(9)
  })

  it('never replaces an archived file that holds other content', async () => {
    const r = await fixtureRepo()
    const other = '# An older run of this session\n'
    const archived = write(path.join(r.memoryDir, 'archive', `${OLD[0]}.md`), other)
    const source = sha(path.join(r.memoryDir, 'sessions', `${OLD[0]}.md`))

    await started(r)

    expect(fs.readFileSync(archived, 'utf8')).toBe(other)
    expect(sha(path.join(r.memoryDir, 'archive', `${OLD[0]}-2.md`))).toBe(source)
    expect(linksOf(read(r, `sessions/${W37}`))).toContain(`archive/${OLD[0]}-2`)
    expect(names(r, 'sessions')).toEqual([RECENT, W37, W39])
  })

  it('drops the source of a digest the archive already holds, and lists it once', async () => {
    const r = await fixtureRepo()
    fs.mkdirSync(path.join(r.memoryDir, 'archive'))
    fs.copyFileSync(
      path.join(r.memoryDir, 'sessions', `${OLD[0]}.md`),
      path.join(r.memoryDir, 'archive', `${OLD[0]}.md`)
    )

    await started(r)

    expect(names(r, 'archive')).toEqual(OLD)
    expect(names(r, 'sessions')).toEqual([RECENT, W37, W39])
    expect(read(r, `sessions/${W37}`)).toBe(W37_PAGE)
  })
})

describe('one pass is bounded and lets typing in', () => {
  it(
    'moves at most 5,000 digests in a day, and the rest the next',
    { timeout: 120_000 },
    async () => {
      const r = await repo('example-web')
      const many = Array.from(
        { length: PASS_MAX + 3 },
        (_, i) => `2026-09-07-${i.toString(16).padStart(8, '0')}`
      )
      for (const name of many) digest(r, name)

      await pin(r)
      await turn(r, true)
      await advance(5_000)
      await until(() => names(r, 'archive').length >= PASS_MAX, 'the first pass')
      await settle()
      expect(names(r, 'archive')).toHaveLength(PASS_MAX)

      await beat(r, DAY)
      expect(names(r, 'archive')).toHaveLength(PASS_MAX + 3)
      expect(names(r, 'sessions')).toEqual([W37])
      expect(read(r, `sessions/${W37}`).split('\n')[0]).toBe(
        '# Rollup 2026-W37 · 5003 digests · 1 branch'
      )
    }
  )

  it('handles each digest in a turn of its own', async () => {
    const r = await fixtureRepo()
    const moved: number[] = []
    afterEachMove(() => {
      moved.push(loop.turn)
    })

    await started(r)

    expect(moved).toHaveLength(3)
    expect(new Set(moved).size).toBe(3)
    expect(loop.parsed.length).toBeGreaterThanOrEqual(3)
    expect(new Set(loop.parsed).size).toBe(loop.parsed.length)
  })
})

describe('rollups only where consolidation is on', () => {
  it('moves nothing in a repository nobody turned on', async () => {
    const r = await fixtureRepo()
    await pin(r)

    await advance(3 * HOUR)
    await settle()

    expect(names(r, 'sessions')).toEqual([...OLD, RECENT].sort())
  })

  it('moves nothing in a folder blocked for agents', async () => {
    const r = await fixtureRepo()
    await pin(r, { memoryConsolidation: true, agentDenied: true })

    await firstLook()
    expect((await beat(r, MINUTE + 5_000)).status).toBeUndefined()
    expect(await report(r)).toMatchObject({ skipped: 'blocked' })
    expect(names(r, 'archive')).toEqual([])
  })

  it('stops when turned off in the middle of a pass, and moves nothing back', async () => {
    const r = await fixtureRepo()
    await pin(r)
    afterEachMove(async (n) => {
      if (n === 1) await turn(r, false)
    })

    await turn(r, true)
    expect(await beat(r)).toMatchObject({ skipped: 'consolidation-off' })
    await settle()

    expect(names(r, 'archive')).toEqual([OLD[0]])
    expect(names(r, 'sessions')).toEqual([OLD[1], OLD[2], RECENT, W37])
    await advance(3 * HOUR)
    await settle()
    expect(names(r, 'archive')).toEqual([OLD[0]])
  })

  it('stops when someone starts working, and finishes once it is quiet again', async () => {
    const r = await fixtureRepo()
    const id = session(r)
    await pin(r)
    afterEachMove((n) => {
      if (n !== 1) return
      hook(id, 'UserPromptSubmit')
      vi.setSystemTime(Date.now() + 3_000)
    })

    await turn(r, true)
    expect(await beat(r)).toMatchObject({ skipped: 'repo-working' })
    expect(names(r, 'archive')).toEqual([OLD[0]])

    vi.restoreAllMocks()
    hook(id, 'Stop')
    await beat(r, HOUR)
    expect(names(r, 'archive')).toEqual(OLD)
    expect(read(r, `sessions/${W37}`)).toBe(W37_PAGE)
  })
})

describe('a rollup is not a session, and an archived digest is still found', () => {
  it('leaves the rollup pages out of every digest count and list', async () => {
    const r = await fixtureRepo()
    await started(r)

    expect(read(r, 'index')).toContain('session digests. 1 files.')
    const answer = await readMemoryDefault(r.memoryDir)
    expect(JSON.stringify(answer?.memory)).toContain('"sessions":1')
    const list = await readMemoryList(r.memoryDir, { view: 'sessions' })
    expect(list.ok && list.total).toBe(1)
    expect(list.ok && list.items.map((i) => i.page)).toEqual([`sessions/${RECENT}`])
  })

  it('reads an archived digest by the page id its evidence links hold', async () => {
    const r = await fixtureRepo()
    const before = read(r, `sessions/${OLD[0]}`)
    await started(r)

    expect(await readMemoryPage(r.memoryDir, `sessions/${OLD[0]}`)).toEqual({
      ok: true,
      page: `archive/${OLD[0]}`,
      content: before
    })
    expect(await readMemoryPage(r.memoryDir, 'sessions/2026-01-01-00000000')).toMatchObject({
      ok: false,
      error: 'PAGE_NOT_FOUND'
    })
    const found = await queryMemory(r.memoryDir, 'Search the notes')
    expect(found.matches.map((m) => m.page)).toContain(`archive/${OLD[1]}`)
  })
})

/** A digest that names its session, as the digest writer stamps it. */
const stamped = (r: Repo, name: string, id: string): string =>
  write(
    path.join(r.memoryDir, 'sessions', `${name}.md`),
    digestText(name).replace('branch=main', `branch=main · session=${id}`)
  )

/** Dated after the turn-on, so it waits for its call until the runner passes it. */
const LATER = '2026-11-11-5e5e5e5e'
const LATER_ID = '5e5e5e5e-0000-4000-8000-000000000001'
/** Far enough for the week of `LATER` to have closed more than 30 days ago. */
const WEEKS_ON = 45 * DAY

describe('a rollup calls nothing, so it goes on when the call cannot', () => {
  it('moves old weeks in a repo set to use another provider, and still says why', async () => {
    const r = await fixtureRepo()
    write(
      path.join(r.path, '.claude', 'settings.local.json'),
      JSON.stringify({ apiKeyHelper: '/bin/true' })
    )

    expect(await started(r)).toMatchObject({ skipped: 'other-provider' })

    expect(names(r, 'archive')).toEqual(OLD)
    expect(names(r, 'sessions')).toEqual([RECENT, W37, W39])
    expect(calls()).toBe(0)
  })

  it.skipIf(process.getuid?.() === 0)(
    'moves old weeks while a transcripts folder cannot be entered, and still says why',
    async () => {
      const r = await fixtureRepo()
      stamped(r, LATER, LATER_ID)
      const closed = path.join(env.projects, '-somebody-elses')
      fs.mkdirSync(closed)
      fs.chmodSync(closed, 0o000)
      try {
        expect(await started(r)).toMatchObject({ skipped: 'transcripts-unreadable' })
        expect(names(r, 'archive')).toEqual(OLD)
        // Nothing was decided about the one that waits.
        expect(names(r, 'sessions')).toContain(LATER)
        expect(calls()).toBe(0)
      } finally {
        fs.chmodSync(closed, 0o700)
      }
    }
  )

  it('folds the week of a session left out for who answered it, with no call for it', async () => {
    const r = await fixtureRepo()
    await started(r)
    stamped(r, LATER, LATER_ID)
    write(
      path.join(env.projects, '-tmp-example-web', `${LATER_ID}.jsonl`),
      `${JSON.stringify({
        type: 'assistant',
        message: { id: 'msg_bdrk_01Fake', model: 'claude-haiku-4-5-20251001', content: [] }
      })}\n`
    )

    await beat(r, HOUR)
    await beat(r, WEEKS_ON)

    expect(names(r, 'archive')).toContain(LATER)
    expect(calls()).toBe(0)
  })

  it('folds a week whose digests are all in the proposal log, with no call', async () => {
    const r = await fixtureRepo()
    await started(r)
    stamped(r, LATER, LATER_ID)
    write(
      path.join(r.memoryDir, 'proposals', '2026-11.jsonl'),
      `${JSON.stringify({
        id: 'p-1',
        at: '2026-11-10T13:00:00.000Z',
        actor: 'runner',
        state: 'refused',
        code: 'DUPLICATE',
        digest: `sessions/${LATER}`
      })}\n`
    )

    await beat(r, HOUR)
    await beat(r, WEEKS_ON)

    expect(names(r, 'archive')).toContain(LATER)
    expect(calls()).toBe(0)
  })
})

describe('the source of a proposal still opens after its week rolled up', () => {
  const open = (r: Repo): Promise<{ ok: boolean; content?: string }> =>
    invoke('memory:page:read', { folder: r.path, page: `sessions/${OLD[0]}` })

  it('under its own name', async () => {
    const r = await fixtureRepo()
    const before = read(r, `sessions/${OLD[0]}`)
    await started(r)

    expect(await open(r)).toEqual({ ok: true, content: before })
  })

  it('beside the older copy that holds its first name, since no name says which was read', async () => {
    const r = await fixtureRepo()
    const before = read(r, `sessions/${OLD[0]}`)
    const older = '# An older run of this session\n'
    write(path.join(r.memoryDir, 'archive', `${OLD[0]}.md`), older)
    await started(r)
    expect(names(r, 'archive')).toContain(`${OLD[0]}-2`)

    const res = await open(r)

    expect(res.content).toContain(older)
    expect(res.content).toContain(before)
  })
})
