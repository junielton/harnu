/**
 * Memory safe store S-6 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, AC-13 and AC-14):
 * a `memory_read` of a named page is a window. Driven through the REAL wired handler against a
 * memory tree on disk, with invented text, so the answer is exactly what an agent receives.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userData,
    getAppPath: (): string => process.cwd()
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { buildPlanInput } from '../src/main/mcp/plan-input'
import { planToolCall } from '../src/main/mcp/plan-tool-call'
import { appendMemoryEntry, readMemoryPage } from '../src/main/mcp/memory-store'
import { windowLineOf } from '../src/main/mcp/memory-window-core'
import { markPageSuperseded } from '../src/main/mcp/memory-pages-core'
import { realTmpdir } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

useFakeHome()

/** The spec's numbers, pinned as literals. */
const DEFAULT_CHARS = 12_000
const MOST_CHARS = 64_000

const tool = MCP_TOOLS.find((t) => t.name === 'memory_read')!
const handler = WIRED_TOOLS.find((t) => t.op === 'memory_read')!.handler!

let root: string

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-read-window-'))
  h.userData = path.join(root, 'userData')
  await fs.mkdir(h.userData, { recursive: true })
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

interface Answer {
  ok: boolean
  error?: string
  page: string
  content: string
  startLine: number
  endLine: number
  totalLines: number
  nextLine: number | null
  previousLine: number | null
  truncated: boolean
  column?: number
  nextColumn?: number
  note?: string
}

async function read(folder: string, extra: Record<string, unknown>): Promise<Answer> {
  const res: CallToolResult = await handler({ folder, ...extra }, {
    folder,
    folders: [],
    denyFolders: [],
    bridge: undefined
  } as never)
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  return JSON.parse(first.text) as Answer
}

const memoryDirOf = (folder: string): string => path.join(folder, '.harnu', 'memory')

async function writePage(folder: string, page: string, content: string): Promise<void> {
  const file = path.join(memoryDirOf(folder), `${page}.md`)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content, 'utf8')
}

const pageText = (folder: string, page: string): Promise<string> =>
  fs.readFile(path.join(memoryDirOf(folder), `${page}.md`), 'utf8')

/** A page as its lines, each with its newline. */
const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

const entryId = (n: number): string => `e-${n.toString(16).padStart(8, '0')}`

/** One decision block as `memory_append` lays it out: text, meta line, provenance line. */
const decision = (n: number, filler: number): string =>
  `## Decision ${n}: keep widget ${n}\n\n` +
  `${`Widget ${n} stays on the left shelf. `.repeat(filler)}\n\n` +
  `> entry: ${entryId(n)} · valid_from=2026-01-01\n` +
  `> provenance: author=agent · at=2026-01-01\n`

const decisions = (count: number, filler: number): string =>
  '# Decisions\n\n> Dated choices and why.\n\n' +
  Array.from({ length: count }, (_, i) => decision(i + 1, filler)).join('\n')

describe('memory_read windows (safe store S-6)', () => {
  it('the window is bounded and newest first', async () => {
    const folder = path.join(root, 'bounded')
    const page = decisions(600, 30)
    expect(page.length).toBeGreaterThan(600_000)
    await writePage(folder, 'decisions', page)

    const first = await read(folder, { page: 'decisions' })
    expect(first.ok).toBe(true)
    expect(first.content.length).toBeLessThanOrEqual(DEFAULT_CHARS)
    // Whole entries, newest last: it opens at an entry's start and ends with the page.
    expect(first.content).toContain(decision(600, 30))
    expect(first.content.trimStart().startsWith('## Decision ')).toBe(true)
    expect(page.endsWith(first.content)).toBe(true)
    expect(first).toMatchObject({
      endLine: linesOf(page).length,
      totalLines: linesOf(page).length,
      nextLine: null,
      previousLine: first.startLine,
      truncated: true
    })
    expect(first).not.toHaveProperty('column')

    // Every other page starts at the top, a global one included.
    await writePage(folder, 'roadmap/T9000-long-card', page)
    const top = await read(folder, { page: 'roadmap/T9000-long-card' })
    expect(top).toMatchObject({ startLine: 1, previousLine: null, nextLine: top.endLine + 1 })
    expect(top.content.length).toBeLessThanOrEqual(DEFAULT_CHARS)
    const globalPage = path.join(os.homedir(), '.harnu', 'global', 'rules', 'long.md')
    await fs.mkdir(path.dirname(globalPage), { recursive: true })
    await fs.writeFile(globalPage, page, 'utf8')
    const global = await read(folder, { page: 'global/rules/long' })
    expect(global).toMatchObject({ ok: true, startLine: 1, truncated: true })
    expect(global.content.length).toBeLessThanOrEqual(DEFAULT_CHARS)

    // A short page comes whole.
    await writePage(folder, 'learning/short', 'one\ntwo\n')
    expect(await read(folder, { page: 'learning/short' })).toEqual({
      ok: true,
      page: 'learning/short',
      content: 'one\ntwo\n',
      startLine: 1,
      endLine: 2,
      totalLines: 2,
      nextLine: null,
      previousLine: null,
      truncated: false
    })

    // No argument value returns more than 64,000, a 100,000-character line included.
    const long = 'x'.repeat(100_000)
    await writePage(folder, 'learning/long-line', `head\n${long}\ntail\n`)
    await writePage(folder, 'decisions', `${decision(1, 1)}\n${long}\n`)
    const asks: Record<string, unknown>[] = [
      { page: 'decisions' },
      { page: 'decisions', max_chars: 1_000_000 },
      { page: 'decisions', from_line: 1, max_chars: 1_000_000 },
      { page: 'learning/long-line', from_line: 2, max_chars: 1_000_000 },
      { page: 'learning/long-line', before_line: 3, max_chars: 1_000_000 },
      { page: 'learning/long-line', from_line: 2, column: 5, max_chars: 1_000_000 },
      { page: 'learning/long-line', before_line: 2, column: 90_000, max_chars: 1_000_000 }
    ]
    for (const ask of asks) {
      const got = await read(folder, ask)
      expect(got.content.length, JSON.stringify(ask)).toBeLessThanOrEqual(MOST_CHARS)
    }
    expect((await read(folder, { page: 'decisions' })).content.length).toBeLessThanOrEqual(
      DEFAULT_CHARS
    )
    // A line longer than the window comes alone, in parts, with `column`.
    expect(
      await read(folder, { page: 'learning/long-line', from_line: 2, max_chars: MOST_CHARS })
    ).toMatchObject({
      content: 'x'.repeat(MOST_CHARS),
      startLine: 2,
      endLine: 2,
      column: 1,
      nextLine: 2,
      nextColumn: MOST_CHARS + 1,
      previousLine: 2
    })

    // The tool's schema, which the server runs first, takes the new arguments inside their range.
    const schema = tool.inputSchema
    const args = { folder, page: 'decisions' }
    for (const ok of [{ max_chars: 500 }, { max_chars: MOST_CHARS }, { from_line: 1 }]) {
      expect(schema.parse({ ...args, ...ok })).toMatchObject(ok)
    }
    expect(schema.parse({ ...args, before_line: 9, column: 2 })).toMatchObject({
      before_line: 9,
      column: 2
    })
    for (const bad of [
      { max_chars: 499 },
      { max_chars: MOST_CHARS + 1 },
      { max_chars: 600.5 },
      { from_line: 0 },
      { before_line: 0 },
      { column: 0 }
    ]) {
      expect(schema.safeParse({ ...args, ...bad }).success, JSON.stringify(bad)).toBe(false)
    }
    // And the live gate lets the call through.
    const plan = planToolCall({
      tool: 'memory_read',
      input: buildPlanInput('memory_read', { ...args, from_line: 3, max_chars: 500 }, folder),
      policy: { serverEnabled: true, allowFolders: [folder], knownRoots: [folder] },
      now: 0
    })
    expect(plan.verdict).toBe('allow')

    // Arguments that cannot apply are refused, never ignored.
    for (const bad of [
      { page: 'decisions', from_line: 1, before_line: 9 },
      { page: 'decisions', column: 3 },
      { from_line: 1 },
      { page: 'cards', max_chars: 500 }
    ]) {
      expect(await read(folder, bad), JSON.stringify(bad)).toMatchObject({
        ok: false,
        error: 'BAD_ARGS'
      })
    }

    // The app's own read keeps the whole page.
    const whole = await readMemoryPage(memoryDirOf(folder), 'roadmap/T9000-long-card')
    expect(whole).toMatchObject({ ok: true, content: page })
  })

  it('paging loses no line', async () => {
    const folder = path.join(root, 'paging')
    const memoryDir = memoryDirOf(folder)
    const append = async (page: string, entry: string, supersedes?: string): Promise<void> => {
      const made = await appendMemoryEntry({
        memoryDir,
        page,
        entry,
        author: 'agent',
        now: Date.parse('2026-02-02T00:00:00Z'),
        ...(supersedes ? { supersedes } : {})
      })
      expect(made).toMatchObject({ ok: true })
    }

    // Backwards over `decisions`, from the newest window.
    const before = decisions(200, 6)
    await writePage(folder, 'decisions', before)
    const windows = [await read(folder, { page: 'decisions', max_chars: 2_000 })]
    let w = windows[0]!
    while (w.previousLine !== null) {
      // Half way: an append, and a supersede of an entry the walk has not reached.
      if (windows.length === 2) await append('decisions', 'Widget 1 moves right.', entryId(1))
      w = await read(folder, {
        page: 'decisions',
        max_chars: 2_000,
        before_line: w.previousLine,
        ...(w.column ? { column: w.column } : {})
      })
      expect(w.content.length).toBeLessThanOrEqual(2_000)
      expect(w.endLine).toBe(windows.at(-1)!.startLine - 1)
      windows.push(w)
    }
    const now = linesOf(await pageText(folder, 'decisions'))
    expect(now.join('')).toContain('superseded_by=')
    expect(
      windows
        .reverse()
        .map((x) => x.content)
        .join('')
    ).toBe(now.slice(0, linesOf(before).length).join(''))

    // Forwards over a page with a line longer than the window, emoji included.
    const card = 'roadmap/T9001-long-card'
    const lines = Array.from({ length: 80 }, (_, i) => `- step ${i} of the invented plan`)
    lines[40] = `- ${'🧪 sample '.repeat(900)}end`
    await writePage(
      folder,
      card,
      `---\nid: T9001\ntitle: Long card\nstatus: ready\n---\n\n${lines.join('\n')}\n`
    )
    const forward: Answer[] = [await read(folder, { page: card, max_chars: 500 })]
    let f = forward[0]!
    while (f.nextLine !== null) {
      if (forward.length === 2) await append(card, 'A note added half way through the walk.')
      f = await read(folder, {
        page: card,
        max_chars: 500,
        from_line: f.nextLine,
        ...(f.nextColumn ? { column: f.nextColumn } : {})
      })
      forward.push(f)
    }
    const full = await pageText(folder, card)
    expect(forward.map((x) => x.content).join('')).toBe(full)
    expect(full).toContain('A note added half way')

    // And back again over the same long line.
    const back: Answer[] = [await read(folder, { page: card, max_chars: 500, before_line: 9_999 })]
    let b = back[0]!
    while (b.previousLine !== null) {
      b = await read(folder, {
        page: card,
        max_chars: 500,
        before_line: b.previousLine,
        ...(b.column ? { column: b.column } : {})
      })
      back.push(b)
    }
    expect(
      back
        .map((x) => x.content)
        .reverse()
        .join('')
    ).toBe(full)

    for (const part of [...forward, ...back]) {
      expect(part.content.length).toBeGreaterThan(0)
      expect(part.content.length).toBeLessThanOrEqual(500)
      // A surrogate pair is never cut in two.
      expect(part.content).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/)
    }
  })

  it('paging loses no line when a typed page is superseded', async () => {
    const folder = path.join(root, 'typed')
    const memoryDir = memoryDirOf(folder)
    const body = Array.from({ length: 60 }, (_, i) => `Line ${i} of the invented gotcha.`)
    const gotcha = async (title: string, supersedes?: string) => {
      const made = await appendMemoryEntry({
        memoryDir,
        page: 'pages/gotcha-x',
        title,
        entry: body.join('\n'),
        evidence: ['[[decisions]]'],
        author: 'agent',
        now: Date.parse('2026-02-02T00:00:00Z'),
        ...(supersedes ? { supersedes } : {})
      })
      if (!made.ok) throw new Error(made.detail)
      return made
    }
    // A walk with a supersede of its page after the second window.
    const walk = async (page: string, id: string, back: boolean): Promise<string> => {
      const start = back ? { before_line: 9_999 } : {}
      const got = [await read(folder, { page, max_chars: 500, ...start })]
      let w = got[0]!
      while ((back ? w.previousLine : w.nextLine) !== null) {
        if (got.length === 2) await gotcha(`Newer than ${page.slice(-6)}`, id)
        const cursor = back ? { before_line: w.previousLine } : { from_line: w.nextLine }
        w = await read(folder, { page, max_chars: 500, ...cursor })
        got.push(w)
      }
      const contents = got.map((x) => x.content)
      return (back ? contents.reverse() : contents).join('')
    }

    for (const back of [false, true]) {
      const made = await gotcha(back ? 'Read from the end' : 'Read from the top')
      const before = await pageText(folder, made.page)
      const walked = await walk(made.page, made.entryId!, back)
      const after = await pageText(folder, made.page)
      expect(after).toContain('superseded_by:')
      // Forwards, the front matter was read before the mark; backwards, after it.
      expect(walked).toBe(back ? after : before)
    }
  })

  it('a card read in part says to read it whole before replacing its body', async () => {
    const folder = path.join(root, 'card-note')
    const lines = '- a criterion line of an invented card\n'.repeat(380)
    const card = `---\nid: T1\ntitle: c\nstatus: ready\n---\n\n${lines}\n## Evidence\n\nlast\n`
    await writePage(folder, 'roadmap/T1-c', card)
    await writePage(folder, 'learning/long', card)

    const part = await read(folder, { page: 'roadmap/T1-c' })
    expect(part.truncated).toBe(true)
    expect(part.note).toMatch(/replaceBody/)
    expect(part.note).toMatch(/nextLine/)
    expect(part.note).toMatch(/max_chars 64000/)
    // Any part of a card carries it, the last one too.
    const last = await read(folder, { page: 'roadmap/T1-c', from_line: part.nextLine })
    expect(last).toMatchObject({ nextLine: null, note: part.note })
    // A whole card, and a part of another page, do not.
    const whole = await read(folder, { page: 'roadmap/T1-c', max_chars: MOST_CHARS })
    expect(whole).toMatchObject({ truncated: false, content: card })
    expect(whole).not.toHaveProperty('note')
    expect(await read(folder, { page: 'learning/long' })).not.toHaveProperty('note')

    // The two verbs say it where a session decides.
    const says = (name: string): string => MCP_TOOLS.find((t) => t.name === name)!.description
    expect(says('update_card')).toMatch(/whole card[^.]*nextLine[^.]*max_chars: 64000/)
    expect(says('memory_read')).toMatch(/a few lines above its line number/)
  })

  it('a file line is turned into the window line that holds it', async () => {
    const folder = path.join(root, 'file-lines')
    const page = 'pages/gotcha-old'
    const plain = [
      '---',
      'id: e-0000000a',
      'kind: gotcha',
      'title: Old',
      'valid_from: 2026-01-01',
      'author: agent',
      '---',
      '',
      'first line',
      'the needle sits here',
      'last line',
      ''
    ]
    // Saved by an editor with CRLF and a byte order mark too.
    for (const saved of [plain.join('\n'), `\uFEFF${plain.join('\r\n')}`]) {
      const marked = markPageSuperseded(saved, 'e-0000000b', new Set())!
      await writePage(folder, page, marked)
      const inFile = marked.split('\n').findIndex((l) => l.startsWith('the needle')) + 1
      const line = windowLineOf(page, marked, inFile)
      expect(line).toBe(inFile - 1)
      const got = await read(folder, { page, from_line: line })
      expect(got.content.startsWith('the needle')).toBe(true)
      expect(got.totalLines).toBe(linesOf(saved).length)
      // Above the mark nothing moves, and the mark shares the line it follows.
      const mark = marked.split('\n').findIndex((l) => l.startsWith('superseded_by:')) + 1
      expect(windowLineOf(page, marked, 2)).toBe(2)
      expect(windowLineOf(page, marked, mark)).toBe(mark - 1)
      // Any other page counts the file's lines.
      expect(windowLineOf('roadmap/T1-c', marked, inFile)).toBe(inFile)
    }
  })

  it('a backward part never cuts a surrogate pair', async () => {
    const folder = path.join(root, 'pairs')
    // One letter, then pairs: 500 characters back from the end lands inside one.
    await writePage(folder, 'learning/pairs', `a${'🧪'.repeat(600)}\n`)
    const got = await read(folder, { page: 'learning/pairs', before_line: 2, max_chars: 500 })
    expect(got.content.startsWith('🧪')).toBe(true)
    expect(got.column).toBeGreaterThan(1)
  })

  it('a window is never smaller than 500 characters, whatever is asked', async () => {
    const folder = path.join(root, 'small')
    await writePage(folder, 'learning/tens', '123456789\n'.repeat(200))
    const got = await read(folder, { page: 'learning/tens', max_chars: 1 })
    expect(got.content.length).toBe(500)
  })

  it('with no whole entry in reach, decisions keeps its last lines', async () => {
    const folder = path.join(root, 'no-whole-entry')
    const stamp = '> provenance: author=agent · at=2026-01-01\n'
    const huge = 'one line of a very long hand entry\n'.repeat(600)
    const note = 'A note typed by hand after the last entry.\n'
    await writePage(folder, 'decisions', `# Decisions\n\n${huge}${stamp}${note}`)
    const got = await read(folder, { page: 'decisions' })
    expect(got.content.length).toBeGreaterThan(11_000)
    expect(got.content.endsWith(`${stamp}${note}`)).toBe(true)
  })
})
