/**
 * Memory safe store S-7 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, AC-15 and AC-16):
 * an entry can say when it ends (`expires`) and what it disagrees with (`contradicts`). Real files
 * under a tmp dir, the real store, handoff writer, boot answerer, tool handler and confirm; only
 * `electron`, `node-pty` and the fleet/project readers are stubbed.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({ userDataDir: '', repo: '' }))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))
vi.mock('node-pty', () => ({ spawn: (): unknown => ({}) }))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [{ path: h.repo }] })
}))

import { handleToolCall, registerMcpServer } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { createConfirmCore, type ConfirmCore, type ConfirmWire } from '../src/main/mcp/confirm-core'
import { writeMcpAsk } from '../src/main/mcp/prefs'
import { _resetIdempotencyRegistry } from '../src/main/mcp/idempotency-registry'
import {
  appendMemoryEntry,
  queryMemory,
  readMemoryDefault,
  readMemoryPage,
  recallForScope
} from '../src/main/mcp/memory-store'
import { isLive, localDate, mintEntryId, parseEntries } from '../src/main/mcp/memory-entries'
import { parseTypedPage } from '../src/main/mcp/memory-pages-core'
import { memoryDirFor } from '../src/main/mcp/memory-core'
import { renderBootBlock } from '../src/main/mcp/handoff-core'
import { createHandoffWriter } from '../src/main/memory-handoff'
import { createSessionStartInjection } from '../src/main/handoff-injection'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'

/** A moment on this computer's own calendar, so the tests read the same in any zone. */
const at = (day: number, hour = 12, minute = 0, second = 0, ms = 0): number =>
  new Date(2027, 2, day, hour, minute, second, ms).getTime()

/** The day the entries below are written: 2027-03-10. */
const NOW = at(10)
const TODAY = '2027-03-10'
const TOMORROW = '2027-03-11'

const dirs: string[] = []
let repo: string
let memoryDir: string

beforeAll(() => {
  h.userDataDir = mkRealTmp('harnu-expiry-ud-')
  dirs.push(h.userDataDir)
})
beforeEach(() => {
  repo = mkRealTmp('harnu-expiry-')
  dirs.push(repo)
  h.repo = repo
  memoryDir = memoryDirFor(repo)
})
afterAll(async () => {
  await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })))
})

function append(
  entry: string,
  extra: Record<string, unknown> = {}
): ReturnType<typeof appendMemoryEntry> {
  return appendMemoryEntry({
    memoryDir,
    page: 'decisions',
    entry,
    author: 'agent',
    now: NOW,
    ...extra
  })
}

/** An append that must land; its id. */
async function written(entry: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = await append(entry, extra)
  if (!res.ok) throw new Error(`${res.error}: ${res.detail}`)
  return res.entryId!
}

const typed = (title: string, extra: Record<string, unknown> = {}): Promise<string> =>
  written(`${title}, because it holds.`, {
    page: 'pages/rule-x',
    title,
    evidence: ['[[decisions]]'],
    ...extra
  })

const read = (name: string): Promise<string> => fs.readFile(path.join(memoryDir, name), 'utf8')

/** Every file of the memory with its bytes. */
async function snapshot(dir = memoryDir): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const names = await fs.readdir(dir, { recursive: true }).catch(() => [] as string[])
  for (const name of names.map(String).sort()) {
    const file = path.join(dir, name)
    if ((await fs.stat(file)).isFile()) out[name] = await fs.readFile(file, 'utf8')
  }
  return out
}

const SCOPE = { paths: ['src/a.ts'], topics: [] }
const recalled = async (now: number): Promise<string[]> =>
  (await recallForScope(memoryDir, SCOPE, now)).map((hit) => hit.text).sort()

const git = (...args: string[]): void => {
  execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
}

function initRepo(): void {
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'dev@example.test')
  git('config', 'user.name', 'Dev')
  git('config', 'commit.gpgsign', 'false')
  execFileSync('sh', ['-c', `printf '.harnu/\\n' > .gitignore`], { cwd: repo })
  git('add', '.gitignore')
  git('commit', '-q', '-m', 'chore: start')
}

const derive = (now: number): Promise<unknown> =>
  createHandoffWriter({
    now: () => now,
    locale: () => 'en',
    prs: async () => null,
    log: () => {}
  })(repo, SID)

/** What a session started at `now` is given. */
async function booted(now: number): Promise<string> {
  const answer = createSessionStartInjection({
    enabled: async () => true,
    locate: async () => ({ memoryDir }),
    pendingWrite: () => undefined,
    snapshot: () => undefined,
    sessions: async () => [],
    globalBlock: async () => '',
    now: () => now
  })
  const given = await answer({ source: 'startup', cwd: repo, session_id: SID }, undefined as never)
  return given?.context ?? ''
}

describe('expires (AC-15)', () => {
  it('expired is not live and not removed', async () => {
    initRepo()
    const watches = ['src/a.ts']
    await written('## Ends today', { watches, expires: TODAY })
    await written('## Ends tomorrow', { watches, expires: TOMORROW })
    await written('## Never ends', { watches })
    await typed('Typed rule that ends today', { watches, expires: TODAY })
    const pages = await snapshot()
    const all = ['Ends today', 'Ends tomorrow', 'Never ends', 'Typed rule that ends today']

    // The whole of its last day it is still live; from the next local midnight it is not.
    expect(await recalled(at(10, 0, 0))).toEqual(all)
    expect(await recalled(at(10, 23, 59, 59, 999))).toEqual(all)
    expect(await recalled(at(11, 0, 0))).toEqual(['Ends tomorrow', 'Never ends'])
    expect(await recalled(at(12))).toEqual(['Never ends'])

    // Search does not care, and no byte moved because time went by.
    const found = await queryMemory(memoryDir, 'ends today')
    expect(found.matches.map((m) => m.page)).toContain('decisions')
    expect(found.matches.some((m) => m.page.startsWith('pages/rule-'))).toBe(true)
    expect(await snapshot()).toMatchObject(pages)

    // The handoff derived the next day lists what still holds, with the day each ends.
    await derive(at(11, 9))
    const hot = await read('hot.md')
    expect(hot).not.toContain('Ends today')
    expect(hot).not.toContain('Typed rule')
    expect(hot).toContain(`Ends tomorrow ([[decisions]]) · expires=${TOMORROW}`)
    expect(hot).toContain('Never ends ([[decisions]])\n')

    // A session booted after that day is not told it either, though hot.md was not derived again.
    expect(await booted(at(11, 23, 59))).toContain('Ends tomorrow')
    const later = await booted(at(12, 0, 0))
    expect(later).toContain('Never ends')
    expect(later).not.toContain('Ends tomorrow')
    expect(await read('hot.md')).toBe(hot)
    expect(await read('decisions.md')).toBe(pages['decisions.md'])
  })

  it('a row that also says what to check still ends', () => {
    const row = `- e-00000001 · Old way ([[decisions]]) · expires=${TODAY} (check: clash)`
    const kept = '- a note that quotes ([[decisions]]) · expires=2001-01-01'
    const given = (today: string): string =>
      renderBootBlock({
        sessionId: SID,
        source: 'startup',
        cwd: '/x',
        today,
        hot: `${row}\n${kept}\n`
      })
    expect(given(TODAY)).toContain('Old way')
    expect(given(TOMORROW)).not.toContain('Old way')
    // Only a decision row is ever left out.
    expect(given(TOMORROW)).toContain('a note that quotes')
  })

  it('memory_read with no page leaves an ended row out; a named read gives the file', async () => {
    const kept = '- a note that quotes ([[decisions]]) · expires=2001-01-01'
    const row = `- e-00000001 · Old way ([[decisions]]) · expires=${TODAY}`
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(path.join(memoryDir, 'hot.md'), `## Recent decisions\n${row}\n${kept}\n`)
    const hot = async (now: number): Promise<string> =>
      String((await readMemoryDefault(memoryDir, undefined, now))?.memory.hot)

    expect(await hot(at(10, 23, 59))).toContain('Old way')
    expect(await hot(at(11, 0, 0))).not.toContain('Old way')
    expect(await hot(at(11))).toContain('a note that quotes')
    const stored = await readMemoryPage(memoryDir, 'hot')
    expect(JSON.stringify(stored)).toContain('Old way')
    expect(await read('hot.md')).toContain(row)
  })

  it('the boot block drops an ended row of a file with CRLF', () => {
    const hot = `## Recent decisions\r\n- e-00000001 · Old way ([[decisions]]) · expires=${TODAY}\r\n- e-00000002 · Kept ([[decisions]])\r\n`
    const given = renderBootBlock({
      sessionId: SID,
      source: 'startup',
      cwd: '/x',
      today: TOMORROW,
      hot
    })
    expect(given).toContain('Kept')
    expect(given).not.toContain('Old way')
  })

  it('a typed page reads a date with a YAML comment after it', () => {
    const expires = (line: string): string | undefined =>
      parseTypedPage(
        `---\nid: e-00000001\nkind: rule\ntitle: T\nvalid_from: ${TODAY}\n${line}\nauthor: agent\n---\nText.\n`
      )?.fields.expires
    expect(expires('expires: 2027-03-31 # end of Q1')).toBe('2027-03-31')
    expect(expires("expires: '2027-03-31'\t# end of Q1")).toBe('2027-03-31')
    expect(expires('expires: next week # soon')).toBeUndefined()
    // No space before it: YAML reads it as part of the value.
    expect(expires('expires: 2027-03-31#Q1')).toBeUndefined()
  })

  it('a field written by hand counts, and one that cannot be read is ignored', async () => {
    const entry = (n: number, fields: string): string =>
      `## Hand ${n}\n\n> entry: e-0000000${n} · watches=src/a.ts${fields}\n> provenance: author=human · at=2027-01-01\n`
    const page = (n: number, line: string): string =>
      `---\nid: e-1000000${n}\nkind: rule\ntitle: Typed hand ${n}\nvalid_from: 2027-01-01\nauthor: human\nevidence: ['[[decisions]]']\nwatches: [src/a.ts]\n${line}\n---\n\nBody.\n`
    await fs.mkdir(path.join(memoryDir, 'pages'), { recursive: true })
    await fs.writeFile(
      path.join(memoryDir, 'decisions.md'),
      [
        entry(1, ' ·  Expires =  2027-01-31 '),
        entry(2, ' EXPIRES=2027-01-31'), // no middle dot: it is not on every keyboard
        entry(3, ' · expires=2027-02-30'),
        entry(4, ' · expires=soon'),
        entry(5, ' · expires=2027-01-31T10:00')
      ].join('\n')
    )
    await fs.writeFile(
      path.join(memoryDir, 'pages', 'rule-1.md'),
      page(1, 'Expires : "2027-01-31"')
    )
    await fs.writeFile(path.join(memoryDir, 'pages', 'rule-2.md'), page(2, 'expires: next week'))

    expect(await recalled(NOW)).toEqual(['Hand 3', 'Hand 4', 'Hand 5', 'Typed hand 2'])
    const [first, second] = parseEntries(await read('decisions.md'))
    expect(first!.meta.expires).toBe('2027-01-31')
    expect(second!.meta).toMatchObject({ watches: ['src/a.ts'], expires: '2027-01-31' })
    expect(parseTypedPage(page(3, 'Contradicts: E-0000000A'))!.fields.contradicts).toBe(
      'e-0000000a'
    )
    expect(parseTypedPage(page(3, 'contradicts: that one'))!.fields.contradicts).toBeUndefined()
  })
})

describe('today is the local calendar day', () => {
  const zone = process.env.TZ
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  it('turns at local midnight, east and west of UTC and across a daylight-saving change', () => {
    process.env.TZ = 'America/Sao_Paulo' // UTC-3: 23:30 on the 10th is already the 11th in UTC
    expect(localDate(Date.parse('2027-03-11T02:30:00Z'))).toBe('2027-03-10')
    expect(localDate(Date.parse('2027-03-11T03:00:00Z'))).toBe('2027-03-11')
    process.env.TZ = 'Asia/Tokyo'
    expect(localDate(Date.parse('2027-03-10T15:00:00Z'))).toBe('2027-03-11')
    process.env.TZ = 'America/New_York' // clocks jump from 02:00 to 03:00 on 2027-03-14
    expect(localDate(Date.parse('2027-03-14T04:59:59Z'))).toBe('2027-03-13')
    expect(localDate(Date.parse('2027-03-14T05:00:00Z'))).toBe('2027-03-14')
    expect(localDate(Date.parse('2027-03-15T03:59:59Z'))).toBe('2027-03-14')
    expect(localDate(Date.parse('2027-03-15T04:00:00Z'))).toBe('2027-03-15')
  })

  it('an entry is live on the day it expires and not on the next', () => {
    const entry = {
      meta: { id: 'e-00000001', expires: TODAY },
      title: 't',
      startLine: 1,
      endLine: 1
    }
    expect(isLive(entry, new Set(), TODAY)).toBe(true)
    expect(isLive(entry, new Set(), TOMORROW)).toBe(false)
  })
})

describe('chains around expiry and contradiction', () => {
  it('an expired entry can still be replaced, and an expired replacement revives nothing', async () => {
    const watches = ['src/a.ts']
    const old = await written('## Old way', { watches, expires: TODAY })
    // Replaced after it ran out.
    const next = await written('## New way', {
      watches,
      supersedes: old,
      expires: TOMORROW,
      now: at(11)
    })
    expect(await read('decisions.md')).toContain(`superseded_by=${next}`)
    expect(await recalled(at(11))).toEqual(['New way'])
    expect(await recalled(at(12))).toEqual([])
  })

  it('two that contradict each other are both live, and a later supersede keeps the line', async () => {
    const watches = ['src/a.ts']
    const one = await written('## Poll', { watches })
    const two = await written('## Never poll', { watches, contradicts: one })
    expect(await recalled(NOW)).toEqual(['Never poll', 'Poll'])
    await written('## Wake on events', { watches, supersedes: one })
    expect(await recalled(NOW)).toEqual(['Never poll', 'Wake on events'])
    const meta = parseEntries(await read('decisions.md')).find((e) => e.meta.id === two)!.meta
    expect(meta.contradicts).toBe(one)
  })
})

/**
 * The entry parser of `origin/main` at 266514f73, copied as it is: what an older Harnu does with a
 * line this one writes.
 */
function olderMeta(line: string): Record<string, unknown> | null {
  const ENTRY_PREFIX = '> entry:'
  const ID_RE = /^e-[0-9a-f]{8}$/
  const trimmed = line.trim()
  if (!trimmed.startsWith(ENTRY_PREFIX)) return null
  const [idPart, ...rest] = trimmed.slice(ENTRY_PREFIX.length).split('·')
  const id = idPart!.trim()
  if (!ID_RE.test(id)) return null
  const meta: Record<string, unknown> = { id }
  for (const part of rest) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const key = part.slice(0, eq).trim()
    const value = part.slice(eq + 1).trim()
    if (!value) continue
    if (key === 'valid_from') meta.validFrom = value
    else if (key === 'watches') meta.watches = value.split(',').filter(Boolean)
    else if (key === 'supersedes') meta.supersedes = value
    else if (key === 'superseded_by') meta.supersededBy = value
  }
  return meta
}

describe('the new fields at write time (AC-16)', () => {
  it('the new fields are checked and ignorable', async () => {
    // A memory that is not there yet stays not there.
    expect(await append('## x', { expires: '2027-02-30' })).toMatchObject({ ok: false })
    expect(await append('## x', { contradicts: 'e-deadbeef' })).toMatchObject({ ok: false })
    await expect(fs.stat(memoryDir)).rejects.toThrow()

    const standing = await written('## Standing', { watches: ['src/a.ts'] })
    const replaced = await written('## Replaced')
    await written('## Replacement', { supersedes: replaced })
    const before = await snapshot()

    const refused: [Record<string, unknown>, RegExp][] = [
      [{ expires: '2027-02-30' }, /YYYY-MM-DD/],
      [{ expires: '2027-03-31T18:00' }, /YYYY-MM-DD/],
      [{ expires: '31/03/2027' }, /YYYY-MM-DD/],
      [{ expires: '' }, /YYYY-MM-DD/],
      [{ expires: '2027-03-09' }, /past.*2027-03-10/],
      [{ contradicts: 'e-deadbeef' }, /no entry "e-deadbeef"/],
      [{ contradicts: replaced }, /replaced or retracted/],
      [{ contradicts: 'Standing' }, /one entry id/],
      // Its own id is one that no entry has yet.
      [{ contradicts: mintEntryId('## New', TODAY) }, /no entry/],
      [{ contradicts: standing, supersedes: standing }, /supersedes alone/]
    ]
    for (const [extra, detail] of refused) {
      const res = await append('## New', extra)
      expect(res, JSON.stringify(extra)).toMatchObject({ ok: false, error: 'BAD_ENTRY' })
      expect(res.ok ? '' : res.detail).toMatch(detail)
      const page = await append('New rule.', {
        page: 'pages/rule-x',
        title: 'New',
        evidence: ['[[decisions]]'],
        ...extra
      })
      expect(page, JSON.stringify(extra)).toMatchObject({ ok: false, error: 'BAD_ENTRY' })
    }
    for (const page of ['hot', 'sessions/2027-03-10-abcd1234']) {
      for (const extra of [{ expires: TODAY }, { contradicts: standing }]) {
        expect(await append('note', { page, ...extra })).toMatchObject({
          ok: false,
          error: 'BAD_ENTRY'
        })
      }
    }
    expect(await snapshot()).toEqual(before)

    // Written: on the entry line, and in a typed page's front matter.
    const id = await written('## Short lived', {
      watches: ['src/a.ts'],
      expires: '2027-03-31',
      contradicts: standing,
      supersedes: await written('## Base')
    })
    const line = (await read('decisions.md'))
      .split('\n')
      .find((l) => l.startsWith(`> entry: ${id}`))!
    expect(line).toContain(`valid_from=${TODAY} · expires=2027-03-31 · watches=src/a.ts`)
    expect(line).toContain(`contradicts=${standing} · supersedes=`)
    await typed('Rule with fields', { expires: '2027-03-31', contradicts: standing })
    expect(await read('pages/rule-rule-with-fields.md')).toContain(`expires: 2027-03-31\n`)
    expect(await read('pages/rule-rule-with-fields.md')).toContain(`contradicts: ${standing}\n`)

    // An older Harnu still reads the id and the chain, also after it is replaced.
    await written('## After', { supersedes: id })
    const after = (await read('decisions.md'))
      .split('\n')
      .find((l) => l.startsWith(`> entry: ${id}`))!
    expect(olderMeta(after)).toMatchObject({
      id,
      validFrom: TODAY,
      watches: ['src/a.ts'],
      supersedes: expect.stringMatching(/^e-/),
      supersededBy: expect.stringMatching(/^e-/)
    })
  })
})

describe('memory_append carries the fields', () => {
  const def = WIRED_TOOLS.find((t) => t.op === 'memory_append')!
  const catalog = MCP_TOOLS.find((t) => t.name === 'memory_append')!
  const tomorrow = (): string => localDate(Date.now() + 36 * 3_600_000)

  it('through the schema the SDK applies and the wired handler', async () => {
    const first = await written('## First')
    const args = catalog.inputSchema.parse({
      folder: repo,
      page: 'decisions',
      entry: '## Second',
      expires: tomorrow(),
      contradicts: first
    }) as Record<string, unknown>
    const res: CallToolResult = await def.handler!(args, {
      folder: repo,
      folders: [],
      denyFolders: [],
      bridge: undefined
    } as never)
    expect(res.isError).toBeFalsy()
    expect(await read('decisions.md')).toContain(`contradicts=${first}`)
    expect(await read('decisions.md')).toContain(`expires=${args.expires as string}`)
  })

  it('shows both on the confirm the operator approves', async () => {
    const first = await written('## First')
    const wires: ConfirmWire[] = []
    const confirm: ConfirmCore = createConfirmCore({
      send: (wire) => {
        wires.push(wire)
        return true
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
      isFocused: () => false
    })
    await registerMcpServer(() => null, {
      bridge: { dispatch: vi.fn(async () => ({})) } as never,
      confirm
    })
    _resetIdempotencyRegistry()
    await writeMcpAsk(true)
    const call = handleToolCall(def, {
      folder: repo,
      page: 'decisions',
      entry: '## Second',
      expires: '2099-01-31',
      contradicts: first
    })
    await vi.waitFor(() => expect(wires.length).toBe(1))
    confirm.rejectAll()
    await call
    await writeMcpAsk(false)
    expect(wires[0]!.prompt).toContain('Expires: 2099-01-31')
    expect(wires[0]!.prompt).toContain(`Contradicts: ${first} "First" (decisions)`)
  })
})
