/**
 * Memory chapter 6, search spec S-3 — the pages are kept in memory between queries. A warm query
 * answers as a cold one does, whoever wrote the memory in between, and what is kept is dropped when
 * idle, over the limit, blocked or gone.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { queryMemory, type MemoryQueryOptions } from '../src/main/mcp/memory-store'
import { searchPrompts } from '../src/main/mcp/prompt-index-core'
import {
  configurePageCache,
  pageCacheContents,
  releasePageCache
} from '../src/main/mcp/memory-page-cache'
// @ts-expect-error - a script of plain JavaScript, shared with the recorder
import { answersOf } from './fixtures/memory-search/golden/set.mjs'
import { realTmpdir } from './helpers/tmp'

/** Past the moment in which a file's times may not tell two writes apart. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 70))

let dirs: string[] = []

/** A time in whole seconds, so that it can be put back exactly. */
const WRITTEN = new Date('2099-01-01T00:00:00.000Z')

async function tmp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-page-cache-'))
  dirs.push(dir)
  return dir
}

async function write(dir: string, pages: Record<string, string>): Promise<void> {
  for (const [page, content] of Object.entries(pages)) {
    const file = path.join(dir, `${page}.md`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
    await fs.utimes(file, WRITTEN, WRITTEN)
  }
}

const fileOf = (dir: string, page: string): string => path.join(dir, `${page}.md`)

/** Another content of the same length, under the file's old access and modification times. */
async function editUnseen(file: string, from: string, to: string): Promise<void> {
  expect(to).toHaveLength(from.length)
  const before = await fs.stat(file)
  const content = await fs.readFile(file, 'utf8')
  expect(content).toContain(from)
  await fs.writeFile(file, content.replace(from, to))
  await fs.utimes(file, before.atime, before.mtime)
  const after = await fs.stat(file)
  expect([after.size, after.mtimeMs]).toEqual([before.size, before.mtimeMs])
}

const pagesOf = (answer: { pages: { page: string }[] }): string[] => answer.pages.map((p) => p.page)

const entry = (id: string, title: string, extra = ''): string =>
  `## ${title}\n\nWhy.\n\n> entry: ${id} · valid_from=2099-01-01${extra}\n` +
  `> provenance: session ab · 2099-01-01\n\n`

const memory = (): Record<string, string> => ({
  decisions:
    '# Decisions\n\n' +
    entry('e-aaaaaaaa', 'The needle is cut once', ' · superseded_by=e-bbbbbbbb') +
    entry('e-bbbbbbbb', 'The needle is kept whole') +
    entry('e-cccccccc', 'Something else entirely'),
  'sessions/2099-01-01-a': '# A session\n\nThe needle was found. See [[roadmap/T1-one]].\n',
  'roadmap/T1-one': '# Card one\n\nNothing to see.\n',
  'roadmap/T2-two': '# Card two\n\nNothing either.\n'
})

beforeEach(() => {
  releasePageCache()
  configurePageCache()
})

afterEach(async () => {
  releasePageCache()
  configurePageCache()
  vi.restoreAllMocks()
  for (const dir of dirs) await fs.rm(dir, { recursive: true, force: true })
  dirs = []
})

/** The `.md` files read while `run` runs. */
async function pagesRead(run: () => Promise<unknown>): Promise<string[]> {
  const spy = vi.spyOn(fs, 'readFile')
  try {
    await run()
    return spy.mock.calls.map(([file]) => String(file)).filter((file) => file.endsWith('.md'))
  } finally {
    spy.mockRestore()
  }
}

describe('the page cache', () => {
  it('sees another writer at once', async () => {
    const dir = await tmp()
    await write(dir, memory())
    await settle()
    const ask = (): ReturnType<typeof queryMemory> => queryMemory(dir, 'needle')
    await ask()

    /** What the warm cache answers is what one built from nothing answers. */
    const answer = async (): ReturnType<typeof queryMemory> => {
      await settle()
      const warm = await ask()
      releasePageCache()
      expect(warm).toEqual(await ask())
      return warm
    }

    await write(dir, { 'sessions/2099-01-02-b': '# B\n\nA second needle.\n' })
    expect(pagesOf(await answer())).toContain('sessions/2099-01-02-b')

    await write(dir, { 'sessions/2099-01-02-b': '# B\n\nThe needle moved.\n\nTwo lines now.\n' })
    expect((await answer()).matches.map((m) => m.text)).toContain('The needle moved.')

    // The same size and modification time: only the change time tells.
    const session = fileOf(dir, 'sessions/2099-01-02-b')
    await editUnseen(session, 'needle moved', 'needle burnt')
    expect((await answer()).matches.map((m) => m.text)).toContain('The needle burnt.')

    // A link: the page one link away changes with it.
    expect(pagesOf(await ask())).toContain('roadmap/T1-one')
    await editUnseen(fileOf(dir, 'sessions/2099-01-01-a'), 'T1-one', 'T2-two')
    const linked = pagesOf(await answer())
    expect(linked).toContain('roadmap/T2-two')
    expect(linked).not.toContain('roadmap/T1-one')

    // A superseded mark: the entry it names changes with it.
    const successor = async (): Promise<unknown> =>
      (await answer()).matches.find((m) => m.supersededBy)?.supersededBy?.id
    expect(await successor()).toBe('e-bbbbbbbb')
    await editUnseen(
      fileOf(dir, 'decisions'),
      'superseded_by=e-bbbbbbbb',
      'superseded_by=e-cccccccc'
    )
    expect(await successor()).toBe('e-cccccccc')

    // Replaced by a rename, with the times of the page it replaces.
    const before = await fs.stat(session)
    const next = `${session}.next`
    await fs.writeFile(next, (await fs.readFile(session, 'utf8')).replace('burnt', 'bronz'))
    await fs.utimes(next, before.atime, before.mtime)
    await fs.rename(next, session)
    expect((await answer()).matches.map((m) => m.text)).toContain('The needle bronz.')

    await fs.rm(session)
    expect(pagesOf(await answer())).not.toContain('sessions/2099-01-02-b')
  })

  it('sees the rest of a page it read while it was being written', async () => {
    const dir = await tmp()
    await write(dir, memory())
    const file = fileOf(dir, 'sessions/2099-01-03-c')
    const handle = await fs.open(file, 'w')
    await handle.write('# C\n\nnothing yet\n')
    expect(pagesOf(await queryMemory(dir, 'needle'))).not.toContain('sessions/2099-01-03-c')
    await handle.write('and now a needle\n')
    await handle.close()
    expect(pagesOf(await queryMemory(dir, 'needle'))).toContain('sessions/2099-01-03-c')
  })

  it('reads no unchanged page when warm', async () => {
    const dir = await tmp()
    await write(dir, memory())
    await settle()
    await queryMemory(dir, 'needle')
    expect(await pagesRead(() => queryMemory(dir, 'needle'))).toEqual([])

    await write(dir, { 'roadmap/T1-one': '# Card one\n\nA needle after all.\n' })
    await settle()
    expect(await pagesRead(() => queryMemory(dir, 'needle'))).toEqual([
      fileOf(dir, 'roadmap/T1-one')
    ])
  })

  it('reads each page once for two first queries at once', async () => {
    const dir = await tmp()
    await write(dir, memory())
    await settle()
    let answers: unknown[] = []
    const read = await pagesRead(async () => {
      answers = await Promise.all([queryMemory(dir, 'needle'), queryMemory(dir, 'needle')])
    })
    expect(read.sort()).toEqual(
      Object.keys(memory())
        .map((page) => fileOf(dir, page))
        .sort()
    )
    expect(answers[0]).toEqual(answers[1])
  })

  it('keeps one copy of a memory, whoever asks', async () => {
    const dir = await tmp()
    await write(dir, memory())
    await queryMemory(dir, 'needle', { folder: '/repo' })
    await queryMemory(dir, 'needle', { folder: '/repo/.claude/worktrees/one' })
    expect(pageCacheContents().map((root) => root.root)).toEqual([dir])
  })

  it('releases the kept pages after the idle time, and answers again', async () => {
    const dir = await tmp()
    await write(dir, memory())
    configurePageCache({ idleMs: 40 })
    const first = await queryMemory(dir, 'needle')
    expect(pageCacheContents()).toHaveLength(1)
    await vi.waitFor(() => expect(pageCacheContents()).toEqual([]))
    expect(await queryMemory(dir, 'needle')).toEqual(first)
  })

  it('releases a memory whose last query failed on a page', async () => {
    const dir = await tmp()
    await write(dir, memory())
    configurePageCache({ idleMs: 40 })
    await queryMemory(dir, 'needle')
    // A directory where a page is expected: the read fails.
    await fs.mkdir(fileOf(dir, 'sessions/2099-01-09-z'), { recursive: true })
    await expect(queryMemory(dir, 'needle')).rejects.toThrow()
    await vi.waitFor(() => expect(pageCacheContents()).toEqual([]))
  })

  it('drops the least recently used memory before it builds the next', async () => {
    const a = await tmp()
    const b = await tmp()
    await write(a, memory())
    await write(b, memory())
    await queryMemory(a, 'needle')
    // Room for one of the two, not for both.
    const one = pageCacheContents()[0].bytes
    configurePageCache({ maxBytes: Math.round(one * 1.6) })

    const keptAtRead: string[][] = []
    const real = fs.readFile.bind(fs)
    const spy = vi.spyOn(fs, 'readFile').mockImplementation(((...args: Parameters<typeof real>) => {
      if (String(args[0]).startsWith(b) && String(args[0]).endsWith('.md')) {
        keptAtRead.push(
          pageCacheContents()
            .filter((root) => root.pages.length)
            .map((root) => root.root)
        )
      }
      return real(...args)
    }) as typeof fs.readFile)
    const answer = await queryMemory(b, 'needle')
    spy.mockRestore()

    expect(keptAtRead[0]).toEqual([])
    expect(pageCacheContents().map((root) => root.root)).toEqual([b])
    expect(await queryMemory(a, 'needle')).toEqual(answer)
    expect(pageCacheContents().map((root) => root.root)).toEqual([a])
  })

  it('keeps what fits of a memory over the limit, and answers the same', async () => {
    const dir = await tmp()
    await write(dir, memory())
    const whole = await queryMemory(dir, 'needle')
    const all = pageCacheContents()[0]
    for (const maxBytes of [0, Math.round(all.bytes / 2)]) {
      releasePageCache()
      configurePageCache({ maxBytes })
      expect(await queryMemory(dir, 'needle')).toEqual(whole)
      expect(await queryMemory(dir, 'needle')).toEqual(whole)
      const kept = pageCacheContents()[0]
      expect(kept?.bytes ?? 0).toBeLessThanOrEqual(maxBytes)
      expect(kept?.pages.length ?? 0).toBeLessThan(all.pages.length)
    }
  })

  it('holds nothing of a removed page, a blocked folder or a memory that is gone', async () => {
    const a = await tmp()
    const b = await tmp()
    await write(a, memory())
    await write(b, memory())
    await queryMemory(a, 'needle', { folder: '/repo-a' })
    await fs.rm(fileOf(a, 'roadmap/T2-two'))
    await queryMemory(a, 'needle', { folder: '/repo-a' })
    expect(pageCacheContents()[0].pages).not.toContain('roadmap/T2-two')

    const denied: MemoryQueryOptions['denied'] = (folder) => folder === '/repo-a'
    await queryMemory(b, 'needle', { folder: '/repo-b', denied })
    expect(pageCacheContents().map((root) => root.root)).toEqual([b])

    await queryMemory(a, 'needle')
    await fs.rm(b, { recursive: true, force: true })
    await queryMemory(a, 'needle')
    expect(pageCacheContents().map((root) => root.root)).toEqual([a])
  })

  it('sees a global page edited or retired', async () => {
    const dir = await tmp()
    const global = await tmp()
    await write(dir, memory())
    const page = (title: string): string =>
      `---\nkind: rule\ntitle: ${title}\norigin: repo-ab12cd34\nvalid_from: 2099-01-01\n` +
      `promoted_at: 2099-01-02T00:00:00.000Z\n---\n\nThe needle rule.\n`
    await write(global, { 'rules/one': page('First title') })
    await settle()
    const ask = (): ReturnType<typeof queryMemory> =>
      queryMemory(dir, 'needle', { globalRoot: global })
    const titles = async (): Promise<string[]> =>
      (await ask()).pages.filter((p) => p.scope === 'global').map((p) => p.title)

    expect(await titles()).toEqual(['First title'])
    await editUnseen(fileOf(global, 'rules/one'), 'First title', 'Other title')
    expect(await titles()).toEqual(['Other title'])
    await fs.rm(fileOf(global, 'rules/one'))
    expect(await titles()).toEqual([])
    expect(pageCacheContents().find((root) => root.root === global)?.pages ?? []).toEqual([])
  })

  it('quotes a phrase the same from a kept page as from a page read', async () => {
    const dir = await tmp()
    await write(dir, {
      'sessions/2099-01-01-a': [
        '# A',
        'The picking barcode scanner shipment.',
        'xpicking barcode scanner shipmentx inside longer words',
        'Picking BarCode Scanner shipment in capitals',
        'picking barcode',
        'scanner shipment across two lines',
        'barcode scanner, then picking and shipment apart',
        'picking  barcode  scanner  with two spaces',
        'picking bar-code scanner shipment',
        'picking barcodé scanner shipment and picking barcodé scanner shipment',
        'picking v2 scanner shipment twice: picking v2 scanner shipment',
        '## picking barcode scanner shipment'
      ].join('\r\n')
    })
    await settle()
    const queries = [
      'picking barcode scanner shipment',
      'barcode scanner',
      'picking barcode scanner',
      'picking  barcode  scanner',
      'ing barcode sca',
      'picking BarCode scanner shipment',
      'picking v2 scanner shipment',
      'picking bar-code scanner',
      'picking barcodé scanner shipment',
      'the picking barcode'
    ]
    for (const query of queries) {
      configurePageCache({ maxBytes: 0 })
      const read = await queryMemory(dir, query)
      configurePageCache()
      releasePageCache()
      expect(await queryMemory(dir, query), query).toEqual(read)
      expect(read.matches.length, query).toBeGreaterThan(0)
    }
  })

  it('writes the link index a warm query changes, and not for a caller that writes nothing', async () => {
    const dir = await tmp()
    await write(dir, memory())
    await settle()
    const links = path.join(dir, '.index', 'links.json')
    const stored = async (): Promise<string> =>
      JSON.stringify(JSON.parse(await fs.readFile(links, 'utf8')).edges)
    await queryMemory(dir, 'needle')
    expect(await stored()).toContain('roadmap/T1-one')

    await editUnseen(fileOf(dir, 'sessions/2099-01-01-a'), 'T1-one', 'T2-two')
    await queryMemory(dir, 'needle', { persist: false })
    expect(await stored()).toContain('roadmap/T1-one')
    await queryMemory(dir, 'needle')
    expect(await stored()).toContain('roadmap/T2-two')

    // Another writer of the index, or a removal of it: the next query puts it right.
    await fs.rm(links)
    await queryMemory(dir, 'needle')
    expect(await stored()).toContain('roadmap/T2-two')
  })
})

describe('a memory over the limit', () => {
  let root = ''

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-page-cache-set-'))
    return () => fs.rm(root, { recursive: true, force: true })
  })

  // The recorded answers come from kept pages in `memory-words-kept`; here, from none kept.
  it('answers as the recorded ones when no page is kept', async () => {
    configurePageCache({ maxBytes: 0 })
    const recorded = (
      await fs.readFile(path.join(__dirname, 'fixtures/memory-search/golden/answers.jsonl'), 'utf8')
    )
      .trimEnd()
      .split('\n')
    const answered: string[] = await answersOf({ queryMemory, searchPrompts }, root)
    expect(answered).toEqual(recorded)
  }, 120_000)
})
