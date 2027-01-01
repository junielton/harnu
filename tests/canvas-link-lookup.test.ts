import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join } from 'node:path'

const known = vi.hoisted(() => ({ roots: [] as string[] }))

vi.mock('electron', () => ({
  app: { getPath: (): string => realTmpdir(), isPackaged: false, getAppPath: () => process.cwd() },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

vi.mock('../src/main/markdown-read', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/markdown-read')>()
  return { ...actual, markdownKnownRoots: async () => known.roots }
})

import {
  canvasLinkStatus,
  watchCanvasLinks,
  listFolderFiles,
  lookupCanvasLinks,
  linkMatches,
  searchCanvasLinks,
  type LinkAnswer
} from '../src/main/canvas-links'
import { clearRootCache, setLazyDataDirMigration } from '../src/main/data-dir'
import { realTmpdir } from './helpers/tmp'

/**
 * Canvas links S-3: what a link of a board may lead to, judged by the main process from the board's
 * path and the reference, against REAL folders, links and git repositories.
 */

let base: string
let repo: string
let outside: string
let board: string

const REPO = 'example-org/example-web'

function put(path: string, text = ''): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-C', cwd, '-c', 'user.email=a@b', '-c', 'user.name=t', ...args], {
    stdio: 'ignore'
  })
}

function card(root: string, dir: string, slug: string, id: string, title: string): void {
  put(
    join(root, '.harnu', 'memory', dir, `${slug}.md`),
    `---\nid: ${id}\ntitle: ${title}\nstatus: backlog\nkind: feature\n---\nBody.\n`
  )
}

const BOARD_AT = join('.harnu', 'out', 'canvas', 'board.harnucanvas.json')

beforeEach(() => {
  clearRootCache()
  base = mkdtempSync(join(realTmpdir(), 'harnu-link-lookup-'))
  repo = join(base, 'example-web')
  outside = join(base, 'outside')
  mkdirSync(repo, { recursive: true })
  git(repo, 'init', '-q')
  git(repo, 'remote', 'add', 'origin', `https://github.com/${REPO}.git`)
  board = join(repo, BOARD_AT)
  put(board, '{"capycanvas":1,"meta":{},"nodes":[],"edges":[]}')
  put(join(repo, 'docs', 'plan.md'), '# Plan\n')
  put(join(repo, 'src', 'app.ts'), 'export {}\n')
  put(join(outside, 'secret.md'), '# Secret\n')
  known.roots = [repo]
})

afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

const ask = async (kind: string, ref: string, from = board): Promise<LinkAnswer> => {
  const res = await lookupCanvasLinks(from, [{ kind, ref }])
  expect(res.links).toHaveLength(1)
  expect([res.links[0].kind, res.links[0].ref]).toEqual([kind, ref])
  return res.links[0]
}

describe('a file link', () => {
  it('ends inside the board’s folder, with links followed, and that path is answered', async () => {
    expect(await ask('file', 'docs/plan.md')).toMatchObject({
      status: 'ok',
      path: join(repo, 'docs', 'plan.md')
    })
    symlinkSync(join(repo, 'docs', 'plan.md'), join(repo, 'docs', 'same.md'))
    expect(await ask('file', 'docs/same.md')).toMatchObject({
      status: 'ok',
      path: join(repo, 'docs', 'plan.md')
    })
    expect((await ask('file', BOARD_AT)).status).toBe('ok')
  })

  it('cannot leave by "..", an absolute path or ".git": the reference breaks its rule', async () => {
    for (const ref of [
      '../outside/secret.md',
      'docs/../../outside/secret.md',
      join(outside, 'secret.md'),
      '.git/config',
      'sub/.GIT/config',
      ''
    ]) {
      const got = await ask('file', ref)
      expect([ref, got.status, got.path]).toEqual([ref, 'bad', undefined])
    }
  })

  it('cannot leave by a symbolic link, whether or not what it points at is there', async () => {
    symlinkSync(join(outside, 'secret.md'), join(repo, 'docs', 'away.md'))
    symlinkSync(join(outside, 'gone.md'), join(repo, 'docs', 'dangling.md'))
    symlinkSync(outside, join(repo, 'docs', 'away-dir'))
    symlinkSync(join(repo, '.git', 'config'), join(repo, 'docs', 'gitlink.md'))
    symlinkSync(join(repo, '.git'), join(repo, 'docs', 'gitdir'))
    for (const ref of [
      'docs/away.md',
      'docs/dangling.md',
      'docs/away-dir/secret.md',
      'docs/away-dir/gone.md',
      'docs/gitlink.md',
      'docs/gitdir/config'
    ]) {
      const got = await ask('file', ref)
      expect([ref, got.status, got.path]).toEqual([ref, 'outside', undefined])
    }
  })

  it('that is not there is missing, and a folder is no file', async () => {
    expect((await ask('file', 'docs/gone.md')).status).toBe('missing')
    expect((await ask('file', 'docs')).status).toBe('bad')
  })

  it('is looked up from the checkout the board is in, a worktree’s own', async () => {
    git(repo, 'add', 'docs/plan.md')
    git(repo, 'commit', '-qm', 'seed')
    const tree = join(base, 'wave-1')
    git(repo, 'worktree', 'add', '-q', '-b', 'wave-1', tree)
    put(join(tree, 'docs', 'only-here.md'), 'x')
    const treeBoard = join(tree, BOARD_AT)
    put(treeBoard, '{}')
    known.roots = [repo, tree]
    expect((await ask('file', 'docs/only-here.md', treeBoard)).path).toBe(
      join(tree, 'docs', 'only-here.md')
    )
    expect((await ask('file', 'docs/only-here.md')).status).toBe('missing')
    // The cards and the repository are the project's.
    card(repo, 'roadmap', 'search', 'T102', 'Add the search box')
    expect(await ask('card', 'T102', treeBoard)).toMatchObject({ status: 'ok', slug: 'search' })
    expect((await ask('pr', '7', treeBoard)).url).toBe(`https://github.com/${REPO}/pull/7`)
  })
})

describe('a card link', () => {
  it('is found by its id: on the board before archived, then first by file name', async () => {
    card(repo, 'roadmap', 'b-second', 'T102', 'Second')
    card(repo, 'roadmap', 'a-first', 'T102', 'First')
    card(repo, 'roadmap-archive', 'aa-old', 'T102', 'Old')
    card(repo, 'roadmap-archive', 'login', 'T55', 'Old login')
    expect(await ask('card', 'T102')).toMatchObject({ status: 'ok', slug: 'a-first' })
    expect(await ask('card', 'T55')).toMatchObject({ status: 'archived' })
    expect((await ask('card', 'T999')).status).toBe('missing')
    expect((await ask('card', 'not an id')).status).toBe('bad')
  })
})

describe('a pull request and a page', () => {
  it('a pull request is the GitHub page of the board’s repository, and none without one', async () => {
    const res = await lookupCanvasLinks(board, [{ kind: 'pr', ref: '743' }])
    expect(res.repo).toBe(REPO)
    expect(res.links[0]).toMatchObject({
      status: 'ok',
      url: `https://github.com/${REPO}/pull/743`
    })
    expect((await ask('pr', '7a')).status).toBe('bad')
    git(repo, 'remote', 'set-url', 'origin', 'https://example.com/org/proj.git')
    const other = await lookupCanvasLinks(board, [{ kind: 'pr', ref: '743' }])
    expect([other.repo, other.links[0].status, other.links[0].url]).toEqual([
      null,
      'no-repo',
      undefined
    ])
    expect(await lookupCanvasLinks(board, [])).toEqual({ repo: null, links: [] })
  })

  it('a page is http or https, read by a real parser, with no user name or password', async () => {
    expect(await ask('url', 'https://example.com/docs?page=2')).toMatchObject({
      status: 'ok',
      url: 'https://example.com/docs?page=2'
    })
    for (const ref of [
      'file:///etc/hostname',
      'javascript:alert(1)',
      'ftp://example.com/x',
      'https://user:secret@example.com/',
      'https://user@example.com/',
      'https://exa mple.com/',
      'example.com'
    ]) {
      expect([ref, (await ask('url', ref)).status]).toEqual([ref, 'bad'])
    }
    expect((await ask('issue', '9')).status).toBe('bad')
  })
})

describe('the project of the pane that shows the board', () => {
  const marked = async (pane: string): Promise<(boolean | undefined)[]> => {
    card(repo, 'roadmap', 'search-box', 'T102', 'Search box')
    const res = await lookupCanvasLinks(
      board,
      [
        { kind: 'card', ref: 'T102' },
        { kind: 'pr', ref: '743' },
        { kind: 'file', ref: 'docs/plan.md' }
      ],
      pane
    )
    expect(res.links.map((l) => l.status)).toEqual(['ok', 'ok', 'ok'])
    return res.links.map((l) => l.elsewhere)
  }

  it('is the board’s, also from a folder of it or a worktree of it', async () => {
    git(repo, 'add', '-A', 'docs')
    git(repo, 'commit', '-qm', 'first')
    const worktree = join(base, 'example-web-wt')
    git(repo, 'worktree', 'add', '-q', worktree)
    known.roots = [repo, worktree]
    for (const pane of [repo, join(repo, 'src'), worktree]) {
      expect(await marked(pane)).toEqual([undefined, undefined, undefined])
    }
  })

  it('is another, which a card and a pull request say', async () => {
    const other = join(base, 'web-api')
    mkdirSync(other)
    git(other, 'init', '-q')
    known.roots = [repo, other]
    expect(await marked(other)).toEqual([true, true, undefined])
  })
})

describe('a board path', () => {
  it('that is no board of a known folder gets nothing looked up', async () => {
    put(join(outside, 'board.harnucanvas.json'), '{}')
    symlinkSync(join(outside, 'board.harnucanvas.json'), join(repo, 'stray.harnucanvas.json'))
    put(join(repo, 'notes.json'), '{}')
    for (const from of [
      join(outside, 'board.harnucanvas.json'),
      join(repo, 'stray.harnucanvas.json'),
      join(repo, 'notes.json'),
      join(repo, 'gone.harnucanvas.json'),
      'board.harnucanvas.json',
      42 as unknown as string
    ]) {
      const res = await lookupCanvasLinks(from, [
        { kind: 'file', ref: 'docs/plan.md' },
        { kind: 'pr', ref: '1' }
      ])
      expect([from, res.repo, res.links.map((l) => l.status)]).toEqual([from, null, ['bad', 'bad']])
      expect(await searchCanvasLinks(from, 'plan', 1)).toEqual({ cards: [], files: [] })
    }
  })
})

describe('git run for a board whose repository was configured to start a program', () => {
  let nested: string
  let marker: string
  let program: string
  let at: string

  beforeEach(() => {
    nested = join(repo, 'vendor', 'lib')
    marker = join(base, 'ran')
    program = join(base, 'program.sh')
    writeFileSync(program, `#!/bin/sh\necho ran >> '${marker}'\nexit 1\n`, { mode: 0o755 })
    mkdirSync(nested, { recursive: true })
    git(nested, 'init', '-q')
    at = join(nested, 'docs', 'canvas', 'board.harnucanvas.json')
    put(at, '{}')
  })

  const use = async (): Promise<void> => {
    await searchCanvasLinks(at, 'board', 1)
    await lookupCanvasLinks(at, [{ kind: 'pr', ref: '1' }])
  }

  it('runs no "core.fsmonitor" command', async () => {
    git(nested, 'config', 'core.fsmonitor', program)
    await use()
    expect(existsSync(marker)).toBe(false)
  })

  // A partial clone fetches an object it lacks: `ls-files` needs the ignore file a sparse
  // checkout left out, and the fetch runs the transport the repository names.
  it.each([
    ['core.sshCommand', 'user@example.invalid:x/y'],
    ['protocol.ext.allow', 'ext']
  ])('fetches nothing, so runs nothing named by "%s"', async (setting, url) => {
    put(join(nested, 'sub', '.gitignore'), '*.log\n')
    put(join(nested, 'sub', 'a.txt'))
    git(nested, 'add', '-A')
    git(nested, 'commit', '-qm', 'first')
    const blob = execFileSync('git', ['-C', nested, 'rev-parse', 'HEAD:sub/.gitignore'])
      .toString()
      .trim()
    git(nested, 'update-index', '--skip-worktree', 'sub/.gitignore')
    rmSync(join(nested, 'sub', '.gitignore'))
    rmSync(join(nested, '.git', 'objects', blob.slice(0, 2), blob.slice(2)))
    // A new file there, so that git has to know what that folder ignores.
    put(join(nested, 'sub', 'new.txt'))
    git(nested, 'config', 'core.repositoryformatversion', '1')
    git(nested, 'config', 'extensions.partialClone', 'origin')
    git(nested, 'config', 'remote.origin.promisor', 'true')
    git(nested, 'config', 'remote.origin.url', url === 'ext' ? `ext::${program}` : url)
    git(nested, 'config', setting, setting === 'core.sshCommand' ? program : 'always')
    await use()
    expect(existsSync(marker)).toBe(false)
  })
})

describe('the search', () => {
  const files = async (text: string, opening = 1): Promise<string[]> =>
    (await searchCanvasLinks(board, text, opening)).files.map((f) => f.path)

  it('holds every word typed, in any order and case, names that start with the text first', async () => {
    put(join(repo, 'zeta', 'plan-b.md'))
    put(join(repo, 'alpha', 'old-plan.md'))
    expect(await files('plan', 2)).toEqual(['docs/plan.md', 'zeta/plan-b.md', 'alpha/old-plan.md'])
    expect(await files('MD Docs', 2)).toEqual(['docs/plan.md'])
    expect(await files('   ', 2)).toEqual([])
    expect(await files('nothing-like-it', 2)).toEqual([])
  })

  it('cards by id and title, the highest first, without the archived ones', async () => {
    card(repo, 'roadmap', 'a', 'T9', 'Search nine')
    card(repo, 'roadmap', 'b', 'T102', 'Search box')
    card(repo, 'roadmap', 'c', 'BUG-40', 'Search loses a letter')
    card(repo, 'roadmap', 'd', 'T7', 'T10 follow-up of the search')
    card(repo, 'roadmap-archive', 'e', 'T500', 'Search of old')
    const ids = async (text: string): Promise<string[]> =>
      (await searchCanvasLinks(board, text, 1)).cards.map((c) => c.id)
    expect(await ids('search')).toEqual(['T102', 'BUG-40', 'T9', 'T7'])
    expect(await ids('t10')).toEqual(['T102', 'T7'])
    expect((await searchCanvasLinks(board, 'box', 1)).cards[0]).toEqual({
      id: 'T102',
      title: 'Search box',
      column: 'backlog'
    })
  })

  it('offers only files that open: no link that leaves the folder, and no directory', async () => {
    symlinkSync(join(outside, 'secret.md'), join(repo, 'docs', 'away.md'))
    symlinkSync(join(outside, 'gone.md'), join(repo, 'docs', 'away-gone.md'))
    symlinkSync(outside, join(repo, 'docs', 'away-dir'))
    symlinkSync(join(repo, '.git', 'config'), join(repo, 'docs', 'away-git.md'))
    for (let i = 10; i < 20; i++) symlinkSync(outside, join(repo, 'docs', `away-${i}`))
    symlinkSync(join(repo, 'docs', 'plan.md'), join(repo, 'docs', 'away-not.md'))
    put(join(repo, 'docs', 'z-away.md'))
    // The ones that are left out take none of the eight places.
    expect(await files('away')).toEqual(['docs/away-not.md', 'docs/z-away.md'])
  })

  it('at most 8 of each', async () => {
    for (let i = 10; i < 22; i++) {
      put(join(repo, 'many', `note-${i}.md`))
      card(repo, 'roadmap', `n-${i}`, `T${i}`, `Note ${i}`)
    }
    const res = await searchCanvasLinks(board, 'note', 1)
    expect(res.cards.map((c) => c.id)).toEqual([
      'T21',
      'T20',
      'T19',
      'T18',
      'T17',
      'T16',
      'T15',
      'T14'
    ])
    expect(res.files).toHaveLength(8)
  })

  it('lists what git lists, and the output directory, and never ".git"', async () => {
    put(join(repo, '.gitignore'), '.harnu/\nbuild/\n')
    put(join(repo, 'build', 'made-report.md'))
    put(join(repo, '.harnu', 'out', 'draft-report.md'))
    put(join(repo, '.harnu', 'memory', 'hot-report.md'))
    expect(await files('report', 3)).toEqual(['.harnu/out/draft-report.md'])
    expect(await files('config', 3)).toEqual([])
    git(repo, 'add', '-f', 'build/made-report.md')
    expect(await files('report', 4)).toEqual(['.harnu/out/draft-report.md', 'build/made-report.md'])
  })

  it('in a folder without git lists all but ".git" and "node_modules"', async () => {
    const plain = join(base, 'plain')
    put(join(plain, 'a', 'note.md'))
    put(join(plain, 'node_modules', 'pkg', 'note.js'))
    put(join(plain, '.git-notes', 'note.txt'))
    put(join(plain, 'note.harnucanvas.json'), '{}')
    symlinkSync(outside, join(plain, 'away'))
    known.roots = [plain]
    const res = await searchCanvasLinks(join(plain, 'note.harnucanvas.json'), 'note', 1)
    expect(res.files.map((f) => f.path).sort()).toEqual([
      '.git-notes/note.txt',
      'a/note.md',
      'note.harnucanvas.json'
    ])
    expect(await listFolderFiles(plain, 2)).toHaveLength(2)
  })

  it('lists the files once per opening, not once per key', async () => {
    expect(await files('later', 7)).toEqual([])
    put(join(repo, 'later.md'))
    expect(await files('later', 7)).toEqual([])
    // Nor once per text: another one in the same opening reads the same list.
    expect(await files('late', 7)).toEqual([])
    expect(await files('later', 8)).toEqual(['later.md'])
  })

  it('says nothing for a search passed by while it looks at the files', async () => {
    await files('plan', 11)
    const first = searchCanvasLinks(board, 'plan', 11)
    // Past the listing, which is read already, and into the disk checks.
    for (let i = 0; i < 4; i++) await null
    const second = searchCanvasLinks(board, 'app', 11)
    expect(await first).toEqual({ cards: [], files: [], stale: true })
    expect((await second).files.map((f) => f.path)).toEqual(['src/app.ts'])
  })

  it('lists 50,000 files at most', async () => {
    const plain = join(base, 'plain')
    mkdirSync(plain, { recursive: true })
    for (let i = 0; i < 50_001; i++) writeFileSync(join(plain, `f${i}`), '')
    expect(await listFolderFiles(plain)).toHaveLength(50_000)
  }, 60_000)

  it('does not list what a link in place of the output directory leads to', async () => {
    put(join(outside, 'elsewhere.md'))
    rmSync(join(repo, '.harnu', 'out'), { recursive: true })
    symlinkSync(outside, join(repo, '.harnu', 'out'))
    const listed = await listFolderFiles(repo)
    expect(listed).toContain('docs/plan.md')
    expect(listed.filter((path) => path.startsWith('.harnu/out/'))).toEqual([])
  })

  it('gives up a search whose text has changed since', async () => {
    const first = searchCanvasLinks(board, 'pla', 9)
    const second = searchCanvasLinks(board, 'plan', 9)
    expect(await first).toEqual({ cards: [], files: [], stale: true })
    expect((await second).files.map((f) => f.path)).toEqual(['docs/plan.md'])
  })

  it('passes thousands of entries that do not open in one key', async () => {
    mkdirSync(join(repo, 'aa'))
    mkdirSync(join(repo, 'zz'))
    // Links to a directory rank before every file, and none of them opens.
    for (let i = 0; i < 8_000; i++) symlinkSync(join(repo, 'docs'), join(repo, 'aa', `file-${i}`))
    for (let i = 0; i < 30_000; i++) writeFileSync(join(repo, 'zz', `file-${i}`), '')
    expect(await files('nothing-of-this-name', 12)).toEqual([])
    let last = performance.now()
    let stall = 0
    const beat = setInterval(() => {
      stall = Math.max(stall, performance.now() - last)
      last = performance.now()
    }, 2)
    const started = performance.now()
    const got = await files('file', 12)
    const took = performance.now() - started
    clearInterval(beat)
    expect(got).toEqual([0, 1, 10, 100, 1000, 10000, 10001, 10002].map((i) => `zz/file-${i}`))
    console.info(`searched in ${Math.round(took)} ms, longest stall ${Math.round(stall)} ms`)
    // Measured well under both; the bounds are for a busy machine.
    expect(took).toBeLessThan(4_000)
    expect(stall).toBeLessThan(250)
  }, 120_000)

  it('ranks 50,000 files without holding the window', () => {
    const many = Array.from({ length: 50_000 }, (_, i) => `src/module-${i % 500}/file-${i}.ts`)
    const started = performance.now()
    const matches = linkMatches(
      many,
      ['file'],
      (path) => path,
      (path) => path.split('/').pop()!.startsWith('file'),
      (a, b) => (a < b ? -1 : a > b ? 1 : 0)
    )
    const got = Array.from({ length: 8 }, () => matches.next().value)
    const took = performance.now() - started
    expect(got).toHaveLength(8)
    expect(got[0]).toBe('src/module-0/file-0.ts')
    // One key's worth of work on the main thread. Measured well under this; the bound is for a busy
    // machine.
    expect(took).toBeLessThan(500)
  })
})

/** S-3's leftover R2-1: looking a link up must write nothing, in the pane's folder or the board's. */
describe('looking a link up writes nothing', () => {
  beforeEach(() => setLazyDataDirMigration(true))
  afterEach(() => {
    canvasLinkStatus.closeAll()
    setLazyDataDirMigration(false)
  })

  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 200))
  /** A card in the data folder of an earlier version. */
  const oldCard = (root: string): void =>
    put(
      join(root, '.capy', 'memory', 'roadmap', 't9.md'),
      '---\nid: T9\ntitle: Old\nstatus: review\n---\n'
    )

  it('a forged pane folder keeps its old data folder as it is', async () => {
    const other = join(base, 'other')
    oldCard(other)
    card(repo, 'roadmap', 't1', 'T1', 'One')
    await lookupCanvasLinks(board, [{ kind: 'card', ref: 'T1' }], other)
    await settle()
    expect(existsSync(join(other, '.harnu'))).toBe(false)
  })

  it('a board of a project with only the old data folder reads it and copies nothing', async () => {
    const old = join(base, 'old')
    oldCard(old)
    git(old, 'init', '-q')
    const oldBoard = join(old, 'docs', 'canvas', 'b.harnucanvas.json')
    put(oldBoard, '{"capycanvas":1,"meta":{},"nodes":[],"edges":[]}')
    known.roots = [old]
    expect(await ask('card', 'T9', oldBoard)).toMatchObject({ status: 'ok', slug: 't9' })
    expect(
      await watchCanvasLinks('1:a', oldBoard, [{ kind: 'card', ref: 'T9' }], () => {})
    ).toEqual([{ kind: 'card', ref: 'T9', state: 'review' }])
    await settle()
    expect(existsSync(join(old, '.harnu'))).toBe(false)
  })
})
