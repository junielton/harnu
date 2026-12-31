/**
 * Memory chapter 6 D-S-3 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, S-3, AC-8 and
 * AC-9): a page or a whole memory is brought back from its history, and a restore never loses what
 * it replaces. Real git and real files, all of it invented, under a fake home.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, promises as fs, renameSync, symlinkSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { buildSync } from 'esbuild'
import { format } from 'prettier'

const app = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, args?: unknown) => unknown>()
}))
vi.mock('electron', () => ({
  app: { getPath: (): string => app.userData, isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args?: unknown) => unknown): void => {
      app.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
// Passes through: some tests make git fail, or act in the middle of a restore.
vi.mock('../src/main/spawn-runner', async (original) => {
  const real = await original<typeof import('../src/main/spawn-runner')>()
  return { ...real, runFile: vi.fn(real.runFile) }
})

import { appendMemoryEntry, DECISIONS_SEED, ensureScaffold } from '../src/main/mcp/memory-store'
import { globalRoot } from '../src/main/mcp/memory-global-store'
import {
  acceptRemoval,
  historyDirFor,
  historyStatus,
  snapshotMemory
} from '../src/main/mcp/memory-history-core'
import { packHistory } from '../src/main/mcp/memory-history-pack'
import { foldedLines, linesLost } from '../src/main/mcp/memory-history-union'
import { listHistory, restoreMemory, restorePage } from '../src/main/memory-history-restore'
import { registerMemoryHistoryHandlers } from '../src/main/memory-history-ipc'
import { runFile } from '../src/main/spawn-runner'
import { realTmpdir } from './helpers/tmp'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const NOW = Date.parse('2026-11-02T10:00:00Z')
const HOME_KEYS = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME'] as const
const realEnv = Object.fromEntries(HOME_KEYS.map((k) => [k, process.env[k]]))
const posix = process.platform !== 'win32'

let root: string
let home: string
const realRunFile = vi.mocked(runFile).getMockImplementation()!

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-restore-'))
  home = path.join(root, 'home')
  app.userData = path.join(root, 'userData')
  await fs.mkdir(home)
  await fs.mkdir(app.userData)
  process.env.HOME = home
  process.env.USERPROFILE = home
  delete process.env.XDG_CONFIG_HOME
  // Nothing below may reach the operator's own history.
  expect(os.homedir()).toBe(home)
})

afterEach(async () => {
  vi.mocked(runFile).mockImplementation(realRunFile)
  for (const key of HOME_KEYS) {
    if (realEnv[key] === undefined) delete process.env[key]
    else process.env[key] = realEnv[key]
  }
  await fs.rm(root, { recursive: true, force: true })
})

// ---- The test's own git and files -------------------------------------------------------------

function cleanEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')))
  return {
    ...env,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.com'
  }
}

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8', stdio: 'pipe' })

/** git on the history of `memoryDir`. */
function hgit(memoryDir: string, ...args: string[]): string {
  const at = historyDirFor(memoryDir)
  expect(at.startsWith(root)).toBe(true)
  return git(root, '--git-dir', at, ...args)
}

const head = (memoryDir: string): string => hgit(memoryDir, 'rev-parse', 'HEAD').trim()

/** Whether some commit of the history holds `content` at `page`. */
function everKept(memoryDir: string, page: string, content: string): boolean {
  return hgit(memoryDir, 'log', '--format=%H', 'HEAD', '--', page)
    .split('\n')
    .filter(Boolean)
    .some((commit) => {
      try {
        return hgit(memoryDir, 'show', `${commit}:${page}`) === content
      } catch {
        return false
      }
    })
}

async function put(dir: string, page: string, body: string | Uint8Array): Promise<void> {
  const file = path.join(dir, page)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, body)
}

const read = (dir: string, page: string): Promise<string> =>
  fs.readFile(path.join(dir, page), 'utf8')

/** Every file of the memory by its path, without the indexes, which are not kept. */
async function contents(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const names = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  for (const entry of names) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    const page = path.relative(dir, file).split(path.sep).join('/')
    if (page !== 'index.md' && !page.startsWith('.index/'))
      out[page] = (await fs.readFile(file)).toString('base64')
  }
  return out
}

/** A repository with a commit, its `.harnu/` ignored as in a real project. */
async function newRepo(name = 'project'): Promise<{ repo: string; dir: string }> {
  const repo = path.join(root, name)
  await fs.mkdir(repo)
  git(repo, 'init', '-q')
  await put(repo, '.gitignore', '.harnu/\n')
  await put(repo, 'code.txt', `code of ${name}\n`)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', `first of ${name}`)
  return { repo, dir: path.join(repo, '.harnu', 'memory') }
}

const decide = (dir: string, entry: string): ReturnType<typeof appendMemoryEntry> =>
  appendMemoryEntry({ memoryDir: dir, page: 'decisions', entry, author: 'agent', now: NOW })

const ASSET = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff, 0xfe, 0x0d, 0x0a, 0])

/** A memory with every kind of page, and a snapshot of it. */
async function memory(dir: string): Promise<Record<string, string>> {
  await ensureScaffold(dir, NOW)
  await decide(dir, '## Poll every minute\nInvented reason one.')
  await decide(dir, '## Keep the queue short\nInvented reason two.')
  await decide(dir, '## Name the worker\nInvented reason three.')
  await put(dir, 'hot.md', '# hot\nWe stopped at the invented queue.\n')
  await put(dir, 'pages/concept-queue.md', '# Queue\nAn invented page.\n')
  await put(dir, 'sessions/2026-11-01-abcd1234.md', 'an invented digest\n')
  await put(dir, 'roadmap/T1-card.md', '---\nid: T1\nstatus: backlog\n---\nbody\n')
  await put(dir, 'assets/shot.png', ASSET)
  await put(dir, 'notes/latin.md', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]))
  expect(await snapshotMemory(dir)).toBe('committed')
  return contents(dir)
}

/** Each version of a page as a commit of its own; the ids of the commits. */
async function versions(dir: string, page: string, bodies: string[]): Promise<string[]> {
  const out: string[] = []
  for (const body of bodies) {
    await put(dir, page, body)
    expect(await snapshotMemory(dir)).toBe('committed')
    out.push(head(dir))
  }
  return out
}

const PAGE = 'pages/concept-queue.md'
/** The pages an answer of Restore memory says it wrote. */
const paths = (answer: { written?: { path: string }[] }): string[] =>
  (answer.written ?? []).map((w) => w.path)
/** How many entries it says came back to `page`. */
const broughtBack = (
  answer: { written?: { path: string; broughtBack?: number }[] },
  page: string
): number | undefined => answer.written?.find((w) => w.path === page)?.broughtBack
/** The decisions on a page, by their headings. */
const headings = (page: string): string[] => [...page.matchAll(/^## (.+)$/gm)].map((m) => m[1])
const ONE = 'one\nshared\n'
const TWO = 'two\nshared\nsecond\n'
const THREE = 'three\nshared\nby hand\nby hand again\n'

/** Make one git command of the history fail, as git would on a full disk. */
function failing(command: string): void {
  vi.mocked(runFile).mockImplementation((file, args, opts) => {
    if (args.includes(command)) {
      return Object.assign(Promise.reject(new Error(`${command}: No space left on device`)), {
        kill: () => false
      })
    }
    return realRunFile(file, args, opts)
  })
}

/** Run `act` once, when git is first asked for `command`. */
function during(command: string, act: () => Promise<unknown>): void {
  let done = false
  vi.mocked(runFile).mockImplementation((file, args, opts) => {
    if (done || !args.includes(command)) return realRunFile(file, args, opts)
    done = true
    const run = act().then(() => realRunFile(file, args, opts))
    return Object.assign(run, { kill: () => false })
  })
}

// ---- AC-8 -------------------------------------------------------------------------------------

describe('AC-8', () => {
  it('restore never loses the current page', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    // A hand edit a moment before, which nothing has taken yet.
    await put(dir, PAGE, THREE)

    // The row of the second version is no longer the newest: nothing is written unconfirmed.
    const asked = await restorePage(dir, { commit: second, page: PAGE })
    expect(asked).toMatchObject({
      ok: false,
      why: 'confirm',
      newest: false,
      linesLost: 3,
      source: { projectKnown: true, setAside: null }
    })
    expect(await read(dir, PAGE)).toBe(THREE)
    expect(everKept(dir, PAGE, THREE), 'the hand edit is kept before anything').toBe(true)
    if (asked.ok || asked.why !== 'confirm') return

    expect(await restorePage(dir, { commit: second, page: PAGE, confirm: asked.token })).toEqual({
      ok: true,
      written: true
    })
    expect(await read(dir, PAGE)).toBe(ONE)

    // The restore is a change of its own, the newest one: one call brings the hand edit back.
    expect(await restorePage(dir, { commit: head(dir), page: PAGE })).toEqual({
      ok: true,
      written: true
    })
    expect(await read(dir, PAGE)).toBe(THREE)
    expect(everKept(dir, PAGE, ONE)).toBe(true)
  })

  it('the newest row is restored in one call, and the same again writes nothing', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    expect(await restorePage(dir, { commit: second, page: PAGE })).toEqual({
      ok: true,
      written: true
    })
    expect(await read(dir, PAGE)).toBe(ONE)
    const again = await restorePage(dir, { commit: second, page: PAGE })
    expect(again).toEqual({ ok: true, written: false })
  })

  it('a confirmation is for what was shown: a page that changed since is asked about again', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO, THREE])
    const asked = await restorePage(dir, { commit: second, page: PAGE })
    if (asked.ok || asked.why !== 'confirm') throw new Error('no confirmation asked')
    await put(dir, PAGE, 'written while the dialog was open\n')

    const stale = await restorePage(dir, { commit: second, page: PAGE, confirm: asked.token })
    expect(stale).toMatchObject({ ok: false, why: 'confirm' })
    expect(await read(dir, PAGE)).toBe('written while the dialog was open\n')
  })

  it('a removed page comes back, its bytes as they were', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.rm(path.join(dir, 'assets/shot.png'))
    expect(await snapshotMemory(dir)).toBe('committed')

    expect(await restorePage(dir, { commit: head(dir), page: 'assets/shot.png' })).toEqual({
      ok: true,
      written: true
    })
    expect(await fs.readFile(path.join(dir, 'assets/shot.png'))).toEqual(ASSET)
  })

  it('a change with no earlier version, or that is none of the page, is refused', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const first = head(dir)
    const [second] = await versions(dir, 'hot.md', ['another\n'])
    const before = await contents(dir)

    expect(await restorePage(dir, { commit: first, page: PAGE })).toEqual({
      ok: false,
      why: 'no-earlier-version'
    })
    for (const [commit, page] of [
      [second, PAGE],
      ['0'.repeat(40), PAGE],
      ['HEAD', PAGE],
      [second, '../code.txt'],
      [second, '.git/config'],
      [second, 'pages']
    ]) {
      expect(await restorePage(dir, { commit, page }), `${commit} ${page}`).toEqual({
        ok: false,
        why: 'unknown-change'
      })
    }
    expect(await contents(dir)).toEqual(before)
  })

  it('a seed page given back its short content is not held as emptied', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    await snapshotMemory(dir)
    await versions(dir, 'hot.md', ['# hot\nshort.\n'])
    await fs.rm(path.join(dir, 'hot.md'))
    await ensureScaffold(dir, NOW)
    await snapshotMemory(dir)
    const seeded = head(dir)

    // The page as it was before it was started again: shorter than the seed.
    expect(await restorePage(dir, { commit: seeded, page: 'hot.md' })).toEqual({
      ok: true,
      written: true
    })
    expect(await read(dir, 'hot.md')).toBe('# hot\nshort.\n')
    expect((await historyStatus(dir)).held).toEqual([])
  })

  it('a memory with no history says so', async () => {
    const { dir } = await newRepo()
    expect(await restoreMemory(dir)).toEqual({ ok: false, why: 'no-history' })
    expect(await restorePage(dir, { commit: '1'.repeat(40), page: PAGE })).toEqual({
      ok: false,
      why: 'no-history'
    })
    await expect(fs.stat(historyDirFor(dir))).rejects.toThrow('ENOENT')
  })

  it('the global memory is restored from a history of its own', async () => {
    const global = globalRoot()
    await put(global, 'rules/tidy.md', 'keep it tidy\n')
    expect(await snapshotMemory(global)).toBe('committed')
    await fs.rm(global, { recursive: true })

    expect(await restoreMemory(global)).toMatchObject({
      ok: true,
      written: [{ path: 'rules/tidy.md' }]
    })
    expect(await read(global, 'rules/tidy.md')).toBe('keep it tidy\n')
    // No project memory's pages are made in it.
    expect(Object.keys(await contents(global))).toEqual(['rules/tidy.md'])
  })
})

// ---- AC-9 -------------------------------------------------------------------------------------

describe('AC-9', () => {
  it('restore after a new write', async () => {
    const { dir } = await newRepo()
    const was = await memory(dir)
    const old = await read(dir, 'decisions.md')

    await fs.rm(dir, { recursive: true })
    await decide(dir, '## Written after the loss\nInvented reason four.')
    const added = await read(dir, 'decisions.md')

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true, left: [] })

    const now = await contents(dir)
    for (const [page, bytes] of Object.entries(was)) {
      if (page !== 'decisions.md') expect(now[page], page).toBe(bytes)
    }
    const decisions = await read(dir, 'decisions.md')
    expect(decisions.startsWith(old), 'the old page first, byte for byte').toBe(true)
    for (const heading of ['Poll every', 'Keep the queue', 'Name the worker', 'after the loss']) {
      expect(decisions.split(heading).length - 1, heading).toBe(1)
    }
    // The new entry is whole, with its own id and provenance.
    const block = added.slice(added.indexOf('## Written after the loss'))
    expect(decisions.endsWith(block)).toBe(true)

    // Once more changes nothing, and nothing is held any longer.
    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })
    expect((await historyStatus(dir)).held).toEqual([])
    expect(await read(dir, 'decisions.md')).toBe(decisions)
  })

  it('a folder that is gone comes back whole', async () => {
    const { dir } = await newRepo()
    const was = await memory(dir)
    await fs.rm(dir, { recursive: true })

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true, left: [] })
    if (!answer.ok) return
    expect(paths(answer).sort()).toEqual(Object.keys(was).sort())
    expect(await contents(dir)).toEqual(was)
  })

  it('a page rewritten whole keeps its new text, a page of entries gets them all', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const old = await read(dir, 'decisions.md')
    await fs.rm(dir, { recursive: true })
    await put(dir, 'decisions.md', '# my own page\nwritten by hand\n')
    await put(dir, 'hot.md', 'a new state\n')
    await put(dir, PAGE, 'a new page of that name\n')

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true, left: [] })
    if (!answer.ok) return
    expect(paths(answer)).not.toContain('hot.md')
    expect(paths(answer)).not.toContain(PAGE)
    expect(await read(dir, 'hot.md')).toBe('a new state\n')
    expect(await read(dir, PAGE)).toBe('a new page of that name\n')
    const decisions = await read(dir, 'decisions.md')
    expect(headings(decisions)).toEqual(headings(old))
    expect(decisions).toContain('written by hand')
    expect(broughtBack(answer, 'decisions.md')).toBe(3)
  })

  it('an entry cut by hand comes back, and the answer counts it', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const old = await read(dir, 'decisions.md')
    // The first entry only: less than half, so the history holds the page as emptied.
    await put(dir, 'decisions.md', old.slice(0, old.indexOf('## Keep the queue')))

    const answer = await restoreMemory(dir)
    expect(answer).toEqual({
      ok: true,
      written: [{ path: 'decisions.md', broughtBack: 2 }],
      left: []
    })
    expect(await read(dir, 'decisions.md')).toBe(old)
  })

  it('a removal of half or less is the person’s own, and is not undone', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    // One page of six gone, and a file where its folder was. Nothing is held: the removal is
    // recorded as it is, so Restore memory has nothing to bring back.
    await fs.rm(path.join(dir, 'pages'), { recursive: true })
    await put(dir, 'pages', 'a file where a folder was\n')

    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })
    expect(await read(dir, 'pages')).toBe('a file where a folder was\n')
    expect((await historyStatus(dir)).held).toEqual([])
  })
})

// ---- All that was ever kept since the page was whole -------------------------------------------

/** A decision, taken into the history at once. */
async function kept(dir: string, entry: string): Promise<void> {
  expect(await decide(dir, entry)).toMatchObject({ ok: true })
  await snapshotMemory(dir)
}
const lose = (dir: string): Promise<void> => fs.rm(dir, { recursive: true, force: true })
const FIRST = ['Poll every minute', 'Keep the queue short', 'Name the worker']

/** Restore memory, and the headings of the decisions page after it. */
async function decisionsBack(dir: string): Promise<string[]> {
  expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
  return headings(await read(dir, 'decisions.md'))
}

describe('all that was ever kept', () => {
  it('lost, written to, lost again and written to: every entry is back, in order', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await lose(dir)
    await kept(dir, '## After one\nInvented.')
    await kept(dir, '## After two\nInvented.')
    await lose(dir)
    await kept(dir, '## After three\nInvented.')

    expect(await decisionsBack(dir)).toEqual([...FIRST, 'After one', 'After two', 'After three'])
  })

  it('the same with nothing written after the second loss', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await lose(dir)
    await kept(dir, '## After one\nInvented.')
    await kept(dir, '## After two\nInvented.')
    await lose(dir)

    expect(await decisionsBack(dir)).toEqual([...FIRST, 'After one', 'After two'])
  })

  it('entries cut on purpose come back with the ones written after the cut', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const full = await read(dir, 'decisions.md')
    const seed = full.slice(0, full.indexOf('## '))
    await put(dir, 'decisions.md', seed + full.slice(full.lastIndexOf('## ')))
    await snapshotMemory(dir)
    await kept(dir, '## After one\nInvented.')
    await kept(dir, '## After two\nInvented.')
    await lose(dir)

    expect((await decisionsBack(dir)).sort()).toEqual([...FIRST, 'After one', 'After two'].sort())
  })

  it('an entry replaced since keeps its mark, and none is there twice', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const id = /> entry: (e-[0-9a-f]+)/.exec(await read(dir, 'decisions.md'))![1]
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Poll on events\nReplaces the first.',
      author: 'agent',
      now: NOW,
      supersedes: id
    })
    await snapshotMemory(dir)
    const marked = await read(dir, 'decisions.md')
    await lose(dir)
    await kept(dir, '## After one\nInvented.')

    expect(await decisionsBack(dir)).toEqual([...FIRST, 'Poll on events', 'After one'])
    const decisions = await read(dir, 'decisions.md')
    expect(decisions.startsWith(marked)).toBe(true)
    expect(decisions.split('superseded_by').length - 1).toBe(1)
    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })
  })

  it('the same decision written again after a loss is the same entry', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await lose(dir)
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Poll every minute\nInvented reason one.',
      author: 'agent',
      now: NOW,
      sessionId: 'another-session'
    })
    await snapshotMemory(dir)

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true, left: [] })
    expect(broughtBack(answer as never, 'decisions.md')).toBe(2)
    const decisions = await read(dir, 'decisions.md')
    expect(headings(decisions)).toEqual(FIRST)
    // The newest text of it: the one written after the loss.
    expect(decisions).toContain('session=another-session')
  })

  it('a mark stays when the replaced entry is written again after a loss', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const id = /> entry: (e-[0-9a-f]+)/.exec(await read(dir, 'decisions.md'))![1]
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Poll on events\nReplaces the first.',
      author: 'agent',
      now: NOW,
      supersedes: id
    })
    await snapshotMemory(dir)
    await lose(dir)
    await kept(dir, '## Poll every minute\nInvented reason one.')

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    const decisions = await read(dir, 'decisions.md')
    expect(headings(decisions)).toEqual([...FIRST, 'Poll on events'])
    expect(decisions).toMatch(new RegExp(`> entry: ${id} .*superseded_by=e-`))
  })

  it('a session page written again after a loss keeps what it had', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const page = 'sessions/2026-11-02-beef0001'
    const add = (entry: string): ReturnType<typeof appendMemoryEntry> =>
      appendMemoryEntry({ memoryDir: dir, page, entry, author: 'agent', now: NOW })
    await add('## Before the loss\nInvented.')
    await snapshotMemory(dir)
    await lose(dir)
    await add('## After the loss\nInvented.')
    await snapshotMemory(dir)

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    expect(headings(await read(dir, `${page}.md`))).toEqual(['Before the loss', 'After the loss'])
  })

  it('hot.md is never held for being shorter, and the newest text of it comes back', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const holds = async (): Promise<boolean> =>
      (await historyStatus(dir)).held.some((h) => h.path === 'hot.md')
    await put(dir, 'hot.md', `# hot\n${'an old long invented line\n'.repeat(40)}`)
    await snapshotMemory(dir)
    await put(dir, 'hot.md', '# hot\nshort note, the latest\n')
    await snapshotMemory(dir)
    expect(await holds()).toBe(false)

    // No text left: held, and the newest version that has some comes back.
    await put(dir, 'hot.md', '')
    await snapshotMemory(dir)
    expect(await holds()).toBe(true)
    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    expect(await read(dir, 'hot.md')).toBe('# hot\nshort note, the latest\n')
    expect(await holds()).toBe(false)

    await lose(dir)
    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    expect(await read(dir, 'hot.md')).toBe('# hot\nshort note, the latest\n')
  })

  it('restoring an older, shorter page is the person’s choice: nothing is held for it', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    await kept(dir, '## One\nInvented reason one.')
    await kept(dir, `## Two\n${'a second invented reason '.repeat(30)}`)
    await kept(dir, `## Three\n${'a third invented reason '.repeat(30)}`)
    const { rows } = await listHistory(dir, { page: 'decisions.md' })
    // The change that added "Two": the version before it has "One" only.
    const change = { commit: rows[rows.length - 2].commit, page: 'decisions.md' }
    const asked = await restorePage(dir, change)
    expect(asked).toMatchObject({ why: 'confirm' })
    if (asked.ok || asked.why !== 'confirm') return
    expect(await restorePage(dir, { ...change, confirm: asked.token })).toMatchObject({ ok: true })
    expect(headings(await read(dir, 'decisions.md'))).toEqual(['One'])
    expect((await historyStatus(dir)).held).toEqual([])
    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })

    await kept(dir, '## After one\nInvented.')
    await kept(dir, '## After two\nInvented.')
    await lose(dir)
    expect(await decisionsBack(dir)).toEqual(['One', 'After one', 'After two'])
  })

  it('a page started again under the same headings gets its old entries back', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const page = 'learning/record-0001-queues'
    const add = (body: string): ReturnType<typeof appendMemoryEntry> =>
      appendMemoryEntry({
        memoryDir: dir,
        page,
        entry: `## What we learned\n${body}`,
        author: 'agent',
        now: NOW
      })
    await add('alpha')
    await add('beta')
    await snapshotMemory(dir)
    await lose(dir)
    await add('gamma')
    await snapshotMemory(dir)

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true, left: [] })
    expect(broughtBack(answer as never, `${page}.md`)).toBe(2)
    const now = await read(dir, `${page}.md`)
    for (const body of ['alpha', 'beta', 'gamma']) {
      expect(now.split(`\n${body}\n`).length - 1, body).toBe(1)
    }
  })

  it('what was cleared and accepted does not come back by itself', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const full = await read(dir, 'decisions.md')
    await put(dir, 'hot.md', '# hot\nan invented private note\n')
    await snapshotMemory(dir)
    const noted = head(dir)
    await put(dir, 'hot.md', '')
    await put(dir, 'decisions.md', full.slice(0, full.indexOf('## Keep the queue')))
    await snapshotMemory(dir)
    expect(await acceptRemoval(dir)).toBe('unchanged')
    await lose(dir)

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    expect(await read(dir, 'hot.md')).toBe('')
    expect(headings(await read(dir, 'decisions.md'))).toEqual(['Poll every minute'])

    // By hand, one older version can still be opened and restored.
    await put(dir, 'hot.md', 'new\n')
    await snapshotMemory(dir)
    const asked = await restorePage(dir, { commit: noted, page: 'hot.md' })
    expect(asked).toMatchObject({ ok: false, why: 'confirm' })
  })

  it('what is written after an accepted removal comes back as before', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await put(dir, 'hot.md', '')
    await snapshotMemory(dir)
    await acceptRemoval(dir)
    await put(dir, 'hot.md', 'a note after the accept\n')
    await snapshotMemory(dir)
    await put(dir, 'hot.md', '')
    await snapshotMemory(dir)

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    expect(await read(dir, 'hot.md')).toBe('a note after the accept\n')
  })

  /** Versions of `decisions.md` put into the history in one go. */
  function importVersions(dir: string, bodies: string[]): void {
    const stream = bodies
      .map((body, i) =>
        [
          'commit refs/heads/history',
          `committer fixture <fixture@example.com> ${1_800_000_000 + i} +0000`,
          'data 0',
          ...(i === 0 ? ['from refs/heads/history^0'] : []),
          'M 100644 inline decisions.md',
          `data ${Buffer.byteLength(body)}`,
          body,
          ''
        ].join('\n')
      )
      .join('')
    execFileSync('git', ['--git-dir', historyDirFor(dir), 'fast-import', '--quiet'], {
      env: cleanEnv(),
      input: stream
    })
  }

  it('200 versions of a page kept by hand give at most two of it', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    const seed = await read(dir, 'decisions.md')
    const lines = (tag: string, n: number): string =>
      Array.from({ length: n }, (_, i) => `- ${tag} decision number ${i} of the queue\n`).join('')
    const whole = `${seed}${lines('old', 2500)}\nA note from before.\n`
    await put(dir, 'decisions.md', whole)
    await snapshotMemory(dir)
    await put(dir, 'decisions.md', `${seed}${lines('old', 2)}`)
    await snapshotMemory(dir)
    const versions = Array.from(
      { length: 200 },
      (_, i) => `${seed}${lines('old', 700)}\nA passing note, worded way ${i}.\n`
    )
    const newest = `${seed}${lines('old', 3)}\nA note written since.\n`
    importVersions(dir, [...versions, newest])
    await put(dir, 'decisions.md', newest)

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    const now = await read(dir, 'decisions.md')
    expect(now.length).toBeLessThanOrEqual(whole.length + newest.length)
    for (const once of ['old decision number 0 of', 'A note from before.', 'written since.']) {
      expect(now.split(once).length - 1, once).toBe(1)
    }
    expect(now).toContain('old decision number 2499 of')
  })

  it('bytes that are not UTF-8 are the same bytes after a join', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = await fs.readFile(path.join(dir, 'decisions.md'))
    // "Caf\u00e9" and "\u00e0" as one byte each, as a tool that does not write UTF-8 leaves them.
    const odd = Buffer.concat([
      Buffer.from('\n## Caf'),
      Buffer.from([0xe9]),
      Buffer.from('\nvoil'),
      Buffer.from([0xe0]),
      Buffer.from('\n\n> provenance: author=agent \u00b7 at=2026-10-01\n'),
      Buffer.from('\nloose voil'),
      Buffer.from([0xe0, 0x0a])
    ])
    await put(dir, 'decisions.md', Buffer.concat([before, odd]))
    await snapshotMemory(dir)
    const seed = before.subarray(0, before.indexOf('## '))
    await put(dir, 'decisions.md', seed)
    await snapshotMemory(dir)

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    const now = await fs.readFile(path.join(dir, 'decisions.md'))
    for (const part of [
      [0x43, 0x61, 0x66, 0xe9, 0x0a],
      [0x76, 0x6f, 0x69, 0x6c, 0xe0, 0x0a],
      [0x6c, 0x6f, 0x6f, 0x73, 0x65, 0x20, 0x76, 0x6f, 0x69, 0x6c, 0xe0, 0x0a]
    ]) {
      expect(now.includes(Buffer.from(part)), String(part)).toBe(true)
    }
    expect(headings(now.toString())).toContain('Poll every minute')
  })

  it('the history’s own commit of a restore names the pages, not their text', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const full = await read(dir, 'decisions.md')
    await put(dir, 'decisions.md', full.slice(0, full.indexOf('## Keep the queue')))
    await snapshotMemory(dir)
    await kept(dir, '## After the cut\nInvented.')
    await restoreMemory(dir)

    expect(hgit(dir, 'log', '-1', '--format=%B')).toBe('restore\n\ndecisions.md\n\n')
  })

  it('a hot.md that got text while the restore was planning is left as it is', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await put(dir, 'hot.md', '')
    await snapshotMemory(dir)
    // The version to bring back is read while the restore plans.
    during('unpack-file', () => put(dir, 'hot.md', 'a newer note\n'))

    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })
    expect(await read(dir, 'hot.md')).toBe('a newer note\n')
  })

  /** What an editor that formats Markdown on save does to a page: its words are the same. */
  const reformat = (text: string): Promise<string> => format(text, { parser: 'markdown' })
  const LESSON = 'learning/record-0002-reformat'
  const lesson = (body: string): string =>
    `## What we *learned*\n* the queue is __short__\n+ ${body}  \n| a | b |\n|--|--|\n| one | two |\n\n> provenance: author=agent \u00b7 at=2026-11-02\n`

  it('a page that was only reformatted is left as it is, with nothing held', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = `${lesson('a *first* thing')}\n${lesson('a second thing')}`
    await put(dir, `${LESSON}.md`, before)
    await snapshotMemory(dir)
    const after = await reformat(before)
    expect(after).not.toBe(before)
    await put(dir, `${LESSON}.md`, after)
    await snapshotMemory(dir)

    expect((await historyStatus(dir)).held).toEqual([])
    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })
    expect(await read(dir, `${LESSON}.md`)).toBe(after)
  })

  it('a page kept by hand that was only reformatted is not held either', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    const seed = await read(dir, 'decisions.md')
    const before = `${seed}## Kept *by hand*\n* one thing\n* __another__ thing\n+ a third\n`
    await put(dir, 'decisions.md', before)
    await snapshotMemory(dir)
    const after = await reformat(before)
    await put(dir, 'decisions.md', after)
    await snapshotMemory(dir)

    expect((await historyStatus(dir)).held).toEqual([])
    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })
    expect(await read(dir, 'decisions.md')).toBe(after)
  })

  it('an old entry pasted back and reformatted is there once, the others come back', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const entries = ['a first thing', 'a second thing', 'a third thing'].map(lesson)
    await put(dir, `${LESSON}.md`, entries.join('\n'))
    await snapshotMemory(dir)
    // Started again, so the page is held; then one of the old entries is pasted back.
    await lose(dir)
    const started = lesson('a new thing')
    await put(dir, `${LESSON}.md`, started)
    await snapshotMemory(dir)
    const pasted = await reformat(entries[1])
    await put(dir, `${LESSON}.md`, `${started}\n${pasted}`)
    await snapshotMemory(dir)

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true, left: [] })
    expect(broughtBack(answer as never, `${LESSON}.md`)).toBe(2)
    const now = await read(dir, `${LESSON}.md`)
    expect(now.split('## What we').length - 1).toBe(4)
    // It keeps the words it has on the page now, byte for byte.
    expect(now).toContain(pasted.trim())
  })

  it('an entry that differs by one word is another entry', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await put(dir, `${LESSON}.md`, lesson('the worker waits'))
    await snapshotMemory(dir)
    await lose(dir)
    await put(dir, `${LESSON}.md`, await reformat(lesson('the worker stops')))
    await snapshotMemory(dir)

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    const now = await read(dir, `${LESSON}.md`)
    expect(now).toContain('the worker waits')
    expect(now).toContain('the worker stops')
  })

  it('above 500 versions it reads the held one and the newest 500, and says so', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const full = await read(dir, 'decisions.md')
    const seed = full.slice(0, full.indexOf('## '))
    await put(dir, 'decisions.md', seed)
    await snapshotMemory(dir)
    const version = (n: number): string =>
      `${seed}## Later ${n}\nInvented.\n\n> provenance: author=agent · at=2026-11-02\n`
    // 501 versions in one go, each with an entry of its own.
    const stream = Array.from({ length: 501 }, (_, i) =>
      [
        'commit refs/heads/history',
        `committer fixture <fixture@example.com> ${1_800_000_000 + i} +0000`,
        'data 0',
        ...(i === 0 ? ['from refs/heads/history^0'] : []),
        'M 100644 inline decisions.md',
        `data ${Buffer.byteLength(version(i + 1))}`,
        version(i + 1),
        ''
      ].join('\n')
    ).join('')
    execFileSync('git', ['--git-dir', historyDirFor(dir), 'fast-import', '--quiet'], {
      env: cleanEnv(),
      input: stream
    })
    await put(dir, 'decisions.md', version(501))

    expect(await restoreMemory(dir)).toMatchObject({
      ok: true,
      left: [{ path: 'decisions.md', why: 'too-many-versions' }]
    })
    const now = headings(await read(dir, 'decisions.md'))
    expect(now).toHaveLength(FIRST.length + 500)
    expect(now).not.toContain('Later 1')
  })

  it('no entry ever kept is missing after Restore memory, over 200 random runs', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    await snapshotMemory(dir)
    // Fixed, so that a failure is the same failure the next time.
    let state = 20261230
    const random = (n: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0
      return (state >>> 16) % n
    }
    const page = (): Promise<string> => read(dir, 'decisions.md').catch(() => '')
    const owed = new Set<string>()
    const isHeld = async (): Promise<boolean> =>
      (await historyStatus(dir)).held.some((h) => h.path === 'decisions.md')
    // What a held page owes is all it has had since it was last whole.
    const take = async (): Promise<boolean> => {
      await snapshotMemory(dir)
      const held = await isHeld()
      if (!held) owed.clear()
      // Removed alone, it is the person's own removal, and the history's last commit lacks it.
      const inHistory = hgit(dir, 'ls-tree', '--name-only', 'HEAD', 'decisions.md').trim() !== ''
      const last = inHistory ? hgit(dir, 'show', 'HEAD:decisions.md') : ''
      for (const h of headings(last)) owed.add(h)
      return held
    }

    let made = 0
    const write = async (): Promise<void> => {
      made += 1
      await decide(dir, `## Choice ${made}\nInvented reason number ${made}.`)
    }
    const cut = async (): Promise<void> => {
      const [top, ...entries] = (await page()).split(/^(?=## )/m)
      if (entries.length === 0) return
      await put(dir, 'decisions.md', [top, ...entries.filter(() => random(2) === 0)].join(''))
    }
    const vanish = async (): Promise<void> => {
      if (random(2) === 0) await lose(dir)
      else await fs.rm(path.join(dir, 'decisions.md'), { force: true })
    }

    for (let run = 0; run < 200; run++) {
      for (let step = 1 + random(4); step > 0; step--) {
        const act = [write, write, cut, vanish, take][random(5)]
        await act()
      }
      const held = await take()
      const answer = await restoreMemory(dir)
      expect(answer, `run ${run}`).toMatchObject({ ok: true, left: [] })
      if (held) {
        const now = new Set(headings(await page()))
        expect(
          [...owed].filter((h) => !now.has(h)),
          `run ${run}`
        ).toEqual([])
      }
      await take()
    }
  }, 900_000)
})

// ---- What is held, and what accepting it accepts ------------------------------------------------

const heldPaths = async (dir: string): Promise<string[]> =>
  (await historyStatus(dir)).held.map((h) => h.path).sort()

describe('a memory whose last pages went', () => {
  it.each([
    ['its two first pages', ['decisions.md', 'hot.md'], false],
    ['its only page, with a card left', ['pages/concept-queue.md'], true]
  ])('%s: held, whatever their number', async (_, pages, card) => {
    const { dir } = await newRepo()
    for (const page of pages) await put(dir, page, `invented text of ${page}\n`)
    if (card) await put(dir, 'roadmap/T1-card.md', 'a card\n')
    await put(dir, 'index.md', 'an index\n')
    await snapshotMemory(dir)
    for (const page of pages) await fs.rm(path.join(dir, page))
    await snapshotMemory(dir)

    expect(await heldPaths(dir)).toEqual(pages)
    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    for (const page of pages) expect(await read(dir, page)).toBe(`invented text of ${page}\n`)
  })

  it('cards alone are not pages: their removal is not held', async () => {
    const { dir } = await newRepo()
    await put(dir, 'roadmap/T1-card.md', 'a card\n')
    await snapshotMemory(dir)
    await fs.rm(path.join(dir, 'roadmap'), { recursive: true })
    await snapshotMemory(dir)

    expect(await heldPaths(dir)).toEqual([])
  })
})

describe('Accept removal accepts what was seen', () => {
  const lost = ['hot.md', 'notes/latin.md', 'pages/concept-queue.md', 'decisions.md']

  it('accepts nothing once more is held than was shown', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    for (const page of lost) await fs.rm(path.join(dir, page))
    await snapshotMemory(dir)
    const { heldToken } = await historyStatus(dir)
    // One more goes, and no run has seen it yet.
    await fs.rm(path.join(dir, 'sessions/2026-11-01-abcd1234.md'))

    expect(await acceptRemoval(dir, heldToken)).toBe('confirm')
    const now = await historyStatus(dir)
    expect(now.held.map((h) => h.path)).toContain('sessions/2026-11-01-abcd1234.md')
    expect(now.heldToken).not.toBe(heldToken)
    for (const page of lost) expect(hgit(dir, 'show', `HEAD:${page}`)).not.toBe('')

    expect(await acceptRemoval(dir, now.heldToken)).toBe('committed')
    expect(await heldPaths(dir)).toEqual([])
  })

  it('takes the token of a folder that is gone', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.rm(dir, { recursive: true })

    expect(await acceptRemoval(dir, 'not what was shown')).toBe('confirm')
    expect(hgit(dir, 'show', 'HEAD:hot.md')).not.toBe('')
    const { heldToken } = await historyStatus(dir)
    expect(await acceptRemoval(dir, heldToken)).toBe('committed')
    expect(await heldPaths(dir)).toEqual([])
  })
})

// ---- What it costs to compare two versions ------------------------------------------------------

describe('comparing two versions of a page by their words', () => {
  const entry = (n: number): string =>
    `## Choice ${n}\n* reason _number_ ${n}\n\n> provenance: author=agent · at=2026-11-02`
  const page = (entries: string[]): string => `${DECISIONS_SEED}\n${entries.join('\n\n')}\n`
  const many = Array.from({ length: 200 }, (_, i) => entry(i))
  /** The lines lost, and the entries that had to be folded to tell. */
  const compare = (after: string[]): { lost: number; folded: string[] } => {
    const fold = vi.fn(foldedLines)
    const { lost } = linesLost(page(many), page(after), DECISIONS_SEED, fold)
    return { lost, folded: fold.mock.calls.map(([block]) => block) }
  }

  it('folds no more than one entry for an append', () => {
    const { lost, folded } = compare([...many, entry(200)])
    expect(lost).toBe(0)
    expect(folded.length).toBeLessThanOrEqual(1)
  })

  it('folds only the entry that changed, however it changed', () => {
    const reworded = compare(many.map((e, i) => (i === 7 ? e.replace('reason', 'motive') : e)))
    expect(reworded.lost).toBe(1)
    const reformatted = compare(many.map((e, i) => (i === 7 ? e.replace('* ', '- ') : e)))
    expect(reformatted.lost).toBe(0)
    for (const { folded } of [reworded, reformatted]) {
      // The lines that went, and the entry as it is now.
      expect(folded.length).toBeLessThanOrEqual(3)
    }
  })
})

// ---- Nothing is written without a snapshot ----------------------------------------------------

describe('when the snapshot before a restore cannot be made', () => {
  it.each([
    ['the disk is full', 'commit-tree', 'snapshot-failed'],
    ['git is gone', '', 'no-git'],
    ['another instance is at work', 'lock', 'busy']
  ])('%s: nothing is written and the answer says why', async (_, fault, why) => {
    const { dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    await fs.rm(path.join(dir, 'sessions/2026-11-01-abcd1234.md'))
    await fs.rm(path.join(dir, 'notes/latin.md'))
    await fs.rm(path.join(dir, 'assets/shot.png'))
    await fs.rm(path.join(dir, 'roadmap/T1-card.md'))
    await put(dir, 'hot.md', THREE)
    const before = await contents(dir)

    if (fault === 'lock') await put(historyDirFor(dir), 'harnu.lock', 'held')
    else if (fault) failing(fault)
    else {
      vi.mocked(runFile).mockImplementation(() =>
        Object.assign(Promise.reject(new Error('spawn git ENOENT')), { kill: () => false })
      )
    }

    expect(await restorePage(dir, { commit: second, page: PAGE })).toEqual({ ok: false, why })
    expect(await restoreMemory(dir)).toEqual({ ok: false, why })
    expect(await contents(dir)).toEqual(before)
  })
})

// ---- What a restore never writes over ---------------------------------------------------------

describe('a path the history does not have as it is', () => {
  it('a page too big to be kept is not overwritten, asked or not', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    const big = 'x'.repeat(20 * 1024 * 1024 + 1)
    await put(dir, PAGE, big)

    const answer = await restorePage(dir, { commit: second, page: PAGE, confirm: 'anything' })
    expect(answer).toEqual({ ok: false, why: 'left-out' })
    expect((await read(dir, PAGE)).length).toBe(big.length)
  })

  it('a held page grown too big is named as left out, and not written', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.rm(dir, { recursive: true })
    await ensureScaffold(dir, NOW)
    await snapshotMemory(dir)
    const big = `${await read(dir, 'decisions.md')}\n${'x'.repeat(20 * 1024 * 1024)}\n`
    await put(dir, 'decisions.md', big)

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true })
    if (!answer.ok) return
    expect(answer.left).toContainEqual({ path: 'decisions.md', why: 'left-out' })
    expect((await read(dir, 'decisions.md')).length).toBe(big.length)
  })

  it('a page left out while its folder was there comes back once it is gone', async () => {
    const { dir } = await newRepo()
    const was = await memory(dir)
    await put(dir, 'decisions.md', 'x'.repeat(20 * 1024 * 1024 + 1))
    await snapshotMemory(dir)
    await fs.rm(dir, { recursive: true })

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    expect(await read(dir, 'decisions.md')).toBe(
      Buffer.from(was['decisions.md'], 'base64').toString()
    )
  })

  it('a long seed page with no entry stamps is answered at once', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.rm(dir, { recursive: true })
    await ensureScaffold(dir, NOW)
    await snapshotMemory(dir)
    const long = `${await read(dir, 'decisions.md')}\n${'x\n'.repeat(500_000)}`
    await put(dir, 'decisions.md', long)

    const began = Date.now()
    const answer = await restoreMemory(dir)
    expect(Date.now() - began).toBeLessThan(10_000)
    expect(answer).toMatchObject({ ok: true, left: [] })
    expect(broughtBack(answer as never, 'decisions.md')).toBe(3)
    const now = await read(dir, 'decisions.md')
    expect(headings(now)).toEqual(FIRST)
    expect(now.endsWith('x\nx\n')).toBe(true)
  }, 120_000)

  it.skipIf(!posix || process.getuid?.() === 0)(
    'a folder that cannot be read is named, and the rest comes back',
    async () => {
      const { dir } = await newRepo()
      const was = await memory(dir)
      await fs.rm(dir, { recursive: true })
      // The loss is recorded, so the pages are held.
      await snapshotMemory(dir)
      await fs.mkdir(path.join(dir, 'pages'), { recursive: true })
      await fs.chmod(path.join(dir, 'pages'), 0o000)

      const answer = await restoreMemory(dir)
      await fs.chmod(path.join(dir, 'pages'), 0o755)
      expect(answer).toMatchObject({ ok: true, left: [{ path: PAGE, why: 'unreadable' }] })
      if (!answer.ok) return
      expect(paths(answer).sort()).toEqual(
        Object.keys(was)
          .filter((p) => p !== PAGE)
          .sort()
      )
    }
  )

  it('a file where a lost folder was is not written over', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.rm(dir, { recursive: true })
    await put(dir, 'pages', 'a file where a folder was\n')

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: true })
    if (!answer.ok) return
    expect(answer.left.map((l) => l.path)).toContain(PAGE)
    expect(await read(dir, 'pages')).toBe('a file where a folder was\n')
    expect(await read(dir, 'hot.md')).toContain('invented queue')
  })

  it.skipIf(!posix)('a link where a page was is left, and what it leads to', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const outside = path.join(root, 'outside.txt')
    await fs.writeFile(outside, 'not part of the memory\n')
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    await fs.rm(dir, { recursive: true })
    await fs.mkdir(path.join(dir, 'pages'), { recursive: true })
    await snapshotMemory(dir)
    await fs.symlink(outside, path.join(dir, PAGE))

    const one = await restorePage(dir, { commit: second, page: PAGE, confirm: 'anything' })
    expect(one).toMatchObject({ ok: false, why: expect.stringMatching(/^(link|left-out)$/) })
    const all = await restoreMemory(dir)
    expect(all).toMatchObject({ ok: true })
    if (!all.ok) return
    expect(all.left.map((l) => l.path)).toContain(PAGE)
    expect(paths(all)).toContain('hot.md')
    expect(await fs.readFile(outside, 'utf8')).toBe('not part of the memory\n')
    expect(await fs.readlink(path.join(dir, PAGE))).toBe(outside)
  })

  it.skipIf(!posix)('a folder made a link is not written through', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const outside = path.join(root, 'elsewhere')
    await fs.mkdir(outside)
    await fs.rm(dir, { recursive: true })
    await fs.mkdir(dir, { recursive: true })
    await snapshotMemory(dir)
    await fs.symlink(outside, path.join(dir, 'pages'))

    const all = await restoreMemory(dir)
    expect(all).toMatchObject({ ok: true })
    if (!all.ok) return
    expect(all.left.map((l) => l.path)).toContain(PAGE)
    expect(paths(all)).toContain('hot.md')
    expect(await fs.readdir(outside)).toEqual([])
    expect(await fs.readlink(path.join(dir, 'pages'))).toBe(outside)
  })

  it.skipIf(!posix)(
    'a link that appears while a page is written is not written through',
    async () => {
      const { dir } = await newRepo()
      await memory(dir)
      const outside = path.join(root, 'outside.txt')
      await fs.writeFile(outside, 'not part of the memory\n')
      await fs.rm(dir, { recursive: true })
      during('unpack-file', async () => {
        await fs.mkdir(path.join(dir, 'pages'), { recursive: true })
        await fs.symlink(outside, path.join(dir, PAGE))
      })

      await restoreMemory(dir)
      expect(await fs.readFile(outside, 'utf8')).toBe('not part of the memory\n')
      expect(await fs.readlink(path.join(dir, PAGE))).toBe(outside)
    }
  )

  it.skipIf(!posix)('a link is not offered as a version of a page', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const alias = path.join(dir, 'pages/alias.md')
    await fs.symlink('../hot.md', alias)
    expect(await snapshotMemory(dir)).toBe('committed')
    await fs.rm(alias)
    expect(await snapshotMemory(dir)).toBe('committed')

    const { rows } = await listHistory(dir, { page: 'pages/alias.md' })
    expect(rows.map((r) => [r.change, r.link])).toEqual([
      ['removed', true],
      ['added', undefined]
    ])
    expect(await restorePage(dir, { commit: rows[0].commit, page: rows[0].page })).toEqual({
      ok: false,
      why: 'link'
    })
    await expect(fs.lstat(alias)).rejects.toThrow('ENOENT')
  })

  it.skipIf(!posix)(
    'a whole memory brings a link back as a link, only if it leads inside',
    async () => {
      const { dir } = await newRepo()
      await memory(dir)
      const outside = path.join(root, 'elsewhere')
      await fs.mkdir(outside)
      const links = {
        'pages/alias.md': '../hot.md',
        'pages/away.md': path.join(root, 'outside.txt'),
        'pages/back.md': '../shelf/../x.md',
        'pages/round.md': 'none/../../../elsewhere/x.md',
        'pages/through.md': '../shelf/x.md'
      }
      for (const [page, to] of Object.entries(links)) await fs.symlink(to, path.join(dir, page))
      expect(await snapshotMemory(dir)).toBe('committed')
      await fs.rm(dir, { recursive: true })
      // A folder on the way of one of them that now leads out.
      await fs.mkdir(dir, { recursive: true })
      await fs.symlink(outside, path.join(dir, 'shelf'))

      const answer = await restoreMemory(dir)
      expect(answer).toMatchObject({ ok: true })
      if (!answer.ok) return
      expect(answer.left).toEqual(
        ['pages/away.md', 'pages/back.md', 'pages/round.md', 'pages/through.md'].map((p) => ({
          path: p,
          why: 'link'
        }))
      )
      expect(paths(answer)).toContain('pages/alias.md')
      expect(await fs.readlink(path.join(dir, 'pages/alias.md'))).toBe('../hot.md')
      for (const left of answer.left) {
        await expect(fs.lstat(path.join(dir, left.path))).rejects.toThrow('ENOENT')
      }
      expect(await fs.readdir(outside)).toEqual([])
    }
  )
})

// ---- Another project, or one that cannot be told ----------------------------------------------

describe('a memory whose project cannot be told', () => {
  it('a confirmation of Restore memory is for the pages that were shown', async () => {
    const { repo, dir } = await newRepo()
    await memory(dir)
    await fs.rm(dir, { recursive: true })
    await fs.rm(path.join(repo, '.git'), { recursive: true })
    const asked = await restoreMemory(dir)
    if (asked.ok || asked.why !== 'confirm') return expect(asked).toMatchObject({ why: 'confirm' })

    // What would be done is not what was shown any more.
    await put(dir, PAGE, 'written while the dialog was open\n')

    expect(await restoreMemory(dir, { confirm: asked.token })).toMatchObject({ why: 'confirm' })
    await expect(fs.stat(path.join(dir, 'decisions.md'))).rejects.toThrow('ENOENT')
  })

  it('shows what would come back first, and writes only when confirmed', async () => {
    const { repo, dir } = await newRepo()
    const was = await memory(dir)
    await fs.rm(dir, { recursive: true })
    await fs.rm(path.join(repo, '.git'), { recursive: true })

    const asked = await restoreMemory(dir)
    expect(asked).toMatchObject({
      ok: false,
      why: 'confirm',
      source: { projectKnown: false, setAside: null }
    })
    if (asked.ok || asked.why !== 'confirm') return
    expect(asked.would.map((w) => w.path).sort()).toEqual(Object.keys(was).sort())
    await expect(fs.stat(dir)).rejects.toThrow('ENOENT')

    expect(await restoreMemory(dir, { confirm: 'not what was shown' })).toMatchObject({
      why: 'confirm'
    })
    await expect(fs.stat(dir)).rejects.toThrow('ENOENT')
    expect(await restoreMemory(dir, { confirm: asked.token })).toMatchObject({ ok: true })
    expect(await contents(dir)).toEqual(was)
  })

  it('the newest row needs a confirmation too', async () => {
    const { repo, dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    await fs.rm(path.join(repo, '.git'), { recursive: true })

    const asked = await restorePage(dir, { commit: second, page: PAGE })
    expect(asked).toMatchObject({ why: 'confirm', newest: true })
    expect(await read(dir, PAGE)).toBe(TWO)
  })

  it('another project at the path gets none of the old one', async () => {
    const { repo, dir } = await newRepo()
    await memory(dir)
    const old = head(dir)
    await fs.rm(repo, { recursive: true })
    await newRepo('other')
    await fs.rename(path.join(root, 'other'), repo)
    await put(dir, 'hot.md', 'the other project\n')

    expect(await restoreMemory(dir)).toEqual({ ok: true, written: [], left: [] })
    expect(await restorePage(dir, { commit: old, page: PAGE, confirm: 'x' })).toEqual({
      ok: false,
      why: 'unknown-change'
    })
    expect(Object.keys(await contents(dir))).toEqual(['hot.md'])

    // What its own history holds is brought back, after it is shown: an old history was set aside.
    await fs.rm(dir, { recursive: true })
    const asked = await restoreMemory(dir)
    expect(asked).toMatchObject({ why: 'confirm', source: { projectKnown: true } })
    if (asked.ok || asked.why !== 'confirm') return
    expect(asked.source.setAside?.name).toContain('.aside-')
    expect(asked.would.map((w) => w.path)).toEqual(['hot.md'])
  })

  it.each(['no repository', 'no commit yet'])(
    'a history that cannot say which project it belongs to is asked about first (%#)',
    async (kind) => {
      const repo = path.join(root, 'project')
      const dir = path.join(repo, '.harnu', 'memory')
      await fs.mkdir(repo)
      if (kind === 'no commit yet') git(repo, 'init', '-q')
      await ensureScaffold(dir, NOW)
      const page = 'pages/concept-a.md'
      await versions(dir, page, ['one\n', 'two\n'])
      const second = head(dir)
      await fs.rm(repo, { recursive: true })
      await newRepo('project')

      expect((await historyStatus(dir)).projectKnown).toBe(false)
      expect(await restoreMemory(dir)).toMatchObject({
        why: 'confirm',
        source: { projectKnown: false }
      })
      expect(await restorePage(dir, { commit: second, page })).toMatchObject({
        why: 'confirm',
        source: { projectKnown: false }
      })
      await expect(fs.stat(dir)).rejects.toThrow('ENOENT')
    }
  )

  it.skipIf(!posix)(
    'a memory folder that is not followed is refused, naming the link',
    async () => {
      const { repo, dir } = await newRepo()
      await memory(dir)
      const [, second] = await versions(dir, PAGE, [ONE, TWO])
      const outside = path.join(root, 'elsewhere')
      await fs.mkdir(outside)
      await fs.rm(dir, { recursive: true })
      await fs.symlink(outside, dir)
      git(repo, 'add', '-f', '.harnu/memory')
      git(repo, 'commit', '-qm', 'a link')

      const refusal = { ok: false, why: 'not-followed', link: '.harnu/memory' }
      expect(await restoreMemory(dir, { confirm: 'x' })).toEqual(refusal)
      expect(await restorePage(dir, { commit: second, page: PAGE, confirm: 'x' })).toEqual(refusal)
      expect(await fs.readdir(outside)).toEqual([])
    }
  )

  it.skipIf(!posix)('a tracked link is not followed', async () => {
    const { repo, dir } = await newRepo()
    await memory(dir)
    const outside = path.join(root, 'elsewhere')
    await fs.mkdir(outside)
    await fs.rm(dir, { recursive: true })
    during('unpack-file', async () => {
      if (existsSync(dir)) renameSync(dir, `${dir}-aside`)
      symlinkSync(outside, dir)
      git(repo, 'add', '-f', '.harnu/memory')
      git(repo, 'commit', '-qm', 'a link')
    })

    const answer = await restoreMemory(dir)
    expect(answer).toMatchObject({ ok: false, why: 'not-followed', link: '.harnu/memory' })
    expect(await fs.readdir(outside)).toEqual([])
    if (answer.ok || answer.why !== 'not-followed') return
    for (const written of answer.written ?? []) {
      expect(existsSync(path.join(`${dir}-aside`, written.path)), written.path).toBe(true)
    }
  })

  it.skipIf(!posix)('a link that could not be checked is refused, and says so', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const kept = path.join(root, 'kept')
    await fs.rename(dir, kept)
    await fs.symlink(kept, dir)
    await fs.rm(path.join(kept, 'hot.md'))
    // git does not answer what it tracks.
    failing('ls-files')

    expect(await restoreMemory(dir)).toEqual({
      ok: false,
      why: 'not-followed',
      link: '.harnu/memory',
      unchecked: true
    })
    await expect(fs.stat(path.join(kept, 'hot.md'))).rejects.toThrow('ENOENT')
  })
})

// ---- Others at work ---------------------------------------------------------------------------

describe('others at work during a restore', () => {
  it('an entry an agent appends at that moment is kept, with all the old ones', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.rm(dir, { recursive: true })
    await decide(dir, '## After the loss\nInvented.')

    let appended: Promise<unknown> = Promise.resolve()
    during('unpack-file', async () => {
      // Not awaited here: it may have to wait for the page's lock.
      appended = decide(dir, '## During the restore\nInvented.')
    })
    expect(await restoreMemory(dir)).toMatchObject({ ok: true })
    await appended

    const decisions = await read(dir, 'decisions.md')
    for (const heading of ['Poll every', 'Name the worker', 'After the loss', 'During the']) {
      expect(decisions.split(heading).length - 1, heading).toBe(1)
    }
  })

  it('a page written by hand in the middle of a restore is kept in history first', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    during('unpack-file', () => put(dir, PAGE, THREE))

    const answer = await restorePage(dir, { commit: second, page: PAGE })
    // The row is no longer the newest one once the page changed under it.
    expect(answer).toMatchObject({ why: 'confirm' })
    expect(await read(dir, PAGE)).toBe(THREE)
    expect(everKept(dir, PAGE, THREE)).toBe(true)
  })

  it('a hand edit that lands just before the write is not written over', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    // `log` is the last thing git is asked before the write.
    during('log', () => put(dir, PAGE, THREE))

    expect(await restorePage(dir, { commit: second, page: PAGE })).toEqual({
      ok: false,
      why: 'changed'
    })
    expect(await read(dir, PAGE)).toBe(THREE)
  })

  it.skipIf(!posix)('a folder made a link just before the write is not written into', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const outside = path.join(root, 'elsewhere')
    await fs.mkdir(outside)
    await fs.rm(path.join(dir, PAGE))
    await snapshotMemory(dir)
    const removed = head(dir)
    during('log', async () => {
      await fs.rm(path.join(dir, 'pages'), { recursive: true })
      await fs.symlink(outside, path.join(dir, 'pages'))
    })

    const answer = await restorePage(dir, { commit: removed, page: PAGE })
    expect(answer).toMatchObject({ ok: false })
    expect(await fs.readdir(outside)).toEqual([])
  })

  it.each([
    [4, false],
    [6, true]
  ])('a restore lock of a live process, %i minutes old, is stale: %s', async (minutes, stale) => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.rm(dir, { recursive: true })
    const lock = path.join(historyDirFor(dir), 'harnu-restore.lock')
    await fs.writeFile(lock, `${process.ppid}\n`)
    const then = new Date(Date.now() - minutes * 60_000)
    await fs.utimes(lock, then, then)

    expect((await restoreMemory(dir)).ok).toBe(stale)
  })

  it('a restore lock older than ten minutes is nobody’s, whoever has its number', async () => {
    const { dir } = await newRepo()
    const was = await memory(dir)
    await fs.rm(dir, { recursive: true })
    const lock = path.join(historyDirFor(dir), 'harnu-restore.lock')
    await fs.writeFile(lock, `${process.ppid}\n`)
    const old = new Date(Date.now() - 11 * 60_000)
    await fs.utimes(lock, old, old)

    expect(await restoreMemory(dir)).toMatchObject({ ok: true })
    expect(await contents(dir)).toEqual(was)
  })

  it('a snapshot lock of a process that is gone does not answer busy', async () => {
    const { dir } = await newRepo()
    const was = await memory(dir)
    await fs.rm(dir, { recursive: true })
    for (const lock of ['harnu.lock', 'index.lock']) {
      await fs.writeFile(path.join(historyDirFor(dir), lock), '2147483646\n')
    }

    expect(await restoreMemory(dir)).toMatchObject({ ok: true })
    expect(await contents(dir)).toEqual(was)
  })

  it('a hand edit during Restore memory is in the history before it is written over', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await lose(dir)
    await kept(dir, '## After the loss\nInvented.')
    const edited = `${await read(dir, 'decisions.md')}a note typed by hand\n`
    // `log` reads the versions of the page: the edit lands while the restore is planning.
    during('log', () => put(dir, 'decisions.md', edited))

    expect(await restoreMemory(dir)).toMatchObject({ ok: true, left: [] })
    expect(await read(dir, 'decisions.md')).toContain('a note typed by hand')
    expect(everKept(dir, 'decisions.md', edited)).toBe(true)
  })

  it('a restore of another instance makes this one wait its turn, unless it died', async () => {
    const { dir } = await newRepo()
    const was = await memory(dir)
    await fs.rm(dir, { recursive: true })
    const lock = path.join(historyDirFor(dir), 'harnu-restore.lock')

    await fs.writeFile(lock, `${process.ppid}\n`)
    expect(await restoreMemory(dir)).toEqual({ ok: false, why: 'busy' })
    await expect(fs.stat(dir)).rejects.toThrow('ENOENT')

    // A process that is not there any more.
    await fs.writeFile(lock, '2147483646\n')
    expect(await restoreMemory(dir)).toMatchObject({ ok: true })
    expect(await contents(dir)).toEqual(was)
    await expect(fs.stat(lock)).rejects.toThrow('ENOENT')
  })

  describe('in another process', () => {
    let built: string
    let driver: string

    beforeAll(async () => {
      built = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-restore-driver-'))
      driver = path.join(built, 'driver.cjs')
      const stub = path.join(built, 'electron.cjs')
      await fs.writeFile(stub, 'exports.app = { getPath: () => process.env.HOME }\n')
      const restore = path.resolve(__dirname, '../src/main/memory-history-restore.ts')
      buildSync({
        stdin: {
          contents: `
            import { restoreMemory } from ${JSON.stringify(restore)}
            restoreMemory(process.argv[2]).then((a) => process.stdout.write(JSON.stringify(a)))
          `,
          resolveDir: path.resolve(__dirname, '..'),
          loader: 'ts'
        },
        // Dies, as a killed app would, before its n-th step: a git command or a change of a file.
        banner: {
          js: `
            const __cp = require('node:child_process')
            const __util = require('node:util')
            const __fs = require('node:fs').promises
            let __n = 0
            const __step = () => {
              if (++__n === Number(process.env.KILL_AT || 0)) process.kill(process.pid, 'SIGKILL')
            }
            const __exec = __cp.execFile
            const __custom = __exec[__util.promisify.custom]
            __cp.execFile = function (...a) { __step(); return __exec.apply(this, a) }
            __cp.execFile[__util.promisify.custom] = (...a) => { __step(); return __custom(...a) }
            for (const name of ['writeFile', 'rename', 'link', 'unlink', 'mkdir', 'rmdir', 'symlink']) {
              const real = __fs[name]
              __fs[name] = (...a) => { __step(); return real(...a) }
            }
          `
        },
        bundle: true,
        platform: 'node',
        format: 'cjs',
        outfile: driver,
        alias: { electron: stub },
        loader: { '.md': 'text' },
        logLevel: 'error'
      })
    })

    const run = (dir: string, killAt = 0): Promise<{ killed: boolean; stdout: string }> =>
      new Promise((resolve, reject) => {
        execFile(
          process.execPath,
          [driver, dir],
          { env: { ...process.env, KILL_AT: String(killAt) } },
          (err, stdout, stderr) => {
            const signal = (err as { signal?: string } | null)?.signal
            if (err && signal !== 'SIGKILL') reject(new Error(`${err.message}\n${stderr}`))
            else resolve({ killed: signal === 'SIGKILL', stdout })
          }
        )
      })

    /** Every lock of the history, as old as one a dead process left. */
    async function ageLocks(at: string): Promise<void> {
      const long = new Date(Date.now() - 6 * 60_000)
      for (const name of await fs.readdir(at, { recursive: true })) {
        if (name.endsWith('.lock')) await fs.utimes(path.join(at, name), long, long)
      }
    }

    /** A memory lost and started again, and its history. */
    async function lost(): Promise<{
      dir: string
      check: () => Promise<void>
      reset: () => Promise<void>
    }> {
      const { dir } = await newRepo()
      const was = await memory(dir)
      const old = await read(dir, 'decisions.md')
      await fs.rm(dir, { recursive: true })
      await decide(dir, '## After the loss\nInvented.')
      const history = historyDirFor(dir)
      const keptAt = path.join(root, 'kept')
      await fs.cp(dir, path.join(keptAt, 'memory'), { recursive: true })
      await fs.cp(history, path.join(keptAt, 'history'), { recursive: true })
      return {
        dir,
        reset: async () => {
          await fs.rm(dir, { recursive: true, force: true })
          await fs.rm(history, { recursive: true, force: true })
          await fs.cp(path.join(keptAt, 'memory'), dir, { recursive: true })
          await fs.cp(path.join(keptAt, 'history'), history, { recursive: true })
        },
        check: async () => {
          const now = await contents(dir)
          for (const [page, bytes] of Object.entries(was)) {
            if (page !== 'decisions.md') expect(now[page], page).toBe(bytes)
          }
          const decisions = await read(dir, 'decisions.md')
          expect(decisions.startsWith(old)).toBe(true)
          expect(decisions.split('After the loss').length - 1).toBe(1)
          expect(decisions.split('Poll every').length - 1).toBe(1)
          expect(Object.keys(now).filter((p) => p.endsWith('.tmp'))).toEqual([])
        }
      }
    }

    it('two instances restoring the same memory', async () => {
      const at = await lost()
      const answers = await Promise.all([run(at.dir), run(at.dir)])
      for (const { stdout } of answers) {
        const answer = JSON.parse(stdout)
        expect(answer.ok || answer.why === 'busy', stdout).toBe(true)
      }
      await at.check()
    }, 120_000)

    it('killed at every step, a restore is finished by the next one', async () => {
      const at = await lost()
      let step = 1
      for (; step < 400; step++) {
        await at.reset()
        const { killed } = await run(at.dir, step)
        if (!killed) break
        await ageLocks(historyDirFor(at.dir))
        const next = await restoreMemory(at.dir)
        expect(next, `killed at step ${step}`).toMatchObject({ ok: true, left: [] })
        // A temporary file a killed write left is no page: the next write of the folder sweeps it.
        for (const name of await fs.readdir(at.dir, { recursive: true })) {
          if (name.endsWith('.tmp')) await fs.rm(path.join(at.dir, name))
        }
        await at.check()
      }
      expect(step, 'the restore has many steps').toBeGreaterThan(20)
      await at.check()
    }, 480_000)
  })
})

// ---- The list ---------------------------------------------------------------------------------

describe('the history list', () => {
  it('newest first, 100 a page, and a page of its own on request', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    for (let i = 0; i < 120; i++) await put(dir, `pages/concept-${i}.md`, `page ${i}\n`)
    expect(await snapshotMemory(dir)).toBe('committed')
    await put(dir, 'pages/concept-7.md', 'changed\n')
    await snapshotMemory(dir)
    await fs.rm(path.join(dir, 'pages/concept-8.md'))
    // The list takes a snapshot first, so that what was just done is in it.
    const first = await listHistory(dir)
    expect(first.rows).toHaveLength(100)
    expect(first.rows.slice(0, 2)).toEqual([
      expect.objectContaining({ page: 'pages/concept-8.md', change: 'removed' }),
      expect.objectContaining({ page: 'pages/concept-7.md', change: 'changed' })
    ])
    expect(first.rows[0].commit).toBe(head(dir))
    expect(first.rows[0].at).toBeGreaterThan(Date.parse('2026-01-01'))
    expect(first.next).not.toBeNull()

    // A change made while the next page is asked for moves nothing in it.
    await put(dir, 'hot.md', 'later\n')
    await snapshotMemory(dir)
    const second = await listHistory(dir, { cursor: first.next! })
    expect(second.next).toBeNull()
    const all = [...first.rows, ...second.rows]
    // 120 pages, the two seeds, one change and one removal.
    expect(all).toHaveLength(124)
    expect(new Set(all.map((r) => `${r.commit} ${r.page}`)).size).toBe(124)

    const one = await listHistory(dir, { page: 'pages/concept-7.md' })
    expect(one.rows.map((r) => r.change)).toEqual(['changed', 'added'])
    expect(await listHistory(dir, { cursor: 'HEAD:0' })).toEqual({ rows: [], next: null })
  })
})

// ---- The doors --------------------------------------------------------------------------------

describe('the IPC doors', () => {
  const ask = (channel: string, args: unknown): Promise<unknown> =>
    Promise.resolve(app.handlers.get(channel)!(null, args))

  it('answer in facts for a known folder and the global memory, and refuse any other', async () => {
    registerMemoryHistoryHandlers()
    const { repo, dir } = await newRepo()
    await memory(dir)
    const [, second] = await versions(dir, PAGE, [ONE, TWO])
    await put(
      app.userData,
      'projects.json',
      JSON.stringify({ version: 1, projects: [{ path: repo, addedAt: NOW }] })
    )
    const at = { folder: repo }

    expect(await ask('memoryHistory:status', at)).toMatchObject({
      ok: true,
      status: { held: [], projectKnown: true }
    })
    expect(await ask('memoryHistory:list', { ...at, page: PAGE })).toMatchObject({
      ok: true,
      rows: [{ page: PAGE }, { page: PAGE }, { page: PAGE }],
      next: null
    })
    await fs.rm(path.join(repo, '.git'), { recursive: true })
    expect(
      await ask('memoryHistory:restorePage', { ...at, commit: second, page: PAGE })
    ).toMatchObject({ why: 'confirm', source: { projectKnown: false, checkout: repo } })
    await fs.rm(path.join(dir, 'assets/shot.png'))
    await fs.rm(path.join(dir, 'notes/latin.md'))
    await fs.rm(path.join(dir, 'roadmap/T1-card.md'))
    await fs.rm(path.join(dir, 'sessions/2026-11-01-abcd1234.md'))
    await fs.rm(path.join(dir, 'hot.md'))
    // Without the token of what was shown, nothing is accepted: the answer shows it.
    const shown = (await ask('memoryHistory:acceptRemoval', at)) as {
      token: string
      would: { path: string; what: string }[]
    }
    expect(shown).toMatchObject({ ok: false, why: 'confirm' })
    expect(shown.would).toContainEqual({ path: 'hot.md', what: 'missing' })
    expect(await ask('memoryHistory:status', at)).toMatchObject({
      status: { heldToken: shown.token }
    })
    expect(await ask('memoryHistory:acceptRemoval', { ...at, token: shown.token })).toEqual({
      ok: true,
      outcome: 'committed'
    })
    expect(await ask('memoryHistory:restoreMemory', at)).toEqual({
      ok: true,
      written: [],
      left: []
    })
    expect(await ask('memoryHistory:list', { folder: 'global' })).toMatchObject({ ok: false })
    expect(await ask('memoryHistory:list', { global: true })).toEqual({
      ok: true,
      rows: [],
      next: null
    })
    for (const channel of ['status', 'list', 'restorePage', 'restoreMemory', 'acceptRemoval']) {
      expect(await ask(`memoryHistory:${channel}`, { folder: root }), channel).toEqual({
        ok: false,
        why: 'outside-roots'
      })
    }
  })
})

// ---- Disk -------------------------------------------------------------------------------------

describe('packing the history', () => {
  const run =
    (dir: string) =>
    (args: string[]): Promise<string> =>
      Promise.resolve(hgit(dir, ...args))

  const loose = (dir: string): number =>
    Number(/^count: (\d+)/m.exec(hgit(dir, 'count-objects', '-v'))![1])

  it('by the size of what is loose, not by the number of objects', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await versions(dir, PAGE, [ONE, TWO, THREE])
    const before = loose(dir)
    expect(before).toBeGreaterThan(10)

    await packHistory(historyDirFor(dir), run(dir), 1024 * 1024)
    expect(loose(dir)).toBe(before)
    await packHistory(historyDirFor(dir), run(dir), 4)
    expect(loose(dir)).toBe(0)
    hgit(dir, 'fsck', '--full', '--strict')
  })

  it('a lock left by a restore that died does not stop it', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = loose(dir)
    const lock = path.join(historyDirFor(dir), 'harnu-restore.lock')
    await fs.writeFile(lock, '2147483646\n')

    await packHistory(historyDirFor(dir), run(dir), 4)
    expect(loose(dir)).toBeLessThan(before)
    await expect(fs.stat(lock)).rejects.toThrow('ENOENT')
  })

  it('never while a restore is at work', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = loose(dir)
    await fs.writeFile(path.join(historyDirFor(dir), 'harnu-restore.lock'), `${process.pid}\n`)

    await packHistory(historyDirFor(dir), run(dir), 4)
    expect(loose(dir)).toBe(before)
  })
})

describe('which rows are a restore (D-S-4)', () => {
  it('marks the rows of the pages a restore wrote, and no other', async () => {
    const { dir } = await newRepo()
    await versions(dir, 'pages/concept.md', ['good\n', 'bad\n'])
    const [change] = (await listHistory(dir)).rows
    expect(await restorePage(dir, { commit: change.commit, page: change.page })).toMatchObject({
      ok: true,
      written: true
    })
    const { rows } = await listHistory(dir)
    expect(rows.map((r) => r.restored ?? false)).toEqual([true, ...rows.slice(1).map(() => false)])
    expect(rows[0].page).toBe('pages/concept.md')
  })
})
