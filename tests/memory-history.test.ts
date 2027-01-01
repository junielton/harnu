/**
 * Memory chapter 6 D-S-2 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, "Where the history
 * lives" and S-2, AC-3 to AC-7): every memory has a history in a git directory outside it. Real git
 * and real files, all of it invented, under a fake home: the history of a test is never the
 * operator's.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants as fsConstants,
  lstatSync,
  promises as fs,
  realpathSync,
  rmSync,
  symlinkSync
} from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { buildSync } from 'esbuild'

const app = vi.hoisted(() => ({ userData: '' }))
vi.mock('electron', () => ({
  app: { getPath: (): string => app.userData, isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
// Passes through: two tests look at what git is asked for, or act in the middle of a run.
vi.mock('../src/main/spawn-runner', async (original) => {
  const real = await original<typeof import('../src/main/spawn-runner')>()
  return { ...real, runFile: vi.fn(real.runFile) }
})

import {
  appendMemoryEntry,
  ensureScaffold,
  resolveMemoryLocation
} from '../src/main/mcp/memory-store'
import { globalRoot, proposeGlobalPage, acceptProposal } from '../src/main/mcp/memory-global-store'
import { createCardFile, deleteCardFile, writeCardFields } from '../src/main/roadmap-ipc'
import {
  acceptRemoval,
  BATCH,
  historyDirFor,
  historyStatus,
  snapshotMemory
} from '../src/main/mcp/memory-history-core'
import {
  memoryHistoryIdle,
  quitMemoryHistory,
  registerMemoryHistory
} from '../src/main/memory-history'
import { trackedMemoryLink } from '../src/main/mcp/memory-folder-link'
import { centralMemoryFolderName } from '../src/main/mcp/memory-core'
import { runFile } from '../src/main/spawn-runner'
import { noteMemoryWrite } from '../src/main/mcp/memory-write-note'
import { realTmpdir } from './helpers/tmp'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const NOW = Date.parse('2026-11-02T10:00:00Z')
const HOME_KEYS = ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME'] as const
const realEnv = Object.fromEntries(HOME_KEYS.map((k) => [k, process.env[k]]))

let root: string
let home: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-history-'))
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
  await quitMemoryHistory()
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const key of HOME_KEYS) {
    if (realEnv[key] === undefined) delete process.env[key]
    else process.env[key] = realEnv[key]
  }
  await fs.rm(root, { recursive: true, force: true })
})

// ---- the test's own git, deaf to the machine's set-up and to what a test puts in the env ------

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

const tracked = (memoryDir: string): string[] =>
  hgit(memoryDir, 'ls-tree', '-r', '-z', '--name-only', 'HEAD').split('\0').filter(Boolean)

const commits = (memoryDir: string): number =>
  Number(hgit(memoryDir, 'rev-list', '--count', 'HEAD'))

const kept = (memoryDir: string, page: string): string => hgit(memoryDir, 'show', `HEAD:${page}`)

/** The last version history ever had of a page, wherever it is now. */
function lastKept(memoryDir: string, page: string): string {
  const last = hgit(
    memoryDir,
    'log',
    '-1',
    '--format=%H',
    '--diff-filter=AM',
    'HEAD',
    '--',
    page
  ).trim()
  expect(last, `${page} is in history`).not.toBe('')
  return hgit(memoryDir, 'show', `${last}:${page}`)
}

async function put(dir: string, page: string, body: string): Promise<void> {
  const file = path.join(dir, page)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, body)
}

const read = (dir: string, page: string): Promise<string> =>
  fs.readFile(path.join(dir, page), 'utf8')

/** A repository with a commit, its `.harnu/` ignored as in a real project. */
async function newRepo(name = 'project'): Promise<{ repo: string; dir: string }> {
  const repo = path.join(root, name)
  await fs.mkdir(repo)
  git(repo, 'init', '-q')
  await put(repo, '.gitignore', '.harnu/\n')
  await put(repo, 'code.txt', 'code\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-qm', 'first')
  return { repo, dir: path.join(repo, '.harnu', 'memory') }
}

const entries = (n: number): string =>
  Array.from({ length: n }, (_, i) => `## Entry ${i}\nInvented decision number ${i}.\n`).join('\n')

/** A memory of exactly `total` pages: `hot`, `decisions` and `total - 2` pages of their own. */
async function fill(dir: string, total: number): Promise<Map<string, string>> {
  await ensureScaffold(dir, NOW)
  const pages = new Map<string, string>()
  pages.set('hot.md', `# hot\n${entries(12)}`)
  pages.set('decisions.md', `# decisions\n${entries(30)}`)
  for (let i = 0; i < total - 2; i++) pages.set(`pages/concept-${i}.md`, `# Concept ${i}\n`)
  await Promise.all([...pages].map(([page, body]) => put(dir, page, body)))
  return pages
}

// ---- AC-3 ---------------------------------------------------------------------------------------

/** Let a delay of `ms` pass and wait for the snapshot it started. */
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await memoryHistoryIdle()
}

const fakeTimers = (): void => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
}

describe('AC-3', () => {
  it('every writer is kept', async () => {
    const { repo, dir } = await newRepo()
    await put(dir, 'pages/concept-old.md', 'there before Harnu looked\n')
    const objects = git(repo, 'count-objects', '-v')

    fakeTimers()
    await registerMemoryHistory()

    // An existing memory, on first resolve.
    const { memoryDir } = await resolveMemoryLocation(repo)
    expect(memoryDir).toBe(dir)
    await pass(0)
    expect(kept(dir, 'pages/concept-old.md')).toBe('there before Harnu looked\n')

    // An append, 2 s later and not before.
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Poll every minute',
      author: 'agent',
      now: NOW
    })
    await pass(1999)
    expect(tracked(dir)).not.toContain('decisions.md')
    await pass(1)
    expect(kept(dir, 'decisions.md')).toContain('## Poll every minute')

    // A card field write, then its removal.
    await createCardFile(repo, 'T1-card', '---\nid: T1\nstatus: backlog\n---\nbody\n')
    await writeCardFields(repo, 'T1-card', { status: 'ready' })
    await pass(2000)
    expect(kept(dir, 'roadmap/T1-card.md')).toContain('status: ready')
    await deleteCardFile(repo, 'T1-card')
    await pass(2000)
    expect(tracked(dir)).not.toContain('roadmap/T1-card.md')
    expect(lastKept(dir, 'roadmap/T1-card.md')).toContain('status: ready')

    // A global page write has a history of its own.
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'pages/rule-tidy',
      entry: 'Keep it tidy.',
      title: 'Tidy',
      evidence: ['[[decisions]]'],
      author: 'agent',
      now: NOW
    })
    const global = globalRoot()
    const proposed = await proposeGlobalPage(global, {
      memoryDir: dir,
      checkout: repo,
      page: 'pages/rule-tidy',
      proposedBy: 'agent',
      now: new Date(NOW)
    })
    expect(proposed).toMatchObject({ ok: true })
    if (!proposed.ok) return
    expect(await acceptProposal(global, proposed.proposalId, { now: new Date(NOW) })).toMatchObject(
      { ok: true }
    )
    await pass(2000)
    expect(historyDirFor(global)).not.toBe(historyDirFor(dir))
    expect(tracked(global).filter((p) => p.startsWith('rules/'))).toHaveLength(1)

    // A hand edit, at the 10-minute sweep.
    await put(dir, 'hot.md', 'edited by hand\n')
    await pass(2000)
    expect(kept(dir, 'hot.md')).not.toBe('edited by hand\n')
    await pass(10 * 60_000)
    expect(kept(dir, 'hot.md')).toBe('edited by hand\n')

    // Neither `index.md` nor the search index is kept.
    expect(tracked(dir)).not.toContain('index.md')

    // The project's own repository knows nothing of it.
    expect(git(repo, 'status', '--porcelain').trim()).toBe('')
    expect(git(repo, 'count-objects', '-v')).toBe(objects)
    await expect(fs.stat(path.join(dir, '.git'))).rejects.toThrow('ENOENT')
    expect(historyDirFor(dir)).toBe(
      path.join(home, '.harnu', 'history', `${centralMemoryFolderName(repo)}.git`)
    )
  })

  it('pinned folders and the global root are kept at app start', async () => {
    const { repo, dir } = await newRepo()
    await put(dir, 'hot.md', 'pinned\n')
    await put(globalRoot(), 'rules/one.md', 'global\n')
    await put(
      path.join(root, 'userData'),
      'projects.json',
      JSON.stringify({
        version: 1,
        projects: [
          { path: repo, addedAt: NOW },
          { path: path.join(root, 'gone'), addedAt: NOW }
        ]
      })
    )

    fakeTimers()
    await registerMemoryHistory()
    await pass(0)

    expect(kept(dir, 'hot.md')).toBe('pinned\n')
    expect(kept(globalRoot(), 'rules/one.md')).toBe('global\n')
    // A folder with no memory gets no history.
    expect(await fs.readdir(path.join(home, '.harnu', 'history'))).toHaveLength(2)
  })

  it('a write still waiting is kept at quit', async () => {
    const { dir } = await newRepo()
    fakeTimers()
    await registerMemoryHistory()
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Just before quitting',
      author: 'agent',
      now: NOW
    })

    await quitMemoryHistory()

    expect(kept(dir, 'decisions.md')).toContain('## Just before quitting')
  })

  it('moving the memory between in-project and central storage keeps one history', async () => {
    const { repo, dir } = await newRepo()
    await fill(dir, 5)
    expect(await snapshotMemory(dir)).toBe('committed')
    const central = path.join(root, 'central', centralMemoryFolderName(repo))
    await fs.mkdir(path.dirname(central))
    await fs.rename(dir, central)

    expect(historyDirFor(central)).toBe(historyDirFor(dir))
    expect(await snapshotMemory(central)).toBe('unchanged')
    await put(central, 'hot.md', `# hot\n${entries(12)}moved\n`)
    expect(await snapshotMemory(central)).toBe('committed')
    expect(commits(central)).toBe(2)
  })
})

// ---- AC-4 ---------------------------------------------------------------------------------------

describe('AC-4', () => {
  it('the user git setup cannot reach it', async () => {
    const { repo, dir } = await newRepo()
    const objects = git(repo, 'count-objects', '-v')
    const hooks = path.join(root, 'hooks')
    for (const hook of ['pre-commit', 'commit-msg', 'reference-transaction', 'post-index-change']) {
      await put(hooks, hook, '#!/bin/sh\nexit 1\n')
      await fs.chmod(path.join(hooks, hook), 0o755)
    }
    await put(
      home,
      '.gitconfig',
      `[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /bin/false\n[core]\n\thooksPath = ${hooks}\n` +
        `\tautocrlf = true\n[filter "eat"]\n\tclean = false\n\trequired = true\n`
    )
    await put(home, '.config/git/ignore', '*.md\n')
    await put(home, '.config/git/attributes', '*.md filter=eat\n')

    const pages = new Map([
      ['hot.md', 'line one\r\nline two\r\n'],
      ['decisions.md', 'unix\nends\n'],
      ['pages/concept-a.md', 'a\n'],
      ['assets/shot.png', 'not really\r\n']
    ])
    for (const [page, body] of pages) await put(dir, page, body)
    // The memory's own ignore and attribute files are content like any other.
    await put(dir, '.gitignore', '*.md\n')
    await put(dir, '.gitattributes', '* text eol=crlf filter=eat\n')
    git(dir, 'init', '-q', 'nested')
    await put(dir, 'nested/note.md', 'in a repository with no commit\n')
    await put(dir, 'assets/huge.bin', 'x'.repeat(21 * 1024 * 1024))
    await put(dir, '.index/search.json', '{}')
    await put(dir, 'index.md', 'built by Harnu\n')
    await put(dir, 'pages/.concept-a.md.7.tmp', 'half a write')

    const set = {
      GIT_DIR: path.join(repo, '.git'),
      GIT_WORK_TREE: repo,
      GIT_INDEX_FILE: path.join(repo, '.git', 'index'),
      GIT_OBJECT_DIRECTORY: path.join(repo, '.git', 'objects')
    }
    Object.assign(process.env, set)
    try {
      expect(await snapshotMemory(dir)).toBe('committed')
    } finally {
      for (const key of Object.keys(set)) delete process.env[key]
    }

    expect(tracked(dir).sort()).toEqual([...pages.keys(), '.gitattributes', '.gitignore'].sort())
    for (const [page, body] of pages) expect(kept(dir, page), page).toBe(body)
    expect((await historyStatus(dir)).leftOut).toEqual(
      expect.arrayContaining([
        { path: 'assets/huge.bin', why: 'too-big' },
        { path: 'nested', why: 'nested-repo' }
      ])
    )
    expect(git(repo, 'count-objects', '-v')).toBe(objects)
    expect(git(repo, 'status', '--porcelain').trim()).toBe('')
  })

  it('without git the history is off and says so', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'x\n')
    const at = process.env.PATH
    process.env.PATH = path.join(root, 'nowhere')
    try {
      expect(await snapshotMemory(dir)).toBe('off')
      expect((await historyStatus(dir)).enabled).toBe(false)
    } finally {
      process.env.PATH = at
    }
    expect(await snapshotMemory(dir)).toBe('committed')
    expect((await historyStatus(dir)).enabled).toBe(true)
  })

  it('a failed snapshot is told, and the next good one clears it', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'x\n')
    await snapshotMemory(dir)
    const objects = path.join(historyDirFor(dir), 'objects')
    await fs.rename(objects, `${objects}.away`)
    await fs.writeFile(objects, 'not a directory')
    await put(dir, 'hot.md', 'changed\n')

    expect(await snapshotMemory(dir)).toBe('failed')
    expect((await historyStatus(dir)).lastFailure?.message).toBeTruthy()

    await fs.rm(objects)
    await fs.rename(`${objects}.away`, objects)
    expect(await snapshotMemory(dir)).toBe('committed')
    expect((await historyStatus(dir)).lastFailure).toBeNull()
    expect((await historyStatus(dir)).lastSnapshotAt).toBeGreaterThan(0)
  })
})

// ---- AC-5 ---------------------------------------------------------------------------------------

describe('AC-5', () => {
  it('a lost folder does not empty the history', async () => {
    for (const total of [10, 200]) {
      for (const how of ['rm', 'git clean', 'rm, seen missing'] as const) {
        const label = `${total} pages, ${how}`
        const { repo, dir } = await newRepo(`lost-${total}-${how.replace(/\W+/g, '-')}`)
        const pages = await fill(dir, total)
        expect(await snapshotMemory(dir), label).toBe('committed')

        if (how === 'git clean') git(repo, 'clean', '-xdfq')
        else await fs.rm(dir, { recursive: true, force: true })
        await expect(fs.stat(dir)).rejects.toThrow('ENOENT')
        if (how === 'rm, seen missing') {
          expect(await snapshotMemory(dir), label).toBe('missing')
          const gone = await historyStatus(dir)
          expect(gone.folderMissing, label).toBe(true)
          expect(gone.held.filter((h) => h.why === 'missing')).toHaveLength(total)
          await expect(fs.stat(dir), 'never made by the history').rejects.toThrow('ENOENT')
        }

        await ensureScaffold(dir, NOW)
        await snapshotMemory(dir)
        await snapshotMemory(dir)

        expect(tracked(dir).sort(), label).toEqual([...pages.keys()].sort())
        const status = await historyStatus(dir)
        expect(status.folderMissing).toBe(false)
        const held = new Map(status.held.map((h) => [h.path, h]))
        expect(held.size, label).toBe(total)
        for (const page of pages.keys()) {
          const isSeeded = page === 'hot.md' || page === 'decisions.md'
          expect(held.get(page)?.why, page).toBe(isSeeded ? 'emptied' : 'missing')
          // Each held page says where its content is.
          if (page === 'pages/concept-0.md' || isSeeded) {
            expect(hgit(dir, 'show', `${held.get(page)!.commit}:${page}`)).toBe(pages.get(page))
          }
        }
        expect(status.pages).toBe(total)
      }

      // Removing 40% of the pages one by one is committed, and each is still in history.
      const { dir } = await newRepo(`pruned-${total}`)
      const pages = await fill(dir, total)
      await snapshotMemory(dir)
      const gone = [...pages.keys()].filter((p) => p.startsWith('pages/'))
      for (const page of gone.slice(0, Math.floor(total * 0.4))) {
        await fs.unlink(path.join(dir, page))
        expect(await snapshotMemory(dir), page).toBe('committed')
        expect(tracked(dir), page).not.toContain(page)
      }
      for (const page of gone.slice(0, Math.floor(total * 0.4))) {
        expect(lastKept(dir, page)).toBe(pages.get(page))
      }
      expect((await historyStatus(dir)).held).toEqual([])
    }
  }, 120_000)

  it('more than half of the pages at once is held, and a later run still holds it', async () => {
    const { dir } = await newRepo()
    await fill(dir, 6)
    await snapshotMemory(dir)
    for (const i of [0, 1, 2, 3]) await fs.unlink(path.join(dir, `pages/concept-${i}.md`))
    await put(dir, 'pages/concept-new.md', '# new\n')

    expect(await snapshotMemory(dir)).toBe('committed')
    expect(tracked(dir)).toContain('pages/concept-0.md')
    expect(tracked(dir)).toContain('pages/concept-new.md')
    await snapshotMemory(dir)
    expect(tracked(dir)).toContain('pages/concept-0.md')
    expect((await historyStatus(dir)).held.map((h) => h.path).sort()).toEqual(
      [0, 1, 2, 3].map((i) => `pages/concept-${i}.md`)
    )

    // A page that comes back is no longer held.
    await put(dir, 'pages/concept-0.md', '# Concept 0\n')
    await snapshotMemory(dir)
    expect((await historyStatus(dir)).held.map((h) => h.path)).not.toContain('pages/concept-0.md')

    expect(await acceptRemoval(dir)).toBe('committed')
    expect(tracked(dir)).not.toContain('pages/concept-1.md')
    expect(lastKept(dir, 'pages/concept-1.md')).toBe('# Concept 1\n')
    expect((await historyStatus(dir)).held).toEqual([])
  })

  it('removal of a whole lost folder can be accepted', async () => {
    const { dir } = await newRepo()
    await fill(dir, 6)
    await snapshotMemory(dir)
    await fs.rm(dir, { recursive: true })
    await snapshotMemory(dir)

    expect(await acceptRemoval(dir)).toBe('committed')

    expect(tracked(dir)).toEqual([])
    expect(lastKept(dir, 'pages/concept-0.md')).toBe('# Concept 0\n')
    expect(await historyStatus(dir)).toMatchObject({ held: [], pages: 0, folderMissing: true })
    await expect(fs.stat(dir)).rejects.toThrow('ENOENT')
  })

  it('an emptied decisions or hot page holds the removals made with it', async () => {
    for (const page of ['hot.md', 'decisions.md']) {
      const { dir } = await newRepo(`emptied-${page}`)
      const pages = await fill(dir, 8)
      await snapshotMemory(dir)

      // `hot.md` is rewritten whole: only no text at all empties it.
      const gutted = page === 'hot.md' ? '' : 'cut\n'
      await put(dir, page, gutted)
      await fs.unlink(path.join(dir, 'pages/concept-0.md'))
      await snapshotMemory(dir)

      // Changes are still committed, removals are not.
      expect(kept(dir, page)).toBe(gutted)
      expect(tracked(dir)).toContain('pages/concept-0.md')
      let held = (await historyStatus(dir)).held
      expect(held.map((h) => `${h.path} ${h.why}`).sort()).toEqual(
        [`${page} emptied`, 'pages/concept-0.md missing'].sort()
      )
      const emptied = held.find((h) => h.path === page)!
      expect(hgit(dir, 'show', `${emptied.commit}:${page}`)).toBe(pages.get(page))

      // Gutted again, the good version is still the one named.
      await put(dir, page, page === 'hot.md' ? '\n' : 'cut\nagain\n')
      await snapshotMemory(dir)
      held = (await historyStatus(dir)).held
      expect(held.find((h) => h.path === page)?.commit).toBe(emptied.commit)

      // Its old text back, it is held no more.
      await put(dir, page, `${pages.get(page)}and more\n`)
      await snapshotMemory(dir)
      expect((await historyStatus(dir)).held.map((h) => h.path)).toEqual(['pages/concept-0.md'])
    }
  })

  it('a young decisions page started again after a loss is held, a superseded entry is not', async () => {
    const decide = (dir: string, entry: string, supersedes?: string) =>
      appendMemoryEntry({
        memoryDir: dir,
        page: 'decisions',
        entry,
        author: 'agent',
        now: NOW,
        ...(supersedes ? { supersedes } : {})
      })

    // Replacing the only entry edits its own line: the page is the same page.
    const kept = (await newRepo('superseded')).dir
    const first = await decide(kept, '## Poll\nEvery minute.')
    if (!first.ok) throw new Error(first.detail)
    await snapshotMemory(kept)
    await decide(kept, '## Wake\nOn events instead.', first.entryId)
    await snapshotMemory(kept)
    expect((await historyStatus(kept)).held).toEqual([])

    // One decision, lost, then one new one of the same form: the new page is not even smaller.
    const { dir } = await newRepo('young')
    await decide(dir, '## Poll\n**Why:**\nEvery minute.')
    await snapshotMemory(dir)
    const before = await read(dir, 'decisions.md')
    await fs.rm(dir, { recursive: true })
    await decide(dir, `## Other\n**Why:**\n${'A later choice, made after the loss.\n'.repeat(8)}`)
    await snapshotMemory(dir)

    const held = (await historyStatus(dir)).held.find((h) => h.path === 'decisions.md')
    expect(held?.why).toBe('emptied')
    expect(hgit(dir, 'show', `${held!.commit}:decisions.md`)).toBe(before)
  })

  it('a move with the same content is not a removal', async () => {
    const { dir } = await newRepo()
    await fill(dir, 6)
    await snapshotMemory(dir)
    await fs.mkdir(path.join(dir, 'archive'))
    for (const i of [0, 1, 2, 3]) {
      await fs.rename(
        path.join(dir, `pages/concept-${i}.md`),
        path.join(dir, `archive/concept-${i}.md`)
      )
    }

    await snapshotMemory(dir)

    expect(tracked(dir)).not.toContain('pages/concept-0.md')
    expect(tracked(dir)).toContain('archive/concept-0.md')
    expect((await historyStatus(dir)).held).toEqual([])
  })

  it('a memory renamed away and a new one in its place loses no version', async () => {
    const { repo, dir } = await newRepo()
    const pages = await fill(dir, 6)
    await snapshotMemory(dir)
    const first = hgit(dir, 'rev-parse', 'HEAD').trim()
    await fs.rename(repo, `${repo}-old`)
    await fs.mkdir(dir, { recursive: true })
    await put(dir, 'hot.md', 'another project\n')

    await snapshotMemory(dir)

    for (const [page, body] of pages) {
      expect(hgit(dir, 'show', `${first}:${page}`), page).toBe(body)
    }
    expect(tracked(dir)).toContain('pages/concept-0.md')
    expect(kept(dir, 'pages/concept-0.md')).toBe(pages.get('pages/concept-0.md'))
  })
})

// ---- AC-6 ---------------------------------------------------------------------------------------

describe('AC-6', () => {
  let driver: string
  let built: string

  beforeAll(async () => {
    built = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-history-driver-'))
    driver = path.join(built, 'driver.cjs')
    const stub = path.join(built, 'electron.cjs')
    await fs.writeFile(stub, 'exports.app = { getPath: () => process.env.HOME }\n')
    const core = path.resolve(__dirname, '../src/main/mcp/memory-history-core.ts')
    buildSync({
      stdin: {
        contents: `
          import { promises as fs } from 'node:fs'
          import * as path from 'node:path'
          import { snapshotMemory } from ${JSON.stringify(core)}
          const [dir, who] = process.argv.slice(2)
          async function main() {
            let outcomes = []
            for (let i = 0; i < 50; i++) {
              await fs.writeFile(path.join(dir, who + '.md'), who + ' write ' + i + '\\n')
              await fs.writeFile(path.join(dir, 'shared.md'), who + ' shared ' + i + '\\n')
              outcomes.push(await snapshotMemory(dir))
            }
            // What the app does with a run that found the other one at work: it tries again.
            for (let i = 0; i < 400 && (await snapshotMemory(dir)) === 'busy'; i++) {
              await new Promise((r) => setTimeout(r, 25))
            }
            process.stdout.write(JSON.stringify(outcomes))
          }
          main()
        `,
        resolveDir: path.resolve(__dirname, '..'),
        loader: 'ts'
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: driver,
      alias: { electron: stub },
      // The store's import graph reaches documents that Vite imports as text.
      loader: { '.md': 'text' },
      logLevel: 'error'
    })
  })

  it('two instances', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'start\n')
    await snapshotMemory(dir)

    const run = (who: string): Promise<{ stdout: string }> =>
      promisify(execFile)(process.execPath, [driver, dir, who], { env: process.env })
    const [one, two] = await Promise.all([run('one'), run('two')])

    const outcomes: string[] = [...JSON.parse(one.stdout), ...JSON.parse(two.stdout)]
    expect(outcomes).toHaveLength(100)
    expect(outcomes.filter((o) => o === 'failed' || o === 'off')).toEqual([])
    expect(outcomes).toContain('committed')
    hgit(dir, 'fsck', '--full', '--strict')
    for (const page of await fs.readdir(dir)) {
      if (page === 'sessions' || page === 'index.md') continue
      expect(kept(dir, page), page).toBe(await read(dir, page))
    }
  }, 120_000)

  it('another instance at work skips the run, and a lock left by a dead one is removed', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'one\n')
    await snapshotMemory(dir)
    const at = historyDirFor(dir)
    const long = new Date(Date.now() - 6 * 60_000)
    for (const lock of ['harnu.lock', 'index.lock', 'HEAD.lock', 'refs/heads/history.lock']) {
      await put(dir, 'hot.md', `${lock}\n`)
      await put(at, lock, 'held')
      expect(await snapshotMemory(dir), `${lock}, young`).toBe('busy')
      expect((await historyStatus(dir)).lastFailure, lock).toBeNull()

      await fs.utimes(path.join(at, lock), long, long)
      expect(await snapshotMemory(dir), `${lock}, old`).toBe('committed')
      expect(kept(dir, 'hot.md')).toBe(`${lock}\n`)
    }
  })

  it('a removal a dead run had already staged is not committed unseen', async () => {
    const { dir } = await newRepo()
    await fill(dir, 6)
    await snapshotMemory(dir)
    for (const i of [0, 1, 2, 3]) await fs.unlink(path.join(dir, `pages/concept-${i}.md`))
    hgit(dir, '--work-tree', dir, '-c', 'core.bare=false', 'add', '-A')

    await snapshotMemory(dir)

    expect(tracked(dir)).toContain('pages/concept-0.md')
    expect((await historyStatus(dir)).held).toHaveLength(4)
  })
})

// ---- AC-7 ---------------------------------------------------------------------------------------

/** Runs `run` while counting the turns of the event loop: `turn()` says which one is going. */
async function countingTurns<T>(run: (turn: () => number) => Promise<T>): Promise<T> {
  let turns = 0
  let on = true
  const tick = (): void => {
    turns += 1
    if (on) setImmediate(tick)
  }
  setImmediate(tick)
  try {
    return await run(() => turns)
  } finally {
    on = false
  }
}

/**
 * Calls `note` with each path under `dir` that `name` of `fs` is asked for. With `atOnce` the
 * answer is there already, as when all of a batch come in within one poll phase.
 */
function watchPaths(
  name: 'lstat' | 'realpath',
  dir: string,
  note: (at: string) => void,
  atOnce = false
): void {
  const real = (fs[name] as (...args: unknown[]) => Promise<never>).bind(fs)
  const now = (name === 'lstat' ? lstatSync : realpathSync) as unknown as (at: string) => never
  vi.spyOn(fs, name).mockImplementation((...args: unknown[]) => {
    const at = String(args[0])
    if (at.startsWith(`${dir}${path.sep}`)) note(at)
    if (!atOnce) return real(...args)
    return new Promise<never>((resolve) => resolve(now(at)))
  })
}

// How long the stretches take is measured in `tests/perf/memory-history-snapshot.perf.ts`.
describe('AC-7', () => {
  it.each([
    ['as the disk answers', false],
    ['when a whole batch is answered at once', true]
  ])(
    'no stretch on the main process: one batch of paths at most between two turns, %s',
    async (_, atOnce) => {
      const { dir } = await newRepo()
      await ensureScaffold(dir, NOW)
      for (let i = 0; i < 3 * BATCH + 1; i++) await put(dir, `sessions/s-${i}.md`, `digest ${i}\n`)
      for (let i = 0; i < 2 * BATCH; i++) await put(dir, `roadmap/T${i}-card.md`, `card ${i}\n`)

      const asked = { lstat: new Map<number, number>(), realpath: new Map<number, number>() }
      await countingTurns(async (turn) => {
        for (const name of ['lstat', 'realpath'] as const) {
          const count = (): unknown => asked[name].set(turn(), (asked[name].get(turn()) ?? 0) + 1)
          watchPaths(name, dir, count, atOnce)
        }
        await snapshotMemory(dir)
      })

      for (const [name, perTurn] of Object.entries(asked)) {
        const all = [...perTurn.values()]
        const total = all.reduce((sum, n) => sum + n, 0)
        expect(total, name).toBeGreaterThanOrEqual(5 * BATCH)
        expect(Math.max(...all), name).toBeLessThanOrEqual(BATCH)
      }
    }
  )

  it('gives the loop back between the passes over every path', async () => {
    const { dir } = await newRepo()
    await fill(dir, 6)
    await put(dir, 'roadmap/T1-card.md', 'a card\n')
    await snapshotMemory(dir)
    await put(dir, 'roadmap/T1-card.md', 'a changed card\n')

    // From the last file read to the first write of the state there are three passes, none of
    // which reads or writes anything: only the engine can give the loop back there.
    let lastRead = -1
    let firstWrite = -1
    await countingTurns(async (turn) => {
      watchPaths('realpath', dir, () => (lastRead = turn()))
      const write = fs.writeFile.bind(fs)
      vi.spyOn(fs, 'writeFile').mockImplementation((...args) => {
        if (firstWrite < 0 && String(args[0]).includes('harnu-state.json')) firstWrite = turn()
        return write(...args)
      })
      expect(await snapshotMemory(dir)).toBe('committed')
    })

    expect(lastRead).toBeGreaterThanOrEqual(0)
    expect(firstWrite - lastRead).toBeGreaterThanOrEqual(3)
  })

  it('an append returns before git is asked for anything', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    await snapshotMemory(dir)
    fakeTimers()
    await registerMemoryHistory()
    const before = commits(dir)
    vi.mocked(runFile).mockClear()

    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Appended',
      author: 'agent',
      now: NOW
    })

    expect(runFile).not.toHaveBeenCalled()
    expect(commits(dir)).toBe(before)
    await pass(2000)
    expect(runFile).toHaveBeenCalled()
    expect(commits(dir)).toBe(before + 1)
  })
})

// ---- What an ordinary folder can hold (check of 3cf33e6df) --------------------------------------

const noPermissions = process.platform === 'win32' || process.getuid?.() === 0

/** An ordinary edit, a snapshot, and whether it was kept beside whatever else the folder holds. */
async function stillKeeps(dir: string, tag: string): Promise<void> {
  await put(dir, 'pages/concept-after.md', `after ${tag}\n`)
  expect(await snapshotMemory(dir), tag).toBe('committed')
  expect(kept(dir, 'pages/concept-after.md'), tag).toBe(`after ${tag}\n`)
}

const leftOut = async (dir: string): Promise<string[]> =>
  (await historyStatus(dir)).leftOut.map((f) => `${f.path} ${f.why}`).sort()

/** The target a path is kept with, as a link. */
function linkAt(dir: string, page: string): string {
  expect(hgit(dir, 'ls-tree', 'HEAD', '--', page), page).toMatch(/^120000 blob/)
  return kept(dir, page)
}

/** A memory of 6 pages and one card, already in its history. */
async function ready(name: string): Promise<{ repo: string; dir: string }> {
  const at = await newRepo(name)
  await fill(at.dir, 6)
  await put(at.dir, 'roadmap/T1-card.md', 'a card\n')
  expect(await snapshotMemory(at.dir)).toBe('committed')
  return at
}

describe('one bad path never stops the rest', () => {
  /** `from` moved out of the memory, and a link to it left in its place. */
  async function moveOut(dir: string, from: string): Promise<string> {
    const out = path.join(dir, `stash-${from.replace(/\W+/g, '-')}`)
    await fs.rename(path.join(dir, from), out)
    await fs.symlink(out, path.join(dir, from))
    return out
  }

  it('a folder linked elsewhere, and made real again', async () => {
    const { dir } = await ready('linked-away')
    const out = await moveOut(dir, 'roadmap')
    await put(out, 'T2-card.md', 'behind the link\n')
    await stillKeeps(dir, 'linked')
    expect(kept(dir, `${path.basename(out)}/T2-card.md`)).toBe('behind the link\n')
    expect(linkAt(dir, 'roadmap')).toBe(out)

    await fs.unlink(path.join(dir, 'roadmap'))
    await fs.rename(out, path.join(dir, 'roadmap'))
    await put(dir, 'roadmap/T3-card.md', 'real again\n')
    await stillKeeps(dir, 'real again')
    expect(kept(dir, 'roadmap/T3-card.md')).toBe('real again\n')
  })

  it('a file replaced by a folder of its name, and back', async () => {
    const { dir } = await ready('swapped')
    await put(dir, 'notes', 'a file\n')
    await snapshotMemory(dir)
    await fs.unlink(path.join(dir, 'notes'))
    await put(dir, 'notes/one.md', 'one\n')
    await stillKeeps(dir, 'folder')
    expect(kept(dir, 'notes/one.md')).toBe('one\n')

    await fs.rm(path.join(dir, 'notes'), { recursive: true })
    await put(dir, 'notes', 'a file again\n')
    await stillKeeps(dir, 'file')
    expect(kept(dir, 'notes')).toBe('a file again\n')
  })

  it('a repository started inside a folder the history knows does not freeze it', async () => {
    const { dir } = await ready('nested-later')
    git(path.join(dir, 'roadmap'), 'init', '-q')
    await put(dir, 'roadmap/T1-card.md', 'edited after the init\n')
    await put(dir, 'roadmap/T2-card.md', 'a new card\n')
    git(dir, 'init', '-q', 'cloned')
    await put(dir, 'cloned/note.md', 'someone else\n')

    await stillKeeps(dir, 'nested')

    expect(kept(dir, 'roadmap/T1-card.md')).toBe('edited after the init\n')
    expect(kept(dir, 'roadmap/T2-card.md')).toBe('a new card\n')
    expect(tracked(dir)).not.toContain('cloned/note.md')
    expect(await leftOut(dir)).toEqual(['cloned nested-repo'])
  })

  it.skipIf(noPermissions)('an unreadable page or folder is held as it is', async () => {
    const { dir } = await ready('unreadable')
    await put(dir, 'pages/new-locked.md', 'x\n')
    await fs.chmod(path.join(dir, 'pages/new-locked.md'), 0)
    await put(dir, 'pages/concept-0.md', 'changed, then locked\n')
    await fs.chmod(path.join(dir, 'pages/concept-0.md'), 0)
    await fs.chmod(path.join(dir, 'roadmap'), 0)
    try {
      await stillKeeps(dir, 'locked')
      expect(kept(dir, 'pages/concept-0.md')).toBe('# Concept 0\n')
      expect(kept(dir, 'roadmap/T1-card.md')).toBe('a card\n')
      expect(await leftOut(dir)).toEqual([
        'pages/concept-0.md unreadable',
        'pages/new-locked.md unreadable',
        'roadmap unreadable'
      ])
      expect(await acceptRemoval(dir)).not.toBe('failed')
      expect(tracked(dir)).toContain('pages/concept-0.md')
      expect(tracked(dir)).toContain('roadmap/T1-card.md')
    } finally {
      await fs.chmod(path.join(dir, 'roadmap'), 0o755)
      await fs.chmod(path.join(dir, 'pages/concept-0.md'), 0o644)
      await fs.chmod(path.join(dir, 'pages/new-locked.md'), 0o644)
    }

    // Well again, it comes back by itself.
    expect(await snapshotMemory(dir)).toBe('committed')
    expect(kept(dir, 'pages/concept-0.md')).toBe('changed, then locked\n')
    expect(await leftOut(dir)).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('a pipe is left out, never read', async () => {
    const { dir } = await ready('pipe')
    await fs.unlink(path.join(dir, 'pages/concept-0.md'))
    execFileSync('mkfifo', [path.join(dir, 'pages/concept-0.md')])
    execFileSync('mkfifo', [path.join(dir, 'pages/pipe.md')])

    await stillKeeps(dir, 'pipe')

    expect(kept(dir, 'pages/concept-0.md')).toBe('# Concept 0\n')
    expect(await leftOut(dir)).toEqual([
      'pages/concept-0.md not-a-file',
      'pages/pipe.md not-a-file'
    ])
    expect((await historyStatus(dir)).held).toEqual([])
  })

  it('a link inside the memory is kept as a link, and what it leads to where it is', async () => {
    const { dir } = await ready('linked-page')
    const out = path.join(dir, 'stash', 'elsewhere.md')
    await fs.mkdir(path.dirname(out))
    await fs.rename(path.join(dir, 'decisions.md'), out)
    await fs.symlink(out, path.join(dir, 'decisions.md'))
    await fs.symlink(dir, path.join(dir, 'loop'))

    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Through the link',
      author: 'agent',
      now: NOW
    })
    expect(await snapshotMemory(dir)).toBe('committed')
    expect(linkAt(dir, 'decisions.md')).toBe(out)
    expect(linkAt(dir, 'loop')).toBe(dir)
    expect(kept(dir, 'stash/elsewhere.md')).toContain('## Through the link')
    // The page at that path is no longer its content: the good version is at hand.
    expect((await historyStatus(dir)).held.map((h) => h.path)).toEqual(['decisions.md'])
    expect(await leftOut(dir)).toEqual([])

    await fs.rm(out)
    await stillKeeps(dir, 'target gone')
    expect(await leftOut(dir)).toEqual(['decisions.md broken-link'])
    expect(linkAt(dir, 'decisions.md')).toBe(out)

    await fs.writeFile(out, 'x'.repeat(21 * 1024 * 1024))
    await stillKeeps(dir, 'target too big')
    expect(lastKept(dir, 'stash/elsewhere.md')).toContain('## Through the link')
    expect(await leftOut(dir)).toContain('stash/elsewhere.md too-big')
  })
})

describe('git is set up the same on every system', () => {
  it('no device name, an empty config file and an empty hooks folder of our own', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'x\n')
    vi.mocked(runFile).mockClear()

    await snapshotMemory(dir)

    const ours = path.join(home, '.harnu')
    const calls = vi.mocked(runFile).mock.calls.filter(([, args]) => args.includes('commit-tree'))
    expect(calls).not.toEqual([])
    for (const [, args, options] of calls) {
      const env = options?.env ?? {}
      expect([...args, ...Object.values(env)].join(' ')).not.toContain(os.devNull)
      for (const file of [env.GIT_CONFIG_GLOBAL!, env.GIT_CONFIG_SYSTEM!]) {
        expect(file.startsWith(ours)).toBe(true)
        expect(await fs.readFile(file, 'utf8')).toBe('')
      }
      const hooks = args.find((a) => a.startsWith('core.hooksPath='))!.split('=')[1]
      expect(hooks.startsWith(ours)).toBe(true)
      expect(await fs.readdir(hooks)).toEqual([])
    }
    expect(hgit(dir, 'symbolic-ref', 'HEAD').trim()).toBe('refs/heads/history')
  })
})

describe('every lock clears', () => {
  it('one dated in the future, a config lock, any branch lock, an empty one of ours', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'one\n')
    await snapshotMemory(dir)
    const at = historyDirFor(dir)
    const change = async (tag: string): Promise<string> => {
      await put(dir, 'hot.md', `${tag}\n`)
      return snapshotMemory(dir)
    }

    for (const lock of ['harnu.lock', 'config.lock', 'refs/heads/master.lock']) {
      await put(at, lock, 'held')
      expect(await change(`${lock} young`), lock).toBe('busy')
      const ahead = new Date(Date.now() + 60 * 60_000)
      await fs.utimes(path.join(at, lock), ahead, ahead)
      expect(await change(`${lock} ahead`), lock).toBe('committed')
    }

    await put(at, 'harnu.lock', '')
    expect(await change('empty')).toBe('committed')
  })
})

describe('a NUL byte', () => {
  it('neither releases a held page nor hides an emptied one', async () => {
    const { dir } = await newRepo('nul')
    const pages = await fill(dir, 6)
    await snapshotMemory(dir)
    await put(dir, 'decisions.md', 'cut\n')
    await snapshotMemory(dir)
    await put(dir, 'decisions.md', 'cut\n\0\n')
    await snapshotMemory(dir)
    expect((await historyStatus(dir)).held.map((h) => h.path)).toEqual(['decisions.md'])

    // A file of zeros the size of the page, as a crash can leave it.
    await put(dir, 'hot.md', '\0'.repeat(pages.get('hot.md')!.length))
    await snapshotMemory(dir)
    const held = (await historyStatus(dir)).held.find((h) => h.path === 'hot.md')
    expect(held?.why).toBe('emptied')
    expect(hgit(dir, 'show', `${held!.commit}:hot.md`)).toBe(pages.get('hot.md'))
  })
})

describe('the doors', () => {
  it('a busy run is tried again', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'one\n')
    await snapshotMemory(dir)
    const lock = path.join(historyDirFor(dir), 'harnu.lock')
    fakeTimers()
    await registerMemoryHistory()
    await fs.writeFile(lock, 'held')
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## While another was at work',
      author: 'agent',
      now: NOW
    })
    await pass(2000)
    expect(tracked(dir)).not.toContain('decisions.md')

    await fs.unlink(lock)
    await pass(2000)

    expect(kept(dir, 'decisions.md')).toContain('## While another was at work')
  })

  it('quit takes every memory, not only those waiting', async () => {
    const { repo, dir } = await newRepo()
    await put(dir, 'hot.md', 'one\n')
    fakeTimers()
    await registerMemoryHistory()
    await resolveMemoryLocation(repo)
    await pass(0)
    await put(dir, 'hot.md', 'by hand, just before quitting\n')

    await quitMemoryHistory()

    expect(kept(dir, 'hot.md')).toBe('by hand, just before quitting\n')
  })

  it('writes in a row do not postpone the snapshot', async () => {
    const { dir } = await newRepo()
    fakeTimers()
    await registerMemoryHistory()
    const append = (entry: string) =>
      appendMemoryEntry({ memoryDir: dir, page: 'decisions', entry, author: 'agent', now: NOW })
    await append('## First')
    await pass(1500)
    await append('## Second')
    await pass(500)

    expect(kept(dir, 'decisions.md')).toContain('## Second')
  })

  it('a run busy at quit is taken first at the next start', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'one\n')
    fakeTimers()
    await registerMemoryHistory()
    // Written to, never resolved and not pinned: only what quit recorded can bring it back.
    noteMemoryWrite(dir)
    await pass(2000)
    await put(dir, 'hot.md', 'changed\n')
    const lock = path.join(historyDirFor(dir), 'harnu.lock')
    await fs.writeFile(lock, 'held')

    await quitMemoryHistory()
    await fs.unlink(lock)
    vi.mocked(runFile).mockClear()
    await registerMemoryHistory()
    await pass(0)

    expect(kept(dir, 'hot.md')).toBe('changed\n')
    const first = vi.mocked(runFile).mock.calls.find(([, args]) => args.includes('commit-tree'))
    expect(first?.[1][0]).toBe(`--git-dir=${historyDirFor(dir)}`)
  })

  it('one new file covers one removal, not every one of the same content', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    for (let i = 0; i < 5; i++) await put(dir, `pages/concept-${i}.md`, 'the same\n')
    await snapshotMemory(dir)
    await fs.rm(path.join(dir, 'pages'), { recursive: true })
    await put(dir, 'moved.md', 'the same\n')

    await snapshotMemory(dir)

    expect((await historyStatus(dir)).held).toHaveLength(4)
  })

  it('a commit never lands over one the run did not see', async () => {
    const { dir } = await newRepo()
    await put(dir, 'hot.md', 'one\n')
    await snapshotMemory(dir)
    const real = vi.mocked(runFile).getMockImplementation()!
    let other = ''
    vi.mocked(runFile).mockImplementation(async (file, args, options) => {
      // Another instance, past a stale lock, commits while this run is at work.
      if (args.includes('commit-tree') && !other) {
        const tree = hgit(dir, 'rev-parse', 'HEAD^{tree}').trim()
        other = hgit(dir, 'commit-tree', tree, '-p', 'HEAD', '-m', 'other').trim()
        hgit(dir, 'update-ref', 'HEAD', other)
      }
      return real(file, args, options)
    })
    await put(dir, 'hot.md', 'two\n')

    expect(await snapshotMemory(dir)).toBe('failed')
    expect(hgit(dir, 'rev-parse', 'HEAD').trim()).toBe(other)
    vi.mocked(runFile).mockImplementation(real)
  })

  it('the app starts the history and takes it at quit', async () => {
    const source = await fs.readFile(path.resolve(__dirname, '../src/main/index.ts'), 'utf8')
    const code = source.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
    const ready = code.slice(code.indexOf('app.whenReady()'))
    expect(ready).toMatch(/\bregisterMemoryHistory\(\)/)
    const quit = /createShutdown\(\{[\s\S]*?\n\}\)/.exec(code)?.[0] ?? ''
    expect(quit).toMatch(/quitMemoryHistory\(\),[\s\S]*stopServices\(\)/)
  })
})

describe('another project at an old path', () => {
  /** The folder replaced by a new repository with a first commit of its own. */
  async function replaced(repo: string, dir: string, commit: boolean): Promise<void> {
    await fs.rm(repo, { recursive: true })
    await fs.mkdir(repo)
    git(repo, 'init', '-q')
    if (commit) {
      await put(repo, 'other.txt', 'another project\n')
      git(repo, 'add', '-A')
      git(repo, 'commit', '-qm', 'another')
    }
    await put(dir, 'hot.md', 'the other project\n')
  }

  it('gets a history of its own, and the old one is set aside', async () => {
    const { repo, dir } = await ready('reused')
    expect(await historyStatus(dir)).toMatchObject({ projectKnown: true, setAside: null })
    await replaced(repo, dir, true)

    expect(await snapshotMemory(dir)).toBe('committed')

    expect(tracked(dir)).toEqual(['hot.md'])
    const status = await historyStatus(dir)
    expect(status).toMatchObject({ projectKnown: true, held: [] })
    const aside = path.join(home, '.harnu', 'history', status.setAside!.name)
    expect(git(root, '--git-dir', aside, 'show', 'HEAD:pages/concept-0.md')).toBe('# Concept 0\n')
  })

  it('is told apart even before it has a memory', async () => {
    const { repo, dir } = await ready('reused-empty')
    await replaced(repo, dir, true)
    await fs.rm(path.join(repo, '.harnu'), { recursive: true })

    const status = await historyStatus(dir)

    expect(status.held).toEqual([])
    expect(status.setAside).not.toBeNull()
  })

  it('cannot be told apart without a commit, and says so', async () => {
    const { repo, dir } = await ready('reused-bare')
    await replaced(repo, dir, false)

    await snapshotMemory(dir)

    expect(await historyStatus(dir)).toMatchObject({ projectKnown: false, setAside: null })
    expect(tracked(dir)).toContain('pages/concept-0.md')
  })

  it('is not seen in one question about the same project that fails', async () => {
    const { repo, dir } = await ready('asked-twice')
    const before = commits(dir)
    const real = vi.mocked(runFile).getMockImplementation()!
    let failed = false
    vi.mocked(runFile).mockImplementation(((file, args, options) => {
      if (!failed && options?.cwd === repo && args[0] === 'cat-file') {
        failed = true
        return Promise.reject(new Error('could not be run'))
      }
      return real(file, args, options)
    }) as typeof runFile)
    try {
      await put(dir, 'hot.md', 'second\n')
      await snapshotMemory(dir)
    } finally {
      vi.mocked(runFile).mockImplementation(real)
    }

    expect(failed).toBe(true)
    expect((await historyStatus(dir)).setAside).toBeNull()
    expect(commits(dir)).toBe(before + 1)
  })

  it('is the same project on another branch with a first commit of its own', async () => {
    const { repo, dir } = await ready('orphan')
    git(repo, 'checkout', '-q', '--orphan', 'pages')
    git(repo, 'commit', '-qm', 'orphan')

    await snapshotMemory(dir)

    expect((await historyStatus(dir)).setAside).toBeNull()
  })
})

describe('inside the memory no link is followed', () => {
  /** A link rule that fails must not walk the machine: nothing outside the test's folder is listed. */
  function fence(): void {
    const list = fs.readdir
    vi.spyOn(fs, 'readdir').mockImplementation(((folder: string, options?: never) =>
      path.resolve(folder).startsWith(root + path.sep)
        ? list(folder, options)
        : Promise.reject(new Error(`outside the test: ${folder}`))) as typeof fs.readdir)
  }

  const blobOf = (text: string): string =>
    createHash('sha1')
      .update(`blob ${Buffer.byteLength(text)}\0${text}`)
      .digest('hex')

  it.skipIf(process.platform === 'win32')(
    'the root, a folder above, the history, git and any other folder are named and not read',
    async () => {
      const { repo, dir } = await ready('links-out')
      // A project that holds the history itself, as a home folder under git would.
      process.env.HOME = path.join(repo, 'home')
      await fs.mkdir(process.env.HOME)
      expect(await snapshotMemory(dir)).toBe('committed')
      await put(path.join(root, 'private'), 'notes.md', 'the person own notes\n')
      await put(repo, '.env', 'an invented setting of the project\n')
      git(dir, 'init', '-q')

      const links: Record<string, string> = {
        above: path.join('..', '..'),
        'all-the-way': '/',
        'climbed-there': path.relative(path.join(dir, 'pages'), '/'),
        'git-dir': path.join(repo, '.git'),
        'git-file.md': path.join(repo, '.git', 'config'),
        'own-git.md': path.join(dir, '.git', 'config'),
        'project-env.md': path.join(repo, '.env'),
        'project-file.md': path.join(repo, 'code.txt'),
        history: path.join(process.env.HOME, '.harnu', 'history'),
        'holds-history': path.join(process.env.HOME),
        'other.md': path.join(root, 'private', 'notes.md'),
        'other-folder': path.join(root, 'private'),
        'project-root': repo
      }
      for (const [name, to] of Object.entries(links)) {
        await fs.symlink(to, path.join(dir, 'pages', name))
      }
      fence()

      await stillKeeps(dir, 'links')

      expect(await leftOut(dir)).toEqual(
        Object.keys(links)
          .map((name) => `pages/${name} outside`)
          .sort()
      )
      for (const [name, to] of Object.entries(links)) {
        expect(linkAt(dir, `pages/${name}`)).toBe(to)
      }
      expect(() => hgit(dir, 'cat-file', '-e', blobOf('the person own notes\n'))).toThrow()
    }
  )

  it('a link back to a folder above it is kept as a link, and nothing is walked twice', async () => {
    const { dir } = await ready('loops')
    await put(dir, 'inner/a/b/deep.md', 'deep\n')
    await fs.symlink(path.join(dir, 'inner', 'a', 'b'), path.join(dir, 'x'))
    await fs.symlink(path.join('..', '..'), path.join(dir, 'inner', 'a', 'b', 'up'))

    await stillKeeps(dir, 'loops')

    expect(await leftOut(dir)).toEqual([])
    expect(linkAt(dir, 'inner/a/b/up')).toBe(path.join('..', '..'))
    expect(tracked(dir).filter((f) => f.startsWith('x'))).toEqual(['x'])
  })

  it('a memory folder that is itself a link is kept, with the links inside it', async () => {
    const { dir } = await ready('linked-memory')
    const synced = path.join(root, 'synced')
    await fs.rename(dir, synced)
    await fs.symlink(synced, dir)
    await fs.symlink(path.join(synced, 'hot.md'), path.join(dir, 'alias.md'))
    await put(dir, 'pages/new.md', 'new\n')

    await stillKeeps(dir, 'synced')

    expect(kept(dir, 'pages/new.md')).toBe('new\n')
    expect(linkAt(dir, 'alias.md')).toBe(path.join(synced, 'hot.md'))
    expect(await leftOut(dir)).toEqual([])
  })

  it('a memory in central storage does not link into the project it names', async () => {
    const { repo } = await newRepo('central-project')
    const dir = path.join(root, 'central', 'memory-of-it')
    await put(dir, 'where.md', `- **Project:** \`${repo}\`\n`)
    await fs.symlink(path.join(repo, 'code.txt'), path.join(dir, 'code.md'))

    expect(await snapshotMemory(dir)).toBe('committed')

    expect(await leftOut(dir)).toEqual(['code.md outside'])
  })

  it('a memory folder that holds the history is not read', async () => {
    const { repo, dir } = await newRepo('memory-is-home')
    await fs.mkdir(path.join(repo, '.harnu'))
    await fs.symlink(home, dir)
    await put(home, 'own.md', 'not a memory\n')

    expect(await snapshotMemory(dir)).toBe('failed')

    expect((await historyStatus(dir)).lastFailure?.message).toContain('holds the history')
    expect(() => hgit(dir, 'cat-file', '-e', blobOf('not a memory\n'))).toThrow()
  })
})

/** A memory with its cards gone and `hot.md` cut, so that the removal is held. */
async function heldCard(name: string): Promise<{ repo: string; dir: string }> {
  const at = await ready(name)
  await fs.rm(path.join(at.dir, 'roadmap'), { recursive: true })
  await put(at.dir, 'hot.md', '')
  await snapshotMemory(at.dir)
  expect(await heldPaths(at.dir)).toContain('roadmap/T1-card.md')
  return at
}

const heldPaths = async (dir: string): Promise<string[]> =>
  (await historyStatus(dir)).held.map((h) => h.path).sort()

describe('a link inside the memory', () => {
  it.skipIf(process.platform === 'win32')('never multiplies what is kept', async () => {
    const { dir } = await ready('fan')
    for (let i = 0; i <= 12; i++) await fs.mkdir(path.join(dir, `d${i}`))
    for (let i = 0; i < 12; i++) {
      for (const k of ['a', 'b']) await fs.symlink(`../d${i + 1}`, path.join(dir, `d${i}`, k))
    }
    await put(dir, 'd12/leaf.md', 'leaf\n')
    const before = tracked(dir).length

    await stillKeeps(dir, 'fan')

    // The new page, the leaf and the links themselves.
    expect(tracked(dir)).toHaveLength(before + 2 + 24)
  })

  it('that leads out, where the history holds a page or a folder, leaves them as they were', async () => {
    const { dir } = await ready('over-kept')
    const away = path.join(root, 'private')
    await put(away, 'notes.md', 'the person own notes\n')
    await fs.unlink(path.join(dir, 'pages/concept-0.md'))
    await fs.symlink(path.join(away, 'notes.md'), path.join(dir, 'pages/concept-0.md'))
    await fs.rm(path.join(dir, 'roadmap'), { recursive: true })
    await fs.symlink(away, path.join(dir, 'roadmap'))

    await stillKeeps(dir, 'over kept')

    expect(kept(dir, 'pages/concept-0.md')).toBe('# Concept 0\n')
    expect(kept(dir, 'roadmap/T1-card.md')).toBe('a card\n')
    expect(await leftOut(dir)).toEqual(['pages/concept-0.md outside', 'roadmap outside'])
  })

  it('that git cannot store is named, and commits nothing again', async () => {
    const { dir } = await ready('unstorable')
    await fs.symlink('concept-0.md', path.join(dir, 'pages', '.gitmodules'))

    await snapshotMemory(dir)

    expect(await leftOut(dir)).toEqual(['pages/.gitmodules not-a-file'])
    expect(await snapshotMemory(dir)).toBe('unchanged')
  })

  it.skipIf(process.platform === 'win32').each(['page', 'folder'])(
    'put where a %s stood while it is read is not read through',
    async (kind) => {
      const { dir } = await ready('swapped-mid-run')
      const away = path.join(root, 'private')
      await put(away, 'p.md', 'the person own notes\n')
      await put(dir, 'notes/p.md', 'a page\n')
      const real = vi.mocked(runFile).getMockImplementation()!
      let swapped = false
      vi.mocked(runFile).mockImplementation(((file, args, options) => {
        if (!swapped && args.includes('hash-object')) {
          swapped = true
          const at = path.join(dir, kind === 'page' ? 'notes/p.md' : 'notes')
          rmSync(at, { recursive: true })
          symlinkSync(kind === 'page' ? path.join(away, 'p.md') : away, at)
        }
        return real(file, args, options)
      }) as typeof runFile)
      try {
        expect(await snapshotMemory(dir)).not.toBe('failed')
      } finally {
        vi.mocked(runFile).mockImplementation(real)
      }

      expect(swapped).toBe(true)
      expect(tracked(dir)).not.toContain('notes/p.md')
    }
  )
})

describe('only so many memories are snapshotted at once', () => {
  it('three, and the rest follow', async () => {
    const dirs: string[] = []
    for (let i = 0; i < 6; i++) {
      const { dir } = await newRepo(`many-${i}`)
      await put(dir, 'hot.md', `${i}\n`)
      dirs.push(dir)
    }
    const real = vi.mocked(runFile).getMockImplementation()!
    const reading = new Set<string>()
    let answer = (): void => {}
    const silence = new Promise<void>((resolve) => (answer = resolve))
    vi.mocked(runFile).mockImplementation((async (file, args, options) => {
      if (args.includes('hash-object')) {
        reading.add(options!.cwd as string)
        await silence
      }
      return real(file, args, options)
    }) as typeof runFile)
    let all: Promise<string[]>
    try {
      all = Promise.all(dirs.map((dir) => snapshotMemory(dir)))
      await vi.waitFor(() => expect(reading.size).toBeGreaterThanOrEqual(3), { timeout: 4000 })
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(reading.size).toBe(3)
    } finally {
      answer()
    }
    expect(await all).toEqual(Array(6).fill('committed'))
    vi.mocked(runFile).mockImplementation(real)
  }, 30_000)
})

describe('a project that waits for git', () => {
  it('holds no turn from the others', async () => {
    const stuck: { repo: string; dir: string }[] = []
    for (let i = 0; i < 3; i++) stuck.push(await newRepo(`stuck-${i}`))
    const quick = await newRepo('not-stuck')
    for (const { dir } of [...stuck, quick]) await put(dir, 'hot.md', 'here\n')
    const real = vi.mocked(runFile).getMockImplementation()!
    let answer = (): void => {}
    const silence = new Promise<void>((resolve) => (answer = resolve))
    vi.mocked(runFile).mockImplementation((async (file, args, options) => {
      if (stuck.some((s) => options?.cwd === s.repo)) await silence
      return real(file, args, options)
    }) as typeof runFile)
    const all = stuck.map((s) => snapshotMemory(s.dir))
    all.push(snapshotMemory(quick.dir))
    try {
      const first = await Promise.race([
        all[3],
        new Promise((resolve) => setTimeout(() => resolve('still waiting'), 4000))
      ])
      expect(first).toBe('committed')
    } finally {
      answer()
      await Promise.all(all)
      vi.mocked(runFile).mockImplementation(real)
    }
  }, 30_000)
})

describe('a sweep that finds nothing changed', () => {
  /** `run` a minute from now, when what was just written is old enough to be told by its stats. */
  async function later<T>(run: () => Promise<T>): Promise<T> {
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    try {
      return await run()
    } finally {
      now.mockRestore()
    }
  }

  /** A memory already taken, its files settled. */
  async function settled(name: string): Promise<{ repo: string; dir: string }> {
    const at = await ready(name)
    expect(await later(() => snapshotMemory(at.dir))).toBe('unchanged')
    vi.mocked(runFile).mockClear()
    return at
  }

  const sweep = (dir: string) => later(() => snapshotMemory(dir, { ifChanged: true }))
  const stateOf = (dir: string) =>
    fs.stat(path.join(historyDirFor(dir), 'harnu-state.json')).then((s) => `${s.ino}:${s.mtimeMs}`)

  it('starts no git and writes nothing', async () => {
    const { dir } = await settled('idle')
    const state = await stateOf(dir)
    const write = vi.spyOn(fs, 'writeFile')

    expect(await sweep(dir)).toBe('unchanged')
    expect(await sweep(dir)).toBe('unchanged')

    expect(runFile).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(await stateOf(dir)).toBe(state)
  })

  it('takes what a hand changed, added or removed', async () => {
    const { dir } = await settled('by-hand')

    // As long as what was there.
    await put(dir, 'roadmap/T1-card.md', 'A CARD\n')
    expect(await sweep(dir)).toBe('committed')
    expect(kept(dir, 'roadmap/T1-card.md')).toBe('A CARD\n')
    await put(dir, 'pages/concept-new.md', 'new\n')
    expect(await sweep(dir)).toBe('committed')
    await fs.unlink(path.join(dir, 'pages/concept-new.md'))
    expect(await sweep(dir)).toBe('committed')
    expect(tracked(dir)).not.toContain('pages/concept-new.md')
  })

  it('a file changed a moment ago is read again', async () => {
    const { dir } = await ready('fresh')
    vi.mocked(runFile).mockClear()

    expect(await snapshotMemory(dir, { ifChanged: true })).toBe('unchanged')

    expect(runFile).toHaveBeenCalled()
  })

  it('a run that failed is tried again, though nothing changed', async () => {
    const { dir } = await settled('failed-once')
    const real = vi.mocked(runFile).getMockImplementation()!
    vi.mocked(runFile).mockImplementation(((file, args, options) =>
      args.includes('ls-tree')
        ? Promise.reject(new Error('git broke'))
        : real(file, args, options)) as typeof runFile)
    try {
      expect(await later(() => snapshotMemory(dir))).toBe('failed')
    } finally {
      vi.mocked(runFile).mockImplementation(real)
    }

    expect(await sweep(dir)).toBe('unchanged')
    expect((await historyStatus(dir)).lastFailure).toBeNull()
  })

  it('a history that is gone is made again', async () => {
    const { dir } = await settled('history-gone')
    await fs.rm(historyDirFor(dir), { recursive: true })

    expect(await sweep(dir)).toBe('committed')
  })

  it('a missing memory folder is looked into once, and its return is seen', async () => {
    const { dir } = await settled('folder-gone')
    const away = path.join(root, 'away')
    await fs.rename(dir, away)

    expect(await sweep(dir)).toBe('missing')
    vi.mocked(runFile).mockClear()
    expect(await sweep(dir)).toBe('missing')
    expect(runFile).not.toHaveBeenCalled()

    await fs.rename(away, dir)
    expect(await sweep(dir)).toBe('unchanged')
    expect(runFile).toHaveBeenCalled()
  })

  it('a folder that now leads elsewhere is asked about before it is looked into', async () => {
    const { repo, dir } = await settled('led-away')
    const to = path.join(root, 'private', 'folder')
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.rename(dir, path.join(root, 'aside'))
    await fs.mkdir(to)
    await put(to, 'own.md', 'not the memory\n')
    await fs.symlink(to, dir)
    git(repo, 'add', '-f', '.harnu/memory')
    git(repo, 'commit', '-qm', 'link')
    const readdir = vi.spyOn(fs, 'readdir')

    expect(await sweep(dir)).toBe('not-followed')

    expect(readdir.mock.calls.map(([at]) => String(at)).filter((at) => at.startsWith(to))).toEqual(
      []
    )
  })

  it('the 10-minute timer is such a sweep', async () => {
    const { repo, dir } = await newRepo('timer')
    await put(dir, 'hot.md', 'one\n')
    fakeTimers()
    await later(async () => {
      await registerMemoryHistory()
      await resolveMemoryLocation(repo)
      await pass(0)
    })
    expect(kept(dir, 'hot.md')).toBe('one\n')
    vi.mocked(runFile).mockClear()

    await later(() => pass(10 * 60_000))
    expect(runFile).not.toHaveBeenCalled()

    await put(dir, 'hot.md', 'by hand\n')
    await later(() => pass(10 * 60_000))
    expect(kept(dir, 'hot.md')).toBe('by hand\n')
  })
})

describe('what is held stays held', () => {
  it('a removal, while its path is left out', async () => {
    const { dir } = await heldCard('held-covered')
    await fs.symlink(path.join(dir, 'nowhere'), path.join(dir, 'roadmap'))
    await snapshotMemory(dir)
    expect(await heldPaths(dir)).toContain('roadmap/T1-card.md')

    await fs.unlink(path.join(dir, 'roadmap'))
    await stillKeeps(dir, 'clear again')

    expect(await heldPaths(dir)).toContain('roadmap/T1-card.md')
    expect(kept(dir, 'roadmap/T1-card.md')).toBe('a card\n')
  })

  it('an emptied page, while its path is left out', async () => {
    const { dir } = await ready('held-emptied')
    await put(dir, 'decisions.md', 'cut\n')
    await snapshotMemory(dir)
    await fs.unlink(path.join(dir, 'decisions.md'))
    await fs.symlink(path.join(dir, 'nowhere'), path.join(dir, 'decisions.md'))
    await snapshotMemory(dir)

    expect(await heldPaths(dir)).toEqual(['decisions.md'])
  })

  it('a page where another kind of thing now stands, which is named', async () => {
    const { dir } = await heldCard('in-the-way')
    await put(dir, 'roadmap', 'a file where the cards were\n')

    await stillKeeps(dir, 'in the way')

    expect(await leftOut(dir)).toEqual(['roadmap in-the-way'])
    expect(kept(dir, 'roadmap/T1-card.md')).toBe('a card\n')
  })
})

describe('what is asked of the project', () => {
  /** The project's folder taken away, and another thing put where it was. */
  const replacements: [string, (repo: string) => Promise<void>][] = [
    ['a repository with no commit', async (repo) => void git(root, 'init', '-q', repo)],
    ['a plain folder', (repo) => fs.mkdir(repo)],
    [
      'a shallow clone',
      async (repo) => {
        const { repo: from } = await newRepo('source')
        await put(from, 'code.txt', 'more\n')
        git(from, 'commit', '-qam', 'second')
        git(root, 'clone', '-q', '--depth', '1', `file://${from}`, repo)
      }
    ]
  ]

  it.each(replacements)('with the memory gone, %s is not said to be known', async (_, replace) => {
    const { repo, dir } = await ready('replaced-by')
    await fs.rm(repo, { recursive: true })
    await replace(repo)

    expect(await snapshotMemory(dir)).toBe('missing')

    expect(await historyStatus(dir)).toMatchObject({ projectKnown: false, setAside: null })
  })

  it('a shallow clone in its place sets nothing aside', async () => {
    const { repo, dir } = await ready('shallow')
    await fs.rm(repo, { recursive: true })
    await replacements[2][1](repo)
    await put(dir, 'hot.md', 'in the clone\n')

    await snapshotMemory(dir)

    expect(await historyStatus(dir)).toMatchObject({ projectKnown: false, setAside: null })
    expect(tracked(dir)).toContain('pages/concept-0.md')
  })

  it('no program of the project can be reached for, and nothing is fetched', async () => {
    const { repo, dir } = await ready('quiet')
    vi.mocked(runFile).mockClear()

    await snapshotMemory(dir)

    const asked = vi.mocked(runFile).mock.calls.filter(([, , options]) => options?.cwd === repo)
    expect(asked).not.toEqual([])
    for (const [, , options] of asked) {
      expect(options?.env).toMatchObject({ GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' })
    }
  })

  it.skipIf(process.platform === 'win32')(
    'a git that does not answer costs seconds, and the page is kept',
    async () => {
      const { repo, dir } = await ready('hangs')
      const fifo = path.join(root, 'fifo')
      execFileSync('mkfifo', [fifo])
      await fs.appendFile(path.join(repo, '.git', 'config'), `[include]\n\tpath = ${fifo}\n`)
      await put(dir, 'hot.md', 'changed while git hangs\n')
      try {
        const start = Date.now()
        expect(await snapshotMemory(dir)).toBe('committed')
        expect(Date.now() - start).toBeLessThan(9000)
        expect(kept(dir, 'hot.md')).toBe('changed while git hangs\n')
        expect((await historyStatus(dir)).projectKnown).toBe(false)
      } finally {
        // Let go of a git still reading, so that none outlives the test.
        const flags = fsConstants.O_WRONLY | fsConstants.O_NONBLOCK
        await fs.open(fifo, flags).then(
          (end) => end.close(),
          () => {}
        )
      }
    },
    30_000
  )

  it('one memory that waits holds no other one up', async () => {
    const slow = await newRepo('slow')
    const quick = await newRepo('quick')
    await put(slow.dir, 'hot.md', 'slow\n')
    await put(quick.dir, 'hot.md', 'quick\n')
    const real = vi.mocked(runFile).getMockImplementation()!
    let answer = (): void => {}
    const silence = new Promise<void>((resolve) => (answer = resolve))
    vi.mocked(runFile).mockImplementation((async (file, args, options) => {
      if (options?.cwd === slow.repo) await silence
      return real(file, args, options)
    }) as typeof runFile)
    fakeTimers()
    try {
      await registerMemoryHistory()
      noteMemoryWrite(slow.dir)
      noteMemoryWrite(quick.dir)
      await vi.advanceTimersByTimeAsync(2000)

      await vi.waitFor(() => expect(kept(quick.dir, 'hot.md')).toBe('quick\n'), { timeout: 4000 })
    } finally {
      answer()
      await memoryHistoryIdle()
      vi.mocked(runFile).mockImplementation(real)
    }
  }, 30_000)
})

describe('a memory folder that is itself a link', () => {
  const OWN = 'the person own file\n'
  const ownBlob = createHash('sha1').update(`blob ${OWN.length}\0${OWN}`).digest('hex')

  /** `at` (`.harnu` or `.harnu/memory`) moved to `to`, and a link to it left where it was. */
  async function linkAway(repo: string, at: string, to: string): Promise<void> {
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.rename(path.join(repo, at), to)
    await fs.symlink(to, path.join(repo, at))
  }

  /** A link that git tracks: added to the repository that holds it and committed. */
  function track(repo: string, at: string): void {
    git(repo, 'add', '-f', at)
    git(repo, 'commit', '-qm', 'a link')
  }

  /** Nothing is taken, the status says why, and what was kept is as it was. */
  async function notFollowed(dir: string, link: string): Promise<void> {
    const head = hgit(dir, 'rev-parse', 'HEAD').trim()

    expect(await snapshotMemory(dir)).toBe('not-followed')
    expect(await acceptRemoval(dir)).toBe('not-followed')

    expect(await historyStatus(dir)).toMatchObject({
      notFollowed: { link },
      folderMissing: false,
      held: []
    })
    expect(hgit(dir, 'rev-parse', 'HEAD').trim()).toBe(head)
    expect(() => hgit(dir, 'cat-file', '-e', ownBlob)).toThrow()
  }

  it.each([
    ['.harnu/memory', 'own.md'],
    ['.harnu', 'memory/own.md']
  ])('%s, a tracked link out of the project, is not followed', async (at, own) => {
    const { repo, dir } = await ready('tracked-out')
    const to = path.join(root, 'private', 'folder')
    await linkAway(repo, at, to)
    track(repo, at)
    await put(to, own, OWN)

    await notFollowed(dir, at)
  })

  it('a link reached through another tracked link is asked about too', async () => {
    const { repo, dir } = await ready('chain')
    await linkAway(repo, '.harnu', path.join(repo, 'docs'))
    const to = path.join(root, 'private', 'folder')
    await linkAway(repo, 'docs/memory', to)
    track(repo, '.harnu')
    track(repo, 'docs/memory')
    await put(to, 'own.md', OWN)

    await notFollowed(dir, 'docs/memory')
  })

  it('a link tracked by a repository inside the project is asked of that one', async () => {
    const { repo, dir } = await ready('inner-repo')
    git(path.join(repo, '.harnu'), 'init', '-q')
    const to = path.join(root, 'private', 'folder')
    await linkAway(repo, '.harnu/memory', to)
    track(path.join(repo, '.harnu'), 'memory')
    await put(to, 'own.md', OWN)

    await notFollowed(dir, '.harnu/memory')
  })

  it.each([
    ['its top folder', path.join('..')],
    ['its git folder', path.join('..', '.git')]
  ])('a tracked link into the project that leads to %s is not followed', async (_, to) => {
    const { repo, dir } = await ready('to-the-top')
    await fs.rm(dir, { recursive: true })
    await fs.symlink(to, dir)
    track(repo, '.harnu/memory')

    expect(await snapshotMemory(dir)).toBe('not-followed')
  })

  it('a tracked link that stays inside the project is not followed either', async () => {
    const { repo, dir } = await ready('tracked-inside')
    const to = path.join(repo, 'docs', 'memory')
    await linkAway(repo, '.harnu/memory', to)
    track(repo, '.harnu/memory')
    await put(to, 'own.md', OWN)

    await notFollowed(dir, '.harnu/memory')
  })

  it.each(['.harnu', 'docs/memory'])(
    'each link on the way is asked about: %s tracked, the other the person own',
    async (at) => {
      const { repo, dir } = await ready('each-asked')
      await linkAway(repo, '.harnu', path.join(repo, 'docs'))
      const to = path.join(root, 'private', 'folder')
      await linkAway(repo, 'docs/memory', to)
      track(repo, at)
      await put(to, 'own.md', OWN)

      await notFollowed(dir, at)
    }
  )

  it('the status does not look behind a link it does not follow', async () => {
    const { repo, dir } = await ready('not-behind')
    const to = path.join(root, 'private', 'folder')
    await linkAway(repo, '.harnu/memory', to)
    track(repo, '.harnu/memory')
    await fs.rm(to, { recursive: true })

    expect(await historyStatus(dir)).toMatchObject({
      notFollowed: { link: '.harnu/memory' },
      folderMissing: false,
      held: []
    })
  })

  it('a link git tracks is not followed', async () => {
    const { repo, dir } = await ready('tracked-link')
    const to = path.join(root, 'private', 'folder')
    await linkAway(repo, '.harnu/memory', to)
    const other = path.join(repo, '.harnu', 'MEMORY')
    await fs.rename(dir, other)
    track(repo, '.harnu/MEMORY')
    await fs.rename(other, dir)
    await put(to, 'own.md', OWN)

    await notFollowed(dir, '.harnu/memory')
  })

  it('the project is asked what it tracks', async () => {
    const { repo, dir } = await ready('asked')
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))
    vi.mocked(runFile).mockClear()

    await snapshotMemory(dir)

    const asked = vi.mocked(runFile).mock.calls.filter(([, args]) => args.includes('ls-files'))
    expect(asked.map(([, , options]) => options?.cwd)).toEqual([repo])
  })

  it('the answer on its own: the person own, or tracked, and no history is taken', async () => {
    const { repo, dir } = await newRepo('asked-alone')
    await put(dir, 'hot.md', 'one\n')
    expect(await trackedMemoryLink(dir)).toBeNull()
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))
    expect(await trackedMemoryLink(dir)).toBeNull()
    track(repo, '.harnu/memory')

    expect(await trackedMemoryLink(dir)).toEqual({ link: '.harnu/memory', why: 'tracked' })
    await expect(fs.stat(path.join(home, '.harnu', 'history'))).rejects.toThrow()
  })

  /** `run` while every question about what is tracked fails, as with no git or one too slow. */
  async function unanswered<T>(run: () => Promise<T>, times = Infinity): Promise<T> {
    const real = vi.mocked(runFile).getMockImplementation()!
    let left = times
    vi.mocked(runFile).mockImplementation(((file, args, options) =>
      args.includes('ls-files') && left-- > 0
        ? Promise.reject(Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }))
        : real(file, args, options)) as typeof runFile)
    try {
      return await run()
    } finally {
      vi.mocked(runFile).mockImplementation(real)
    }
  }

  it('the answer on its own: could not ask, with the link', async () => {
    const { repo, dir } = await ready('not-asked')
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))

    expect(await unanswered(() => trackedMemoryLink(dir))).toEqual({
      link: '.harnu/memory',
      why: 'unknown'
    })
  })

  it('a tracked link is told as tracked though another one could not be asked about', async () => {
    const { repo, dir } = await ready('one-unasked')
    await linkAway(repo, '.harnu', path.join(repo, 'docs'))
    await linkAway(repo, 'docs/memory', path.join(root, 'private', 'folder'))
    track(repo, '.harnu')

    expect(await unanswered(() => trackedMemoryLink(dir), 1)).toEqual({
      link: '.harnu',
      why: 'tracked'
    })
  })

  it('a project that cannot be looked at is an answer, not a failure', async () => {
    const { repo, dir } = await ready('no-look')
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))
    const stat = fs.stat
    vi.spyOn(fs, 'stat').mockImplementation(((file: string, options?: never) =>
      String(file).endsWith(`${path.sep}.git`)
        ? Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }))
        : stat(file, options)) as typeof fs.stat)

    expect(await trackedMemoryLink(dir)).toEqual({ link: '.harnu/memory', why: 'unknown' })
  })

  it('on a full disk the answer and the status still come', async () => {
    const { repo, dir } = await ready('full-disk')
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))
    const full = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })

    // With our own config files there already, and with none yet.
    for (const there of [true, false]) {
      if (!there) await fs.rm(path.join(home, '.harnu', 'history-empty'), { recursive: true })
      const write = vi.spyOn(fs, 'writeFile').mockRejectedValue(full)
      try {
        expect(await trackedMemoryLink(dir)).toBeNull()
        expect((await historyStatus(dir)).notFollowed).toBeNull()
        if (there) expect(write).not.toHaveBeenCalled()
      } finally {
        write.mockRestore()
      }
    }
  })

  it('a folder that leads elsewhere after its wait for a turn is not read', async () => {
    const { repo, dir } = await ready('waited')
    const busy: string[] = []
    for (let i = 0; i < 3; i++) {
      const other = await newRepo(`busy-${i}`)
      await put(other.dir, 'hot.md', `${i}\n`)
      busy.push(other.dir)
    }
    const real = vi.mocked(runFile).getMockImplementation()!
    const reading = new Set<string>()
    let answer = (): void => {}
    const silence = new Promise<void>((resolve) => (answer = resolve))
    vi.mocked(runFile).mockImplementation((async (file, args, options) => {
      if (args.includes('hash-object')) {
        reading.add(options!.cwd as string)
        await silence
      }
      return real(file, args, options)
    }) as typeof runFile)
    const held = busy.map((other) => snapshotMemory(other))
    let late: Promise<string> | undefined
    try {
      await vi.waitFor(() => expect(reading.size).toBe(3), { timeout: 4000 })
      late = snapshotMemory(dir)
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const to = path.join(root, 'private', 'folder')
      await linkAway(repo, '.harnu/memory', to)
      track(repo, '.harnu/memory')
      await put(to, 'own.md', OWN)
    } finally {
      answer()
      await Promise.all([...held, late])
      vi.mocked(runFile).mockImplementation(real)
    }

    expect(await late).not.toBe('committed')
    expect(() => hgit(dir, 'cat-file', '-e', ownBlob)).toThrow()
    expect(await snapshotMemory(dir)).toBe('not-followed')
  }, 30_000)

  it('a link that was not followed is told until a snapshot succeeds', async () => {
    const { repo, dir } = await ready('told-after')
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))
    const real = vi.mocked(runFile).getMockImplementation()!
    vi.mocked(runFile).mockImplementation(((file, args, options) =>
      args.includes('ls-files')
        ? Promise.reject(new Error('timed out'))
        : real(file, args, options)) as typeof runFile)
    try {
      expect(await snapshotMemory(dir)).toBe('not-followed')
    } finally {
      vi.mocked(runFile).mockImplementation(real)
    }

    expect((await historyStatus(dir)).notFollowed).toEqual({
      link: '.harnu/memory',
      why: 'unknown'
    })

    expect(await snapshotMemory(dir)).toBe('unchanged')
    expect((await historyStatus(dir)).notFollowed).toBeNull()
  })

  it.skipIf(process.platform === 'win32')(
    'the person own link is followed in a project another user owns',
    async () => {
      const { repo, dir } = await ready('owned-by-another')
      await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))
      await put(dir, 'hot.md', 'kept all the same\n')
      const real = vi.mocked(runFile).getMockImplementation()!
      vi.mocked(runFile).mockImplementation(((file, args, options) =>
        real(file, args, {
          ...options,
          env: { ...options?.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }
        })) as typeof runFile)
      try {
        expect(await snapshotMemory(dir)).toBe('committed')
      } finally {
        vi.mocked(runFile).mockImplementation(real)
      }

      expect(kept(dir, 'hot.md')).toBe('kept all the same\n')
    }
  )

  it('a link of a project without git is the person own, and followed', async () => {
    const { repo, dir } = await newRepo('no-git')
    await fs.rm(path.join(repo, '.git'), { recursive: true })
    await put(dir, 'hot.md', 'one\n')
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))

    expect(await snapshotMemory(dir)).toBe('committed')
    expect(kept(dir, 'hot.md')).toBe('one\n')
  })

  it('a git that cannot answer means not followed, this time', async () => {
    const { repo, dir } = await ready('no-answer')
    await linkAway(repo, '.harnu/memory', path.join(root, 'synced'))
    const real = vi.mocked(runFile).getMockImplementation()!
    vi.mocked(runFile).mockImplementation(((file, args, options) =>
      args.includes('ls-files')
        ? Promise.reject(new Error('timed out'))
        : real(file, args, options)) as typeof runFile)
    try {
      await notFollowed(dir, '.harnu/memory')
    } finally {
      vi.mocked(runFile).mockImplementation(real)
    }
    expect(await snapshotMemory(dir)).toBe('unchanged')
  })

  it('without a link, git is not asked what it tracks', async () => {
    const { dir } = await ready('no-link')
    vi.mocked(runFile).mockClear()

    await snapshotMemory(dir)

    const asked = vi.mocked(runFile).mock.calls.filter(([, args]) => args.includes('ls-files'))
    expect(asked).toEqual([])
  })
})
