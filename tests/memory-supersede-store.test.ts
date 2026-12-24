/**
 * Campaign ch.6 (T598, AC-6.2 backend + AC-6.3) — `appendMemoryEntry` with `supersedes`, `watches`
 * and `mission`, `queryMemory` showing a superseded decision with its successor, and
 * `recallForScope` reading the real files. Real fs under a tmp dir; no mocks, but for one rename made to fail.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { appendMemoryEntry, queryMemory, recallForScope } from '../src/main/mcp/memory-store'
import { parseTypedPage } from '../src/main/mcp/memory-pages-core'
import { parseMemoryAppend } from '../src/main/mcp/validate'
import { realTmpdir } from './helpers/tmp'

let dir: string
const NOW = Date.parse('2026-11-02T10:00:00Z')

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-mem-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

async function append(entry: string, extra: Record<string, unknown> = {}) {
  return appendMemoryEntry({
    memoryDir: dir,
    page: 'decisions',
    entry,
    author: 'agent',
    now: NOW,
    ...extra
  })
}

describe('AC-6.2 — memory_append supersedes + provenance.mission', () => {
  it('returns the new entry id and stamps mission and valid_from', async () => {
    const res = await append('## Poll every minute', {
      mission: 'mnt-4ba02726',
      watches: ['src/main/scheduler-core.ts']
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.entryId).toMatch(/^e-[0-9a-f]{8}$/)
    const text = await fs.readFile(path.join(dir, 'decisions.md'), 'utf8')
    expect(text).toContain(
      `> entry: ${res.entryId} · valid_from=2026-11-02 · watches=src/main/scheduler-core.ts`
    )
    expect(text).toContain('mission=mnt-4ba02726')
  })

  it('supersedes: the old entry gains superseded_by, the new one gains supersedes', async () => {
    const first = await append('## Poll every minute')
    if (!first.ok) throw new Error('setup')
    const second = await append('## Wake on events, 20m fallback', { supersedes: first.entryId })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    const text = await fs.readFile(path.join(dir, 'decisions.md'), 'utf8')
    expect(text).toContain(`superseded_by=${second.entryId}`)
    expect(text).toContain(`supersedes=${first.entryId}`)
  })

  it('refuses a supersedes that names no entry on the page — and writes nothing', async () => {
    await append('## Keep')
    const before = await fs.readFile(path.join(dir, 'decisions.md'), 'utf8')
    const res = await append('## Replaces nothing', { supersedes: 'e-deadbeef' })
    expect(res).toMatchObject({ ok: false, error: 'SUPERSEDES_NOT_FOUND' })
    expect(await fs.readFile(path.join(dir, 'decisions.md'), 'utf8')).toBe(before)
  })

  it('memory_query shows the superseded decision with its successor', async () => {
    const first = await append('## Poll every minute')
    if (!first.ok) throw new Error('setup')
    const second = await append('## Wake on events, 20m fallback', { supersedes: first.entryId })
    if (!second.ok) throw new Error('setup')
    const { matches } = await queryMemory(dir, 'poll every minute')
    expect(matches).toHaveLength(1)
    expect(matches[0]).toMatchObject({
      page: 'decisions',
      supersededBy: { id: second.entryId, page: 'decisions', text: 'Wake on events, 20m fallback' }
    })
  })

  it('identical text appended twice on the same day yields two distinct entries', async () => {
    const a = await append('## Same words')
    const b = await append('## Same words')
    if (!a.ok || !b.ok) throw new Error('setup')
    expect(a.entryId).not.toBe(b.entryId)
    const text = await fs.readFile(path.join(dir, 'decisions.md'), 'utf8')
    expect(text.match(/^> entry: /gm)).toHaveLength(2)
  })

  it('concurrent appends and supersedes to one page lose no entry and no mark', async () => {
    const seeds: string[] = []
    for (let i = 0; i < 5; i++) {
      const r = await append(`## Seed ${i}`)
      if (!r.ok) throw new Error('setup')
      seeds.push(r.entryId!)
    }
    const results = await Promise.all([
      ...seeds.map((id, i) => append(`## Successor ${i}`, { supersedes: id })),
      ...Array.from({ length: 10 }, (_, i) => append(`## Plain ${i}`))
    ])
    expect(results.every((r) => r.ok)).toBe(true)
    const text = await fs.readFile(path.join(dir, 'decisions.md'), 'utf8')
    expect(text.match(/^> entry: /gm)).toHaveLength(20)
    expect(text.match(/superseded_by=e-/g)).toHaveLength(5)
    for (let i = 0; i < 5; i++) expect(text).toContain(`## Successor ${i}`)
    for (let i = 0; i < 10; i++) expect(text).toContain(`## Plain ${i}`)
  })

  it('the verb gate accepts the new args and rejects a malformed id', () => {
    const ok = parseMemoryAppend({
      folder: '/tmp/x',
      page: 'decisions',
      entry: 'x',
      supersedes: 'e-0a0b0c0d',
      watches: ['a.ts'],
      mission: 'mnt-4ba02726'
    })
    expect(ok.ok).toBe(true)
    const bad = parseMemoryAppend({
      folder: '/tmp/x',
      page: 'decisions',
      entry: 'x',
      supersedes: 'nope'
    })
    expect(bad.ok).toBe(false)
    const hot = parseMemoryAppend({
      folder: '/tmp/x',
      page: 'hot',
      entry: 'x',
      supersedes: 'e-0a0b0c0d'
    })
    expect(hot.ok).toBe(false)
  })
})

describe('AC-6.3 — recallForScope reads the real files', () => {
  it('recalls a live decision whose watches overlap the scope, and not a superseded one', async () => {
    const old = await append('## Poll every minute', { watches: ['src/main/scheduler-core.ts'] })
    if (!old.ok) throw new Error('setup')
    await append('## Wake on events', {
      watches: ['src/main/scheduler-core.ts'],
      supersedes: old.entryId
    })
    const hits = await recallForScope(dir, { paths: ['src/main/scheduler-core.ts'], topics: [] })
    expect(hits.map((h) => h.text)).toEqual(['Wake on events'])
    expect(hits[0].page).toBe('decisions')
  })

  it('returns [] when there is no memory yet', async () => {
    const empty = path.join(dir, 'missing')
    expect(await recallForScope(empty, { paths: ['a.ts'], topics: ['x'] })).toEqual([])
  })
})

describe('cross-page supersede and retracted successor', () => {
  const WATCH = { watches: ['src/main/scheduler-core.ts'] }
  const SCOPE = { paths: ['src/main/scheduler-core.ts'], topics: [] }
  const EVIDENCE = ['[[sessions/2026-11-04-7d2ce4e5]]']

  async function typed(title: string, body: string, extra: Record<string, unknown> = {}) {
    const res = await appendMemoryEntry({
      memoryDir: dir,
      page: 'pages/decision-x',
      title,
      entry: body,
      evidence: EVIDENCE,
      author: 'agent',
      now: NOW,
      ...extra
    })
    if (!res.ok) throw new Error(`${res.error}: ${res.detail}`)
    return { id: res.entryId!, page: res.page }
  }

  const file = (page: string): string => path.join(dir, `${page}.md`)
  const read = (page: string): Promise<string> => fs.readFile(file(page), 'utf8')

  /** What S-5's revert writes: one `retracted` key in the frontmatter. */
  async function retract(page: string): Promise<void> {
    const text = await read(page)
    await fs.writeFile(file(page), text.replace('\n---\n', '\nretracted: 2026-11-05\n---\n'))
  }

  /** The matches on the pages that hold every word of the query. */
  const matchesWithEveryWord = async (
    query: string
  ): Promise<Awaited<ReturnType<typeof queryMemory>>['matches']> => {
    const { pages, matches } = await queryMemory(dir, query)
    const whole = new Set(pages.filter((p) => !p.missing).map((p) => p.page))
    return matches.filter((m) => whole.has(m.page))
  }
  const recalled = async (): Promise<string[]> =>
    (await recallForScope(dir, SCOPE)).map((h) => h.text).sort()

  /** The lines that differ, and that nothing else was added or removed. */
  function changed(before: string, after: string): { from: string[]; to: string[] } {
    const a = before.split('\n')
    const b = after.split('\n')
    let head = 0
    while (head < a.length && a[head] === b[head]) head++
    let tail = 0
    while (tail < a.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
    return { from: a.slice(head, a.length - tail), to: b.slice(head, b.length - tail) }
  }

  it('a typed page supersedes a decisions entry: one meta line changes, nothing else', async () => {
    await append('## Keep this one')
    const old = await append('## Poll every minute', WATCH)
    if (!old.ok) throw new Error('setup')
    await append('## And this one')
    const before = await read('decisions')

    const next = await typed('Wake on events', 'Poll only as a fallback.', {
      supersedes: old.entryId,
      ...WATCH
    })

    const diff = changed(before, await read('decisions'))
    expect(diff.from).toHaveLength(1)
    expect(diff.to).toEqual([`${diff.from[0]} · superseded_by=${next.id}`])
    expect(diff.from[0]).toContain(`> entry: ${old.entryId}`)
    expect(parseTypedPage(await read(next.page))?.fields.supersedes).toBe(old.entryId)

    const matches = await matchesWithEveryWord('poll every minute')
    expect(matches).toEqual([
      expect.objectContaining({
        page: 'decisions',
        supersededBy: expect.objectContaining({
          id: next.id,
          page: next.page,
          text: 'Wake on events'
        })
      })
    ])
    expect(await recalled()).toEqual(['Wake on events'])
  })

  /** What some Windows editors add when they save a file. */
  async function addByteOrderMark(page: string, eol = '\n'): Promise<void> {
    await fs.writeFile(file(page), '\ufeff' + (await read(page)).replace(/\n/g, eol))
  }

  it('a successor with a byte order mark is still named beside the entry it replaced', async () => {
    const old = await append('## Poll every minute', WATCH)
    if (!old.ok) throw new Error('setup')
    const next = await typed('Wake on events', 'Poll only as a fallback.', {
      supersedes: old.entryId,
      ...WATCH
    })

    await addByteOrderMark(next.page)

    const { matches } = await queryMemory(dir, 'poll every minute')
    expect(matches[0]).toMatchObject({ supersededBy: { id: next.id, page: next.page } })
    expect(await recalled()).toEqual(['Wake on events'])
  })

  it('a page with a byte order mark and CRLF can be superseded', async () => {
    const old = await typed('Poll every minute', 'Because events are lost.', WATCH)
    await addByteOrderMark(old.page, '\r\n')

    const next = await typed('Wake on events', 'Events are reliable now.', {
      supersedes: old.id,
      ...WATCH
    })

    expect((await read(old.page)).startsWith('\ufeff---')).toBe(true)
    expect(await recalled()).toEqual(['Wake on events'])
    expect(parseTypedPage(await read(old.page))?.fields.superseded_by).toBe(next.id)
  })

  it('a retracted page with a byte order mark stays out of the query and of recall', async () => {
    const old = await typed('Poll every minute', 'Because events are lost.', WATCH)
    const next = await typed('Wake on events', 'Events are reliable now.', {
      supersedes: old.id,
      ...WATCH
    })
    await retract(next.page)

    await addByteOrderMark(next.page)

    expect((await queryMemory(dir, 'reliable')).matches).toEqual([])
    expect(await recalled()).toEqual(['Poll every minute'])
  })

  it('a typed page supersedes a typed page: one frontmatter key is added', async () => {
    const old = await typed('Poll every minute', 'Because events are lost.', WATCH)
    const before = await read(old.page)

    const next = await typed('Wake on events', 'Events are reliable now.', {
      supersedes: old.id,
      ...WATCH
    })

    const after = await read(old.page)
    expect(changed(before, after)).toEqual({ from: [], to: [`superseded_by: ${next.id}`] })
    expect(Object.keys(parseTypedPage(after)!.fields)).toEqual([
      'id',
      'kind',
      'title',
      'valid_from',
      'author',
      'evidence',
      'watches',
      'superseded_by'
    ])

    // Every hit on the old page names its successor, the frontmatter's too.
    for (const needle of ['events are lost', 'title: Poll every minute']) {
      const matches = await matchesWithEveryWord(needle)
      expect(matches.map((m) => m.supersededBy?.page)).toEqual([next.page])
    }
    expect(await recalled()).toEqual(['Wake on events'])
  })

  it('a retracted successor makes the predecessor live again', async () => {
    const entry = await append('## Decide in the entry', WATCH)
    if (!entry.ok) throw new Error('setup')
    const page = await typed('Decide in a page', 'First page.', WATCH)
    const overEntry = await typed('Replace the entry', 'Body.', {
      supersedes: entry.entryId,
      ...WATCH
    })
    const overPage = await typed('Replace the page', 'Body.', { supersedes: page.id, ...WATCH })
    expect(await recalled()).toEqual(['Replace the entry', 'Replace the page'])

    await retract(overEntry.page)
    await retract(overPage.page)

    // The predecessors are back; the retracted pages are not, and are not searched either.
    expect(await recalled()).toEqual(['Decide in a page', 'Decide in the entry'])
    const { matches } = await queryMemory(dir, 'decide in')
    expect(matches.length).toBeGreaterThan(0)
    expect(matches.filter((m) => m.supersededBy)).toEqual([])
    expect((await queryMemory(dir, 'replace the')).matches).toEqual([])
  })

  it('a live-again entry or page can be superseded again, changing only that key', async () => {
    const entry = await append('## Decide in the entry')
    if (!entry.ok) throw new Error('setup')
    const page = await typed('Decide in a page', 'First page.')
    const a = await typed('Replace the entry', 'Body.', { supersedes: entry.entryId })
    const b = await typed('Replace the page', 'Body.', { supersedes: page.id })
    await retract(a.page)
    await retract(b.page)

    const decisionsBefore = await read('decisions')
    const second = await append('## A later entry', { supersedes: entry.entryId })
    expect(second).toMatchObject({ ok: true })
    const after = await read('decisions')
    expect(after).toContain(`superseded_by=${(second as { entryId: string }).entryId}`)
    expect(after).not.toContain(a.id)
    expect(
      after.startsWith(decisionsBefore.replace(a.id, (second as { entryId: string }).entryId))
    ).toBe(true)

    const pageBefore = await read(page.page)
    const third = await typed('A later page', 'Body.', { supersedes: page.id })
    expect(changed(pageBefore, await read(page.page))).toEqual({
      from: [`superseded_by: ${b.id}`],
      to: [`superseded_by: ${third.id}`]
    })
  })

  it('refuses a target that is unknown, already replaced or retracted, and writes nothing', async () => {
    const old = await typed('Old', 'Body.')
    await typed('New', 'Body.', { supersedes: old.id })
    const gone = await typed('Gone', 'Body.')
    await retract(gone.page)
    const names = await fs.readdir(path.join(dir, 'pages'))
    const before = await read(old.page)

    for (const supersedes of ['e-deadbeef', old.id, gone.id]) {
      const res = await appendMemoryEntry({
        memoryDir: dir,
        page: 'pages/decision-x',
        title: 'Third',
        entry: 'Body.',
        evidence: EVIDENCE,
        author: 'agent',
        now: NOW,
        supersedes
      })
      expect(res).toMatchObject({ ok: false, error: 'SUPERSEDES_NOT_FOUND' })
    }
    expect(await fs.readdir(path.join(dir, 'pages'))).toEqual(names)
    expect(await read(old.page)).toBe(before)
  })

  it('two pages superseding one target at once: one wins, the other writes nothing', async () => {
    const old = await append('## Contested')
    if (!old.ok) throw new Error('setup')
    const results = await Promise.all(
      ['First', 'Second'].map((title) =>
        appendMemoryEntry({
          memoryDir: dir,
          page: 'pages/rule-x',
          title,
          entry: 'Body.',
          evidence: EVIDENCE,
          author: 'agent',
          now: NOW,
          supersedes: old.entryId
        })
      )
    )
    expect(results.map((r) => r.ok).sort()).toEqual([false, true])
    expect(await fs.readdir(path.join(dir, 'pages'))).toHaveLength(1)
    expect((await read('decisions')).match(/superseded_by=/g)).toHaveLength(1)
  })

  it('a mark that fails takes the new page away again, so a retry writes one page', async () => {
    const old = await append('## Poll every minute', WATCH)
    if (!old.ok) throw new Error('setup')
    const before = await read('decisions')
    // The mark is the one write that renames over an existing file.
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('ENOSPC'))

    await expect(typed('Wake on events', 'Body.', { supersedes: old.entryId })).rejects.toThrow(
      'ENOSPC'
    )
    rename.mockRestore()
    expect(await read('decisions')).toBe(before)
    expect(await fs.readdir(path.join(dir, 'pages'))).toEqual([])

    const retry = await typed('Wake on events', 'Body.', { supersedes: old.entryId })
    expect(retry.page).toBe('pages/decision-wake-on-events')
  })

  it('keeps CRLF line endings on the page it marks', async () => {
    const old = await typed('Old', 'Body.')
    await fs.writeFile(file(old.page), (await read(old.page)).replace(/\n/g, '\r\n'))
    const before = await read(old.page)
    const next = await typed('New', 'Body.', { supersedes: old.id })
    expect(await read(old.page)).toBe(
      before.replace('\r\n---\r\n', `\r\nsuperseded_by: ${next.id}\r\n---\r\n`)
    )
  })
})
