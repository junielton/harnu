/**
 * Memory chapter 6 D-S-2 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, "Where the history
 * lives" and S-2, AC-3 to AC-7): every memory has a history in a git directory outside it. Real git
 * and real files, all of it invented, under a fake home: the history of a test is never the
 * operator's.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { execFile, execFileSync } from 'node:child_process'
import { createHook } from 'node:async_hooks'
import { promises as fs } from 'node:fs'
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

import {
  appendMemoryEntry,
  ensureScaffold,
  resolveMemoryLocation
} from '../src/main/mcp/memory-store'
import { globalRoot, proposeGlobalPage, acceptProposal } from '../src/main/mcp/memory-global-store'
import { createCardFile, deleteCardFile, writeCardFields } from '../src/main/roadmap-ipc'
import {
  acceptRemoval,
  historyDirFor,
  historyStatus,
  snapshotMemory
} from '../src/main/mcp/memory-history-core'
import {
  memoryHistoryIdle,
  quitMemoryHistory,
  registerMemoryHistory
} from '../src/main/memory-history'
import { centralMemoryFolderName } from '../src/main/mcp/memory-core'
import { realTmpdir } from './helpers/tmp'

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

      await put(dir, page, 'cut\n')
      await fs.unlink(path.join(dir, 'pages/concept-0.md'))
      await snapshotMemory(dir)

      // Changes are still committed, removals are not.
      expect(kept(dir, page)).toBe('cut\n')
      expect(tracked(dir)).toContain('pages/concept-0.md')
      let held = (await historyStatus(dir)).held
      expect(held.map((h) => `${h.path} ${h.why}`).sort()).toEqual(
        [`${page} emptied`, 'pages/concept-0.md missing'].sort()
      )
      const emptied = held.find((h) => h.path === page)!
      expect(hgit(dir, 'show', `${emptied.commit}:${page}`)).toBe(pages.get(page))

      // Gutted again, the good version is still the one named.
      await put(dir, page, 'cut\nagain\n')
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

/** The longest stretch of CPU the main thread spent in one go while `run` was under way. */
async function longestStretch(run: () => Promise<unknown>): Promise<number> {
  const cpu = (): number => {
    const { user, system } = process.threadCpuUsage()
    return (user + system) / 1000
  }
  const open: number[] = []
  let longest = 0
  const hook = createHook({
    before: () => void open.push(cpu()),
    after: () => {
      const from = open.pop()
      if (from !== undefined) longest = Math.max(longest, cpu() - from)
    }
  })
  hook.enable()
  try {
    await run()
  } finally {
    hook.disable()
  }
  return longest
}

describe('AC-7', () => {
  it('no stretch on the main process', async () => {
    const { dir } = await newRepo()
    await ensureScaffold(dir, NOW)
    const card = '---\nstatus: backlog\n---\nAn invented card.\n'
    await fs.mkdir(path.join(dir, 'roadmap'), { recursive: true })
    for (let at = 0; at < 2500; at += 100) {
      await Promise.all(
        Array.from({ length: 100 }, (_, i) =>
          Promise.all([
            put(
              dir,
              `sessions/2026-11-02-${(at + i).toString(16).padStart(8, '0')}.md`,
              'digest\n'
            ),
            at + i < 1300 ? put(dir, `roadmap/T${at + i}-card.md`, card) : undefined
          ])
        )
      )
    }

    // The first snapshot of the whole memory, then two that find something to do: the shortest of
    // the longest stretches is the engine's own, the rest is the test runner's and the collector's.
    const worst: number[] = []
    for (let n = 0; n < 3; n++) {
      if (n > 0) await put(dir, `roadmap/T${n}-card.md`, `${card}${n}\n`)
      worst.push(await longestStretch(() => snapshotMemory(dir)))
    }
    expect(tracked(dir)).toHaveLength(3802)
    expect(Math.min(...worst)).toBeLessThan(5)
    expect(worst[0]).toBeLessThan(15)

    // An append returns before git is asked for anything.
    fakeTimers()
    await registerMemoryHistory()
    const before = commits(dir)
    const started = performance.now()
    await appendMemoryEntry({
      memoryDir: dir,
      page: 'decisions',
      entry: '## Appended',
      author: 'agent',
      now: NOW
    })
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(commits(dir)).toBe(before)
    await pass(2000)
    expect(commits(dir)).toBe(before + 1)
  }, 120_000)
})
