/**
 * Memory chapter 6, search spec S-3 — the pages are kept in memory between queries. A warm query
 * answers as a cold one does, whoever wrote the memory in between, and what is kept is dropped when
 * idle, over the limit, blocked or gone.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import v8 from 'node:v8'
import vm from 'node:vm'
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

/** While set, every file reports these times, as a file system with coarse ones does. */
const times = vi.hoisted(() => ({ pinned: undefined as number | undefined }))

vi.mock('node:fs', async (load) => {
  const real = await load<typeof import('node:fs')>()
  const pin =
    <T extends (...args: never[]) => unknown>(look: T) =>
    (...args: Parameters<T>): unknown => {
      const stat = look(...args) as { mtimeMs: number; ctimeMs: number }
      if (times.pinned !== undefined) stat.mtimeMs = stat.ctimeMs = times.pinned
      return stat
    }
  return {
    ...real,
    lstatSync: pin(real.lstatSync as never),
    statSync: pin(real.statSync as never)
  }
})

/** How many pages were cut into words. */
const cuts = vi.hoisted(() => ({ count: 0 }))

vi.mock('../src/main/mcp/memory-words-core', async (load) => {
  const real = await load<typeof import('../src/main/mcp/memory-words-core')>()
  return {
    ...real,
    cutPage: (content: string) => (cuts.count++, real.cutPage(content))
  }
})

const realNow = Date.now.bind(Date)
/** How far ahead of the files the search's clock is. */
let ahead = 0

/** Past the moment in which a file's times may not tell two writes apart: the clock is moved. */
const settle = (): void => void (ahead += 10_000)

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
  ahead = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead)
})

afterEach(async () => {
  releasePageCache()
  configurePageCache()
  vi.restoreAllMocks()
  vi.useRealTimers()
  times.pinned = undefined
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
    settle()
    const ask = (): ReturnType<typeof queryMemory> => queryMemory(dir, 'needle')
    await ask()

    /** What the warm cache answers is what one built from nothing answers. */
    const answer = async (): ReturnType<typeof queryMemory> => {
      settle()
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
    settle()
    await queryMemory(dir, 'needle')
    expect(await pagesRead(() => queryMemory(dir, 'needle'))).toEqual([])

    await write(dir, { 'roadmap/T1-one': '# Card one\n\nA needle after all.\n' })
    settle()
    expect(await pagesRead(() => queryMemory(dir, 'needle'))).toEqual([
      fileOf(dir, 'roadmap/T1-one')
    ])
  })

  it('reads each page once for two first queries at once', async () => {
    const dir = await tmp()
    await write(dir, memory())
    settle()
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

  it('does not cut a page again that did not fit', async () => {
    const dir = await tmp()
    const words = (page: number): string =>
      Array.from({ length: 1500 }, (_, i) => `needle w${page}x${i}`).join('\n')
    await write(
      dir,
      Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [`sessions/2099-01-01-wide-${i}`, words(i)])
      )
    )
    settle()
    const whole = await queryMemory(dir, 'needle')
    const [all] = pageCacheContents()
    releasePageCache()
    // Room for three pages and a half: what is left takes a small page, and none of these.
    configurePageCache({ maxBytes: Math.round((all.bytes / all.pages.length) * 3.5) })
    await queryMemory(dir, 'needle')
    cuts.count = 0
    expect(await queryMemory(dir, 'needle')).toEqual(whole)
    expect(pageCacheContents()[0].pages).toHaveLength(3)
    expect(cuts.count).toBe(0)
  })

  it('charges a page that changed by what it is now, not by what it was', async () => {
    const dir = await tmp()
    const long = Array.from({ length: 1500 }, (_, i) => `needle x${i}`).join('\n')
    await write(dir, { 'sessions/2099-01-01-shrinks': long })
    settle()
    await queryMemory(dir, 'needle')
    const [all] = pageCacheContents()
    releasePageCache()
    // Too little for the page as it is.
    configurePageCache({ maxBytes: Math.round(all.bytes / 2) })
    await queryMemory(dir, 'needle')
    expect(pageCacheContents()[0]?.pages ?? []).toEqual([])
    await write(dir, { 'sessions/2099-01-01-shrinks': 'One needle.' })
    settle()
    await queryMemory(dir, 'needle')
    expect(pageCacheContents()[0].pages).toEqual(['sessions/2099-01-01-shrinks'])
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
    settle()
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
    settle()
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
      // Released first: a page kept from the round before would be handed out as it is.
      releasePageCache()
      configurePageCache({ maxBytes: 0 })
      const read = await queryMemory(dir, query)
      configurePageCache()
      releasePageCache()
      expect(await queryMemory(dir, query), query).toEqual(read)
      expect(read.matches.length, query).toBeGreaterThan(0)
    }
  })

  // A kept page says by its signature which words it cannot hold: it must never be wrong.
  it('finds every kind of word in a kept page as in a page read', async () => {
    const dir = await tmp()
    const words = [
      'a ox cat concatenate',
      'sincroniza\u00e7\u00e3o acordo na\u00efve caf\u00e9',
      'keepPages PTYManager sessionStore isHTMLParser',
      'config.sync.retryLimit src/main/pty.ts memory_query v3.8.1 2099-01-02 BUG-363',
      'İstanbul ǅ ﬁnal Σίσυφος 漢字仮名 𝔘𝔫𝔦 🙂smile x\u0301y',
      'supercalifragilisticexpialidocious'
    ].join(' ')
    await write(dir, {
      // Long enough to have one.
      'sessions/2099-01-01-a': `# A\n\n${words}\n${'some filler text here\n'.repeat(250)}`,
      'sessions/2099-01-01-b': '# B\n\nNothing of these.\n'
    })
    settle()
    const asked = [
      ...words.split(/\s+/),
      ...'keep pages manager parser retry limit pty query frag sync acao cafe naive zzz'.split(' ')
    ]
    // With a second word the query stands nowhere as written, so the word has to be looked up.
    for (const query of asked.flatMap((word) => [word, `${word} filler`])) {
      // Released first: a page kept from the round before would be handed out as it is.
      releasePageCache()
      configurePageCache({ maxBytes: 0 })
      const read = await queryMemory(dir, query)
      configurePageCache()
      releasePageCache()
      expect(await queryMemory(dir, query), query).toEqual(read)
    }
  })

  it('writes the link index a warm query changes, and not for a caller that writes nothing', async () => {
    const dir = await tmp()
    await write(dir, memory())
    settle()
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

const rule = (title: string): string =>
  `---\nkind: rule\ntitle: ${title}\norigin: repo-ab12cd34\nvalid_from: 2099-01-01\n` +
  `promoted_at: 2099-01-02T00:00:00.000Z\n---\n\nThe needle rule.\n`

/** `count` pages of which each links to `links` others. */
const linked = (count: number, links: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [
      `sessions/2099-01-01-page-${i}`,
      `# The page number ${i}\n\nThe needle of page ${i}.\n\n` +
        Array.from(
          { length: links },
          (__, l) => `[[sessions/2099-01-01-page-${(i + l + 1) % count}]]\n`
        ).join('')
    ])
  )

/** The bytes this process holds, after a collection. */
async function held(): Promise<number> {
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  for (let i = 0; i < 4; i++) {
    gc()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}

describe('what is kept is counted', () => {
  it('counts the link index with the pages', async () => {
    const small = await tmp()
    const dir = await tmp()
    await write(small, linked(5, 3))
    await write(dir, linked(300, 200))
    settle()
    await queryMemory(small, 'needle')
    releasePageCache()
    const before = await held()
    await queryMemory(dir, 'needle')
    const grown = (await held()) - before
    expect(grown).toBeGreaterThan(10e6)
    expect(pageCacheContents()[0].bytes).toBeGreaterThan(grown * 0.9)
  }, 60_000)

  it('does not keep the link index that takes one memory over its limit', async () => {
    const dir = await tmp()
    await write(dir, linked(40, 30))
    settle()
    const answer = await queryMemory(dir, 'needle')
    const [whole] = pageCacheContents()
    expect(whole.links).toBe(true)

    releasePageCache()
    configurePageCache({ oneBytes: whole.bytes - 1 })
    expect(await queryMemory(dir, 'needle')).toEqual(answer)
    expect(await queryMemory(dir, 'needle')).toEqual(answer)
    const [kept] = pageCacheContents()
    expect([kept.links, kept.pages.length]).toEqual([false, 40])
    expect(kept.bytes).toBeLessThan(whole.bytes)

    // Built for the query, it is still the index of the pages as they are, and on disk.
    await write(dir, { 'sessions/2099-01-01-page-0': '# Zero\n\nA needle. [[roadmap/T9-new]]\n' })
    await write(dir, { 'roadmap/T9-new': '# The new card\n\nNothing.\n' })
    // Past the ten of a short answer: the page is reached by the link alone.
    expect(pagesOf(await queryMemory(dir, 'needle', { limit: 100 }))).toContain('roadmap/T9-new')
    expect(await fs.readFile(path.join(dir, '.index', 'links.json'), 'utf8')).toContain('T9-new')

    // Pages over the limit by themselves: the links are not why, so their index stays.
    releasePageCache()
    configurePageCache({ oneBytes: 1 })
    await queryMemory(dir, 'needle')
    expect(pageCacheContents()[0].links).toBe(true)
  })

  it('holds one memory to its limit when the pages with their links pass it', async () => {
    const dir = await tmp()
    await write(dir, linked(40, 30))
    settle()
    const answer = await queryMemory(dir, 'needle')
    const [whole] = pageCacheContents()

    releasePageCache()
    const oneBytes = Math.round(whole.bytes / 2)
    configurePageCache({ oneBytes })
    expect(await queryMemory(dir, 'needle')).toEqual(answer)
    expect(await queryMemory(dir, 'needle')).toEqual(answer)
    const [kept] = pageCacheContents()
    expect(kept.bytes).toBeLessThanOrEqual(oneBytes)
    expect(kept.pages.length).toBeLessThan(40)

    // A page that is not kept is still not taken for a changed one: the index file is left alone.
    // Nor is it cut again, only to be let go.
    const spy = vi.spyOn(fs, 'readFile')
    cuts.count = 0
    await queryMemory(dir, 'needle')
    expect(spy.mock.calls.filter(([file]) => String(file).endsWith('links.json'))).toEqual([])
    expect(cuts.count).toBe(0)
  })

  it('does not drop another memory to make room for pages it passes over', async () => {
    const dir = await tmp()
    const other = await tmp()
    await write(dir, linked(40, 30))
    await write(other, linked(10, 1))
    settle()
    await queryMemory(dir, 'needle')
    const [whole] = pageCacheContents()
    const oneBytes = Math.round(whole.bytes / 2)
    releasePageCache()
    configurePageCache({ oneBytes })
    await queryMemory(dir, 'needle')
    await queryMemory(other, 'needle')
    const [first, second] = pageCacheContents()

    // Room for both as they are kept, and not for the pages the first one passes over too.
    configurePageCache({ oneBytes, maxBytes: first.bytes + second.bytes + 1000 })
    cuts.count = 0
    for (const each of [dir, other, dir, other]) await queryMemory(each, 'needle')
    expect(cuts.count).toBe(0)
    expect(pageCacheContents()).toHaveLength(2)
  })

  it('keeps a memory that is over the limit without its links', async () => {
    const dir = await tmp()
    await write(dir, linked(40, 1))
    settle()
    await queryMemory(dir, 'needle')
    const [whole] = pageCacheContents()
    releasePageCache()
    // A little under what the pages take: the links are a small part of it, and not why.
    configurePageCache({ oneBytes: Math.round(whole.bytes / 2) })
    await queryMemory(dir, 'needle')
    expect(pageCacheContents()[0].pages).toHaveLength(40)
  })

  it('keeps no string cut from a page', async () => {
    const dir = await tmp()
    const small = await tmp()
    await write(small, memory())
    await write(
      dir,
      Object.fromEntries(
        Array.from({ length: 40 }, (_, i) => [
          `sessions/2099-01-01-long-${i}`,
          `# A title long enough to be cut from its page ${i}\n\nSee [[roadmap/a-long-card-name]].\n` +
            'needle words that fill the page\n'.repeat(16_000)
        ])
      )
    )
    settle()
    await queryMemory(small, 'needle')
    releasePageCache()
    const heap = async (): Promise<number> => {
      await held()
      return process.memoryUsage().heapUsed
    }
    const before = await heap()
    await queryMemory(dir, 'needle')
    // 19 MB of text: its kept form is outside the heap, and the parsed strings are copies.
    expect((await heap()) - before).toBeLessThan(5e6)
  }, 60_000)
})

describe('coarse file times', () => {
  it.each([1000, 2000])('sees a second write within one step of %i ms', async (step) => {
    const dir = await tmp()
    const file = fileOf(dir, 'sessions/2099-01-01-a')
    await write(dir, { 'sessions/2099-01-01-a': 'an old needle\n' })
    times.pinned = Math.floor(realNow() / step) * step
    // Almost a step after the write it reports: a later write in the step would report the same.
    vi.spyOn(Date, 'now').mockReturnValue(times.pinned + step - 10)
    const ask = async (): Promise<string[]> =>
      (await queryMemory(dir, 'needle')).matches.map((m) => m.text)
    expect(await ask()).toEqual(['an old needle'])
    await fs.writeFile(file, 'a new needle!\n')
    expect(await ask()).toEqual(['a new needle!'])
  })
})

describe('what decides which memory and which index stay', () => {
  it('sees a global page a repository page links to come and go', async () => {
    const dir = await tmp()
    const global = await tmp()
    await write(dir, { 'sessions/2099-01-01-a': 'The needle. See [[global/rules/late]].\n' })
    await write(global, { 'rules/other': rule('Another') })
    settle()
    const ask = async (): Promise<string[]> =>
      pagesOf(await queryMemory(dir, 'needle', { globalRoot: global }))
    expect(await ask()).not.toContain('global/rules/late')
    await ask()
    // It holds no word of the query: only the link brings it.
    await write(global, { 'rules/late': rule('Late').replace('The needle rule.', 'Nothing.') })
    expect(await ask()).toContain('global/rules/late')
    await fs.rm(fileOf(global, 'rules/late'))
    expect(await ask()).not.toContain('global/rules/late')
  })

  it('leaves a page that is a link out of the graph, warm as cold', async () => {
    const dir = await tmp()
    const outside = await tmp()
    await write(dir, memory())
    await write(outside, { target: 'A needle elsewhere. [[roadmap/T2-two]]\n' })
    await fs.symlink(fileOf(outside, 'target'), fileOf(dir, 'sessions/2099-01-05-link'))
    settle()
    for (let i = 0; i < 2; i++) await queryMemory(dir, 'needle')
    const index = await fs.readFile(path.join(dir, '.index', 'links.json'), 'utf8')
    expect(Object.keys(JSON.parse(index).pages)).not.toContain('sessions/2099-01-05-link')
  })

  it('drops the memory used longest ago, not the one built first', async () => {
    const [a, b, c] = [await tmp(), await tmp(), await tmp()]
    for (const dir of [a, b, c]) await write(dir, memory())
    settle()
    await queryMemory(a, 'needle')
    const one = pageCacheContents()[0].bytes
    configurePageCache({ maxBytes: Math.round(one * 2.6) })
    await queryMemory(b, 'needle')
    await queryMemory(a, 'needle')
    await queryMemory(c, 'needle')
    expect(pageCacheContents().map((root) => root.root)).toEqual([a, c])
  })

  it('counts the idle time from the last query', async () => {
    const dir = await tmp()
    await write(dir, memory())
    settle()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    configurePageCache({ idleMs: 1000 })
    await queryMemory(dir, 'needle')
    await vi.advanceTimersByTimeAsync(700)
    await queryMemory(dir, 'needle')
    await vi.advanceTimersByTimeAsync(700)
    expect(pageCacheContents()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(pageCacheContents()).toEqual([])
  })

  it('drops a memory whose load fails, so that no page outlives its file', async () => {
    const dir = await tmp()
    await write(dir, memory())
    await queryMemory(dir, 'needle')
    await fs.rm(fileOf(dir, 'roadmap/T2-two'))
    await fs.mkdir(fileOf(dir, 'sessions/2099-01-09-z'), { recursive: true })
    await expect(queryMemory(dir, 'needle')).rejects.toThrow()
    expect(pageCacheContents()).toEqual([])
  })

  it('reads a global file that is no accepted page once', async () => {
    const dir = await tmp()
    const global = await tmp()
    await write(dir, memory())
    await write(global, { 'rules/one': rule('One'), 'rules/draft': 'The needle, not promoted.\n' })
    settle()
    const ask = (): ReturnType<typeof queryMemory> =>
      queryMemory(dir, 'needle', { globalRoot: global })
    const first = await ask()
    expect(await pagesRead(ask)).toEqual([])
    expect(pagesOf(first)).not.toContain('global/rules/draft')
    expect(pageCacheContents().find((root) => root.root === global)?.pages).toEqual([
      'global/rules/one'
    ])
    await write(global, { 'rules/draft': rule('Promoted now') })
    expect(pagesOf(await ask())).toContain('global/rules/draft')
  })

  it.skipIf(process.getuid?.() === 0)(
    'leaves out a global file that cannot be looked at, not the whole global memory',
    async () => {
      const dir = await tmp()
      const global = await tmp()
      await write(dir, memory())
      await write(global, {
        'rules/one': rule('A rule'),
        'gotchas/two': rule('A gotcha').replace('kind: rule', 'kind: gotcha')
      })
      settle()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      // Listed, but no file in it can be looked at.
      await fs.chmod(path.join(global, 'rules'), 0o600)
      try {
        for (let i = 0; i < 2; i++) {
          const found = pagesOf(await queryMemory(dir, 'needle', { globalRoot: global }))
          expect(found).toContain('global/gotchas/two')
          expect(found).not.toContain('global/rules/one')
        }
        expect(warn.mock.calls.filter(([line]) => String(line).includes('rules/one'))).toHaveLength(
          1
        )
      } finally {
        await fs.chmod(path.join(global, 'rules'), 0o700)
      }
    }
  )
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

describe('a search narrowed to some pages', () => {
  it('answers from those pages alone, and keeps the whole memory', async () => {
    const dir = await tmp()
    await write(dir, {
      decisions: '# Decisions\nThe needle is kept.\n',
      'sessions/2099-01-02-a': '# Session\nA needle in a session.\n'
    })
    settle()
    const whole = ['decisions', 'sessions/2099-01-02-a']
    expect(pagesOf(await queryMemory(dir, 'needle')).sort()).toEqual(whole)

    const narrow = await queryMemory(dir, 'needle', { only: new Set(['decisions']) })
    expect(pagesOf(narrow)).toEqual(['decisions'])
    expect(narrow.matches.map((m) => m.page)).toEqual(['decisions'])
    expect(await pagesRead(() => queryMemory(dir, 'needle'))).toEqual([])
    expect(pagesOf(await queryMemory(dir, 'needle')).sort()).toEqual(whole)
  })
})
