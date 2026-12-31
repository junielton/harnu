/**
 * Memory chapter 6 D-S-5 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, S-5, AC-11 and
 * AC-12): the history is saved to one file and loaded again without overwriting a page or removing
 * a version, and Clear history leaves no earlier text to be read. Real git and real files, all of
 * it invented, under a fake home.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { existsSync, promises as fs, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import * as os from 'node:os'
import * as path from 'node:path'
import { inflateSync } from 'node:zlib'
import { buildSync } from 'esbuild'

const app = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, args?: unknown) => unknown>(),
  save: [] as unknown[],
  open: [] as unknown[],
  saveAnswer: { canceled: true } as { canceled: boolean; filePath?: string },
  openAnswer: { canceled: true, filePaths: [] } as { canceled: boolean; filePaths: string[] }
}))
vi.mock('electron', () => ({
  app: { getPath: (): string => app.userData, isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {
    showSaveDialog: async (...args: unknown[]) => {
      app.save.push(args.at(-1))
      return app.saveAnswer
    },
    showOpenDialog: async (...args: unknown[]) => {
      app.open.push(args.at(-1))
      return app.openAnswer
    }
  },
  shell: {},
  BrowserWindow: class {
    static fromWebContents(): null {
      return null
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args?: unknown) => unknown): void => {
      app.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
// Passes through: some tests make git fail, or act in the middle of a call.
vi.mock('../src/main/spawn-runner', async (original) => {
  const real = await original<typeof import('../src/main/spawn-runner')>()
  return { ...real, runFile: vi.fn(real.runFile) }
})

import { appendMemoryEntry, ensureScaffold, DECISIONS_SEED } from '../src/main/mcp/memory-store'
import { globalRoot } from '../src/main/mcp/memory-global-store'
import { historyDirFor, historyStatus, snapshotMemory } from '../src/main/mcp/memory-history-core'
import { listHistory, restoreMemory, restorePage } from '../src/main/memory-history-restore'
import { clearHistory, loadBackup, saveBackup } from '../src/main/memory-backup'
import { rebuildHistory } from '../src/main/mcp/memory-history-bundle'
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

function useHome(at: string): void {
  process.env.HOME = at
  process.env.USERPROFILE = at
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-backup-'))
  home = path.join(root, 'home')
  app.userData = path.join(root, 'userData')
  app.save.length = 0
  app.open.length = 0
  await fs.mkdir(home)
  await fs.mkdir(app.userData)
  useHome(home)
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

const gitInput = (cwd: string, input: string | Buffer, ...args: string[]): string =>
  execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8', input, stdio: 'pipe' })

/** git on the history of `memoryDir`. */
function hgit(memoryDir: string, ...args: string[]): string {
  const at = historyDirFor(memoryDir)
  expect(at.startsWith(root)).toBe(true)
  return git(root, '--git-dir', at, ...args)
}

const head = (memoryDir: string): string => hgit(memoryDir, 'rev-parse', 'HEAD').trim()
const commits = (memoryDir: string): string[] =>
  hgit(memoryDir, 'rev-list', 'HEAD').split('\n').filter(Boolean)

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
  await put(dir, 'hot.md', '# hot\nWe stopped at the invented queue.\n')
  await put(dir, 'pages/concept-queue.md', '# Queue\nAn invented page.\n')
  await put(dir, 'sessions/2026-11-01-abcd1234.md', 'an invented digest\n')
  await put(dir, 'roadmap/T1-card.md', '---\nid: T1\nstatus: backlog\n---\nbody\n')
  await put(dir, 'assets/shot.png', ASSET)
  await put(dir, 'notes/latin.md', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]))
  await put(dir, 'pages/a page with spaces é.md', 'odd name\n')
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
const backupFile = (name = 'memory.bundle'): string => path.join(root, name)
const PROJECT = { global: false }

async function saved(dir: string, file = backupFile(), global = false): Promise<string> {
  expect(await saveBackup(dir, file, { global })).toMatchObject({ ok: true })
  return file
}

/** Load, saying yes to the question when one is asked. */
async function load(
  dir: string,
  file: string,
  opts: { global: boolean } = PROJECT
): ReturnType<typeof loadBackup> {
  const first = await loadBackup(dir, file, opts)
  if (!first.ok && first.why === 'confirm') {
    return loadBackup(dir, file, { ...opts, confirm: first.token })
  }
  return first
}

/** A fresh computer: another home, so that there is no history at all. */
async function newComputer(): Promise<void> {
  const other = path.join(root, 'other-home')
  await fs.mkdir(other)
  useHome(other)
}

/** Every file under `dir`, with what is in it; a compressed git object is opened. */
async function everything(dir: string): Promise<{ file: string; bytes: Buffer }[]> {
  const out: { file: string; bytes: Buffer }[] = []
  const names = await fs.readdir(dir, { recursive: true, withFileTypes: true }).catch(() => [])
  for (const entry of names) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    const raw = await fs.readFile(file)
    out.push({ file, bytes: raw })
    try {
      out.push({ file, bytes: inflateSync(raw) })
    } catch {
      // Not a loose object.
    }
  }
  return out
}

/** Every blob git can find in a git directory, reachable or not, packed or loose. */
function allBlobs(gitDir: string): string[] {
  const list = git(root, '--git-dir', gitDir, 'cat-file', '--batch-check', '--batch-all-objects')
  return list
    .split('\n')
    .filter((l) => l.includes(' blob '))
    .map((l) => git(root, '--git-dir', gitDir, 'cat-file', 'blob', l.split(' ')[0]))
}

/** Whether `text` can be read from anything that is in the history folder of this home. */
async function readable(text: string): Promise<string[]> {
  const history = path.join(os.homedir(), '.harnu', 'history')
  const found = (await everything(history))
    .filter(({ bytes }) => bytes.includes(text))
    .map(({ file }) => path.relative(history, file))
  for (const name of await fs.readdir(history).catch(() => [])) {
    const gitDir = path.join(history, name)
    if (!existsSync(path.join(gitDir, 'HEAD'))) continue
    if (allBlobs(gitDir).some((blob) => blob.includes(text))) found.push(`${name}: a git object`)
  }
  return found
}

// ---- A file written by hand, as a stranger might ---------------------------------------------

type Item = { mode: string; path: string; body: string }

/**
 * A backup made by hand: a bundle with the two names Harnu's has, whose tree holds `items`, with
 * no check by git of what a tree may hold.
 */
async function forged(
  items: Item[],
  opts: {
    format?: number
    meta?: string
    global?: boolean
    project?: string | null
    hash?: 'sha1' | 'sha256'
  } = {}
): Promise<string> {
  const made = await fs.mkdtemp(path.join(root, 'forged-'))
  git(made, 'init', '-q', '--bare', `--object-format=${opts.hash ?? 'sha1'}`, '.')
  const blob = (body: string): string => gitInput(made, body, 'hash-object', '-w', '--stdin').trim()
  const raw = (kind: string, bytes: Buffer): string =>
    gitInput(made, bytes, 'hash-object', '-t', kind, '-w', '--stdin', '--literally').trim()
  const tree = (list: Item[]): string => {
    const folders = new Map<string, Item[]>()
    const entries: [string, string, string][] = []
    for (const item of list) {
      const slash = item.path.indexOf('/')
      if (slash < 0) entries.push([item.mode, item.path, blob(item.body)])
      else {
        const top = item.path.slice(0, slash)
        folders.set(top, [
          ...(folders.get(top) ?? []),
          { ...item, path: item.path.slice(slash + 1) }
        ])
      }
    }
    for (const [name, inner] of folders) entries.push(['40000', name, tree(inner)])
    entries.sort((a, b) => Buffer.compare(Buffer.from(a[1]), Buffer.from(b[1])))
    return raw(
      'tree',
      Buffer.concat(
        entries.map(([mode, name, oid]) =>
          Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(oid, 'hex')])
        )
      )
    )
  }
  const top = tree(items)
  const commit = git(made, 'commit-tree', top, '-m', 'snapshot').trim()
  const meta =
    opts.meta ??
    JSON.stringify({
      harnu: 'memory-backup',
      format: opts.format ?? 1,
      global: opts.global ?? false,
      project: opts.project ?? null
    })
  const note = git(made, 'commit-tree', top, '-p', commit, '-m', meta).trim()
  git(made, 'update-ref', 'refs/heads/history', commit)
  git(made, 'update-ref', 'refs/harnu/backup', note)
  const file = path.join(made, 'forged.bundle')
  git(made, 'bundle', 'create', '-q', file, 'refs/heads/history', 'refs/harnu/backup')
  return file
}

const page = (at: string, body = 'from a stranger\n'): Item => ({
  mode: '100644',
  path: at,
  body
})

// ---- AC-11 ------------------------------------------------------------------------------------

describe('a backup file', () => {
  it('backup never replaces history', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await versions(dir, PAGE, ['ONE of the queue\n', 'TWO of the queue\n'])
    const all = await contents(dir)
    const file = await saved(dir)

    // ---- On an empty home: every page is back, byte for byte, with its versions.
    await newComputer()
    await fs.rm(dir, { recursive: true })
    const back = await load(dir, file)
    expect(back).toMatchObject({ ok: true, left: [] })
    expect(await contents(dir)).toEqual(all)
    expect((await listHistory(dir, { page: PAGE })).rows.length).toBeGreaterThanOrEqual(3)
    expect(await historyStatus(dir)).toMatchObject({ held: [] })

    // ---- Over a newer history: no commit goes, no page is written over.
    await versions(dir, PAGE, ['NEWER queue\n'])
    await put(dir, 'hot.md', 'newer hot\n')
    await fs.rm(path.join(dir, 'assets/shot.png'))
    await snapshotMemory(dir)
    const before = commits(dir)
    const now = await contents(dir)

    const again = await load(dir, file)
    expect(again).toMatchObject({ ok: true, written: ['assets/shot.png'] })
    expect(again.ok && again.left.map((l) => [l.path, l.why]).sort()).toEqual([
      ['hot.md', 'there'],
      [PAGE, 'there']
    ])
    expect(await contents(dir)).toEqual({ ...now, 'assets/shot.png': all['assets/shot.png'] })
    const after = new Set(commits(dir))
    expect(before.filter((c) => !after.has(c))).toEqual([])

    // ---- Over a history that grew apart from the file: the two are joined, both whole.
    useHome(path.join(root, 'third-home'))
    await fs.mkdir(os.homedir())
    await versions(dir, 'hot.md', ['only ever here\n'])
    const apart = commits(dir)
    expect(await load(dir, file)).toMatchObject({ ok: true })
    const joined = new Set(commits(dir))
    for (const commit of apart) expect(joined.has(commit)).toBe(true)
    expect(joined.size).toBeGreaterThan(apart.length)
    expect(await read(dir, 'hot.md')).toBe('only ever here\n')
  })

  it('brings the history of another computer beside the one here, every version readable', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const [first] = await versions(dir, PAGE, ['THEIR second\n'])
    const file = await saved(dir)

    await newComputer()
    await fs.rm(dir, { recursive: true })
    await put(dir, 'hot.md', 'written here before the load\n')
    await snapshotMemory(dir)
    const mine = commits(dir)
    expect(await load(dir, file)).toMatchObject({
      ok: true,
      left: [{ path: 'hot.md', why: 'there' }]
    })
    const after = new Set(commits(dir))
    for (const commit of [...mine, first]) expect(after.has(commit)).toBe(true)
    expect(await read(dir, 'hot.md')).toBe('written here before the load\n')

    // Their change of the page is a row, and it restores what was there before it.
    const rows = (await listHistory(dir, { page: PAGE })).rows
    expect(rows.map((r) => r.commit)).toContain(first)
    const asked = await restorePage(dir, { commit: first, page: PAGE })
    expect(asked).toMatchObject({ why: 'confirm' })
    if (asked.ok || asked.why !== 'confirm') return
    await restorePage(dir, { commit: first, page: PAGE, confirm: asked.token })
    expect(await read(dir, PAGE)).toContain('An invented page.')
  })

  it('Restore memory brings back no entry that only the loaded history had', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await decide(dir, '## Theirs, taken out\nInvented, then removed on their computer.')
    await snapshotMemory(dir)
    await put(dir, 'decisions.md', DECISIONS_SEED + '\n## Theirs, kept\nInvented.\n')
    await snapshotMemory(dir)
    const file = await saved(dir)

    await newComputer()
    await fs.rm(dir, { recursive: true })
    await ensureScaffold(dir, NOW)
    await decide(dir, '## Mine\nInvented here.')
    await snapshotMemory(dir)
    await load(dir, file)
    // Gutted: held, and brought back.
    await put(dir, 'decisions.md', DECISIONS_SEED)
    expect(await restoreMemory(dir)).toMatchObject({ ok: true })
    const back = await read(dir, 'decisions.md')
    expect(back).toContain('## Mine')
    expect(back).not.toContain('Theirs')
  })

  it(
    'lists a hundred a page over two lines of history, none twice and none lost',
    {
      timeout: 240_000
    },
    async () => {
      const { dir } = await newRepo()
      await ensureScaffold(dir, NOW)
      await snapshotMemory(dir)
      for (let i = 0; i < 70; i++) await versions(dir, PAGE, [`theirs ${i}\n`])
      const file = await saved(dir)
      await newComputer()
      await fs.rm(dir, { recursive: true })
      await ensureScaffold(dir, NOW)
      for (let i = 0; i < 70; i++) await versions(dir, 'hot.md', [`mine ${i}\n`])
      await load(dir, file)

      const rows = []
      let cursor: string | undefined
      do {
        const list = await listHistory(dir, { cursor })
        rows.push(...list.rows)
        cursor = list.next ?? undefined
      } while (cursor)
      const keys = rows.map((r) => `${r.commit} ${r.page}`)
      expect(new Set(keys).size).toBe(keys.length)
      const expected = hgit(dir, 'log', '--no-merges', '--name-only', '--format=', 'HEAD')
        .split('\n')
        .filter(Boolean)
      expect(keys).toHaveLength(expected.length)
    }
  )

  it('takes a seed page Harnu made for a page that is not there', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const all = await contents(dir)
    const file = await saved(dir)
    await newComputer()
    await fs.rm(dir, { recursive: true })
    await ensureScaffold(dir, NOW)
    expect(await load(dir, file)).toMatchObject({ ok: true, left: [] })
    expect(await contents(dir)).toEqual(all)

    // With an entry of its own it is a page, and it is left.
    await fs.rm(dir, { recursive: true })
    await ensureScaffold(dir, NOW)
    await decide(dir, '## Written here\nInvented.')
    const mine = await read(dir, 'decisions.md')
    const answer = await load(dir, file)
    expect(answer.ok && answer.left).toEqual([{ path: 'decisions.md', why: 'there' }])
    expect(await read(dir, 'decisions.md')).toBe(mine)
    expect(mine).not.toBe(DECISIONS_SEED)
  })

  it('loads twice to the same memory, and says when nothing was missing', async () => {
    const { dir } = await newRepo()
    const all = await memory(dir)
    const file = await saved(dir)
    expect(await load(dir, file)).toEqual({ ok: true, written: [], left: [] })
    expect(await contents(dir)).toEqual(all)
    expect(await load(dir, file)).toEqual({ ok: true, written: [], left: [] })
  })

  it('saves over the file that stands there, through a temporary file beside it', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = backupFile()
    await fs.writeFile(file, 'something else')
    await saved(dir, file)
    expect((await fs.readFile(file)).subarray(0, 15).toString()).toMatch(/^# v[23] git bundle/)
    expect((await fs.readdir(root)).filter((n) => n.includes('memory.bundle'))).toEqual([
      'memory.bundle'
    ])
    if (posix) expect((await fs.stat(file)).mode & 0o777).toBe(0o600)
    // Nothing of it stays in the history.
    expect(hgit(dir, 'for-each-ref', '--format=%(refname)').trim()).toBe('refs/heads/history')
  })

  it('holds what was written a moment ago', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await put(dir, 'hot.md', 'typed just now\n')
    const file = await saved(dir)
    await newComputer()
    await fs.rm(dir, { recursive: true })
    await load(dir, file)
    expect(await read(dir, 'hot.md')).toBe('typed just now\n')
  })

  it('writes nothing when the snapshot fails, and keeps the file that stands there', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = backupFile()
    await fs.writeFile(file, 'kept')
    await put(dir, 'hot.md', 'changed\n')
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      if (args.includes('commit-tree')) throw new Error('git: invented failure')
      return realRunFile(command, args, opts)
    })
    expect(await saveBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'snapshot-failed' })
    expect(await fs.readFile(file, 'utf8')).toBe('kept')
  })

  it('says the disk is full, and keeps the file that stands there', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = backupFile()
    await fs.writeFile(file, 'kept')
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      if (args.includes('bundle')) {
        return Promise.reject(
          new Error('fatal: write error: No space left on device')
        ) as ReturnType<typeof runFile>
      }
      return realRunFile(command, args, opts)
    })
    expect(await saveBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'disk-full' })
    expect(await fs.readFile(file, 'utf8')).toBe('kept')
    expect((await fs.readdir(root)).filter((n) => n.includes('bundle'))).toEqual(['memory.bundle'])
  })

  it('knows a full disk by the words git has for it', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      if (args.includes('bundle')) {
        const words = "fatal: sha1 file '<stdout>' write error. Out of diskspace"
        return Promise.reject(new Error(words)) as ReturnType<typeof runFile>
      }
      return realRunFile(command, args, opts)
    })
    expect(await saveBackup(dir, backupFile(), PROJECT)).toEqual({ ok: false, why: 'disk-full' })
  })

  it('names each file that is not in it', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await fs.writeFile(path.join(dir, 'pages/huge.md'), Buffer.alloc(21 * 1024 * 1024, 'a'))
    if (posix) await fs.symlink('pages/concept-queue.md', path.join(dir, 'pointer.md'))
    const answer = await saveBackup(dir, backupFile(), PROJECT)
    expect(answer).toMatchObject({ ok: true })
    expect(answer.ok && answer.leftOut).toEqual(
      expect.arrayContaining([
        { path: 'pages/huge.md', why: 'too-big' },
        ...(posix ? [{ path: 'pointer.md', why: 'link' }] : [])
      ])
    )
  })

  it('is not saved inside the memory or its history', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    for (const at of [path.join(dir, 'x.bundle'), path.join(historyDirFor(dir), 'x.bundle')]) {
      expect(await saveBackup(dir, at, PROJECT)).toEqual({ ok: false, why: 'inside-memory' })
      expect(existsSync(at)).toBe(false)
    }
  })

  it('brings back the memory of every project', async () => {
    const dir = globalRoot()
    await put(dir, 'pages/concept-invented.md', 'shared by every project\n')
    await snapshotMemory(dir)
    const file = await saved(dir, backupFile(), true)
    await newComputer()
    const there = globalRoot()
    expect(await load(there, file, { global: true })).toMatchObject({ ok: true })
    expect(await read(there, 'pages/concept-invented.md')).toBe('shared by every project\n')
  })
})

describe('a backup file that is not to be trusted', () => {
  /** Nothing of the memory or of its history changed. */
  async function untouched(dir: string, file: string, why: string): Promise<void> {
    const before = { pages: await contents(dir), commits: commits(dir) }
    expect(await loadBackup(dir, file, PROJECT)).toEqual({ ok: false, why })
    expect({ pages: await contents(dir), commits: commits(dir) }).toEqual(before)
    expect(existsSync(path.join(historyDirFor(dir), 'harnu-incoming'))).toBe(false)
  }

  it('says when the file is no backup', async () => {
    const { repo, dir } = await newRepo()
    await memory(dir)
    const text = backupFile('notes.txt')
    await fs.writeFile(text, 'not a bundle at all\n')
    await untouched(dir, text, 'not-backup')
    const plain = backupFile('code.bundle')
    git(repo, 'bundle', 'create', '-q', plain, 'HEAD')
    await untouched(dir, plain, 'not-backup')
    await untouched(dir, path.join(root, 'absent.bundle'), 'file-unreadable')
    await untouched(dir, repo, 'file-unreadable')
    await untouched(dir, await forged([page('a.md')], { meta: 'hello' }), 'not-backup')
  })

  it('says when the file is cut short or damaged', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = await saved(dir)
    const whole = await fs.readFile(file)
    await fs.writeFile(file, whole.subarray(0, whole.length - 200))
    await untouched(dir, file, 'damaged')
    const flipped = Buffer.from(whole)
    flipped[flipped.length - 100] ^= 0xff
    await fs.writeFile(file, flipped)
    await untouched(dir, file, 'damaged')
  })

  it('says when a newer Harnu saved it', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await untouched(dir, await forged([page('a.md')], { format: 2 }), 'newer')
  })

  it('says when it is bigger than a backup is', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = await saved(dir)
    // Sparse: it takes no disk.
    await fs.truncate(file, 2 * 1024 ** 3)
    await untouched(dir, file, 'too-big')
    await untouched(
      dir,
      await forged([page('pages/bomb.md', 'a'.repeat(21 * 1024 * 1024))]),
      'not-backup'
    )
  })

  it('writes nothing through a path that leads out, into git, or that is no plain file', async () => {
    const { repo, dir } = await newRepo()
    await memory(dir)
    for (const bad of [
      '../escaped.md',
      'pages/../../escaped.md',
      '.git/hooks/post-commit',
      '.GIT/config'
    ]) {
      await untouched(dir, await forged([page('fine.md'), page(bad)]), 'not-backup')
      expect(existsSync(path.join(dir, 'fine.md')), bad).toBe(false)
    }
    await untouched(
      dir,
      await forged([{ mode: '100755', path: 'run.sh', body: 'x' }]),
      'not-backup'
    )
    await untouched(dir, await forged([{ mode: '160000', path: 'sub', body: 'x' }]), 'not-backup')
    expect(existsSync(path.join(repo, '.harnu', 'escaped.md'))).toBe(false)
    expect(existsSync(path.join(repo, 'escaped.md'))).toBe(false)
  })

  it('makes no link, and writes through none', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const outside = path.join(root, 'outside')
    await fs.mkdir(outside)
    if (posix) await fs.symlink(outside, path.join(dir, 'away'))
    const file = await forged([
      { mode: '120000', path: 'leads.md', body: '/etc/hostname' },
      page('away/inside.md'),
      page('fine.md')
    ])
    const answer = await load(dir, file)
    expect(answer).toMatchObject({ ok: true })
    if (!answer.ok) return
    expect(answer.written).toContain('fine.md')
    expect(answer.left).toContainEqual({ path: 'leads.md', why: 'link' })
    expect(existsSync(path.join(dir, 'leads.md'))).toBe(false)
    if (posix) {
      expect(answer.left).toContainEqual({ path: 'away/inside.md', why: 'in-the-way' })
      expect(await fs.readdir(outside)).toEqual([])
    }
  })

  it('runs no hook and takes no setting that came with a file', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = await forged([page('hooks/post-commit', 'x'), page('config', '[core]\n')])
    await load(dir, file)
    expect(existsSync(path.join(historyDirFor(dir), 'hooks', 'post-commit'))).toBe(false)
    const config = await fs.readFile(path.join(historyDirFor(dir), 'config'), 'utf8')
    expect(config).not.toContain('[core]\n[core]')
  })

  it('asks before it brings in the backup of another project', async () => {
    const one = await newRepo('one')
    await memory(one.dir)
    const file = await saved(one.dir)
    const two = await newRepo('two')
    await put(two.dir, 'hot.md', 'the hot page of two\n')
    await snapshotMemory(two.dir)
    const before = { pages: await contents(two.dir), commits: commits(two.dir) }

    const asked = await loadBackup(two.dir, file, PROJECT)
    expect(asked).toMatchObject({ ok: false, why: 'confirm' })
    if (asked.ok || asked.why !== 'confirm') return
    expect(asked.would.map((w) => w.path)).toContain(PAGE)
    expect({ pages: await contents(two.dir), commits: commits(two.dir) }).toEqual(before)
    // A yes to something else is no yes.
    expect(await loadBackup(two.dir, file, { ...PROJECT, confirm: 'else' })).toMatchObject({
      why: 'confirm'
    })
    expect(await loadBackup(two.dir, file, { ...PROJECT, confirm: asked.token })).toMatchObject({
      ok: true
    })
    expect(await read(two.dir, 'hot.md')).toBe('the hot page of two\n')
    expect(await read(two.dir, PAGE)).toContain('An invented page.')

    // The memory of every project is another one too.
    await put(globalRoot(), 'pages/concept-shared.md', 'shared\n')
    await snapshotMemory(globalRoot())
    const shared = await saved(globalRoot(), backupFile('shared.bundle'), true)
    expect(await loadBackup(two.dir, shared, PROJECT)).toMatchObject({ why: 'confirm' })
  })

  it('writes what it can on a full disk, says so, and finishes when asked again', async () => {
    const { dir } = await newRepo()
    const all = await memory(dir)
    const file = await saved(dir)
    await newComputer()
    await fs.rm(dir, { recursive: true })
    const real = fs.writeFile
    const full = vi.spyOn(fs, 'writeFile').mockImplementation(async (target, ...rest) => {
      if (String(target).includes(`${path.sep}pages${path.sep}`)) {
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
      }
      return real(target, ...(rest as [string]))
    })
    const answer = await load(dir, file)
    full.mockRestore()
    expect(answer).toMatchObject({ ok: true })
    if (!answer.ok) return
    expect(answer.left.map((l) => l.why)).toContain('disk-full')
    expect(answer.left.every((l) => l.why === 'disk-full')).toBe(true)
    expect(await load(dir, file)).toMatchObject({ ok: true, left: [] })
    expect(await contents(dir)).toEqual(all)
  })

  it('says the disk is full when the file cannot be opened beside the history', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = await saved(dir)
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      if (args.includes('unbundle')) {
        return Promise.reject(
          new Error('fatal: write error: No space left on device')
        ) as ReturnType<typeof runFile>
      }
      return realRunFile(command, args, opts)
    })
    await untouched(dir, file, 'disk-full')
  })

  it('says when git is missing', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = await saved(dir)
    vi.mocked(runFile).mockImplementation(() => {
      throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
    })
    expect(await loadBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'no-git' })
    expect(await saveBackup(dir, backupFile('two.bundle'), PROJECT)).toEqual({
      ok: false,
      why: 'no-git'
    })
    expect(await clearHistory(dir)).toEqual({ ok: false, why: 'no-git' })
  })
})

// ---- AC-12 ------------------------------------------------------------------------------------

const SECRET = 'invented sentence that must be gone'

/** A memory with an old page version, a removed page and a secret in both. */
async function withPast(dir: string): Promise<Record<string, string>> {
  await memory(dir)
  await versions(dir, PAGE, [`${SECRET} in a version\n`, 'the page as it is\n'])
  await put(dir, 'pages/concept-gone.md', `${SECRET} in a removed page\n`)
  await snapshotMemory(dir)
  await fs.rm(path.join(dir, 'pages/concept-gone.md'))
  await snapshotMemory(dir)
  expect(await readable(SECRET)).not.toEqual([])
  return contents(dir)
}

async function clear(dir: string): ReturnType<typeof clearHistory> {
  const asked = await clearHistory(dir)
  expect(asked).toMatchObject({ ok: false, why: 'confirm' })
  if (asked.ok || asked.why !== 'confirm') return asked
  return clearHistory(dir, { confirm: asked.token })
}

describe('Clear history', () => {
  it('clear removes old versions only', async () => {
    const { dir } = await newRepo()
    const pages = await withPast(dir)
    // Packed as well as loose: a long history has both.
    hgit(dir, 'repack', '-a', '-q')
    hgit(dir, '-c', 'core.logAllRefUpdates=always', 'update-ref', '-m', 'x', 'HEAD', head(dir))

    expect(await clear(dir)).toEqual({ ok: true })
    expect(await readable(SECRET)).toEqual([])
    expect(await contents(dir)).toEqual(pages)
    expect(commits(dir)).toHaveLength(1)
    for (const [file, body] of Object.entries(pages)) {
      const oid = hgit(dir, 'rev-parse', `HEAD:${file}`).trim()
      expect(
        execFileSync('git', ['--git-dir', historyDirFor(dir), 'cat-file', 'blob', oid], {
          env: cleanEnv()
        }).toString('base64'),
        file
      ).toBe(body)
    }
    expect(await historyStatus(dir)).toMatchObject({ held: [], lastFailure: null })
    expect((await historyStatus(dir)).lastSnapshotAt).not.toBeNull()
    expect(await fs.readdir(path.dirname(historyDirFor(dir)))).toEqual([
      path.basename(historyDirFor(dir))
    ])
    hgit(dir, 'fsck', '--full')
    // It goes on as before.
    await versions(dir, 'hot.md', ['after the clear\n'])
    expect((await listHistory(dir, { page: 'hot.md' })).rows).toHaveLength(2)

    // ---- Refused with a page held or the folder missing.
    await fs.rm(path.join(dir, 'pages'), { recursive: true })
    await fs.rm(path.join(dir, 'sessions'), { recursive: true })
    await fs.rm(path.join(dir, 'notes'), { recursive: true })
    await fs.rm(path.join(dir, 'hot.md'))
    await fs.rm(path.join(dir, 'decisions.md'))
    expect(await clearHistory(dir)).toEqual({ ok: false, why: 'held' })
    const kept = commits(dir)
    await fs.rm(dir, { recursive: true })
    expect(await clearHistory(dir)).toEqual({ ok: false, why: 'held' })
    expect(await clearHistory(dir, { confirm: 'x' })).toEqual({ ok: false, why: 'held' })
    expect(commits(dir)).toEqual(kept)
  })

  it('is refused by the core itself while history has the only copy', async () => {
    const { dir } = await newRepo()
    await withPast(dir)
    await put(dir, 'decisions.md', DECISIONS_SEED)
    await decide(dir, '## To be lost\nInvented.')
    await snapshotMemory(dir)
    await put(dir, 'decisions.md', DECISIONS_SEED)
    await snapshotMemory(dir)
    expect((await historyStatus(dir)).held).not.toEqual([])
    const kept = commits(dir)
    expect(await rebuildHistory(dir)).toBe('held')
    expect(commits(dir)).toEqual(kept)
  })

  it('names what is lost, and takes only the yes to what was shown', async () => {
    const { dir } = await newRepo()
    await withPast(dir)
    const count = commits(dir).length
    const since = Number(hgit(dir, 'log', '--reverse', '--format=%ct').split('\n')[0]) * 1000
    const asked = await clearHistory(dir)
    expect(asked).toMatchObject({ ok: false, why: 'confirm', versions: count, since })
    if (asked.ok || asked.why !== 'confirm') return
    await versions(dir, 'hot.md', ['one more\n'])
    expect(await clearHistory(dir, { confirm: asked.token })).toMatchObject({
      why: 'confirm',
      versions: count + 1
    })
    expect(commits(dir)).toHaveLength(count + 1)
    expect(await readable(SECRET)).not.toEqual([])
  })

  it('says where an older history kept apart stays, and only when there is one', async () => {
    const { repo, dir } = await newRepo()
    await withPast(dir)
    expect(await clearHistory(dir)).toMatchObject({ why: 'confirm', apart: null })

    // Another project now stands at this path: the history of the first one is set aside.
    const another = async (name: string): Promise<void> => {
      await fs.rm(path.join(repo, '.git'), { recursive: true })
      git(repo, 'init', '-q')
      await put(repo, 'other.txt', `${name}\n`)
      git(repo, 'add', 'other.txt')
      git(repo, 'commit', '-qm', name)
      // The project is looked at once a run.
      vi.resetModules()
      const next = await import('../src/main/mcp/memory-history-core')
      await put(dir, 'hot.md', `${name} hot\n`)
      await next.snapshotMemory(dir)
    }
    const history = path.dirname(historyDirFor(dir))
    const asides = async (): Promise<string[]> =>
      (await fs.readdir(history)).filter((n) => n.includes('.aside-')).sort()
    await another('second project')
    const [first] = await asides()
    expect(first).toBeTruthy()

    const asked = await clearHistory(dir)
    const shown = `~/.harnu/history/${first}`
    expect(asked).toMatchObject({ why: 'confirm', apart: { count: 1, path: shown } })
    if (asked.ok || asked.why !== 'confirm') return
    expect(await clearHistory(dir, { confirm: asked.token })).toEqual({ ok: true })
    // It was never this memory's: it stays, and is still said.
    expect(await asides()).toEqual([first])
    expect(await clearHistory(dir)).toMatchObject({ apart: { count: 1, path: shown } })

    await another('third project')
    expect(await clearHistory(dir)).toMatchObject({
      apart: { count: 2, path: '~/.harnu/history' }
    })
  })

  it('keeps no earlier version of a page that is left out', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    await versions(dir, 'pages/grows.md', [`${SECRET} while it was small\n`])
    await fs.writeFile(path.join(dir, 'pages/grows.md'), Buffer.alloc(21 * 1024 * 1024, 'a'))
    await snapshotMemory(dir)
    expect(await clear(dir)).toEqual({ ok: true })
    expect(await readable(SECRET)).toEqual([])
    expect((await fs.stat(path.join(dir, 'pages/grows.md'))).size).toBe(21 * 1024 * 1024)
  })

  it('removes what a load of a backup brought, and what a cut one left', async () => {
    const { dir } = await newRepo()
    await withPast(dir)
    const file = await saved(dir)
    await load(dir, file)
    // As a load that was killed would leave it.
    await put(historyDirFor(dir), 'harnu-incoming/loose', `${SECRET}\n`)
    expect(await clear(dir)).toEqual({ ok: true })
    expect(await readable(SECRET)).toEqual([])
    // The saved file still holds it, as the question said.
    await newComputer()
    await fs.rm(dir, { recursive: true })
    await load(dir, file)
    expect(await readable(SECRET)).not.toEqual([])
  })

  it('waits for no other work: a restore, a save and a sweep in the middle', async () => {
    const { dir } = await newRepo()
    await withPast(dir)
    const asked = await clearHistory(dir)
    if (asked.ok || asked.why !== 'confirm') return
    const [cleared, save, sweep] = await Promise.all([
      clearHistory(dir, { confirm: asked.token }),
      saveBackup(dir, backupFile(), PROJECT),
      snapshotMemory(dir)
    ])
    expect(cleared).toEqual({ ok: true })
    expect([true, 'busy']).toContain(save.ok || save.why)
    expect(['unchanged', 'committed', 'busy']).toContain(sweep)
    expect(commits(dir)).toHaveLength(1)
    hgit(dir, 'fsck', '--full')
  })

  describe('killed at any point', () => {
    let driver: string
    beforeAll(() => {
      driver = path.join(realTmpdir(), `clear-driver-${process.pid}.cjs`)
      const stub = path.join(realTmpdir(), `clear-electron-${process.pid}.js`)
      writeFileSync(
        stub,
        "module.exports = { app: { getPath: () => '', isPackaged: false }, ipcMain: { handle: () => {} }, dialog: {}, shell: {}, BrowserWindow: class {} }\n"
      )
      buildSync({
        stdin: {
          contents: `
            import { clearHistory } from './src/main/memory-backup'
            clearHistory(process.argv[2])
              .then((a) => clearHistory(process.argv[2], { confirm: a.token }))
              .then((a) => process.stdout.write(JSON.stringify({ ...a, steps: __n })))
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
            var __n = 0
            const __step = () => {
              if (++__n === Number(process.env.KILL_AT || 0)) process.kill(process.pid, 'SIGKILL')
            }
            const __exec = __cp.execFile
            const __custom = __exec[__util.promisify.custom]
            __cp.execFile = function (...a) { __step(); return __exec.apply(this, a) }
            __cp.execFile[__util.promisify.custom] = (...a) => { __step(); return __custom(...a) }
            for (const name of ['writeFile', 'rename', 'link', 'unlink', 'mkdir', 'rmdir', 'rm']) {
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
          (err, stdout) => {
            if (err && (err as { signal?: string }).signal !== 'SIGKILL') reject(err)
            else resolve({ killed: !!err, stdout })
          }
        )
      })

    it('finds the old history or the new one, whole', { timeout: 420_000 }, async () => {
      const { dir } = await newRepo()
      const pages = await withPast(dir)
      const old = commits(dir)
      const gitDir = historyDirFor(dir)
      const keep = path.join(root, 'keep.git')
      await fs.cp(gitDir, keep, { recursive: true })

      const whole = JSON.parse((await run(dir)).stdout)
      expect(whole).toMatchObject({ ok: true })
      let news = 0
      let olds = 0
      // How many steps a run takes depends on the pages' stamps: go on until one is not reached.
      for (let at = 1, killed = true; killed; at++) {
        expect(at, 'a run ends').toBeLessThan(whole.steps * 2)
        await fs.rm(path.dirname(gitDir), { recursive: true, force: true })
        await fs.cp(keep, gitDir, { recursive: true })
        killed = (await run(dir, at)).killed
        // The next start: a snapshot, as the app takes one.
        expect(['unchanged', 'committed'], `step ${at}`).toContain(await snapshotMemory(dir))
        const now = commits(dir)
        hgit(dir, 'fsck', '--full')
        expect(await contents(dir), `step ${at}`).toEqual(pages)
        expect(await fs.readdir(path.dirname(gitDir)), `step ${at}`).toEqual([
          path.basename(gitDir)
        ])
        if (now.length === 1) {
          news++
          expect(await readable(SECRET), `step ${at}`).toEqual([])
        } else {
          olds++
          expect(now, `step ${at}`).toEqual(old)
        }
      }
      // Both ends were met, or the steps were not where they were thought to be.
      expect(olds).toBeGreaterThan(0)
      expect(news).toBeGreaterThan(0)
    })
  })
})

// ---- The doors --------------------------------------------------------------------------------

// ---- The closing points of the check ------------------------------------------------------------

/** A backup whose tree names one page of `size` bytes `count` times: small as a file. */
async function manyNames(count: number, size: number): Promise<string> {
  const made = await fs.mkdtemp(path.join(root, 'many-'))
  git(made, 'init', '-q', '--bare', '.')
  const blob = gitInput(made, Buffer.alloc(size), 'hash-object', '-w', '--stdin').trim()
  const names = Array.from({ length: count }, (_, i) => `100644 blob ${blob}\tp${i}.md`)
  const top = gitInput(made, `${names.join('\n')}\n`, 'mktree').trim()
  const tip = git(made, 'commit-tree', top, '-m', 'snapshot').trim()
  const meta = JSON.stringify({ harnu: 'memory-backup', format: 1, global: false, project: null })
  const note = git(made, 'commit-tree', top, '-p', tip, '-m', meta).trim()
  git(made, 'update-ref', 'refs/heads/history', tip)
  git(made, 'update-ref', 'refs/harnu/backup', note)
  const file = path.join(made, 'many.bundle')
  git(made, 'bundle', 'create', '-q', file, 'refs/heads/history', 'refs/harnu/backup')
  return file
}

/** Every disk asked has this many bytes free. */
const freeBytes = (bytes: number): ReturnType<typeof vi.spyOn> =>
  vi.spyOn(fs, 'statfs').mockResolvedValue({ bavail: bytes, bsize: 1, blocks: 1e9 } as never)

const formatOf = (memoryDir: string): string =>
  hgit(memoryDir, 'rev-parse', '--show-object-format').trim()

/** Whether git was asked to unpack a file. */
const unpacked = (): boolean =>
  vi.mocked(runFile).mock.calls.some(([, args]) => args.includes('unbundle'))

describe('a backup in the other hash', () => {
  it('is refused before anything of it is unpacked, over a sha1 history', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = await forged([page('a.md')], { hash: 'sha256' })
    const before = { pages: await contents(dir), commits: commits(dir) }
    vi.mocked(runFile).mockClear()
    expect(await loadBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'other-format' })
    expect(unpacked()).toBe(false)
    expect({ pages: await contents(dir), commits: commits(dir) }).toEqual(before)
    hgit(dir, 'fsck', '--full')
    hgit(dir, 'gc', '-q')
  })

  it('is refused the same way over a sha256 history', async () => {
    const { dir } = await newRepo()
    git(root, 'init', '-q', '--bare', '--object-format=sha256', historyDirFor(dir))
    hgit(dir, 'symbolic-ref', 'HEAD', 'refs/heads/history')
    await memory(dir)
    expect(formatOf(dir)).toBe('sha256')
    const before = { pages: await contents(dir), commits: commits(dir) }
    expect(await loadBackup(dir, await forged([page('a.md')]), PROJECT)).toEqual({
      ok: false,
      why: 'other-format'
    })
    expect({ pages: await contents(dir), commits: commits(dir) }).toEqual(before)
    hgit(dir, 'fsck', '--full')
  })

  it.each([
    ['no history', false],
    ['a history with no version yet', true]
  ])('makes one of its own format where there is %s', async (_, empty) => {
    const { dir } = await newRepo()
    if (empty) {
      await fs.mkdir(dir, { recursive: true })
      await snapshotMemory(dir)
      expect(formatOf(dir)).toBe('sha1')
    }
    const file = await forged([page('a.md', 'an invented page\n')], { hash: 'sha256' })
    expect(await load(dir, file)).toMatchObject({ ok: true, written: ['a.md'], left: [] })
    expect(await read(dir, 'a.md')).toBe('an invented page\n')
    expect(formatOf(dir)).toBe('sha256')
    hgit(dir, 'fsck', '--full')
    await versions(dir, 'a.md', ['changed after\n'])
  })

  it('is refused in the same words by a git that cannot make its format', async () => {
    const { dir } = await newRepo()
    const file = await forged([page('a.md')], { hash: 'sha256' })
    vi.mocked(runFile).mockImplementation((command, args, opts) =>
      args.includes('--object-format=sha256')
        ? (Promise.reject(new Error("error: unknown option 'object-format'")) as ReturnType<
            typeof runFile
          >)
        : realRunFile(command, args, opts)
    )
    expect(await loadBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'other-format' })
    expect(await contents(dir)).toEqual({})
  })

  it('loads a sha1 backup into a sha1 history where git would make another by itself', async () => {
    const { dir } = await newRepo()
    const file = await forged([page('a.md')])
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      const bare = args.includes('init') && !args.some((a) => a.startsWith('--object-format'))
      const as = bare
        ? args.flatMap((a) => (a === 'init' ? [a, '--object-format=sha256'] : [a]))
        : args
      return realRunFile(command, as, opts)
    })
    expect(await load(dir, file)).toMatchObject({ ok: true, written: ['a.md'] })
    expect(formatOf(dir)).toBe('sha1')
  })
})

describe('how large a load may be', () => {
  it('refuses pages that are over 1 GB in all, each counted as often as it is named', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const file = await manyNames(55, 19 * 1024 * 1024)
    expect((await fs.stat(file)).size).toBeLessThan(1024 * 1024)
    const before = { pages: await contents(dir), commits: commits(dir) }
    expect(await loadBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'too-big' })
    expect({ pages: await contents(dir), commits: commits(dir) }).toEqual(before)
  })

  /** A backup of a memory with 3 MB of pages, and a computer that has none of it. */
  async function large(): Promise<{ dir: string; file: string; bytes: number }> {
    const { dir } = await newRepo()
    await memory(dir)
    for (const n of [1, 2, 3]) await put(dir, `pages/large-${n}.md`, `${n}`.repeat(1024 * 1024))
    const file = await saved(dir)
    const bytes = Object.values(await contents(dir)).reduce(
      (sum, b) => sum + Buffer.from(b, 'base64').length,
      0
    )
    await newComputer()
    await fs.rm(dir, { recursive: true })
    return { dir, file, bytes }
  }

  it('says the disk is full before writing, without room for the pages and a tenth', async () => {
    const { dir, file, bytes } = await large()
    const full = freeBytes(bytes + bytes / 20)
    expect(await loadBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'disk-full' })
    expect(await contents(dir)).toEqual({})
    expect(() => head(dir)).toThrow()
    full.mockResolvedValue({ bavail: bytes + bytes / 5, bsize: 1, blocks: 1e9 } as never)
    expect(await load(dir, file)).toMatchObject({ ok: true, left: [] })
    full.mockRestore()
  })

  it('answers disk-full with no room at all, before the history is touched', async () => {
    const { dir, file } = await large()
    const full = freeBytes(0)
    expect(await loadBackup(dir, file, PROJECT)).toEqual({ ok: false, why: 'disk-full' })
    expect(existsSync(historyDirFor(dir))).toBe(false)
    full.mockRestore()
  })

  it('answers disk-full when the disk filled on the way, whatever git says', async () => {
    const { dir, file } = await large()
    const full = freeBytes(1e12)
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      if (args.includes('pack-objects')) {
        full.mockResolvedValue({ bavail: 0, bsize: 1, blocks: 1e9 } as never)
        return Promise.reject(new Error('fatal: unable to create thread')) as ReturnType<
          typeof runFile
        >
      }
      return realRunFile(command, args, opts)
    })
    expect(await load(dir, file)).toEqual({ ok: false, why: 'disk-full' })
    full.mockRestore()
  })
})

describe('a backup that a load would refuse', () => {
  /** A save over a file that stands there, with what a load takes handed in. */
  async function refusedSave(dir: string, limit: number, why: string): Promise<void> {
    const file = backupFile()
    await fs.writeFile(file, 'the earlier backup')
    expect(await saveBackup(dir, file, { global: false, limit })).toEqual({ ok: false, why })
    expect(await fs.readFile(file, 'utf8')).toBe('the earlier backup')
    expect((await fs.readdir(root)).filter((n) => n.includes('memory.bundle'))).toEqual([
      'memory.bundle'
    ])
  }

  it('is not written when the pages are over what a load takes', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    vi.mocked(runFile).mockClear()
    await refusedSave(dir, 100, 'too-big')
    expect(vi.mocked(runFile).mock.calls.some(([, args]) => args.includes('bundle'))).toBe(false)
    expect(await saveBackup(dir, backupFile(), PROJECT)).toMatchObject({ ok: true })
  })

  it('is not put there when old versions make the file over what a load takes', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const large = randomBytes(300_000).toString('base64')
    await versions(dir, 'hot.md', [large, 'short again\n'])
    await refusedSave(dir, 100_000, 'history-too-big')
    // What the words say to do is what helps.
    expect(await clear(dir)).toEqual({ ok: true })
    expect(await saveBackup(dir, backupFile(), { global: false, limit: 100_000 })).toMatchObject({
      ok: true
    })
  })
})

describe('the file while it is being saved', () => {
  it.skipIf(!posix)('is in a folder only this person may open, beside the target', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const seen: { beside: string; mode: number }[] = []
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      if (args.includes('bundle') && args.includes('create')) {
        const own = path.dirname(args[args.indexOf('-q', args.indexOf('create')) + 1])
        seen.push({ beside: path.dirname(own), mode: statSync(own).mode & 0o777 })
      }
      return realRunFile(command, args, opts)
    })
    await saved(dir)
    expect(seen).toEqual([{ beside: root, mode: 0o700 }])
    expect((await fs.readdir(root)).filter((n) => n.includes('memory.bundle'))).toEqual([
      'memory.bundle'
    ])
  })

  it('goes with the next save of the same file when a kill left it', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const dead = spawnSync(process.execPath, ['-e', '']).pid
    const gone = `.memory.bundle.${dead}.tmp-abc123`
    const stays = [
      `.memory.bundle.${process.ppid}.tmp-abc123`,
      `.other.bundle.${dead}.tmp-abc123`,
      `.memory.bundle.${dead}.tmp-abc123-mine`
    ]
    for (const name of [gone, ...stays]) await put(path.join(root, name), 'backup.lock', 'part')
    const plain = `.memory.bundle.${dead}.tmp-zzz999`
    await fs.writeFile(path.join(root, plain), 'a file of that name')
    await saved(dir)
    const names = await fs.readdir(root)
    expect(names).not.toContain(gone)
    expect(names).toEqual(expect.arrayContaining([...stays, plain]))
  })
})

describe('what the check found untested', () => {
  it('asks before a file of every project goes into a project, even the same repository', async () => {
    const { repo, dir } = await newRepo()
    await memory(dir)
    const project = git(repo, 'rev-list', '--max-parents=0', 'HEAD').trim()
    const file = await forged([page('a.md')], { global: true, project })
    expect(await loadBackup(dir, file, PROJECT)).toMatchObject({ ok: false, why: 'confirm' })
    expect(existsSync(path.join(dir, 'a.md'))).toBe(false)
  })

  it('joins with the history here as the first parent', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = head(dir)
    expect(await load(dir, await forged([page('a.md')]))).toMatchObject({ ok: true })
    const join = hgit(dir, 'rev-list', '--merges', 'HEAD').trim()
    expect(hgit(dir, 'rev-parse', `${join}^1`).trim()).toBe(before)
  })

  it('takes no snapshot while a Clear history is at work', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = head(dir)
    await fs.writeFile(`${historyDirFor(dir)}.clearing`, `${process.ppid}\n`)
    await put(dir, 'hot.md', 'written during a clear\n')
    expect(await snapshotMemory(dir)).toBe('busy')
    expect(head(dir)).toBe(before)
  })

  it('takes no snapshot when a Clear history starts while it looks at the project', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = head(dir)
    await put(dir, 'hot.md', 'written as a clear starts\n')
    vi.mocked(runFile).mockImplementation((command, args, opts) => {
      writeFileSync(`${historyDirFor(dir)}.clearing`, `${process.ppid}\n`)
      return realRunFile(command, args, opts)
    })
    expect(await snapshotMemory(dir)).toBe('busy')
    expect(head(dir)).toBe(before)
  })

  it('asks under its lock whether the folder is still there', async () => {
    const { dir } = await newRepo()
    await memory(dir)
    const before = commits(dir)
    await fs.rm(dir, { recursive: true })
    expect(await rebuildHistory(dir)).toBe('held')
    expect(commits(dir)).toEqual(before)
  })
})

describe('pages Clear history cannot read', () => {
  it.skipIf(!posix || process.getuid?.() === 0)('are counted in the question', async () => {
    const { dir } = await newRepo()
    await withPast(dir)
    const asked = await clearHistory(dir)
    expect(asked).toMatchObject({ why: 'confirm', unreadable: 0 })
    if (asked.ok || asked.why !== 'confirm') return
    const locked = [PAGE, 'pages/never-recorded.md'].map((p) => path.join(dir, p))
    await put(dir, 'pages/never-recorded.md', 'invented\n')
    for (const file of locked) await fs.chmod(file, 0)
    try {
      // What was agreed to is not what would happen: it is asked again.
      expect(await clearHistory(dir, { confirm: asked.token })).toMatchObject({
        why: 'confirm',
        unreadable: 2
      })
      await fs.chmod(path.join(dir, 'pages'), 0)
      // The two recorded pages of the folder; the one never recorded cannot even be listed.
      expect(await clearHistory(dir)).toMatchObject({ why: 'confirm', unreadable: 2 })
    } finally {
      await fs.chmod(path.join(dir, 'pages'), 0o755)
      for (const file of locked) await fs.chmod(file, 0o644)
    }
  })
})

describe('the IPC doors', () => {
  const ask = (channel: string, args: unknown): Promise<unknown> =>
    Promise.resolve(app.handlers.get(channel)!({ sender: {} }, args))

  async function known(): Promise<{ repo: string; dir: string; at: { folder: string } }> {
    registerMemoryHistoryHandlers()
    const { repo, dir } = await newRepo()
    await memory(dir)
    await put(
      app.userData,
      'projects.json',
      JSON.stringify({ version: 1, projects: [{ path: repo, addedAt: NOW }] })
    )
    return { repo, dir, at: { folder: repo } }
  }

  it('save where the person chooses, and load what they choose', async () => {
    const { dir, at } = await known()
    app.saveAnswer = { canceled: true }
    expect(await ask('memoryHistory:saveBackup', { ...at, title: 'T' })).toEqual({
      ok: true,
      canceled: true
    })
    const file = backupFile()
    app.saveAnswer = { canceled: false, filePath: file }
    expect(await ask('memoryHistory:saveBackup', { ...at, title: 'T' })).toMatchObject({
      ok: true,
      leftOut: []
    })
    expect(app.save.at(-1)).toMatchObject({
      title: 'T',
      defaultPath: expect.stringMatching(/harnu-memory-project-\d{4}-\d\d-\d\d\.bundle$/),
      properties: ['showOverwriteConfirmation']
    })
    expect(existsSync(file)).toBe(true)

    app.openAnswer = { canceled: true, filePaths: [] }
    expect(await ask('memoryHistory:loadBackup', { ...at, title: 'T' })).toEqual({
      ok: true,
      canceled: true
    })
    await fs.rm(path.join(dir, 'assets/shot.png'))
    app.openAnswer = { canceled: false, filePaths: [file] }
    expect(await ask('memoryHistory:loadBackup', { ...at, title: 'T' })).toMatchObject({
      ok: true,
      written: ['assets/shot.png']
    })
    expect(app.open.at(-1)).toMatchObject({ title: 'T', properties: ['openFile'] })
  })

  it('keep the chosen file for the yes, and take no path from the pane', async () => {
    const { at } = await known()
    const other = await newRepo('another')
    await memory(other.dir)
    const file = await saved(other.dir, backupFile('another.bundle'))
    app.openAnswer = { canceled: false, filePaths: [file] }
    const asked = (await ask('memoryHistory:loadBackup', { ...at, title: 'T' })) as {
      token: string
      source: { checkout: string | null }
    }
    expect(asked).toMatchObject({ why: 'confirm' })
    app.open.length = 0
    expect(
      await ask('memoryHistory:loadBackup', { ...at, title: 'T', confirm: asked.token })
    ).toMatchObject({ ok: true })
    expect(app.open).toEqual([])
    // A token Harnu does not know asks for the file again, whatever path comes with it.
    app.openAnswer = { canceled: true, filePaths: [] }
    expect(
      await ask('memoryHistory:loadBackup', { ...at, confirm: 'nope', path: file, title: 'T' })
    ).toEqual({ ok: true, canceled: true })
  })

  it('clear the history of a known folder, and refuse any other', async () => {
    const { dir, at } = await known()
    const asked = (await ask('memoryHistory:clear', at)) as { token: string }
    expect(asked).toMatchObject({ why: 'confirm' })
    expect(await ask('memoryHistory:clear', { ...at, confirm: asked.token })).toEqual({ ok: true })
    expect(commits(dir)).toHaveLength(1)
    for (const channel of ['saveBackup', 'loadBackup', 'clear']) {
      expect(await ask(`memoryHistory:${channel}`, { folder: root }), channel).toEqual({
        ok: false,
        why: 'outside-roots'
      })
    }
    expect(app.save).toEqual([])
  })
})
