/**
 * Artifacts S-3 — the store (spec `docs/specs/2026-12-30-artifacts/spec.md`, "Store layout", "Record
 * shape", "Snapshot copy"). Every test runs on real git checkouts and the real file system.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  promises as fsPromises
} from 'node:fs'
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { mkRealTmp } from './helpers/tmp'

// Every JSON file of the store must go through the atomic writer: the spy records the paths, and
// `fail` lets a test stop one write, as a crash between `meta.json` and the index would.
const atomic = vi.hoisted(() => ({
  calls: [] as string[],
  fail: null as null | ((path: string) => boolean)
}))
vi.mock('../src/main/mcp/atomic-write', async (orig) => {
  const real = await orig<typeof import('../src/main/mcp/atomic-write')>()
  return {
    ...real,
    atomicWriteFile: async (path: string, body: string, mode: number): Promise<void> => {
      if (atomic.fail?.(path)) throw new Error('disk full')
      atomic.calls.push(path)
      return real.atomicWriteFile(path, body, mode)
    }
  }
})

// The sidebar, as the known roots read it: no scanned folder, only what a test pins.
const sidebar = vi.hoisted(() => ({ paths: [] as string[], denied: [] as string[] }))
vi.mock('../src/main/user-projects', async (orig) => ({
  ...(await orig<typeof import('../src/main/user-projects')>()),
  readUserProjects: async () => ({
    projects: [
      ...sidebar.paths.map((path) => ({ path })),
      ...sidebar.denied.map((path) => ({ path, agentDenied: true }))
    ]
  })
}))
vi.mock('../src/main/claude-reader', async (orig) => ({
  ...(await orig<typeof import('../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

import { markdownKnownRoots, readMarkdownFile } from '../src/main/markdown-read'
import {
  createArtifactStore,
  onArtifactsChanged,
  rekeyArtifactSession,
  resetArtifactStores,
  type RecordInput
} from '../src/main/artifacts/store'
import { listArtifacts } from '../src/main/artifacts/list'
import { createPageStateStore, sidecarPath, type PageStateFs } from '../src/main/browser/page-state'
import { PtySessionIndex } from '../src/main/pty-session-index'
import { createWalkStore, walksDir } from '../src/main/walk/walk-store'
import type { WalkScript } from '../src/shared/walk-schema'
import type { ArtifactRecord } from '../src/shared/artifacts'

const ONE = 'aaaaaaaa-1111-4111-8111-111111111111'
const TWO = 'bbbbbbbb-2222-4222-8222-222222222222'
const ROW = 'synthetic-cccccccc-3333-4333-8333-333333333333'

let base: string
let repo: string

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'dev@example.com')
  git(dir, 'config', 'user.name', 'Dev')
  writeFileSync(join(dir, 'README.md'), '# Example web\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'init')
}

function worktree(name: string): string {
  const dir = join(base, name)
  git(repo, 'worktree', 'add', '-q', '-b', name, dir)
  return dir
}

function file(root: string, rel: string, body: string | Buffer): string {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

/** A record clock that moves one second a call. */
let tick = Date.parse('2026-12-01T10:00:00Z')
const now = (): number => (tick += 1000)

const storeDir = (): string => join(repo, '.harnu', 'artifacts')

async function record(
  folder: string,
  target: RecordInput['target'],
  extra: Partial<RecordInput> = {}
): Promise<ArtifactRecord> {
  const rec = await createArtifactStore(folder, { now }).record({
    worktree: folder,
    via: 'open_file',
    sessionId: ONE,
    sessionName: 'Links shelf',
    target,
    ...extra
  })
  expect(rec).not.toBeNull()
  return rec!
}

const meta = (id: string): ArtifactRecord =>
  JSON.parse(readFileSync(join(storeDir(), id, 'meta.json'), 'utf8')) as ArtifactRecord

const index = (): { version: number; artifacts: ArtifactRecord[] } =>
  JSON.parse(readFileSync(join(storeDir(), 'index.json'), 'utf8')) as {
    version: number
    artifacts: ArtifactRecord[]
  }

const ids = async (folder: string): Promise<string[]> =>
  (await listArtifacts({ folder, scope: 'project' })).artifacts.map((a) => a.id)

/** Every file under `dir` as `relative path → content`. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const abs = join(at, entry.name)
      if (entry.isDirectory()) walk(abs)
      else out[relative(dir, abs)] = readFileSync(abs, 'utf8')
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}

/** Every file under `dir` with what a write would change. */
function stamps(dir: string): string[] {
  return Object.keys(tree(dir))
    .sort()
    .map((rel) => {
      const st = statSync(join(dir, rel))
      const hash = createHash('sha1')
        .update(readFileSync(join(dir, rel)))
        .digest('hex')
      return `${rel} ${st.mtimeMs} ${st.ino} ${hash}`
    })
}

const filesOf = (id: string): string[] => Object.keys(tree(join(storeDir(), id, 'files'))).sort()

beforeEach(() => {
  base = mkRealTmp('harnu-artifacts-store-')
  repo = join(base, 'example-web')
  initRepo(repo)
  atomic.calls.length = 0
  atomic.fail = null
  resetArtifactStores()
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('two worktrees share one excluded store', () => {
  it('keeps both records in the main checkout, which git ignores', async () => {
    const a = worktree('wt-a')
    const b = worktree('wt-b')
    const ra = await record(a, { file: file(a, '.harnu/notes/a.md', '# A\n') })
    const rb = await record(b, { file: file(b, '.harnu/notes/b.md', '# B\n') })
    expect(createArtifactStore(a).dir).toBe(storeDir())
    expect(createArtifactStore(b).dir).toBe(storeDir())
    expect(createArtifactStore(repo).dir).toBe(storeDir())
    expect(
      index()
        .artifacts.map((r) => r.id)
        .sort()
    ).toEqual([ra.id, rb.id].sort())
    expect(existsSync(join(a, '.harnu', 'artifacts'))).toBe(false)
    expect(existsSync(join(b, '.harnu', 'artifacts'))).toBe(false)
    expect(git(repo, 'check-ignore', '-q', '.harnu/artifacts/index.json')).toBeUndefined()
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: repo }).toString()
    expect(status).toBe('')
  })

  it('uses the folder itself outside a git repository', async () => {
    const plain = join(base, 'plain')
    mkdirSync(plain)
    const rec = await record(plain, { file: file(plain, '.harnu/notes/a.md', '# A\n') })
    expect(createArtifactStore(plain).dir).toBe(join(plain, '.harnu', 'artifacts'))
    expect(existsSync(join(plain, '.harnu', 'artifacts', rec.id, 'meta.json'))).toBe(true)
  })
})

describe('snapshot survives the source being deleted', () => {
  it('copies the file beside its meta and an index entry, and keeps it listed', async () => {
    const wt = worktree('wt-a')
    const source = file(wt, '.harnu/notes/review.md', '# Review notes\n\nbody\n')
    const changes: { id: string; reason: string; record: ArtifactRecord | null }[] = []
    const off = onArtifactsChanged((c) => changes.push(c))

    const rec = await record(wt, { file: source })
    off()

    expect(rec.id).toMatch(/^art-[0-9a-f]{8}$/)
    expect(rec).toMatchObject({
      kind: 'doc',
      title: 'Review notes',
      via: 'open_file',
      source: { worktree: wt, path: '.harnu/notes/review.md' },
      snapshot: `${rec.id}/files/review.md`,
      worktree: { path: wt, branch: 'wt-a' },
      sessionId: ONE,
      sessionName: 'Links shelf',
      rev: 1,
      seenAt: null,
      bytes: statSync(source).size,
      sourceMtime: statSync(source).mtime.toISOString(),
      partial: false
    })
    expect(rec.createdAt).toBe(rec.updatedAt)
    expect(meta(rec.id)).toEqual(rec)
    expect(index()).toEqual({ version: 1, artifacts: [rec] })
    expect(changes).toEqual([{ id: rec.id, reason: 'recorded', record: rec }])

    unlinkSync(source)
    expect(readFileSync(join(storeDir(), rec.snapshot!), 'utf8')).toBe('# Review notes\n\nbody\n')
    expect(await ids(wt)).toEqual([rec.id])
  })

  it('is harmed by no source named meta.json or preview.png', async () => {
    const m = await record(repo, { file: file(repo, '.harnu/data/meta.json', '{"mine":true}') })
    const p = await record(repo, { file: file(repo, '.harnu/data/preview.png', 'PNG') })
    expect(m.snapshot).toBe(`${m.id}/files/meta.json`)
    expect(readFileSync(join(storeDir(), m.snapshot!), 'utf8')).toBe('{"mine":true}')
    expect(meta(m.id).id).toBe(m.id)
    expect(p.snapshot).toBe(`${p.id}/files/preview.png`)
    expect(existsSync(join(storeDir(), p.id, 'preview.png'))).toBe(false)
    expect(p.kind).toBe('image')
    expect((await ids(repo)).sort()).toEqual([m.id, p.id].sort())
  })

  it('takes the file stem for a title when the file names none', async () => {
    const rec = await record(repo, { file: file(repo, '.harnu/notes/plain-note.md', 'no heading') })
    expect(rec.title).toBe('plain-note')
  })
})

describe('canvas and page snapshots keep only their own files', () => {
  const board = (src: string): string =>
    JSON.stringify({
      version: 1,
      nodes: [
        { id: 'n1', shape: 'image', x: 0, y: 0, props: { src } },
        { id: 'n2', shape: 'box', x: 0, y: 0 }
      ],
      edges: []
    })

  it('a canvas holds the assets its board names and no other', async () => {
    file(repo, '.harnu/out/canvas/assets/flow-1.png', 'flow')
    file(repo, '.harnu/out/canvas/assets/other-1.png', 'other')
    const rec = await record(repo, {
      file: file(repo, '.harnu/out/canvas/flow.harnucanvas.json', board('assets/flow-1.png'))
    })
    expect(rec.kind).toBe('canvas')
    expect(rec.title).toBe('flow')
    expect(filesOf(rec.id)).toEqual(['assets/flow-1.png', 'flow.harnucanvas.json'])
  })

  it('a board that names a file outside its assets copies nothing from there', async () => {
    file(repo, '.harnu/out/secret.txt', 'secret')
    const rec = await record(repo, {
      file: file(repo, '.harnu/out/canvas/x.harnucanvas.json', board('assets/../../secret.txt'))
    })
    expect(filesOf(rec.id)).toEqual(['x.harnucanvas.json'])
  })

  const dir = '.harnu/out/panels'

  function twoPanels(wt: string): { a: string; b: string } {
    file(wt, `${dir}/a.css`, '@import "more.css";\nbody { background: url("img/bg.png") }')
    file(wt, `${dir}/more.css`, 'i { background: url(img/i.png) }')
    file(wt, `${dir}/img/bg.png`, 'bg')
    file(wt, `${dir}/img/i.png`, 'i')
    file(wt, `${dir}/img/a.png`, 'a')
    file(wt, `${dir}/a.js`, 'fetch("late.json")')
    file(wt, `${dir}/late.json`, '{}')
    file(wt, 'shared/logo.svg', '<svg/>')
    file(wt, '.harnu/out/data/a.json', '{"a":1}')
    file(wt, '.harnu/memory/hot.md', 'private')
    file(base, 'outside.txt', 'outside')
    symlinkSync(join(base, 'outside.txt'), join(wt, dir, 'link.txt'))
    const a = file(
      wt,
      `${dir}/a.html`,
      `<!doctype html><title>Panel A</title>
       <link rel="stylesheet" href="a.css?v=2">
       <img src="img/a.png"><img src='/shared/logo.svg'>
       <a href="../data/a.json#x">data</a> <script src=a.js></script>
       <a href="https://example.com/x.png">out</a> <img src="data:image/png;base64,AA==">
       <a href="#top">top</a> <a href="mailto:dev@example.com">mail</a>
       <a href="../../../../outside.txt">up</a> <a href="link.txt">link</a>
       <a href="/.git/config">git</a> <a href="../../memory/hot.md">memory</a>`
    )
    file(wt, `${dir}/b.css`, 'body{}')
    const b = file(
      wt,
      `${dir}/b.html`,
      '<title>Panel B</title><link rel="stylesheet" href="b.css">'
    )
    return { a, b }
  }

  it('a page holds what its HTML and stylesheets name, at the same places, and neither panel holds the other', async () => {
    const wt = worktree('wt-a')
    const { a, b } = twoPanels(wt)
    const ra = await record(wt, { file: a })
    const rb = await record(wt, { file: b })

    expect(ra.kind).toBe('page')
    expect(ra.title).toBe('Panel A')
    expect(ra.partial).toBe(false)
    expect(ra.snapshot).toBe(`${ra.id}/files/${dir}/a.html`)
    expect(filesOf(ra.id)).toEqual([
      '.harnu/out/data/a.json',
      `${dir}/a.css`,
      `${dir}/a.html`,
      `${dir}/a.js`,
      `${dir}/img/a.png`,
      `${dir}/img/bg.png`,
      `${dir}/img/i.png`,
      `${dir}/more.css`,
      'shared/logo.svg'
    ])
    expect(filesOf(rb.id)).toEqual([`${dir}/b.css`, `${dir}/b.html`])
  })

  const nodeFs: PageStateFs = {
    readFile: (f) => readFile(f, 'utf8'),
    readFileSync: (f) => readFileSync(f, 'utf8'),
    writeAtomic: async (f, body) => {
      await mkdir(dirname(f), { recursive: true })
      await writeFile(`${f}.tmp`, body)
      await rename(`${f}.tmp`, f)
    }
  }

  it('a page keeps its saved data and shows it again', async () => {
    const wt = worktree('wt-a')
    const { a } = twoPanels(wt)
    const states = createPageStateStore({ fs: nodeFs, now })
    await states.set(wt, `${dir}/a.html`, { ticked: [1, 2] })
    const rec = await record(wt, { file: a })
    const files = join(storeDir(), rec.id, 'files')
    expect(existsSync(sidecarPath(files, `${dir}/a.html`))).toBe(true)
    expect((await states.read(files, `${dir}/a.html`)).data).toEqual({ ticked: [1, 2] })
  })

  it('reads the saved data where the pane keeps it, when the pane folder is inside the checkout', async () => {
    const sub = join(repo, 'packages', 'app')
    const source = file(sub, 'panel.html', '<title>Sub</title>')
    const states = createPageStateStore({ fs: nodeFs, now })
    await states.set(sub, 'panel.html', { n: 7 })
    const rec = await record(sub, { file: source, dataFile: sidecarPath(sub, 'panel.html') })
    const files = join(storeDir(), rec.id, 'files')
    expect((await states.read(files, 'packages/app/panel.html')).data).toEqual({ n: 7 })
  })

  it('keeps the entry alone past 200 files', async () => {
    const imgs = Array.from({ length: 201 }, (_, i) => {
      file(repo, `${dir}/many/${i}.png`, 'x')
      return `<img src="many/${i}.png">`
    })
    const rec = await record(repo, { file: file(repo, `${dir}/many.html`, imgs.join('')) })
    expect(rec.partial).toBe(true)
    expect(filesOf(rec.id)).toEqual([`${dir}/many.html`])
  })

  it('keeps every file at exactly 200', async () => {
    const imgs = Array.from({ length: 199 }, (_, i) => {
      file(repo, `${dir}/many/${i}.png`, 'x')
      return `<img src="many/${i}.png">`
    })
    const rec = await record(repo, { file: file(repo, `${dir}/many.html`, imgs.join('')) })
    expect(rec.partial).toBe(false)
    expect(filesOf(rec.id)).toHaveLength(200)
  })

  it('keeps the entry alone past 5 MiB', async () => {
    file(repo, `${dir}/big.bin`, Buffer.alloc(5 * 1024 * 1024))
    const rec = await record(repo, {
      file: file(repo, `${dir}/heavy.html`, '<img src="big.bin">')
    })
    expect(rec.partial).toBe(true)
    expect(filesOf(rec.id)).toEqual([`${dir}/heavy.html`])
  })

  it('a second recording drops the files the page no longer names', async () => {
    file(repo, `${dir}/old.png`, 'old')
    const page = file(repo, `${dir}/p.html`, '<img src="old.png">')
    const first = await record(repo, { file: page })
    writeFileSync(page, '<p>none</p>')
    await record(repo, { file: page })
    expect(filesOf(first.id)).toEqual([`${dir}/p.html`])
    expect(readdirSync(join(storeDir(), first.id)).sort()).toEqual(['files', 'meta.json'])
  })
})

describe('what a snapshot never holds', () => {
  const image = (id: string, src: string) => ({ id, shape: 'image', x: 0, y: 0, props: { src } })
  const board = (...srcs: string[]): string =>
    JSON.stringify({ version: 1, nodes: srcs.map((s, i) => image(`n${i}`, s)), edges: [] })

  it('a secret file, or a file of the store, that a page names', async () => {
    const first = await record(repo, { file: file(repo, '.harnu/out/first.md', 'x') })
    for (const secret of [
      '.env',
      '.env.local',
      '.npmrc',
      'certs/tls.pem',
      'deploy.key',
      'id_rsa'
    ]) {
      file(repo, secret, 'sample')
    }
    file(repo, '.harnu/out/logo.png', 'logo')
    symlinkSync(join(repo, '.env'), join(repo, '.harnu/out/env.png'))
    const refs = [
      '/.env',
      '/.env.local',
      '/.npmrc',
      '/certs/tls.pem',
      '/deploy.key',
      '/id_rsa',
      'env.png',
      '/.harnu/artifacts/index.json',
      `/.harnu/artifacts/${first.id}/meta.json`,
      `/.harnu/artifacts/${first.id}/files/first.md`,
      'logo.png'
    ]
    const rec = await record(repo, {
      file: file(repo, '.harnu/out/p.html', refs.map((r) => `<a href="${r}">x</a>`).join(''))
    })
    expect(filesOf(rec.id)).toEqual(['.harnu/out/logo.png', '.harnu/out/p.html'])
  })

  it('a secret file that a board names', async () => {
    file(repo, '.harnu/out/canvas/assets/server.key', 'sample')
    file(repo, '.harnu/out/canvas/assets/flow.png', 'flow')
    const rec = await record(repo, {
      file: file(
        repo,
        '.harnu/out/canvas/k.harnucanvas.json',
        board('assets/server.key', 'assets/flow.png')
      )
    })
    expect(filesOf(rec.id)).toEqual(['assets/flow.png', 'k.harnucanvas.json'])
  })

  it('the files of an assets directory that is a link leaving the board’s checkout', async () => {
    file(base, 'pictures/holiday.png', 'theirs')
    mkdirSync(join(repo, '.harnu/out/canvas'), { recursive: true })
    symlinkSync(join(base, 'pictures'), join(repo, '.harnu/out/canvas/assets'))
    const rec = await record(repo, {
      file: file(repo, '.harnu/out/canvas/l.harnucanvas.json', board('assets/holiday.png'))
    })
    expect(filesOf(rec.id)).toEqual(['l.harnucanvas.json'])
  })

  it('but keeps those of an assets directory linked inside the checkout', async () => {
    file(repo, 'art/flow.png', 'flow')
    mkdirSync(join(repo, '.harnu/out/canvas'), { recursive: true })
    symlinkSync(join(repo, 'art'), join(repo, '.harnu/out/canvas/assets'))
    const rec = await record(repo, {
      file: file(repo, '.harnu/out/canvas/i.harnucanvas.json', board('assets/flow.png'))
    })
    expect(filesOf(rec.id)).toEqual(['assets/flow.png', 'i.harnucanvas.json'])
  })

  it('saved data that is a link out of its own directory', async () => {
    const source = file(repo, '.harnu/out/panel.html', '<title>P</title>')
    const theirs = file(base, 'theirs.json', '{"secret":1}')
    const data = sidecarPath(repo, '.harnu/out/panel.html')
    mkdirSync(dirname(data), { recursive: true })
    symlinkSync(theirs, data)
    const rec = await record(repo, { file: source })
    expect(filesOf(rec.id)).toEqual(['.harnu/out/panel.html'])
  })
})

/* One rule for every file a snapshot takes, whichever way it is reached, judged on where it really is. */
describe('the copy rule, on every path that records', () => {
  afterEach(() => {
    sidebar.paths = []
    sidebar.denied = []
  })

  /** What `record` answers, `null` when it recorded nothing. */
  const attempt = (folder: string, source: string): Promise<ArtifactRecord | null> =>
    createArtifactStore(folder, { now }).record({
      worktree: folder,
      via: 'draw_canvas',
      sessionId: ONE,
      sessionName: null,
      target: { file: source }
    })

  const link = (target: string, at: string): void => {
    mkdirSync(dirname(at), { recursive: true })
    symlinkSync(target, at)
  }

  it('takes nothing of a blocked folder of its own checkout', async () => {
    const theirs = file(repo, 'private/n.md', 'theirs')
    link(theirs, join(repo, '.harnu/out/l.md'))
    sidebar.denied = [join(repo, 'private')]
    const rec = await record(repo, {
      file: file(repo, '.harnu/out/p.html', '<a href="l.md">x</a>')
    })
    expect(filesOf(rec.id)).toEqual(['.harnu/out/p.html'])
    expect(await attempt(repo, join(repo, '.harnu/out/l.md'))).toBeNull()
    expect(await attempt(repo, theirs)).toBeNull()
  })

  it('takes no saved data through a directory link to outside', async () => {
    const source = file(repo, '.harnu/out/panel.html', '<title>P</title>')
    const data = sidecarPath(repo, '.harnu/out/panel.html')
    const outside = dirname(file(base, `outside/${relative(dirname(data), data)}`, '{"secret":1}'))
    link(outside, dirname(data))
    const rec = await record(repo, { file: source })
    expect(filesOf(rec.id)).toEqual(['.harnu/out/panel.html'])
  })

  it('records nothing through a directory link to another checkout Harnu does not know', async () => {
    const other = join(base, 'elsewhere')
    initRepo(other)
    file(other, 'n.md', 'theirs')
    link(other, join(repo, '.harnu/out/d'))
    const source = join(repo, '.harnu/out/d/n.md')
    expect(await attempt(repo, source)).toBeNull()
    expect(existsSync(storeDir()) ? readdirSync(storeDir()) : []).toEqual([])

    // The same link into a folder Harnu knows is recorded.
    sidebar.paths = [other]
    expect((await attempt(repo, source))?.snapshot).toMatch(/files\/n\.md$/)
  })

  it('records a checkout reached through a linked path', async () => {
    const alias = join(base, 'alias')
    symlinkSync(repo, alias)
    file(repo, '.harnu/out/logo.png', 'logo')
    file(repo, '.harnu/out/p.html', '<img src="logo.png">')
    const rec = await attempt(alias, join(alias, '.harnu/out/p.html'))
    expect(filesOf(rec!.id)).toEqual(['.harnu/out/logo.png', '.harnu/out/p.html'])
  })
})

describe('a linked path from inside another checkout', () => {
  /* A home kept under git, say: the link leaves it, so only the asking folder vouches for the project. */
  it('is still recorded from the folder that asks', async () => {
    const home = join(base, 'home')
    initRepo(home)
    const alias = join(home, 'project')
    symlinkSync(repo, alias)
    file(repo, '.harnu/out/logo.png', 'logo')
    file(repo, '.harnu/out/p.html', '<img src="logo.png">')
    const rec = await record(alias, { file: join(alias, '.harnu/out/p.html') })
    expect(filesOf(rec.id)).toEqual(['.harnu/out/logo.png', '.harnu/out/p.html'])
  })
})

describe('a record’s own directory replaced by a link', () => {
  /** `art-<id>` becomes a link to a folder of the operator's that holds a look-alike record. */
  async function replaced(sessionId: string): Promise<{ source: string; theirs: string }> {
    const source = file(repo, '.harnu/notes/a.md', '# A\n')
    const rec = await record(repo, { file: source }, { sessionId })
    const own = join(storeDir(), rec.id)
    const theirs = join(base, 'operator')
    await rename(own, theirs)
    file(theirs, 'files/keep.txt', 'keep')
    file(theirs, 'files/a.md', 'mine')
    symlinkSync(theirs, own)
    return { source, theirs }
  }

  for (const when of ['in the same run', 'after a restart']) {
    it(`is never written through, ${when}`, async () => {
      const { source, theirs } = await replaced(ONE)
      const before = tree(theirs)
      if (when === 'after a restart') resetArtifactStores()
      writeFileSync(source, '# B\n')
      await record(repo, { file: source }).catch(() => undefined)
      expect(tree(theirs)).toEqual(before)
    })
  }

  it('refuses to record while the record is still known', async () => {
    const { source } = await replaced(ONE)
    await expect(record(repo, { file: source })).rejects.toThrow()
  })

  it('nor written through when its session gets its real id', async () => {
    const { theirs } = await replaced(ROW)
    const before = tree(theirs)
    await rekeyArtifactSession(ROW, TWO)
    expect(tree(theirs)).toEqual(before)
  })
})

describe('a reference too long to be a path', () => {
  const long = 'a/'.repeat(2_000_000)

  it('is skipped, and the page or board is recorded with the rest', async () => {
    file(repo, '.harnu/out/logo.png', 'logo')
    const page = await record(repo, {
      file: file(
        repo,
        '.harnu/out/p.html',
        `<a href="${long}x">x</a><img src="logo.png?v=${'q'.repeat(20000)}">`
      )
    })
    expect(filesOf(page.id)).toEqual(['.harnu/out/logo.png', '.harnu/out/p.html'])

    file(repo, '.harnu/out/s.css', `.a{background:url(${long}y)} .b{background:url(logo.png)}`)
    const styled = await record(repo, {
      file: file(repo, '.harnu/out/q.html', '<link rel="stylesheet" href="s.css">')
    })
    expect(filesOf(styled.id)).toEqual([
      '.harnu/out/logo.png',
      '.harnu/out/q.html',
      '.harnu/out/s.css'
    ])

    file(repo, '.harnu/out/canvas/assets/flow.png', 'flow')
    const nodes = [`assets/${long}x`, 'assets/flow.png'].map((src, i) => ({
      id: `n${i}`,
      shape: 'image',
      x: 0,
      y: 0,
      props: { src }
    }))
    const rec = await record(repo, {
      file: file(
        repo,
        '.harnu/out/canvas/big.harnucanvas.json',
        JSON.stringify({ version: 1, nodes, edges: [] })
      )
    })
    expect(filesOf(rec.id)).toEqual(['assets/flow.png', 'big.harnucanvas.json'])
  })
})

/* The entry is what names the others: put in place first, a crash would leave it naming files not there. */
describe('the entry of a copy is replaced last', () => {
  afterEach(() => vi.restoreAllMocks())

  it('so a crash never leaves a new entry without the files it names', async () => {
    const source = file(repo, '.harnu/notes/p.html', 'v0')
    const rec = await record(repo, { file: source })
    const copy = join(storeDir(), rec.snapshot!)
    file(repo, '.harnu/notes/new.png', 'png')
    writeFileSync(source, '<img src="new.png">v1')

    const real = fsPromises.rename.bind(fsPromises)
    let renamed = 0
    vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
      if (String(to).includes(`${rec.id}/files/`) && ++renamed === 2) throw new Error('crash')
      return real(from, to)
    })
    await expect(record(repo, { file: source })).rejects.toThrow('crash')

    expect(readFileSync(copy, 'utf8')).toBe('v0')
    expect(existsSync(join(dirname(copy), 'new.png'))).toBe(true)
  })
})

describe('oversize source is recorded by reference', () => {
  it('keeps the record without a snapshot', async () => {
    const source = file(repo, '.harnu/data/huge.log', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'))
    const rec = await record(repo, { file: source })
    expect(rec.snapshot).toBeNull()
    expect(rec.bytes).toBe(10 * 1024 * 1024 + 1)
    expect(rec.source).toEqual({ worktree: repo, path: '.harnu/data/huge.log' })
    expect(readdirSync(join(storeDir(), rec.id))).toEqual(['meta.json'])
    expect(await ids(repo)).toEqual([rec.id])
  })

  it('drops the snapshot it had once the source grew past the cap', async () => {
    const source = file(repo, '.harnu/data/grows.log', 'small')
    const first = await record(repo, { file: source })
    writeFileSync(source, Buffer.alloc(10 * 1024 * 1024 + 1, 'a'))
    const second = await record(repo, { file: source })
    expect(second.id).toBe(first.id)
    expect(second.snapshot).toBeNull()
    expect(existsSync(join(storeDir(), first.id, 'files'))).toBe(false)
  })

  it('a file of exactly 10 MiB is still copied', async () => {
    const source = file(repo, '.harnu/data/edge.log', Buffer.alloc(10 * 1024 * 1024, 'a'))
    const rec = await record(repo, { file: source })
    expect(statSync(join(storeDir(), rec.snapshot!)).size).toBe(10 * 1024 * 1024)
  })
})

describe('re-publish updates the record', () => {
  it('keeps the id, raises rev, moves updatedAt, clears seenAt and moves to the top', async () => {
    const source = file(repo, '.harnu/notes/a.md', '# First\n')
    const first = await record(repo, { file: source })
    const other = await record(repo, { file: file(repo, '.harnu/notes/b.md', '# B\n') })
    expect(other.id).not.toBe(first.id)

    // Seen, as S-4 will write it.
    for (const at of [join(storeDir(), first.id, 'meta.json')]) {
      writeFileSync(at, JSON.stringify({ ...meta(first.id), seenAt: first.updatedAt }))
    }
    unlinkSync(join(storeDir(), 'index.json'))
    resetArtifactStores()

    writeFileSync(source, '# Second\n')
    const second = await record(repo, { file: source }, { sessionId: TWO, sessionName: 'Other' })
    expect(second.id).toBe(first.id)
    expect(second.rev).toBe(2)
    expect(second.createdAt).toBe(first.createdAt)
    expect(Date.parse(second.updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt))
    expect(second.seenAt).toBeNull()
    expect(second.title).toBe('Second')
    expect(second.sessionId).toBe(TWO)
    expect(second.sessionName).toBe('Other')
    expect(readFileSync(join(storeDir(), second.snapshot!), 'utf8')).toBe('# Second\n')
    expect(index().artifacts.map((r) => r.id)).toEqual([first.id, other.id])
  })

  it('mints a new id for another path, also the same relative path of another worktree', async () => {
    const wt = worktree('wt-a')
    const one = await record(repo, { file: file(repo, '.harnu/notes/a.md', 'x') })
    const two = await record(wt, { file: file(wt, '.harnu/notes/a.md', 'x') })
    const three = await record(repo, { file: file(repo, '.harnu/notes/a-copy.md', 'x') })
    expect(new Set([one.id, two.id, three.id]).size).toBe(3)
  })

  it('keeps a title that was set by hand', async () => {
    const source = file(repo, '.harnu/notes/a.md', '# From the file\n')
    const first = await record(repo, { file: source })
    writeFileSync(
      join(storeDir(), first.id, 'meta.json'),
      JSON.stringify({ ...first, title: 'By hand', titleSet: true })
    )
    unlinkSync(join(storeDir(), 'index.json'))
    resetArtifactStores()
    const second = await record(repo, { file: source })
    expect(second.title).toBe('By hand')
    expect(second.titleSet).toBe(true)
  })

  it('a file that lives in the store updates the record that owns it and copies nothing', async () => {
    const source = file(repo, '.harnu/notes/a.md', '# A\n')
    const first = await record(repo, { file: source })
    const kept = join(storeDir(), first.snapshot!)
    writeFileSync(kept, '# Edited in the store\n')
    const before = tree(join(storeDir(), first.id, 'files'))

    const second = await record(repo, { file: kept }, { sessionId: TWO, sessionName: 'Other' })
    expect(second.id).toBe(first.id)
    expect(second.rev).toBe(2)
    expect(second.seenAt).toBeNull()
    expect(second.sessionId).toBe(TWO)
    expect(second.source).toEqual(first.source)
    expect(second.snapshot).toBe(first.snapshot)
    expect(second.bytes).toBe(first.bytes)
    expect(second.sourceMtime).toBe(first.sourceMtime)
    expect(tree(join(storeDir(), first.id, 'files'))).toEqual(before)
    expect(index().artifacts).toHaveLength(1)
    expect(readdirSync(storeDir()).sort()).toEqual([first.id, 'index.json'].sort())
  })

  it('keeps a walk under its walk id', async () => {
    const one = await record(
      repo,
      { walkId: 'wlk-5d2e91ab', title: 'Try search' },
      { via: 'walk_open' }
    )
    const two = await record(
      repo,
      { walkId: 'wlk-5d2e91ab', title: 'Try search' },
      { via: 'walk_open' }
    )
    const three = await record(
      repo,
      { walkId: 'wlk-00000000', title: 'Try search' },
      { via: 'walk_open' }
    )
    expect(two.id).toBe(one.id)
    expect(two.rev).toBe(2)
    expect(three.id).not.toBe(one.id)
    expect(one).toMatchObject({
      kind: 'walk',
      title: 'Try search',
      via: 'walk_open',
      source: null,
      snapshot: null,
      walk: { walkId: 'wlk-5d2e91ab' }
    })
  })

  it('hands out the same id before the record exists, and writes nothing to do it', async () => {
    const source = file(repo, '.harnu/notes/a.md', 'x')
    const store = createArtifactStore(repo, { now })
    const reserved = await store.reserveId({ file: source })
    expect(await store.reserveId({ file: source })).toBe(reserved)
    expect(existsSync(storeDir())).toBe(false)
    const rec = await record(repo, { file: source })
    expect(rec.id).toBe(reserved)
    expect(await store.reserveId({ file: source })).toBe(reserved)
  })
})

describe('concurrent records from three worktrees', () => {
  it('lands all of them in index.json, which parses at every moment', async () => {
    const trees = [worktree('wt-a'), worktree('wt-b'), worktree('wt-c')]
    const jobs: Promise<ArtifactRecord>[] = []
    const sources = trees.flatMap((wt) =>
      Array.from({ length: 12 }, (_, i) => ({
        wt,
        file: file(wt, `.harnu/notes/n${i}.md`, `# ${i}\n`)
      }))
    )
    await record(trees[0], { file: file(trees[0], '.harnu/notes/seed.md', 'x') })
    let done = false
    let reads = 0
    const broken: string[] = []
    const reader = (async (): Promise<void> => {
      while (!done) {
        const body = await readFile(join(storeDir(), 'index.json'), 'utf8')
        try {
          JSON.parse(body)
        } catch {
          broken.push(body.slice(0, 80))
        }
        reads++
      }
    })()
    for (const s of sources) jobs.push(record(s.wt, { file: s.file }))
    const written = await Promise.all(jobs)
    done = true
    await reader

    expect(broken).toEqual([])
    expect(reads).toBeGreaterThan(0)
    expect(index().artifacts).toHaveLength(37)
    expect(new Set(index().artifacts.map((r) => r.id)).size).toBe(37)
    for (const rec of written) expect(meta(rec.id).id).toBe(rec.id)
    const json = atomic.calls.filter((p) => p.endsWith('.json'))
    expect(json.filter((p) => p.endsWith('index.json'))).toHaveLength(37)
    expect(json.filter((p) => p.endsWith('meta.json'))).toHaveLength(37)
    expect(readdirSync(storeDir()).filter((n) => !n.startsWith('art-'))).toEqual(['index.json'])
  })
})

describe('index rebuilds from meta files', () => {
  async function three(): Promise<string[]> {
    const out: string[] = []
    for (const n of ['a', 'b', 'c']) {
      out.push((await record(repo, { file: file(repo, `.harnu/notes/${n}.md`, n) })).id)
    }
    return out
  }

  it('lists every record when index.json is missing, and writes it again with the next record', async () => {
    const made = await three()
    unlinkSync(join(storeDir(), 'index.json'))
    expect((await ids(repo)).sort()).toEqual([...made].sort())
    const d = await record(repo, { file: file(repo, '.harnu/notes/d.md', 'd') })
    expect(index().artifacts.map((r) => r.id)).toEqual([d.id, made[2], made[1], made[0]])
  })

  it('lists every record when index.json does not parse', async () => {
    const made = await three()
    writeFileSync(join(storeDir(), 'index.json'), '{"version":1,"artifacts":[')
    expect((await ids(repo)).sort()).toEqual([...made].sort())
    await record(repo, { file: file(repo, '.harnu/notes/d.md', 'd') })
    expect(index().artifacts).toHaveLength(4)
  })

  it('skips a corrupt meta.json and leaves it as it is', async () => {
    const [a, b, c] = await three()
    const broken = join(storeDir(), b, 'meta.json')
    writeFileSync(broken, '{ not json')
    mkdirSync(join(storeDir(), 'art-deadbeef'))
    writeFileSync(join(storeDir(), 'art-deadbeef', 'meta.json'), '{"id":"art-deadbeef"}')
    unlinkSync(join(storeDir(), 'index.json'))
    resetArtifactStores()

    expect((await ids(repo)).sort()).toEqual([a, c].sort())
    const again = await record(repo, { file: join(repo, '.harnu/notes/b.md') })
    expect(again.id).not.toBe(b)
    expect(readFileSync(broken, 'utf8')).toBe('{ not json')
    expect(
      index()
        .artifacts.map((r) => r.id)
        .sort()
    ).toEqual([a, c, again.id].sort())
  })

  it('leaves an index written by a newer Harnu as it is', async () => {
    const [a] = await three()
    const newer = '{"version":2,"artifacts":[],"shape":"new"}'
    writeFileSync(join(storeDir(), 'index.json'), newer)
    resetArtifactStores()
    const d = await record(repo, { file: file(repo, '.harnu/notes/d.md', 'd') })
    expect(readFileSync(join(storeDir(), 'index.json'), 'utf8')).toBe(newer)
    expect(meta(d.id).id).toBe(d.id)
    expect(await ids(repo)).toContain(a)
    expect(await ids(repo)).toContain(d.id)
  })
})

describe('record cases and restart repair', () => {
  const script = {
    title: 'Try search',
    purpose: 'check',
    source: { kind: 'feature', text: 'A search box.' },
    checks: [
      {
        id: 'c1',
        title: 'Typing narrows the list',
        why: 'It is the feature.',
        where: { text: 'Notes page' },
        do: [{ text: 'Type `standup`.', see: 'Two rows stay.' }],
        passes: 'Two rows.',
        fails: 'More rows.',
        nothingFromHere: 'Only eyes can tell.'
      }
    ]
  } as unknown as WalkScript

  /** A listing that must neither write nor delete anything in the store. */
  async function listing(): Promise<string[]> {
    const before = stamps(storeDir())
    const out = await ids(repo)
    expect(stamps(storeDir())).toEqual(before)
    return out
  }

  it('a file leaves only when source and snapshot are both gone, and comes back', async () => {
    const source = file(repo, '.harnu/notes/a.md', 'x')
    const rec = await record(repo, { file: source })
    const kept = join(storeDir(), rec.snapshot!)

    unlinkSync(source)
    expect(await listing()).toEqual([rec.id])
    writeFileSync(source, 'x')
    unlinkSync(kept)
    expect(await listing()).toEqual([rec.id])
    unlinkSync(source)
    expect(await listing()).toEqual([])
    expect(existsSync(join(storeDir(), rec.id, 'meta.json'))).toBe(true)
    writeFileSync(source, 'back')
    expect(await listing()).toEqual([rec.id])
  })

  it('a file kept by reference leaves with its source', async () => {
    const source = file(repo, '.harnu/data/huge.log', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'))
    const rec = await record(repo, { file: source })
    expect(await listing()).toEqual([rec.id])
    unlinkSync(source)
    expect(await listing()).toEqual([])
  })

  it('a record made from content leaves when its snapshot is gone', async () => {
    const id = 'art-0c0c0c0c'
    const kept = file(storeDir(), `${id}/files/made.md`, '# Made\n')
    const rec: ArtifactRecord = {
      id,
      kind: 'doc',
      title: 'Made',
      via: 'open_file',
      source: null,
      snapshot: `${id}/files/made.md`,
      worktree: { path: repo, branch: 'main' },
      sessionId: ONE,
      sessionName: 'Links shelf',
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      rev: 1,
      seenAt: null,
      bytes: 7,
      sourceMtime: null,
      partial: false
    }
    writeFileSync(join(storeDir(), id, 'meta.json'), JSON.stringify(rec))
    expect(await listing()).toEqual([id])
    unlinkSync(kept)
    expect(await listing()).toEqual([])
    writeFileSync(kept, '# Made\n')
    expect(await listing()).toEqual([id])
  })

  it('a walk leaves when the walks store no longer has it', async () => {
    const walks = createWalkStore(repo)
    const walk = await walks.createWalk(script)
    const rec = await record(
      repo,
      { walkId: walk.walkId, title: script.title },
      { via: 'walk_open' }
    )
    expect(await listing()).toEqual([rec.id])
    const dir = join(walksDir(repo), walk.walkId)
    await rename(dir, `${dir}.away`)
    expect(await listing()).toEqual([])
    await rename(`${dir}.away`, dir)
    expect(await listing()).toEqual([rec.id])
  })

  it('an update interrupted between meta.json and the index is right after a restart', async () => {
    const source = file(repo, '.harnu/notes/a.md', '# One\n')
    const first = await record(repo, { file: source })
    writeFileSync(source, '# Two\n')
    atomic.fail = (p) => p.endsWith('index.json')
    await expect(
      createArtifactStore(repo, { now }).record({
        worktree: repo,
        via: 'open_file',
        sessionId: ONE,
        sessionName: null,
        target: { file: source }
      })
    ).rejects.toThrow('disk full')
    atomic.fail = null
    expect(index().artifacts[0].rev).toBe(1)

    resetArtifactStores()
    const listed = (await listArtifacts({ folder: repo, scope: 'project' })).artifacts
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: first.id, rev: 2, title: 'Two' })
  })
})

describe('a crash while a record’s copy is being replaced', () => {
  afterEach(() => vi.restoreAllMocks())

  it('leaves the record listed with a copy after a restart, wherever it stops', async () => {
    file(repo, '.harnu/notes/a.png', 'png')
    const source = file(repo, '.harnu/notes/p.html', '<img src="a.png">v0')
    const rec = await record(repo, { file: source })
    const copy = join(storeDir(), rec.snapshot!)
    const realRename = fsPromises.rename.bind(fsPromises)

    let step = 0
    for (let crashed = true; crashed;) {
      step++
      writeFileSync(source, `<img src="a.png">v${step}`)
      let renames = 0
      // From the `step`th rename on, nothing more happens: the process is gone.
      const spy = vi.spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
        if (++renames >= step) throw new Error('killed')
        return realRename(from, to)
      })
      crashed = await record(repo, { file: source }).then(
        () => false,
        () => true
      )
      spy.mockRestore()

      unlinkSync(source)
      resetArtifactStores()
      expect(await ids(repo), `stopped at rename ${step}`).toEqual([rec.id])
      expect(existsSync(copy), `stopped at rename ${step}`).toBe(true)
    }
    expect(step).toBeGreaterThan(2)
    expect(readFileSync(copy, 'utf8')).toBe(`<img src="a.png">v${step}`)
    expect(filesOf(rec.id)).toEqual(['.harnu/notes/a.png', '.harnu/notes/p.html'])
  })

  /* The copy is replaced in place, so it must never write or delete through a link left in the store. */
  it('never writes through a link where its files directory was', async () => {
    const source = file(repo, '.harnu/notes/a.md', 'one')
    const rec = await record(repo, { file: source })
    const theirs = join(base, 'operator')
    file(theirs, 'keep.txt', 'KEEP')
    file(theirs, 'a.md', 'THEIRS')
    rmSync(join(storeDir(), rec.id, 'files'), { recursive: true })
    symlinkSync(theirs, join(storeDir(), rec.id, 'files'))

    writeFileSync(source, 'two')
    await record(repo, { file: source })

    expect(tree(theirs)).toEqual({ 'keep.txt': 'KEEP', 'a.md': 'THEIRS' })
    expect(readFileSync(join(storeDir(), rec.snapshot!), 'utf8')).toBe('two')
  })

  it('nor through a link inside it', async () => {
    file(repo, '.harnu/notes/img/a.png', 'png')
    const source = file(repo, '.harnu/notes/p.html', '<img src="img/a.png">')
    const rec = await record(repo, { file: source })
    const theirs = join(base, 'operator')
    file(theirs, 'keep.txt', 'KEEP')
    file(theirs, 'a.png', 'THEIRS')
    const files = join(storeDir(), rec.id, 'files')
    rmSync(join(files, '.harnu/notes/img'), { recursive: true })
    symlinkSync(theirs, join(files, '.harnu/notes/img'))
    symlinkSync(join(theirs, 'keep.txt'), join(files, '.harnu/notes/stale.txt'))

    await record(repo, { file: source })

    expect(tree(theirs)).toEqual({ 'keep.txt': 'KEEP', 'a.png': 'THEIRS' })
    expect(filesOf(rec.id)).toEqual(['.harnu/notes/img/a.png', '.harnu/notes/p.html'])
  })
})

describe('records follow the first id change only', () => {
  it('lists a row-id record under the real id, and keeps it there after /clear', async () => {
    const index = new PtySessionIndex()
    index.register(ROW, 'pty-1')
    const rec = await record(
      repo,
      { file: file(repo, '.harnu/notes/a.md', 'x') },
      { sessionId: ROW }
    )
    const reasons: string[] = []
    const off = onArtifactsChanged((c) => reasons.push(c.reason))

    index.rekey(ROW, ONE)
    await vi.waitFor(async () => {
      const mine = await listArtifacts({ folder: repo, scope: 'session', sessionId: ONE })
      expect(mine.artifacts.map((a) => a.id)).toEqual([rec.id])
    })
    expect(meta(rec.id).sessionId).toBe(ONE)
    expect(reasons).toEqual(['rekeyed'])

    index.rekey(ONE, TWO)
    await new Promise((r) => setTimeout(r, 50))
    expect(meta(rec.id).sessionId).toBe(ONE)
    off()
  })

  it('takes the real id for a record written after the change', async () => {
    const index = new PtySessionIndex()
    index.register(ROW, 'pty-1')
    index.rekey(ROW, ONE)
    const rec = await record(
      repo,
      { file: file(repo, '.harnu/notes/a.md', 'x') },
      { sessionId: ROW }
    )
    expect(rec.sessionId).toBe(ONE)
  })

  it('follows the change in every repo it recorded into', async () => {
    const other = join(base, 'api-gateway')
    initRepo(other)
    const a = await record(repo, { file: file(repo, '.harnu/n/a.md', 'x') }, { sessionId: ROW })
    const b = await record(other, { file: file(other, '.harnu/n/b.md', 'x') }, { sessionId: ROW })
    await rekeyArtifactSession(ROW, ONE)
    expect(meta(a.id).sessionId).toBe(ONE)
    expect(
      (await listArtifacts({ folder: other, scope: 'session', sessionId: ONE })).artifacts.map(
        (x) => x.id
      )
    ).toEqual([b.id])
  })
})

describe('the store is a known root', () => {
  afterEach(() => {
    sidebar.paths = []
  })

  it('of each folder’s repo, also when the main checkout is not in the sidebar', async () => {
    const tree = worktree('feature-tree')
    const kept = join(repo, '.harnu/artifacts/art-aaaaaaaa/files/notes.md')
    mkdirSync(dirname(kept), { recursive: true })
    writeFileSync(kept, '# Kept\n')
    mkdirSync(join(repo, '.harnu/memory'), { recursive: true })
    writeFileSync(join(repo, '.harnu/memory/hot.md'), 'memory\n')
    sidebar.paths = [tree]

    const roots = await markdownKnownRoots()

    expect(roots).toContain(join(repo, '.harnu', 'artifacts'))
    expect(roots).not.toContain(repo)
    expect(await readMarkdownFile(kept)).toMatchObject({ ok: true, content: '# Kept\n' })
    // Nothing else of that checkout comes with it.
    for (const other of [join(repo, 'README.md'), join(repo, '.harnu/memory/hot.md')]) {
      expect((await readMarkdownFile(other)).ok, other).toBe(false)
    }
  })

  it('names it once for two folders of one repo', async () => {
    sidebar.paths = [repo, worktree('feature-tree')]
    const store = join(repo, '.harnu', 'artifacts')
    expect((await markdownKnownRoots()).filter((r) => r === store)).toEqual([store])
  })
})
