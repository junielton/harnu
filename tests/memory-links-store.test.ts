/**
 * T624 S-1 — the shell of the memory link index (`memory-store.ts`): which files are pages, the
 * derived `.index/links.json`, refreshing and rebuilding it. Real fs under a tmp dir; the one wrapper
 * counts the pages parsed and passes each call through.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import {
  appendMemoryEntry,
  listMemoryPages,
  moveMemoryDir,
  queryMemory,
  readMemoryDefault,
  readMemoryGraph,
  readMemoryList,
  readMemoryPage,
  rebuildLinkIndex,
  refreshLinkIndex
} from '../src/main/mcp/memory-store'
import { assembleIndex, parsePage, renderLinkIndex } from '../src/main/mcp/memory-links-core'
import { resolveMemoryDir } from '../src/main/mcp/memory-core'
import { realTmpdir } from './helpers/tmp'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const parses = vi.hoisted(() => ({ count: 0 }))
vi.mock('../src/main/mcp/memory-links-core', async (original) => {
  const core = await original<typeof import('../src/main/mcp/memory-links-core')>()
  const parsePage: typeof core.parsePage = (source) => {
    parses.count++
    return core.parsePage(source)
  }
  return { ...core, parsePage }
})

const NOW = Date.parse('2026-01-10T12:00:00Z')
const LATER = NOW + 60_000
const FIXTURE = path.join(__dirname, 'fixtures/memory-graph')

let root: string
let dir: string

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-links-'))
  dir = path.join(root, 'memory')
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

/** Write `files` (relative path → content) under `base`. */
async function write(files: Record<string, string>, base = dir): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(base, rel)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
}

const indexFile = (memoryDir = dir): string => path.join(memoryDir, '.index', 'links.json')

const readIndexFile = async (memoryDir = dir): Promise<string> =>
  fs.readFile(indexFile(memoryDir), 'utf8')

const exists = (file: string): Promise<boolean> =>
  fs.lstat(file).then(
    () => true,
    () => false
  )

/** Every file under `base` but the ones under `.index/`, with its content. */
async function snapshot(base = dir): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const entry of await fs.readdir(base, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const rel = path.relative(base, path.join(entry.parentPath, entry.name))
    if (rel.startsWith('.index')) continue
    out[rel] = await fs.readFile(path.join(base, rel), 'utf8')
  }
  return out
}

const append = (memoryDir: string, entry: string, page = 'decisions') =>
  appendMemoryEntry({ memoryDir, page, entry, author: 'agent', now: NOW })

describe('listMemoryPages', () => {
  it('lists every page, sorted, and nothing else in the directory', async () => {
    await write({
      'hot.md': '',
      'decisions.md': '',
      'index.md': '',
      'where.md': '',
      'notes.txt': '',
      'pages/gotcha-x.md': '',
      'pages/README.md': '',
      'roadmap/T1.md': '',
      'roadmap/T1.json': '',
      'roadmap/nested/T2.md': '',
      'sessions/2026-01-05-ab12cd34.md': '',
      'sessions/rollup-2026-W01.md': '',
      'archive/x-2.md': '',
      'archive/x.md': '',
      'learning/l.md': '',
      // Not pages: the proposal log, archived cards, images and the index itself.
      'proposals/2026-01.jsonl': '',
      'proposals/note.md': '',
      'roadmap-archive/T0.md': '',
      'assets/shot.md': '',
      '.index/links.json': '',
      '.index/stray.md': ''
    })

    expect(await listMemoryPages(dir)).toEqual([
      'archive/x',
      'archive/x-2',
      'decisions',
      'hot',
      'index',
      'learning/l',
      'pages/gotcha-x',
      'roadmap/T1',
      'sessions/2026-01-05-ab12cd34',
      'sessions/rollup-2026-W01',
      'where'
    ])
    expect(await listMemoryPages(path.join(root, 'nowhere'))).toEqual([])
  })
})

describe('AC-8 — where the index lives', () => {
  it('the index lives in a self-ignoring .index dir in both storage modes', async () => {
    const repo = path.join(root, 'repo')
    await fs.mkdir(repo, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repo })
    const modes = [
      resolveMemoryDir(repo, undefined, { mode: 'in-project' }),
      resolveMemoryDir(repo, undefined, { mode: 'central', root: path.join(repo, 'central') })
    ]
    expect(modes[0]).not.toBe(modes[1])

    for (const memoryDir of modes) {
      await fs.cp(FIXTURE, memoryDir, { recursive: true })
      const res = await refreshLinkIndex(memoryDir, NOW)

      const file = JSON.parse(await readIndexFile(memoryDir))
      expect(file).toEqual(res.index)
      expect(file.schema).toBe(1)
      expect(await readIndexFile(memoryDir)).toBe(`${JSON.stringify(res.index, null, 2)}\n`)
      expect(await fs.readFile(path.join(memoryDir, '.index', '.gitignore'), 'utf8')).toBe('*\n')
      expect((await fs.readdir(path.join(memoryDir, '.index'))).sort()).toEqual([
        '.gitignore',
        'links.json'
      ])

      // `schema` is a word only the index file holds.
      expect((await queryMemory(memoryDir, 'schema')).matches).toEqual([])
      expect((await listMemoryPages(memoryDir)).join(' ')).not.toContain('.index')
      const read = [
        await readMemoryDefault(memoryDir),
        ...(await Promise.all(
          (['cards', 'sessions', 'learning', 'pages'] as const).map((view) =>
            readMemoryList(memoryDir, { view })
          )
        ))
      ]
      expect(JSON.stringify(read)).not.toContain('.index')
    }

    const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: repo,
      encoding: 'utf8'
    })
    expect(status).toContain('hot.md')
    expect(status).not.toContain('.index')
  })

  it('a memory with no pages gets no file', async () => {
    await refreshLinkIndex(dir, NOW)
    expect(await exists(dir)).toBe(false)

    await write({ 'index.md': '[[x]]', 'where.md': '' })
    const res = await rebuildLinkIndex(dir, NOW)
    expect(res.index.pages).toEqual({})
    expect(await exists(path.join(dir, '.index'))).toBe(false)

    // Its last page gone, the file of the old pages goes too.
    await write({ 'hot.md': 'x' })
    await refreshLinkIndex(dir, NOW)
    await fs.rm(path.join(dir, 'hot.md'))
    await refreshLinkIndex(dir, LATER)
    expect(await exists(indexFile())).toBe(false)
  })

  it('never writes through a linked .index', async () => {
    const elsewhere = path.join(root, 'elsewhere')
    await fs.mkdir(elsewhere)
    await write({ 'hot.md': '# Hot\n' })
    await fs.symlink(elsewhere, path.join(dir, '.index'))

    const res = await refreshLinkIndex(dir, NOW)
    expect(Object.keys(res.index.pages)).toEqual(['hot'])
    expect(await fs.readdir(elsewhere)).toEqual([])
  })
})

describe('what a session reads', () => {
  it('is the same with and without the index, and the index is not a page', async () => {
    await fs.cp(FIXTURE, dir, { recursive: true })
    const answers = async (): Promise<string> =>
      JSON.stringify([
        await readMemoryDefault(dir),
        await Promise.all(
          (['cards', 'sessions', 'learning', 'pages'] as const).map((view) =>
            readMemoryList(dir, { view })
          )
        ),
        await Promise.all(['links', 'schema', 'the', 'edges'].map((q) => queryMemory(dir, q))),
        await snapshot()
      ])
    const before = await answers()

    await rebuildLinkIndex(dir, NOW)

    expect(await exists(indexFile())).toBe(true)
    expect(await answers()).toBe(before)
    for (const page of ['.index/links', '.index/links.json', '.index/.gitignore']) {
      expect(await readMemoryPage(dir, page)).toMatchObject({ ok: false, error: 'BAD_PAGE' })
    }
  })
})

describe('AC-9 — refresh', () => {
  it('refresh picks up hand edits, new and deleted pages, and rebuilds a bad file', async () => {
    await fs.cp(FIXTURE, dir, { recursive: true })
    const first = await refreshLinkIndex(dir, NOW)
    expect(first.rebuilt).toBe(true)
    expect(first.parsed).toBe(Object.keys(first.index.pages).length)

    await fs.appendFile(path.join(dir, 'hot.md'), '\nAnd [[sessions/2026-01-07-new0new0]].\n')
    await write({ 'sessions/2026-01-07-new0new0.md': '# New\n' })
    await fs.rm(path.join(dir, 'roadmap', 'T11-link-store.md'))

    const next = await refreshLinkIndex(dir, LATER)
    expect(next).toMatchObject({ rebuilt: false, parsed: 2 })
    expect(next.index.builtAt).toBe(new Date(LATER).toISOString())
    expect(next.index.edges).toContainEqual(
      expect.objectContaining({ from: 'hot', to: 'sessions/2026-01-07-new0new0' })
    )
    expect(Object.keys(next.index.pages)).not.toContain('roadmap/T11-link-store')
    // Links of pages that were not parsed again are resolved again.
    expect(next.index.unresolved.map((u) => u.target)).toContain('T11')
    expect(JSON.parse(await readIndexFile())).toEqual(next.index)

    for (const bad of [
      '{ "schema": 1, "pag',
      JSON.stringify({ ...next.index, schema: 2 }),
      JSON.stringify({ ...next.index, pages: null }),
      JSON.stringify({ ...next.index, pages: { hot: { mtimeMs: 1 } } }),
      'null'
    ]) {
      await fs.writeFile(indexFile(), bad)
      const again = await refreshLinkIndex(dir, LATER)
      expect(again.rebuilt, bad.slice(0, 40)).toBe(true)
      expect(again.parsed).toBe(Object.keys(next.index.pages).length)
      expect(JSON.parse(await readIndexFile())).toEqual(again.index)
    }
  })

  it('a refresh with nothing changed writes nothing', async () => {
    await fs.cp(FIXTURE, dir, { recursive: true })
    const first = await refreshLinkIndex(dir, NOW)
    const written = await fs.stat(indexFile())

    const again = await refreshLinkIndex(dir, LATER)
    expect(again).toEqual({ index: first.index, rebuilt: false, parsed: 0 })
    const after = await fs.stat(indexFile())
    expect([after.ino, after.mtimeMs]).toEqual([written.ino, written.mtimeMs])

    // A rebuild is asked for, so it parses everything and writes.
    const rebuilt = await rebuildLinkIndex(dir, LATER)
    expect(rebuilt).toMatchObject({ rebuilt: true, parsed: Object.keys(first.index.pages).length })
    expect(JSON.parse(await readIndexFile()).builtAt).toBe(new Date(LATER).toISOString())
  })

  it('replaces the file whole, so a reader never sees half of it', async () => {
    await fs.cp(FIXTURE, dir, { recursive: true })
    await refreshLinkIndex(dir, NOW)
    const old = await readIndexFile()
    const reader = await fs.open(indexFile(), 'r')

    await Promise.all(Array.from({ length: 8 }, (_, i) => rebuildLinkIndex(dir, LATER + i * 1_000)))

    expect(await reader.readFile('utf8')).toBe(old)
    await reader.close()
    expect(JSON.parse(await readIndexFile()).schema).toBe(1)
    expect((await fs.readdir(path.join(dir, '.index'))).sort()).toEqual([
      '.gitignore',
      'links.json'
    ])
  })

  it('gives the event loop turns while it reads and parses', async () => {
    const links = (i: number): string =>
      `# Page ${i}\n\n${'Some words about the work.\n'.repeat(80)}\n[[T${i % 1300}]]\n`
    await fs.mkdir(path.join(dir, 'sessions'), { recursive: true })
    await fs.mkdir(path.join(dir, 'roadmap'), { recursive: true })
    for (let i = 0; i < 3_800; i += 200) {
      await Promise.all(
        Array.from({ length: 200 }, (_, j) => {
          const n = i + j
          const rel = n < 1_300 ? `roadmap/T${n}-card.md` : `sessions/2026-01-01-n${n}.md`
          return fs.writeFile(path.join(dir, rel), links(n))
        })
      )
    }

    // The most pages parsed in one stretch, between two turns of the event loop.
    let most = 0
    let running = true
    const beat = (): void => {
      most = Math.max(most, parses.count)
      parses.count = 0
      if (running) setImmediate(beat)
    }
    parses.count = 0
    setImmediate(beat)
    const res = await rebuildLinkIndex(dir, NOW)
    running = false

    expect(res.parsed).toBe(3_800)
    expect(most).toBeGreaterThan(0)
    expect(most).toBeLessThanOrEqual(64)
  }, 60_000)
})

describe('AC-10 — a memory write', () => {
  it('the index never fails a memory write and never touches a page', async () => {
    await write({ '.index': 'not a directory' })
    const res = await append(dir, '## Keep it a cache\n\nSee [[hot]].')
    expect(res.ok).toBe(true)
    expect(await fs.readFile(path.join(dir, 'decisions.md'), 'utf8')).toContain(
      '## Keep it a cache'
    )
    expect(await fs.readFile(path.join(dir, '.index'), 'utf8')).toBe('not a directory')
    await expect(rebuildLinkIndex(dir, NOW)).resolves.toMatchObject({ rebuilt: true })

    await fs.rm(path.join(dir, '.index'))
    await fs.cp(FIXTURE, dir, { recursive: true, force: true })
    const before = await snapshot()
    await rebuildLinkIndex(dir, NOW)
    expect(await snapshot()).toEqual(before)
    expect(await exists(indexFile())).toBe(true)
  })

  it('refreshes the index after every successful append', async () => {
    await append(dir, '## First\n\nSee [[hot]].')
    expect(JSON.parse(await readIndexFile()).edges).toEqual([
      expect.objectContaining({ from: 'decisions', to: 'hot' })
    ])

    const typed = await appendMemoryEntry({
      memoryDir: dir,
      page: 'pages/gotcha-x',
      entry: 'A trap.',
      title: 'A trap',
      evidence: ['[[decisions]]'],
      author: 'agent',
      now: NOW
    })
    expect(typed.ok).toBe(true)
    expect(JSON.parse(await readIndexFile()).edges).toContainEqual(
      expect.objectContaining({ from: 'pages/gotcha-a-trap', to: 'decisions' })
    )

    const before = await readIndexFile()
    expect((await append(dir, '')).ok).toBe(false)
    expect(await readIndexFile()).toBe(before)
  })
})

describe('moving a memory', () => {
  const PAGES = { 'hot.md': '# Hot\n', 'roadmap/T1.md': '[[hot]]' }
  const INDEX_ONLY = { '.index/links.json': '{}', '.index/.gitignore': '*\n' }

  it('counts its pages and not the index, which still travels with them', async () => {
    const from = path.join(root, 'from')
    const to = path.join(root, 'to')
    await write(PAGES, from)
    await rebuildLinkIndex(from, NOW)

    const res = await moveMemoryDir(from, to)

    expect(res.code).toBe('moved')
    expect([...res.movedFiles].sort()).toEqual(['hot.md', path.join('roadmap', 'T1.md')])
    expect(JSON.parse(await readIndexFile(to)).schema).toBe(1)
    expect(await exists(from)).toBe(false)
  })

  it('takes a memory that is only its index for no memory', async () => {
    const empty = path.join(root, 'empty')
    await write(INDEX_ONLY, empty)
    expect((await moveMemoryDir(empty, path.join(root, 'nowhere'))).code).toBe('nothing-to-move')

    // As a destination it is free.
    const from = path.join(root, 'from')
    await write(PAGES, from)
    const res = await moveMemoryDir(from, empty)
    expect(res.code).toBe('moved')
    expect(res.movedFiles).toHaveLength(2)
    expect(await fs.readFile(path.join(empty, 'hot.md'), 'utf8')).toBe('# Hot\n')
  })

  it('leaves alone a destination that holds pages beside its index', async () => {
    const from = path.join(root, 'from')
    const to = path.join(root, 'to')
    await write(PAGES, from)
    await write({ 'decisions.md': '# Theirs\n', ...INDEX_ONLY }, to)

    expect((await moveMemoryDir(from, to)).code).toBe('target-exists')
    expect(await fs.readFile(path.join(to, 'decisions.md'), 'utf8')).toBe('# Theirs\n')
  })

  it('leaves alone a destination whose .index is not the index directory', async () => {
    const from = path.join(root, 'from')
    const to = path.join(root, 'to')
    await write(PAGES, from)
    await write({ '.index': 'mine' }, to)

    expect((await moveMemoryDir(from, to)).code).toBe('target-exists')
    expect(await fs.readFile(path.join(to, '.index'), 'utf8')).toBe('mine')
  })
})

describe('the index directory ignores itself', () => {
  const ignore = (): string => path.join(dir, '.index', '.gitignore')

  it('writes an empty or missing .gitignore again, even when nothing else changed', async () => {
    await fs.cp(FIXTURE, dir, { recursive: true })
    await refreshLinkIndex(dir, NOW)
    const written = await fs.stat(indexFile())

    for (const damage of [() => fs.writeFile(ignore(), ''), () => fs.rm(ignore())]) {
      await damage()
      await refreshLinkIndex(dir, LATER)
      expect(await fs.readFile(ignore(), 'utf8')).toBe('*\n')
    }
    expect((await fs.stat(indexFile())).ino).toBe(written.ino)

    // A stop between creating the file and writing it, before any index.
    await fs.rm(indexFile())
    await fs.writeFile(ignore(), '')
    await refreshLinkIndex(dir, LATER)
    expect(await fs.readFile(ignore(), 'utf8')).toBe('*\n')
  })

  it('a page named __proto__.md is indexed once and not read again', async () => {
    await write({ '__proto__.md': '[[hot]]', 'hot.md': '' })
    const first = await refreshLinkIndex(dir, NOW)
    expect(Object.keys(first.index.pages)).toEqual(['__proto__', 'hot'])

    const again = await refreshLinkIndex(dir, LATER)
    expect(again.parsed).toBe(0)
    expect(Object.keys(again.index.pages)).toEqual(['__proto__', 'hot'])
  })
})

describe('the pages a query reads', () => {
  it('come from every directory, whatever order they are read in', async () => {
    // `memory_query` ranks its answer (memory U4 S-2), so the order it reads in shows nowhere:
    // what stays is that a page of every directory is searched.
    const files = [
      'a',
      'a-2',
      'index',
      'pages/gotcha-x',
      'pages/gotcha-x-2',
      'roadmap/T1',
      'roadmap/T1-2',
      'sessions/s',
      'archive/x',
      'archive/x-2',
      'learning/l'
    ]
    await write(Object.fromEntries(files.map((f) => [`${f}.md`, 'needle\n'])))

    const { matches } = await queryMemory(dir, 'needle', { limit: 20 })
    expect(matches.map((m) => m.page).sort()).toEqual([...files].sort())
  })
})

describe('dot-named and linked pages', () => {
  const HIDDEN = ['.scratch', 'roadmap/.draft', 'roadmap/linked']

  async function build(): Promise<void> {
    await write({
      'decisions.md': '# D\n',
      'pages/gotcha-a.md': '[[decisions]]\n',
      '.scratch.md': 'zebra [[decisions]]\n',
      'roadmap/.draft.md': 'zebra [[decisions]]\n'
    })
    await write({ 'note.md': 'zebra [[decisions]]\n' }, path.join(root, 'outside'))
    await fs.symlink(path.join(root, 'outside', 'note.md'), path.join(dir, 'roadmap', 'linked.md'))
  }

  it('are dropped from an index an earlier build stored', async () => {
    await build()
    // What the earlier build wrote: every page, read through `stat`, which follows a link.
    const entries = new Map()
    for (const page of await listMemoryPages(dir)) {
      const source = path.join(dir, `${page}.md`)
      const { mtimeMs, size } = await fs.stat(source)
      const content = await fs.readFile(source, 'utf8')
      entries.set(page, parsePage({ page, content, mtimeMs, size }))
    }
    await fs.mkdir(path.dirname(indexFile()), { recursive: true })
    await fs.writeFile(indexFile(), renderLinkIndex(assembleIndex(entries, '2026-01-01T00:00:00Z')))

    const { index, rebuilt } = await refreshLinkIndex(dir, NOW)

    expect(rebuilt).toBe(false)
    expect(Object.keys(index.pages)).toEqual(['decisions', 'pages/gotcha-a'])
    for (const page of HIDDEN) expect(await readIndexFile()).not.toContain(page)
  })

  it('are still found by their words', async () => {
    await build()

    const { pages } = await queryMemory(dir, 'zebra', { limit: 20 })

    const byWords = pages.filter((p) => p.via === 'hit').map((p) => p.page)
    expect(byWords.sort()).toEqual(HIDDEN)
  })
})

// ---- The graph read (memory U4, slice S-3) ----------------------------------

describe('readMemoryGraph', () => {
  const page = (n: number): string => `gotcha-p${String(n).padStart(3, '0')}`

  it('the graph read caps nodes and reports what it dropped', async () => {
    // A hub linking nine pages (its first link twice, and linked back once), then 155 linked pairs:
    // 320 linked pages, plus `hot` and `decisions`, which have no link at all.
    const files: Record<string, string> = {
      'hot.md': '# Where we left off\n',
      'decisions.md': '# Decisions\n',
      'pages/gotcha-alone.md': '# Linked to nothing\n'
    }
    const hubLinks = Array.from({ length: 9 }, (_, i) => `[[${page(i + 1)}]]`).join(' ')
    files['pages/gotcha-p000.md'] =
      `# Hub\n\n${hubLinks}\n\n## Again\n\n[[gotcha-p001]] [[nowhere-at-all]]\n`
    for (let n = 1; n <= 9; n++) files[`pages/${page(n)}.md`] = `# Leaf ${n}\n`
    files['pages/gotcha-p001.md'] = '# Leaf 1\n\nBack to [[gotcha-p000]].\n'
    for (let n = 10; n < 320; n += 2) {
      files[`pages/${page(n)}.md`] = `# Left ${n}\n\n[[${page(n + 1)}]]\n`
      files[`pages/${page(n + 1)}.md`] = `# Right ${n + 1}\n`
    }
    await write(files)

    const graph = await readMemoryGraph(dir, { now: NOW })

    expect(graph.memoryDir).toBe(dir)
    expect(graph.totalNodes).toBe(322)
    expect(graph.truncated).toBe(true)
    expect(graph.unresolved).toBe(1)
    expect(graph.nodes).toHaveLength(300)
    // By degree first, then by id. The hub has the pairs to p001..p009 and the one back.
    expect(graph.nodes[0]).toEqual({
      id: 'pages/gotcha-p000',
      kind: expect.any(String),
      title: 'Hub',
      degree: 10,
      scope: 'repo',
      file: 'pages/gotcha-p000.md'
    })
    expect(graph.nodes[1]).toMatchObject({ id: 'pages/gotcha-p001', degree: 2 })
    const rest = graph.nodes.slice(2)
    expect(rest.every((n) => n.degree === 1)).toBe(true)
    expect(rest.map((n) => n.id)).toEqual(
      Array.from({ length: 298 }, (_, i) => `pages/${page(i + 2)}`)
    )
    // Unique pairs, between kept pages only: nine from the hub, the one back, and the pairs
    // whose two ends both made it (p010..p299).
    const kept = new Set(graph.nodes.map((n) => n.id))
    expect(graph.edges.every((e) => kept.has(e.from) && kept.has(e.to))).toBe(true)
    expect(new Set(graph.edges.map((e) => `${e.from} ${e.to}`)).size).toBe(graph.edges.length)
    expect(graph.edges).toHaveLength(9 + 1 + 145)
    expect(Object.keys(graph.edges[0]).sort()).toEqual(['from', 'to'])
  })

  it('keeps hot and decisions, leaves an unlinked page out and says nothing was dropped', async () => {
    await write({
      'hot.md': '# Where we left off\n',
      'decisions.md': '# Decisions\n',
      'pages/gotcha-alone.md': '# Linked to nothing\n',
      'pages/gotcha-self.md': '# Only links itself\n\n[[gotcha-self]]\n'
    })

    const graph = await readMemoryGraph(dir, { now: NOW })

    expect(graph.nodes.map((n) => [n.id, n.degree])).toEqual([
      ['decisions', 0],
      ['hot', 0]
    ])
    expect(graph.edges).toEqual([])
    expect(graph.totalNodes).toBe(2)
    expect(graph.truncated).toBe(false)
  })

  it('parses every page again only when a rebuild is asked for', async () => {
    await write({ 'pages/gotcha-a.md': '# A\n\n[[gotcha-b]]\n', 'pages/gotcha-b.md': '# B\n' })
    await readMemoryGraph(dir, { now: NOW })

    parses.count = 0
    await readMemoryGraph(dir, { now: LATER })
    expect(parses.count).toBe(0)

    await readMemoryGraph(dir, { now: LATER, rebuild: true })
    expect(parses.count).toBe(2)
  })
})
