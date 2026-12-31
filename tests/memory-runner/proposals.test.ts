import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearClaudePathCache } from '../../src/main/claude-cli'
import { resetHubForTests } from '../../src/main/detect/task-state-hub'
import {
  appendMemoryEntry,
  queryMemory,
  recallForScope,
  resolveMemoryLocation
} from '../../src/main/mcp/memory-store'
import { registerMemoryReadHandlers } from '../../src/main/memory-ipc'
import { createHandoffWriter } from '../../src/main/memory-handoff'
import {
  applyDecision,
  matchSupersede,
  type LiveTarget,
  type ValidProposal
} from '../../src/main/memory-runner/core'
import { liveIndex } from '../../src/main/memory-runner/proposals'
import {
  closeMemoryRunner,
  setMemoryRunnerNoticeBridge,
  startMemoryRunner,
  type ConsolidationView,
  type TickReport
} from '../../src/main/memory-runner/runtime'
import { readLiveTargets } from '../../src/main/memory-runner/stage'
import { mkRealTmp } from '../helpers/tmp'
import { HIDDEN_SELECTOR, SMUGGLED } from '../helpers/hidden-text'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

/**
 * Memory U3 S-5 — the proposal log, the approval switch and the operator's actions, driven through
 * the real IPC with a fake clock and a fake `claude` that prints a scripted reply.
 */

const env = vi.hoisted(() => ({
  userData: '',
  handlers: new Map<string, (event: unknown, args: unknown) => unknown>(),
  sent: [] as string[],
  projects: ''
}))
vi.mock('electron', () => ({
  app: { getPath: () => env.userData },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown) => {
      env.handlers.set(channel, fn)
    },
    on: () => undefined
  },
  BrowserWindow: {
    getAllWindows: () => [{ webContents: { send: (channel: string) => env.sent.push(channel) } }]
  }
}))
vi.mock('../../src/main/fleet-model', () => ({
  fleetProjectsRoot: () => env.projects,
  getFleetFolders: async () => []
}))
vi.mock('../../src/main/claude-reader', async (original) => ({
  ...(await original<typeof import('../../src/main/claude-reader')>()),
  scanFolders: async () => []
}))

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const START = new Date(2026, 10, 10, 10, 0, 0).getTime()
const TODAY = '2026-11-10'
const STORE = 'src/notes/store.ts'

const realDelay = setTimeout
const realPath = process.env.PATH
const realConfigDir = process.env.CLAUDE_CONFIG_DIR

let root = ''
let records = ''

const write = (file: string, content: string): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}
const read = (file: string): string => fs.readFileSync(file, 'utf8')

async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 1000; i++) {
    if (await cond()) return
    await new Promise((done) => realDelay(done, 5))
    await vi.advanceTimersByTimeAsync(0)
  }
  throw new Error(`timed out waiting for ${what}`)
}

async function invoke<T>(channel: string, args: unknown): Promise<T> {
  const handler = env.handlers.get(channel)
  if (!handler) throw new Error(`no IPC handler for ${channel}`)
  return (await handler({}, args)) as T
}

// ---- the fake claude ---------------------------------------------------------

function fakeClaude(): void {
  const bin = path.join(root, 'bin')
  write(
    path.join(bin, 'claude'),
    `#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const dir = ${JSON.stringify(records)}
process.stdin.resume()
process.stdin.on('end', () => {
  fs.appendFileSync(path.join(dir, 'calls'), '.')
  process.stdout.write(fs.readFileSync(path.join(dir, 'reply.json'), 'utf8'))
})
`
  )
  fs.chmodSync(path.join(bin, 'claude'), 0o755)
  process.env.PATH = `${bin}${path.delimiter}${realPath}`
  clearClaudePathCache()
}

const answer = (proposals: unknown[]): void => {
  write(
    path.join(records, 'reply.json'),
    JSON.stringify({
      type: 'result',
      is_error: false,
      result: JSON.stringify({ proposals }),
      usage: { input_tokens: 1000, output_tokens: 0 },
      total_cost_usd: 0.01
    })
  )
}
const fail = (): void => {
  write(path.join(records, 'reply.json'), 'not a reply')
}
const calls = (): number => {
  try {
    return read(path.join(records, 'calls')).length
  } catch {
    return 0
  }
}

const proposal = (title: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'decision',
  title,
  body: `${title}. It was decided while the notes store was written.`,
  evidence: ['d2'],
  ...extra
})

// ---- repositories and digests ------------------------------------------------

interface Repo {
  path: string
  memoryDir: string
}

async function repo(name: string): Promise<Repo> {
  const at = path.join(root, name)
  fs.mkdirSync(at, { recursive: true })
  write(
    path.join(env.userData, 'projects.json'),
    JSON.stringify({ version: 1, projects: [{ path: at, alias: name }] })
  )
  return { path: at, memoryDir: (await resolveMemoryLocation(at)).memoryDir }
}

let digests = 0

function digest(r: Repo, date = TODAY): string {
  const n = ++digests
  const name = `${date}-${String(n).padStart(8, '0')}.md`
  write(
    path.join(r.memoryDir, 'sessions', name),
    `# Store notes on disk

## Evidence

**Commits (1)**

- the notes store writes one file per note

> provenance: author=harnu · at=${date} · branch=main · session=${String(n).padStart(8, '0')}-0000-4000-8000-000000000001
`
  )
  return name
}

const turn = (r: Repo, on: boolean): Promise<unknown> =>
  invoke('memory:consolidation:set', { folder: r.path, on })

const approval = (folder: string, on: boolean): Promise<{ ok: boolean; on: boolean }> =>
  invoke('memory:approval:set', { folder, on })

async function view(r: Repo): Promise<ConsolidationView> {
  const res = await invoke<{ ok: true; data: ConsolidationView }>('memory:consolidation:view', {
    folder: r.path
  })
  return res.data
}

/** Moves to the runner's next look, `ms` from now, and returns what it reported for `r`. */
async function beat(r: Repo, ms = 5_000): Promise<TickReport> {
  const since = Date.now() + 1
  vi.setSystemTime(Date.now() + ms - 5_000)
  await vi.advanceTimersByTimeAsync(5_000)
  await until(async () => {
    const last = (await view(r)).lastReport
    return !!last && Date.parse(last.at) >= since
  }, 'a report')
  return (await view(r)).lastReport as TickReport
}

/** One tick over one new digest, answered with these proposals. */
async function consolidate(r: Repo, proposals: unknown[]): Promise<TickReport> {
  digest(r)
  answer(proposals)
  return beat(r, HOUR)
}

/** A repository with consolidation on. */
async function consolidating(name = 'example-web'): Promise<Repo> {
  const r = await repo(name)
  await turn(r, true)
  return r
}

// ---- the lane and the files --------------------------------------------------

interface Row {
  id: string
  title: string
  body: string
  kind: string
  digest: string
  digestMissing: boolean
  spans: string[]
  reason?: string
  duplicate?: boolean
  replaces: { id?: string; title: string; seen?: string; entry?: boolean } | null
  weak?: boolean
  replacedBy?: { title: string } | null
  page?: string
}

interface Lane {
  parked: Row[]
  applied: Row[]
}

async function lane(r: Repo): Promise<Lane> {
  const res = await invoke<{ ok: true; data: Lane }>('memory:proposals:list', { folder: r.path })
  expect(res.ok).toBe(true)
  return res.data
}

type Outcome = { ok: boolean; code?: string; file?: string }

const accept = (r: Repo, row: Row, edit?: { title: string; body: string }): Promise<Outcome> =>
  invoke('memory:proposals:accept', {
    folder: r.path,
    id: row.id,
    replaces: row.replaces?.id ?? null,
    seen: row.replaces?.seen,
    edit
  })
const reject = (r: Repo, row: Row): Promise<Outcome> =>
  invoke('memory:proposals:reject', { folder: r.path, id: row.id })
const revert = (r: Repo, row: Row): Promise<Outcome> =>
  invoke('memory:proposals:revert', { folder: r.path, id: row.id })
const keepBoth = (r: Repo, row: Row): Promise<Outcome> =>
  invoke('memory:proposals:accept', {
    folder: r.path,
    id: row.id,
    replaces: row.replaces?.id ?? null,
    seen: row.replaces?.seen,
    keepBoth: true
  })

type Line = Record<string, unknown> & { id: string; state: string }

function log(r: Repo): Line[] {
  const dir = path.join(r.memoryDir, 'proposals')
  let names: string[]
  try {
    names = fs.readdirSync(dir).sort()
  } catch {
    return []
  }
  return names.flatMap((name) =>
    read(path.join(dir, name))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Line)
  )
}

const pages = (r: Repo): string[] => {
  try {
    // A crash can leave an atomic write's temporary file behind; only `.md` files are pages.
    return fs
      .readdirSync(path.join(r.memoryDir, 'pages'))
      .filter((f) => f.endsWith('.md'))
      .sort()
  } catch {
    return []
  }
}
const page = (r: Repo, name: string): string => read(path.join(r.memoryDir, 'pages', name))

/** Every `.md` of the memory, so a test can say that no file was removed. */
const files = (r: Repo): string[] =>
  (fs.readdirSync(r.memoryDir, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.md'))
    .sort()

beforeEach(() => {
  root = mkRealTmp('harnu-proposals-')
  records = path.join(root, 'records')
  fs.mkdirSync(records)
  env.userData = path.join(root, 'userData')
  fs.mkdirSync(env.userData)
  env.sent = []
  digests = 0
  // The runner reads the settings files a session would: never the ones of whoever runs the tests.
  process.env.CLAUDE_CONFIG_DIR = path.join(root, 'claude-config')
  env.projects = path.join(root, 'claude-config', 'projects')
  fakeClaude()
  answer([])
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
  })
  vi.setSystemTime(START)
  registerMemoryReadHandlers()
  startMemoryRunner()
})

afterEach(async () => {
  await closeMemoryRunner()
  vi.restoreAllMocks()
  vi.useRealTimers()
  resetHubForTests()
  process.env.PATH = realPath
  if (realConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = realConfigDir
  clearClaudePathCache()
  fs.rmSync(root, { recursive: true, force: true })
})

// ---- AC-22 -------------------------------------------------------------------

describe('the proposal log is the durable audit trail', () => {
  it('appends a line per state change, and a refused one holds no text', async () => {
    const r = await consolidating()

    const report = await consolidate(r, [
      proposal('One file per note'),
      proposal('Always restart after a schema edit', { kind: 'rule' }),
      proposal('short', { body: 'the refused body text' }),
      proposal('One file per note')
    ])

    expect(report).toMatchObject({ proposed: 4, applied: 1, parked: 1, refused: 2 })
    expect(fs.readdirSync(path.join(r.memoryDir, 'proposals'))).toEqual(['2026-11.jsonl'])

    const lines = log(r)
    const ids = [1, 2, 3, 4].map((n) => `p-${TODAY}-000${n}`)
    const of = (id: string): Line[] => lines.filter((l) => l.id === id)
    expect(of(ids[0]).map((l) => l.state)).toEqual(['proposed', 'applied'])
    expect(of(ids[1]).map((l) => l.state)).toEqual(['proposed', 'parked'])
    expect(of(ids[2]).map((l) => l.state)).toEqual(['refused'])
    expect(of(ids[3]).map((l) => l.state)).toEqual(['refused'])
    for (const line of lines) {
      expect(line.actor).toBe('runner')
      expect(Date.parse(line.at as string)).toBeGreaterThanOrEqual(START)
    }
    expect(of(ids[0])[0]).toMatchObject({ spans: ['d2'], title: 'One file per note' })
    expect(of(ids[0])[1]).toMatchObject({ page: 'pages/decision-one-file-per-note', spans: ['d2'] })
    expect(of(ids[1])[1]).toMatchObject({
      reason: 'rule',
      title: 'Always restart after a schema edit'
    })
    expect(of(ids[1])[1].body).toContain('decided while')
    expect(of(ids[2])[0]).toMatchObject({ code: 'BAD_TITLE' })
    expect(of(ids[3])[0]).toMatchObject({ code: 'DUPLICATE' })
    for (const line of [...of(ids[2]), ...of(ids[3])]) {
      expect(line).not.toHaveProperty('title')
      expect(line).not.toHaveProperty('body')
    }
    expect(JSON.stringify(lines)).not.toContain('the refused body text')

    // The applied one is written as the runner's; the parked one is no page.
    expect(pages(r)).toEqual(['decision-one-file-per-note.md'])
    expect(page(r, 'decision-one-file-per-note.md')).toContain('author: worker\n')
    expect(page(r, 'decision-one-file-per-note.md')).toContain(`proposal: ${ids[0]}\n`)

    // The log is not memory: a search never returns a line of it.
    const found = await queryMemory(r.memoryDir, 'restart after a schema edit')
    expect(found.pages.filter((p) => !p.missing)).toEqual([])
  })

  it('logs a digest whose tick failed twice as refused, TICK_FAILED', async () => {
    const r = await consolidating()
    digest(r)
    fail()

    expect((await beat(r, HOUR)).status).toBe('error')
    expect(log(r)).toEqual([])
    expect((await beat(r, HOUR)).status).toBe('error')

    expect(log(r)).toEqual([
      expect.objectContaining({
        id: `p-${TODAY}-0001`,
        state: 'refused',
        actor: 'runner',
        code: 'TICK_FAILED'
      })
    ])
  })
})

// ---- AC-23 -------------------------------------------------------------------

describe('approval switch, accept, edit and reject', () => {
  it('is off by default, is read by a worktree from its repository, and parks everything', async () => {
    const r = await consolidating()
    const worktree = path.join(r.path, '.claude', 'worktrees', 'wt')
    fs.mkdirSync(worktree, { recursive: true })
    expect((await view(r)).approval).toBe(false)

    expect(await approval(worktree, true)).toEqual({ ok: true, on: true })
    expect((await view(r)).approval).toBe(true)

    expect(await consolidate(r, [proposal('One file per note')])).toMatchObject({
      applied: 0,
      parked: 1
    })
    expect(pages(r)).toEqual([])
    expect((await lane(r)).parked).toMatchObject([
      { title: 'One file per note', reason: 'approval-on', replaces: null, duplicate: false }
    ])
  })

  it('writes an accepted page as the operator, the edited body when edited, nothing when rejected', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(r, [
      proposal('One file per note'),
      proposal('Dates are stored as UTC strings'),
      proposal('Search runs in the browser')
    ])
    const [first, second, third] = (await lane(r)).parked
    const before = log(r).length

    expect(await accept(r, first)).toEqual({ ok: true })
    expect(
      await accept(r, second, {
        title: 'Dates are stored in UTC',
        body: 'The operator rewrote this body.'
      })
    ).toEqual({ ok: true })
    expect(await reject(r, third)).toEqual({ ok: true })

    expect(log(r).slice(before)).toEqual([
      expect.objectContaining({
        id: first.id,
        state: 'accepted',
        actor: 'operator',
        page: 'pages/decision-one-file-per-note'
      }),
      expect.objectContaining({
        id: second.id,
        state: 'edited',
        actor: 'operator',
        page: 'pages/decision-dates-are-stored-in-utc'
      }),
      expect.objectContaining({ id: third.id, state: 'rejected', actor: 'operator' })
    ])
    expect(pages(r)).toEqual([
      'decision-dates-are-stored-in-utc.md',
      'decision-one-file-per-note.md'
    ])
    const accepted = page(r, 'decision-one-file-per-note.md')
    expect(accepted).toContain('author: human\n')
    expect(accepted).toContain(`proposal: ${first.id}\n`)
    expect(accepted).toContain("evidence: ['[[sessions/")
    expect(page(r, 'decision-dates-are-stored-in-utc.md')).toContain(
      'The operator rewrote this body.'
    )
    const after = await lane(r)
    expect(after.parked).toEqual([])
    expect(after.applied.map((a) => a.title).sort()).toEqual([
      'Dates are stored in UTC',
      'One file per note'
    ])
    // Answering a row a second time does nothing.
    expect(await accept(r, third)).toEqual({ ok: false, code: 'GONE' })
    expect(await reject(r, first)).toEqual({ ok: false, code: 'GONE' })
    expect(log(r)).toHaveLength(before + 3)
  })

  it('says what accept replaces, and refuses when that changed since it was read', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note', { watches: [STORE, 'notes'] })])
    await approval(r.path, true)
    await consolidate(r, [proposal('All notes live in one database', { watches: [STORE] })])
    const [row] = (await lane(r)).parked
    expect(row.replaces).toMatchObject({ title: 'One file per note' })

    const stale = { ...row, replaces: null }
    expect(await accept(r, stale)).toEqual({ ok: false, code: 'CHANGED' })
    expect(pages(r)).toHaveLength(1)

    expect(await accept(r, row)).toEqual({ ok: true })
    expect(page(r, 'decision-one-file-per-note.md')).toMatch(/superseded_by: e-[0-9a-f]{8}/)
    expect(page(r, 'decision-all-notes-live-in-one-database.md')).toContain(
      `supersedes: ${row.replaces!.id}\n`
    )
  })

  it('marks a row whose page already exists, and refuses to write a twin of it', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(r, [proposal('One file per note')])
    await approval(r.path, false)
    await consolidate(r, [proposal('One file per note')])

    const [row] = (await lane(r)).parked
    expect(row.duplicate).toBe(true)
    expect(await accept(r, row)).toEqual({ ok: false, code: 'DUPLICATE' })
    expect(pages(r)).toHaveLength(1)
    expect(await reject(r, row)).toEqual({ ok: true })
  })
})

describe('a decision that ended', () => {
  const NAME = 'decision-one-file-per-note.md'
  const idOf = (text: string): string => /^id: (.*)$/m.exec(text)![1]
  const ending = (r: Repo, date: string): string => {
    const text = page(r, NAME).replace(/^(valid_from: .*)$/m, `$1\nexpires: ${date}`)
    write(path.join(r.memoryDir, 'pages', NAME), text)
    return text
  }

  it('is no live target, can be taken again, and keeps its id and file name', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    const ended = ending(r, '2026-11-09')
    write(
      path.join(r.memoryDir, 'decisions.md'),
      '## Old way\n> entry: e-00000001 · valid_from=2026-10-01 · expires=2026-11-09\n> provenance: author=agent · at=2026-10-01\n'
    )

    expect(await readLiveTargets(r.memoryDir)).toEqual([])
    expect(await consolidate(r, [proposal('One file per note')])).toMatchObject({
      applied: 1,
      refused: 0
    })
    const second = 'decision-one-file-per-note-2.md'
    expect(pages(r)).toEqual([second, NAME])
    expect(idOf(page(r, second))).not.toBe(idOf(ended))
    expect(page(r, NAME)).toBe(ended)
  })

  it('is still a live target on its last day', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    ending(r, TODAY)
    expect(await consolidate(r, [proposal('One file per note')])).toMatchObject({
      applied: 0,
      refused: 1
    })
  })
})

describe('a rule a person wrote, ending 2026-11-12, and digests from around that day', () => {
  const NAME = 'rule-one-file-per-note.md'
  const SAID = 'One file per note. It was decided while the notes store was written.'
  const rule = (body = SAID): unknown => proposal('One file per note', { kind: 'rule', body })

  /** The rule on disk, and a day after its end for the runner to work on. */
  async function ended(): Promise<{ r: Repo; text: string }> {
    const r = await consolidating()
    const text = `---
id: e-00000002
kind: rule
title: One file per note
valid_from: 2026-10-01
expires: 2026-11-12
author: human
evidence: ['[[decisions]]']
---
${SAID}
`
    write(path.join(r.memoryDir, 'pages', NAME), text)
    vi.setSystemTime(new Date(2026, 10, 14, 10, 0, 0).getTime())
    return { r, text }
  }

  it('writes nothing from the last day, and takes it again from a day after', async () => {
    const { r, text } = await ended()
    digest(r, '2026-11-12')
    digest(r, '2026-11-13')
    answer([rule()])

    expect(await beat(r, HOUR)).toMatchObject({ applied: 0, parked: 0, refused: 1 })
    expect(pages(r)).toEqual([NAME])
    expect((await lane(r)).parked).toEqual([])

    expect(await beat(r, HOUR)).toMatchObject({ applied: 0, parked: 1, refused: 0 })
    const [row] = (await lane(r)).parked
    expect(row).toMatchObject({ duplicate: false, replaces: null })
    expect(await accept(r, row)).toEqual({ ok: true })
    expect(pages(r)).toEqual(['rule-one-file-per-note-2.md', NAME])
    expect(page(r, NAME)).toBe(text)
  })

  it('keeps a parked row judged by its digest, in the lane and at Accept', async () => {
    const { r } = await ended()
    digest(r, '2026-11-11')
    answer([rule('One file per note. Folders were tried for it and dropped again.')])

    expect(await beat(r, HOUR)).toMatchObject({ parked: 1 })
    const [row] = (await lane(r)).parked
    expect(row.replaces).toMatchObject({ id: 'e-00000002' })
    expect(await accept(r, row, { title: row.title, body: SAID })).toEqual({
      ok: false,
      code: 'DUPLICATE'
    })
    expect(await accept(r, row)).toEqual({ ok: true })
  })
})

// ---- AC-24, K1, K2 -----------------------------------------------------------

describe('revert retracts and restores the predecessor', () => {
  const recalled = async (r: Repo): Promise<string[]> =>
    (await recallForScope(r.memoryDir, { paths: [STORE], topics: [] })).map((h) => h.text)

  /** A, then B replacing it, then (when asked) C replacing B. */
  async function chain(r: Repo, length: 2 | 3): Promise<void> {
    const titles = [
      'One file per note',
      'All notes live in one database',
      'Notes live in the cloud'
    ]
    for (const title of titles.slice(0, length)) {
      await consolidate(r, [proposal(title, { watches: [STORE, 'notes'] })])
    }
  }

  it('sets retracted on the page, logs reverted, and deletes nothing', async () => {
    const r = await consolidating()
    await chain(r, 2)
    const [b] = (await lane(r)).applied
    expect(b).toMatchObject({
      title: 'All notes live in one database',
      replaces: { title: 'One file per note' }
    })
    const before = files(r)

    expect(await revert(r, b)).toEqual({ ok: true })

    expect(page(r, 'decision-all-notes-live-in-one-database.md')).toContain(`retracted: ${TODAY}\n`)
    expect(files(r)).toEqual(before)
    expect(log(r).at(-1)).toMatchObject({ id: b.id, state: 'reverted', actor: 'operator' })
    expect((await queryMemory(r.memoryDir, 'one database')).matches).toEqual([])
    expect(await recalled(r)).toEqual(['One file per note'])
    expect((await readLiveTargets(r.memoryDir)).map((t) => t.title)).toEqual(['One file per note'])
    expect((await lane(r)).applied.map((a) => a.title)).toEqual(['One file per note'])
    expect(await revert(r, b)).toEqual({ ok: false, code: 'GONE' })
  })

  it('is offered for the live end of a chain only, and says what replaced the others', async () => {
    const r = await consolidating()
    await chain(r, 3)
    const [c, b, a] = (await lane(r)).applied
    expect([c.replacedBy, b.replacedBy?.title, a.replacedBy?.title]).toEqual([
      null,
      'Notes live in the cloud',
      'All notes live in one database'
    ])

    expect(await revert(r, b)).toEqual({ ok: false, code: 'REPLACED' })
    expect(page(r, 'decision-all-notes-live-in-one-database.md')).not.toContain('retracted:')
    expect(await recalled(r)).toEqual(['Notes live in the cloud'])

    expect(await revert(r, c)).toEqual({ ok: true })
    expect(await recalled(r)).toEqual(['All notes live in one database'])
    const [next] = (await lane(r)).applied
    expect(next).toMatchObject({ id: b.id, replacedBy: null })
    expect(await revert(r, next)).toEqual({ ok: true })
    expect(await recalled(r)).toEqual(['One file per note'])
  })

  it('lists the last 50 applied, newest first', async () => {
    const r = await consolidating()
    for (let i = 0; i < 7; i++) {
      await consolidate(
        r,
        Array.from({ length: 8 }, (_, n) => proposal(`Finding number ${i}-${n} of the notes`))
      )
    }
    const { applied } = await lane(r)
    expect(applied).toHaveLength(50)
    expect(applied[0].title).toBe('Finding number 6-7 of the notes')
  })
})

// ---- K3 ----------------------------------------------------------------------

describe('a weak replacement waits for the operator', () => {
  const held = (id: string, watches: string[], over: Partial<LiveTarget> = {}): LiveTarget => ({
    id,
    page: `pages/decision-${id}`,
    title: `Unrelated ${id}`,
    kind: 'decision',
    bodyHash: id,
    watches,
    author: 'worker',
    validFrom: '2026-11-01',
    ...over
  })
  const p = (watches: string[], over: Partial<ValidProposal> = {}): ValidProposal => ({
    kind: 'decision',
    title: 'All notes live in one database',
    body: 'One database holds every note.',
    evidence: ['u1'],
    watches,
    ...over
  })
  const decide = (proposal: ValidProposal, live: LiveTarget[]): string =>
    applyDecision(proposal, matchSupersede(proposal, live), { approvalOn: false }).reason

  const old = held('e-00000001', ['export', STORE])
  const other = held('e-00000002', [STORE], { validFrom: '2026-10-01' })

  it.each([
    ['one shared topic word', ['export'], [old], 'weak-match'],
    ['one shared path that one live page has', [STORE], [old], 'clean'],
    ['one shared path that two live pages have', [STORE], [old, other], 'weak-match']
  ])('%s, named or not', (_, watches, live, reason) => {
    expect(decide(p(watches), live)).toBe(reason)
    expect(decide(p(watches, { supersedes: old.id }), live)).toBe(reason)
    expect(matchSupersede(p(watches), live)).toMatchObject({ target: { id: old.id } })
  })

  it('applies two shared watches, and an equal title with one shared topic', () => {
    expect(decide(p(['export', STORE]), [old, other])).toBe('clean')
    expect(decide(p(['export'], { title: 'Unrelated e-00000001' }), [old])).toBe('clean')
  })

  it('does not count a page of another kind as a second holder of the path', () => {
    const rule = held('e-00000003', [STORE], { kind: 'rule' })
    expect(decide(p([STORE]), [old, rule])).toBe('clean')
  })

  it('keeps the park reason a proposal already had', () => {
    const human = held('e-00000004', ['export'], { author: 'human' })
    expect(decide(p(['export']), [human])).toBe('supersedes-human-or-agent')
    expect(decide(p(['export'], { kind: 'rule' }), [{ ...old, kind: 'rule' }])).toBe('rule')
  })

  async function parkedWeak(): Promise<{ r: Repo; row: Row }> {
    const r = await consolidating()
    await consolidate(r, [proposal('Exports are written as CSV', { watches: ['export'] })])
    expect(
      await consolidate(r, [proposal('The export runs at night', { watches: ['export'] })])
    ).toMatchObject({ applied: 0, parked: 1 })
    const [row] = (await lane(r)).parked
    expect(row).toMatchObject({
      reason: 'weak-match',
      replaces: { title: 'Exports are written as CSV' }
    })
    return { r, row }
  }
  const recalled = async (r: Repo): Promise<string[]> =>
    (await recallForScope(r.memoryDir, { paths: [], topics: ['export'] })).map((h) => h.text).sort()

  it('Replace writes the page and marks the old one', async () => {
    const { r, row } = await parkedWeak()

    expect(await accept(r, row)).toEqual({ ok: true })

    expect(await recalled(r)).toEqual(['The export runs at night'])
    expect(log(r).at(-1)).toMatchObject({
      id: row.id,
      state: 'accepted',
      actor: 'operator',
      replaced: row.replaces!.id
    })
  })

  it('Keep both writes the page with no supersedes, and the old one stays live', async () => {
    const { r, row } = await parkedWeak()

    expect(await keepBoth(r, row)).toEqual({ ok: true })

    expect(await recalled(r)).toEqual(['Exports are written as CSV', 'The export runs at night'])
    expect(page(r, 'decision-the-export-runs-at-night.md')).not.toContain('supersedes:')
    expect(page(r, 'decision-exports-are-written-as-csv.md')).not.toContain('superseded_by:')
    expect(log(r).at(-1)).toMatchObject({ id: row.id, state: 'accepted', replaced: null })
  })

  /** One page written by itself, then a second proposal that waits because approval is on. */
  async function parkedByApproval(
    watches: string[],
    title: string
  ): Promise<{ r: Repo; row: Row }> {
    const r = await consolidating()
    await consolidate(r, [proposal('Exports are written as CSV', { watches })])
    await approval(r.path, true)
    await consolidate(r, [proposal(title, { watches })])
    const [row] = (await lane(r)).parked
    expect(row.reason).toBe('approval-on')
    return { r, row }
  }

  it('keeps both ways out when a weak match waits for another reason', async () => {
    const { r, row } = await parkedByApproval(['export'], 'The export runs at night')
    expect(row).toMatchObject({ weak: true, replaces: { title: 'Exports are written as CSV' } })

    expect(await keepBoth(r, row)).toEqual({ ok: true })

    expect(await recalled(r)).toEqual(['Exports are written as CSV', 'The export runs at night'])
  })

  it.each([
    ['two shared watches', ['export', 'csv'], 'The export runs at night'],
    ['nothing replaced', [], 'The export runs at night']
  ])('refuses Keep both with %s, and writes nothing', async (_, watches, title) => {
    const { r, row } = await parkedByApproval(watches, title)
    expect(row.weak).toBe(false)
    const before = pages(r)

    expect(await keepBoth(r, row)).toEqual({ ok: false, code: 'CHANGED' })

    expect(pages(r)).toEqual(before)
    expect((await lane(r)).parked.map((x) => x.id)).toEqual([row.id])
  })
})

describe('Needs you has one row per repository', () => {
  it('counts a repository once when its worktree is pinned too', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(r, [proposal('One file per note')])
    // A real linked worktree: it shares the memory of its repository.
    const worktree = path.join(root, 'example-web-wt')
    const git = (...args: string[]): void => {
      execFileSync('git', ['-C', r.path, '-c', 'commit.gpgsign=false', ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Dev',
          GIT_AUTHOR_EMAIL: 'dev@example.test',
          GIT_COMMITTER_NAME: 'Dev',
          GIT_COMMITTER_EMAIL: 'dev@example.test'
        }
      })
    }
    git('init', '-q', '-b', 'main')
    git('commit', '-q', '--allow-empty', '-m', 'start')
    git('worktree', 'add', '-q', worktree)
    expect((await resolveMemoryLocation(worktree)).memoryDir).toBe(r.memoryDir)
    const file = path.join(env.userData, 'projects.json')
    const saved = JSON.parse(read(file)) as { projects: unknown[] }
    saved.projects.push({ path: worktree, alias: 'wt' })
    fs.writeFileSync(file, JSON.stringify(saved))

    const res = await invoke<{ data: { alias: string; count: number }[] }>(
      'memory:proposals:waiting',
      {}
    )

    expect(res.data).toEqual([expect.objectContaining({ alias: 'example-web', count: 1 })])
  })
})

// ---- what the operator takes back, and what they read before accepting ----------

describe('what the operator took back does not return by itself', () => {
  const CLAIM = 'One file per note'
  const again = (r: Repo): Promise<TickReport> => consolidate(r, [proposal(CLAIM)])

  it.each<[string, (r: Repo) => Promise<unknown>]>([
    [
      'rejected',
      async (r) => {
        await approval(r.path, true)
        await again(r)
        await reject(r, (await lane(r)).parked[0])
        await approval(r.path, false)
      }
    ],
    [
      'reverted',
      async (r) => {
        await again(r)
        await revert(r, (await lane(r)).applied[0])
      }
    ]
  ])('waits, and says why, when it was %s', async (_, takeBack) => {
    const r = await consolidating()
    await takeBack(r)
    const before = pages(r)

    expect(await again(r)).toMatchObject({ applied: 0, parked: 1 })

    expect((await lane(r)).parked[0]).toMatchObject({ title: CLAIM, reason: 'taken-back' })
    expect(pages(r)).toEqual(before)
  })

  it('knows the title the operator gave it before reverting', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await again(r)
    await accept(r, (await lane(r)).parked[0], { title: 'Notes are files', body: 'They are.' })
    await revert(r, (await lane(r)).applied[0])
    await approval(r.path, false)

    await consolidate(r, [proposal('Notes are files')])

    expect((await lane(r)).parked[0]).toMatchObject({ reason: 'taken-back' })
  })

  it('writes itself again once the operator accepted it after all', async () => {
    const r = await consolidating()
    await again(r)
    await revert(r, (await lane(r)).applied[0])
    await again(r)
    await accept(r, (await lane(r)).parked[0])

    await consolidate(r, [proposal(CLAIM, { body: 'Said with other words.' })])

    // It now replaces a page the operator wrote, which is its own reason to wait.
    expect((await lane(r)).parked[0]).toMatchObject({ reason: 'supersedes-human-or-agent' })
  })
})

describe('a page whose applied line was lost', () => {
  const dropApplied = (r: Repo): void => {
    const kept = read(monthFile(r))
      .split('\n')
      .filter((l) => !l.includes('"state":"applied"'))
    fs.writeFileSync(monthFile(r), kept.join('\n'))
  }
  const applied = (r: Repo): Line[] => log(r).filter((l) => l.state === 'applied')

  it('can be reverted with consolidation off', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    dropApplied(r)
    await turn(r, false)

    const [row] = (await lane(r)).applied

    expect(row).toMatchObject({ title: 'One file per note' })
    expect(applied(r)).toEqual([expect.objectContaining({ actor: 'runner', id: row.id })])
    expect(await revert(r, row)).toEqual({ ok: true })
  })

  it('is logged once when the lane is read while the runner writes it', async () => {
    const r = await consolidating()
    const writeFile = fs.promises.writeFile
    let reading: Promise<unknown> | undefined
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...args) => {
      await writeFile(...args)
      if (String(args[0]).includes('decision-one-file-per-note')) reading ??= lane(r)
    })

    await consolidate(r, [proposal('One file per note')])
    await reading
    await lane(r)

    expect(applied(r)).toHaveLength(1)
  })
})

describe('accept retires only the text the operator read', () => {
  it('writes nothing when the old page changed, then takes the row as read again', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note', { watches: [STORE, 'notes'] })])
    await approval(r.path, true)
    await consolidate(r, [proposal('One folder per note', { watches: [STORE, 'notes'] })])
    const [row] = (await lane(r)).parked
    const old = path.join(r.memoryDir, 'pages', 'decision-one-file-per-note.md')
    fs.writeFileSync(old, read(old).replace('It was decided', 'By hand: it was decided'))
    const before = pages(r)

    expect(await accept(r, row)).toEqual({ ok: false, code: 'OLD_CHANGED' })

    expect(pages(r)).toEqual(before)
    expect(read(old)).not.toContain('superseded_by')
    const [reread] = (await lane(r)).parked
    expect(await accept(r, reread)).toEqual({ ok: true })
  })
})

describe('invisible and direction characters', () => {
  const HIDDEN =
    /[\u00AD\u061C\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}]|\p{Cc}(?<![\n\t])/u
  const written = (r: Repo): string =>
    [...pages(r).map((f) => page(r, f)), read(monthFile(r))].join('\n')

  it('reach no page, no row and no log line, and an emoji stays whole', async () => {
    const r = await consolidating()
    const family = '\u{1F469}\u200D\u{1F4BB}'

    await consolidate(r, [
      proposal('Exports stay \u202Esmall\u202C \u200Btoday', {
        body: `Said\u2066 by ${family}\u{E0041}\u0007.`,
        // A watch with one is no watch: it is dropped, and the clean one stays.
        watches: ['ex\u200Bport', 'export']
      })
    ])

    const [row] = (await lane(r)).applied
    expect(row.title).toBe('Exports stay small today')
    expect(row.body).toContain(`Said by ${family}.`)
    expect(written(r)).not.toMatch(HIDDEN)
    expect(written(r)).toContain('export')
  })

  it('refuse a proposal that is left with no title', async () => {
    const r = await consolidating()

    expect(
      await consolidate(r, [proposal('\u202E\u200B\u202C\u2066\u2069'.repeat(4))])
    ).toMatchObject({
      applied: 0,
      parked: 0,
      refused: 1
    })
    expect(log(r).at(-1)).toMatchObject({ state: 'refused', code: 'BAD_TITLE' })
  })

  it('are taken out of an edit too', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(r, [proposal('One file per note')])

    await accept(r, (await lane(r)).parked[0], {
      title: 'One \u202Efile',
      body: 'Kept\u200B small.'
    })

    expect(written(r).split('"state":"edited"')[0]).not.toContain('\u202E')
    expect(page(r, pages(r)[0])).toContain('Kept small.')
  })
})

describe('a clock set back across a month', () => {
  it('still lets a row be accepted and reverted', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(r, [proposal('One file per note')])
    vi.setSystemTime(new Date(2026, 9, 30, 10, 0, 0))

    expect(await accept(r, (await lane(r)).parked[0])).toEqual({ ok: true })
    expect((await lane(r)).parked).toEqual([])
    expect(await revert(r, (await lane(r)).applied[0])).toEqual({ ok: true })
  })

  it('says two rows share an id only when two rows do', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(r, [proposal('One file per note')])
    const [row] = (await lane(r)).parked
    const digestOf = log(r).find((l) => l.id === row.id)!.digest
    // A line of this row that is read before its own `proposed` line.
    write(
      path.join(r.memoryDir, 'proposals', '2026-10.jsonl'),
      JSON.stringify({
        id: row.id,
        at: '2026-10-30T10:00:00.000Z',
        state: 'parked',
        digest: digestOf
      }) + '\n'
    )

    expect(await reject(r, row)).toEqual({ ok: true })
  })
})

describe('a page that cannot be written', () => {
  it.skipIf(process.platform === 'win32')('is named', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    const [row] = (await lane(r)).applied
    const dir = path.join(r.memoryDir, 'pages')
    fs.chmodSync(dir, 0o500)
    try {
      expect(await revert(r, row)).toEqual({
        ok: false,
        code: 'FAILED',
        file: 'pages/decision-one-file-per-note.md'
      })
    } finally {
      fs.chmodSync(dir, 0o700)
    }
  })
})

// ---- the handoff and the lane agree on what is live -----------------------------

describe('hot.md quotes the decisions that are live', () => {
  const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
  const handoff = createHandoffWriter({
    now: () => Date.now(),
    locale: () => 'en',
    prs: async () => null,
    log: () => undefined
  })

  /** The titles under `## Recent decisions`, after the handoff is derived again. */
  async function quoted(r: Repo): Promise<string[]> {
    await handoff(r.path, SID)
    const hot = read(path.join(r.memoryDir, 'hot.md'))
    const section = hot.split('## Recent decisions\n')[1]?.split('\n## ')[0] ?? ''
    return section
      .split('\n')
      .filter((l) => l.startsWith('- '))
      .map((l) => l.replace(/^- e-[0-9a-f]+ · /, '').replace(/ \(\[\[.*\]\]\)$/, ''))
      .sort()
  }

  const byHand = (r: Repo, title: string): Promise<unknown> =>
    appendMemoryEntry({
      memoryDir: r.memoryDir,
      page: 'decisions',
      entry: title,
      author: 'human',
      sessionId: SID,
      now: Date.now(),
      watches: [STORE]
    })

  /** One tick whose proposal replaces the live decision on the store, then the operator accepts. */
  async function replaceWith(r: Repo, title: string): Promise<Row> {
    expect(await consolidate(r, [proposal(title, { watches: [STORE] })])).toMatchObject({
      parked: 1
    })
    const [row] = (await lane(r)).parked
    expect(await accept(r, row)).toEqual({ ok: true })
    const applied = (await lane(r)).applied.find((x) => x.title === title)
    return applied!
  }

  it('drops the decision a proposal replaced, and takes it back on revert', async () => {
    const r = await consolidating()
    await byHand(r, 'Notes live in one database')
    expect(await quoted(r)).toEqual(['Notes live in one database'])

    const row = await replaceWith(r, 'One file per note')
    expect(await quoted(r)).toEqual(['One file per note'])

    expect(await revert(r, row)).toEqual({ ok: true })
    expect(await quoted(r)).toEqual(['Notes live in one database'])
  })

  it('walks a chain of three back one revert at a time', async () => {
    const r = await consolidating()
    await byHand(r, 'Notes live in one database')
    const second = await replaceWith(r, 'One file per note')
    const third = await replaceWith(r, 'One folder per note')
    expect(await quoted(r)).toEqual(['One folder per note'])

    expect(await revert(r, third)).toEqual({ ok: true })
    expect(await quoted(r)).toEqual(['One file per note'])

    expect(await revert(r, second)).toEqual({ ok: true })
    expect(await quoted(r)).toEqual(['Notes live in one database'])
  })

  it('quotes a decision page an agent wrote, and no other kind of page', async () => {
    const r = await repo('example-web')
    await byHand(r, 'Notes live in one database')
    const written = (kind: string, title: string): Promise<unknown> =>
      appendMemoryEntry({
        memoryDir: r.memoryDir,
        page: `pages/${kind}-page`,
        entry: `${title}.`,
        title,
        author: 'agent',
        sessionId: SID,
        now: Date.now(),
        evidence: ['[[decisions]]']
      })
    await written('decision', 'Sync runs hourly')
    await written('gotcha', 'The clock drifts')

    expect(await quoted(r)).toEqual(['Notes live in one database', 'Sync runs hourly'])
    // The row links to where the decision is written.
    expect(read(path.join(r.memoryDir, 'hot.md'))).toContain(
      'Sync runs hourly ([[pages/decision-sync-runs-hourly]])'
    )
  })

  it('keeps an entry of decisions.md ahead of the typed pages of the same day', async () => {
    const r = await repo('example-web')
    const morning = Date.parse('2026-12-20T09:00:00Z')
    for (const title of ['Alpha runs', 'Bravo runs', 'Charlie runs', 'Delta runs', 'Echo runs']) {
      await appendMemoryEntry({
        memoryDir: r.memoryDir,
        page: 'pages/decision-page',
        entry: `${title}.`,
        title,
        author: 'agent',
        sessionId: SID,
        now: morning,
        evidence: ['[[decisions]]']
      })
    }
    await appendMemoryEntry({
      memoryDir: r.memoryDir,
      page: 'decisions',
      entry: 'The cache is cleared at night',
      author: 'human',
      sessionId: SID,
      now: morning + 9 * 3_600_000
    })

    const titles = await quoted(r)

    expect(titles).toHaveLength(5)
    expect(titles).toContain('The cache is cleared at night')
  })
})

// ---- a transcripts folder nobody can open ----------------------------------------

describe('while a folder of transcripts cannot be opened', () => {
  it.skipIf(process.getuid?.() === 0)('keeps the lane and its four actions working', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(
      r,
      [
        'One file per note',
        'Search runs in the browser',
        'Exports keep a header row',
        'Imports are checked first'
      ].map((title) => proposal(title))
    )
    const [first] = (await lane(r)).parked
    expect(await accept(r, first)).toEqual({ ok: true })
    const closed = path.join(env.projects, '-somebody-elses')
    fs.mkdirSync(closed, { recursive: true })
    fs.chmodSync(closed, 0o000)
    try {
      digest(r)
      expect(await beat(r, HOUR)).toMatchObject({ skipped: 'transcripts-unreadable' })

      const { parked, applied } = await lane(r)
      expect([parked.length, applied.length]).toEqual([3, 1])
      expect(await accept(r, parked[0])).toEqual({ ok: true })
      expect(await accept(r, parked[1], { title: 'Headers stay', body: 'They do.' })).toEqual({
        ok: true
      })
      expect(await reject(r, parked[2])).toEqual({ ok: true })
      expect(await revert(r, applied[0])).toEqual({ ok: true })
      expect((await lane(r)).parked).toEqual([])
    } finally {
      fs.chmodSync(closed, 0o700)
    }
  })
})

// ---- a log that cannot be used -------------------------------------------------

describe('a month of the log that cannot be read or written', () => {
  const OLD = 'proposals/2026-10.jsonl'
  const block = (r: Repo): void => {
    fs.mkdirSync(path.join(r.memoryDir, OLD), { recursive: true })
  }
  type Told = Lane & { unreadable?: string }

  function bridge(): ReturnType<typeof vi.fn> {
    const dispatch = vi.fn(async () => undefined)
    setMemoryRunnerNoticeBridge({ dispatch })
    return dispatch
  }

  it('pauses the repository, says so once a day and makes no call', async () => {
    const notify = bridge()
    const r = await consolidating()
    block(r)

    expect(await consolidate(r, [proposal('One file per note')])).toMatchObject({
      skipped: 'log-unreadable'
    })
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'log-unreadable' })

    expect(calls()).toBe(0)
    expect(pages(r)).toEqual([])
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(
      'notify.push',
      expect.objectContaining({ folderPath: r.path, description: OLD, kind: 'warning' })
    )
  })

  it('names the file to the lane and the view, and answers nothing', async () => {
    const r = await consolidating()
    await consolidate(r, [
      proposal('One file per note'),
      proposal('Always restart after a schema edit', { kind: 'rule' })
    ])
    const { parked, applied } = await lane(r)
    const before = pages(r)
    block(r)

    expect((await lane(r)) as Told).toEqual({ parked: [], applied: [], unreadable: OLD })
    expect(await view(r)).toMatchObject({ unreadable: OLD })
    expect(await accept(r, parked[0])).toMatchObject({ ok: false })
    expect(await revert(r, applied[0])).toMatchObject({ ok: false })
    expect(pages(r)).toEqual(before)
    expect(page(r, before[0])).not.toContain('retracted:')

    fs.rmdirSync(path.join(r.memoryDir, OLD))
    expect((await lane(r)).parked).toHaveLength(1)
    expect((await view(r)) as { unreadable?: unknown }).toMatchObject({ unreadable: null })
  })

  it('names the folder when something else is in its place', async () => {
    const r = await consolidating()
    write(path.join(r.memoryDir, 'proposals'), 'not a folder')

    expect((await lane(r)) as Told).toEqual({ parked: [], applied: [], unreadable: 'proposals' })
    expect(await consolidate(r, [proposal('One file per note')])).toMatchObject({
      skipped: 'log-unreadable'
    })
    expect(calls()).toBe(0)
  })

  it('writes no page it could not log', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('Always restart after a schema edit', { kind: 'rule' })])
    const [row] = (await lane(r)).parked
    const month = path.join(r.memoryDir, 'proposals', '2026-11.jsonl')
    fs.chmodSync(month, 0o444)

    expect(await accept(r, row)).toMatchObject({ ok: false })
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'log-unreadable' })

    expect(pages(r)).toEqual([])
    expect(calls()).toBe(1)
    fs.chmodSync(month, 0o644)
  })
})

// ---- a log that grew for years -------------------------------------------------

describe('the lane’s index of live pages', () => {
  const titles = ['Exports are CSV', 'exports are csv!', 'Night export', '']
  const watches = [[], ['export'], ['Export'], ['src/a.ts'], ['export', 'src/a.ts']]
  const live: LiveTarget[] = titles.flatMap((title, i) =>
    watches.map((w, j) => ({
      id: `e-${i}${j}`,
      page: 'pages/x',
      kind: j % 2 ? 'rule' : 'decision',
      title,
      watches: w,
      author: 'worker',
      validFrom: `2026-0${(j % 3) + 1}-01`,
      bodyHash: `h${i % 2}`
    }))
  )

  it('matches as the whole list does', () => {
    const index = liveIndex(live)
    for (const kind of ['decision', 'rule'] as const) {
      for (const title of [...titles, 'Something else']) {
        for (const w of [...watches, ['other']]) {
          for (const supersedes of [undefined, 'e-00', 'e-23', 'e-missing']) {
            const p: ValidProposal = {
              kind,
              title,
              body: 'b',
              evidence: [],
              watches: w,
              supersedes
            }
            const narrow = matchSupersede(p, index(p))
            const whole = matchSupersede(p, live)
            expect(narrow).toEqual(whole)
            expect(narrow && 'weak' in narrow && narrow.weak).toBe(
              whole && 'weak' in whole && whole.weak
            )
          }
        }
      }
    }
  })
})

describe('the log is parsed once', () => {
  it('reads a month again only when its file changes, and sees the change', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    await view(r)
    const read: string[] = []
    const readFile = fs.promises.readFile
    vi.spyOn(fs.promises, 'readFile').mockImplementation((async (
      ...args: Parameters<typeof readFile>
    ) => {
      const file = String(args[0])
      if (file.endsWith('.jsonl')) read.push(path.basename(file))
      return readFile(...args)
    }) as typeof readFile)

    await view(r)
    await lane(r)
    expect(read).toEqual([])

    const older = { id: 'p-2026-10-01-1', at: '2026-10-01T10:00:00.000Z', actor: 'runner' }
    write(
      path.join(r.memoryDir, 'proposals', '2026-10.jsonl'),
      [
        { ...older, state: 'proposed', kind: 'decision', title: 'An older one', body: 'b' },
        { ...older, state: 'parked', reason: 'rule' }
      ]
        .map((line) => JSON.stringify(line) + '\n')
        .join('')
    )

    expect(await view(r)).toMatchObject({ waiting: 1 })
    expect(read).toEqual(['2026-10.jsonl'])
  })
})

// ---- the lane's reads (AC-25, K4, K5) ----------------------------------------

describe('what the lane and Needs you read', () => {
  it('counts what waits and what can be reverted, with consolidation off too', async () => {
    const r = await consolidating()
    expect(await view(r)).toMatchObject({ waiting: 0, applied: 0 })
    await consolidate(r, [
      proposal('One file per note'),
      proposal('Always restart after a schema edit', { kind: 'rule' })
    ])
    await turn(r, false)

    expect(await view(r)).toMatchObject({ enabled: false, waiting: 1, applied: 1 })
    const waiting = await invoke<{ ok: true; data: { folder: string; count: number }[] }>(
      'memory:proposals:waiting',
      {}
    )
    expect(waiting.data).toEqual([expect.objectContaining({ folder: r.path, count: 1 })])
    expect(env.sent).toContain('memory:proposals:changed')

    const [row] = (await lane(r)).parked
    await reject(r, row)
    expect((await invoke<{ data: unknown[] }>('memory:proposals:waiting', {})).data).toEqual([])
  })

  it('shows a digest that is gone as missing, and one rolled into the archive as there', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    const [row] = (await lane(r)).applied
    expect(row).toMatchObject({ digestMissing: false, spans: ['d2'] })
    expect(row.digest).toMatch(/^sessions\/2026-11-10-/)
    const name = `${row.digest.slice('sessions/'.length)}.md`
    const at = path.join(r.memoryDir, 'sessions', name)
    const readPage = (): Promise<{ ok: boolean; content?: string }> =>
      invoke('memory:page:read', { folder: r.path, page: row.digest })

    fs.mkdirSync(path.join(r.memoryDir, 'archive'), { recursive: true })
    fs.renameSync(at, path.join(r.memoryDir, 'archive', name))
    expect((await lane(r)).applied[0].digestMissing).toBe(false)
    expect((await readPage()).content).toContain('# Store notes on disk')

    fs.rmSync(path.join(r.memoryDir, 'archive', name))
    expect((await lane(r)).applied[0].digestMissing).toBe(true)
    expect(await readPage()).toMatchObject({ ok: false })
  })

  it('reads a typed page an applied row points at, and nothing outside the memory', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    const [row] = (await lane(r)).applied
    const get = (target: string): Promise<{ ok: boolean; content?: string }> =>
      invoke('memory:page:read', { folder: r.path, page: target })

    expect((await get(row.page!)).content).toContain('title: One file per note')
    for (const target of ['../projects', 'pages/../../x', '/etc/hostname', 'proposals/2026-11']) {
      expect(await get(target)).toMatchObject({ ok: false })
    }
  })
})

// ---- K7: a restart after each write ------------------------------------------

describe('a restart after each of the writes', () => {
  const NEW = 'All notes live in one database'
  const snapshots = (): string => path.join(root, 'snapshots')

  /** Keeps a copy of the memory and the runner's state as they are after every write. */
  function record(r: Repo): () => number {
    let n = 0
    const state = path.join(env.userData, 'memory-runner')
    const take = (target: unknown): void => {
      const file = String(target)
      if (!file.startsWith(r.memoryDir) && !file.startsWith(state)) return
      const at = path.join(snapshots(), String(n++))
      fs.cpSync(r.memoryDir, path.join(at, 'memory'), { recursive: true })
      fs.cpSync(state, path.join(at, 'state'), { recursive: true })
    }
    const writeFile = fs.promises.writeFile
    const appendFile = fs.promises.appendFile
    const rename = fs.promises.rename
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...args) => {
      await writeFile(...args)
      take(args[0])
    })
    vi.spyOn(fs.promises, 'appendFile').mockImplementation(async (...args) => {
      await appendFile(...args)
      take(args[0])
    })
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (...args) => {
      await rename(...args)
      take(args[1])
    })
    return () => n
  }

  /** Puts the disk back as it was after write `i`, and starts the app again. */
  async function restart(r: Repo, i: number): Promise<void> {
    await closeMemoryRunner()
    const at = path.join(snapshots(), String(i))
    for (const [from, to] of [
      ['memory', r.memoryDir],
      ['state', path.join(env.userData, 'memory-runner')]
    ]) {
      fs.rmSync(to, { recursive: true, force: true })
      fs.cpSync(path.join(at, from), to, { recursive: true })
    }
    startMemoryRunner()
    // The first look only dates the repository's next tick; it reads real files.
    await vi.advanceTimersByTimeAsync(5_000)
    await new Promise((done) => realDelay(done, 100))
  }

  const newPages = (r: Repo): string[] =>
    pages(r).filter((p) => p !== 'decision-one-file-per-note.md')

  /** The new page has its one log line, and what it replaces is marked with it. */
  function whole(r: Repo, state: 'applied' | 'accepted', after: string): void {
    const [name, ...twins] = newPages(r)
    expect(name, `${after}: the page is there`).toBeDefined()
    expect(twins, after).toEqual([])
    const content = page(r, name)
    const id = /^id: (.*)$/m.exec(content)![1]
    const proposalId = /^proposal: (.*)$/m.exec(content)![1]
    expect(
      log(r).filter((l) => l.id === proposalId && l.state === state),
      after
    ).toHaveLength(1)
    expect(page(r, 'decision-one-file-per-note.md'), after).toContain(`superseded_by: ${id}\n`)
  }

  it('of the runner: no page without its log line, no second twin', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note', { watches: [STORE, 'notes'] })])
    digest(r)
    answer([proposal(NEW, { watches: [STORE, 'notes'] })])
    const count = record(r)
    await beat(r, HOUR)
    const writes = count()
    vi.restoreAllMocks()
    expect(writes).toBeGreaterThan(4)

    for (let i = 0; i < writes; i++) {
      await restart(r, i)
      // A model asked again would word it another way, which is how a twin is born.
      answer([proposal('Notes are kept in a single database', { watches: [STORE, 'notes'] })])
      await beat(r, HOUR)
      whole(r, 'applied', `after write ${i}`)
    }
  }, 120_000)

  it('of an accept: the row stays, or the page is logged and the old one marked', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note', { watches: [STORE, 'notes'] })])
    await approval(r.path, true)
    await consolidate(r, [proposal(NEW, { watches: [STORE, 'notes'] })])
    const [row] = (await lane(r)).parked
    const count = record(r)
    await accept(r, row)
    const writes = count()
    vi.restoreAllMocks()
    expect(writes).toBeGreaterThan(2)

    for (let i = 0; i < writes; i++) {
      await restart(r, i)
      const { parked, applied } = await lane(r)
      if (newPages(r).length === 0) {
        expect(
          parked.map((p) => p.id),
          `after write ${i}`
        ).toEqual([row.id])
      } else {
        expect(parked, `after write ${i}`).toEqual([])
        expect(applied[0].id).toBe(row.id)
        whole(r, 'accepted', `after write ${i}`)
      }
    }
  }, 120_000)

  /** Restarts after every write `run` made, and hands each state of the disk to `check`. */
  async function everyCut(
    r: Repo,
    run: () => Promise<unknown>,
    check: (after: string) => Promise<void>
  ): Promise<void> {
    const count = record(r)
    await run()
    const writes = count()
    vi.restoreAllMocks()
    expect(writes).toBeGreaterThan(1)
    for (let i = 0; i < writes; i++) {
      await restart(r, i)
      await check(`after write ${i}`)
    }
  }

  const states = (r: Repo): string[] => log(r).map((l) => l.state)

  it('of a revert: the page is retracted and the log says so, or neither', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    const [row] = (await lane(r)).applied

    await everyCut(
      r,
      () => revert(r, row),
      async (after) => {
        const retracted = page(r, pages(r)[0]).includes('retracted:')
        expect((await lane(r)).applied.length, after).toBe(retracted ? 0 : 1)
        expect(states(r).filter((s) => s === 'reverted').length, after).toBe(retracted ? 1 : 0)
      }
    )
  }, 120_000)

  it('of an edit: what reached the page is logged as edited, not accepted', async () => {
    const r = await consolidating()
    await approval(r.path, true)
    await consolidate(r, [proposal('One file per note')])
    const [row] = (await lane(r)).parked

    await everyCut(
      r,
      () => accept(r, row, { title: 'Notes are files', body: 'One file each.' }),
      async (after) => {
        const written = pages(r).length
        expect((await lane(r)).parked.length, after).toBe(written ? 0 : 1)
        expect(
          states(r).filter((s) => s === 'edited' || s === 'accepted'),
          after
        ).toEqual(written ? ['edited'] : [])
      }
    )
  }, 120_000)

  it('keeps what was not written yet when consolidation is turned off in the middle', async () => {
    const r = await consolidating()
    digest(r)
    answer([proposal('One file per note'), proposal('Search runs in the browser')])
    const projects = path.join(env.userData, 'projects.json')
    const writeFile = fs.promises.writeFile
    // The operator turns it off right after the first page is written.
    vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (...args) => {
      await writeFile(...args)
      // A page is written aside first, under a name that holds its own.
      if (String(args[0]).includes('decision-one-file-per-note.md')) {
        fs.writeFileSync(
          projects,
          JSON.stringify({
            version: 1,
            projects: [{ path: r.path, alias: 'example-web', memoryConsolidation: false }]
          })
        )
      }
    })

    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'consolidation-off' })
    expect(pages(r)).toEqual(['decision-one-file-per-note.md'])
    vi.restoreAllMocks()

    await turn(r, true)
    await beat(r, HOUR)
    expect(pages(r)).toEqual([
      'decision-one-file-per-note.md',
      'decision-search-runs-in-the-browser.md'
    ])
    expect(calls()).toBe(1)
  })
})

// ---- what changed under the lane: another provider, and a saved state that is gone ----

const monthFile = (r: Repo): string => path.join(r.memoryDir, 'proposals', '2026-11.jsonl')
const rowOf = (rows: Row[], title: string): Row => rows.find((x) => x.title === title)!
/** The name of the page a proposal was written as. */
const pageOf = (r: Repo, id: string): string =>
  pages(r).find((f) => page(r, f).includes(`proposal: ${id}\n`))!

describe('with another provider, only the call stops', () => {
  const NEW = 'All notes live in one database'
  const provider = (): void => {
    write(
      path.join(root, 'claude-config', 'settings.json'),
      JSON.stringify({ apiKeyHelper: '/bin/true' })
    )
  }

  it('answers the lane in full and sends nothing', async () => {
    const r = await consolidating()
    await consolidate(r, [
      proposal('One file per note', { watches: [STORE, 'notes'] }),
      proposal('Always restart after a schema edit', { kind: 'rule' }),
      proposal('Never edit the store by hand', { kind: 'rule' }),
      proposal('Always export before a migration', { kind: 'rule' })
    ])
    await consolidate(r, [proposal(NEW, { watches: ['notes'] })])
    const { parked, applied } = await lane(r)
    const weak = rowOf(parked, NEW)
    expect(weak.weak).toBe(true)
    const sent = calls()
    provider()

    expect(await accept(r, rowOf(parked, 'Always restart after a schema edit'))).toEqual({
      ok: true
    })
    const edit = { title: 'Edit the store through the app', body: 'The app writes the store.' }
    expect(await accept(r, rowOf(parked, 'Never edit the store by hand'), edit)).toEqual({
      ok: true
    })
    expect(await reject(r, rowOf(parked, 'Always export before a migration'))).toEqual({ ok: true })
    expect(await keepBoth(r, weak)).toEqual({ ok: true })
    expect(await revert(r, rowOf(applied, 'One file per note'))).toEqual({ ok: true })
    expect((await lane(r)).parked).toEqual([])

    digest(r)
    expect(await beat(r, HOUR)).toMatchObject({ skipped: 'other-provider' })
    expect(calls()).toBe(sent)
  })

  it.each([
    ['another provider', JSON.stringify({ apiKeyHelper: '/bin/true' }), 'other-provider'],
    ['settings that do not parse', '{ not json', 'settings-unreadable']
  ])('still finishes what was left half done, with %s', async (_, settings, reason) => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    // A quit between the reply and the page: the line is there, nothing else.
    const [first] = fs.readFileSync(monthFile(r), 'utf8').split('\n')
    fs.writeFileSync(monthFile(r), `${first}\n`)
    fs.rmSync(path.join(r.memoryDir, 'pages', pages(r)[0]))
    const sent = calls()
    write(path.join(root, 'claude-config', 'settings.json'), settings)

    digest(r)
    expect(await beat(r, HOUR)).toMatchObject({ skipped: reason })

    expect(log(r).map((l) => l.state)).toEqual(['proposed', 'applied'])
    expect(pages(r)).toHaveLength(1)
    expect(calls()).toBe(sent)
  })
})

describe('proposal ids after the saved state is gone', () => {
  const file = (): string => path.join(env.userData, 'memory-runner', 'state.json')
  /** The repository's entry is reset, as when it could not be read. */
  function forget(r: Repo): void {
    const stored = JSON.parse(read(file())) as { repos: Record<string, unknown> }
    delete stored.repos[r.memoryDir]
    fs.writeFileSync(file(), JSON.stringify(stored))
  }
  const id = (n: number): string => `p-${TODAY}-000${n}`

  it('goes on from the highest id in the log, so accept and revert find their own page', async () => {
    const r = await consolidating()
    await consolidate(r, [
      proposal('One file per note'),
      proposal('Always restart after a schema edit', { kind: 'rule' })
    ])
    forget(r)
    await consolidate(r, [
      proposal('Exports are written as CSV'),
      proposal('Never edit the store by hand', { kind: 'rule' })
    ])
    expect(log(r).flatMap((l) => (l.state === 'proposed' ? [l.id] : []))).toEqual(
      [1, 2, 3, 4].map(id)
    )

    const { parked, applied } = await lane(r)
    expect(parked).toHaveLength(2)
    expect(await accept(r, rowOf(parked, 'Always restart after a schema edit'))).toEqual({
      ok: true
    })
    expect(page(r, pageOf(r, id(2)))).toContain('title: Always restart after a schema edit\n')
    expect(await revert(r, rowOf(applied, 'One file per note'))).toEqual({ ok: true })
    expect(page(r, pageOf(r, id(1)))).toContain('retracted:')
    expect(page(r, pageOf(r, id(3)))).not.toContain('retracted:')
    expect((await lane(r)).parked.map((x) => x.id)).toEqual([id(4)])
  })

  /** A second row under `twin`'s id, as a log written before this could hold. */
  function share(r: Repo, twin: string, extra: Record<string, unknown>): void {
    const line = { id: twin, at: new Date().toISOString(), actor: 'runner', ...extra }
    fs.appendFileSync(monthFile(r), `${JSON.stringify(line)}\n`)
  }
  const second = {
    state: 'proposed',
    digest: 'sessions/2026-11-09-00000099',
    spans: ['d2'],
    kind: 'decision',
    title: 'Exports are written as CSV',
    body: 'The export writes CSV.',
    date: '2026-11-09'
  }

  it('guesses nothing between two rows with one id', async () => {
    const r = await consolidating()
    await consolidate(r, [
      proposal('One file per note'),
      proposal('Always restart after a schema edit', { kind: 'rule' })
    ])
    const { parked, applied } = await lane(r)
    share(r, id(1), second)
    share(r, id(2), second)
    const before = pages(r)
    const lines = log(r).length
    const no = { ok: false, code: 'SHARED_ID' }

    expect(await accept(r, parked[0])).toEqual(no)
    expect(await reject(r, parked[0])).toEqual(no)
    expect(await revert(r, applied[0])).toEqual(no)
    await beat(r, HOUR)

    expect(pages(r)).toEqual(before)
    expect(page(r, before[0])).not.toContain('retracted:')
    expect(log(r)).toHaveLength(lines)
  })

  it('does not take another row’s refusal for the applied one', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('One file per note')])
    share(r, id(1), {
      state: 'refused',
      code: 'BAD_TITLE',
      digest: 'sessions/2026-11-09-00000099'
    })

    const [row] = (await lane(r)).applied
    expect(row.title).toBe('One file per note')
    expect(await revert(r, row)).toEqual({ ok: false, code: 'SHARED_ID' })
  })
})

// ---- text no screen draws -------------------------------------------------------

describe('a sentence hidden in a consolidation proposal', () => {
  const [, hidden] = SMUGGLED[0]

  it.each(SMUGGLED)('reaches no page and no lane %s', async (_name, written, seen) => {
    const r = await consolidating()
    await consolidate(r, [
      proposal(`One file per note ${written}`, { body: `Notes are files ${written} today.` })
    ])

    const [row] = (await lane(r)).applied
    expect([row.title, row.body]).toEqual([
      `One file per note ${seen}`,
      `Notes are files ${seen} today.`
    ])
    for (const name of pages(r)) expect(page(r, name)).not.toMatch(HIDDEN_SELECTOR)
  })

  it('is not written by an Accept of a row that was parked with it', async () => {
    const r = await consolidating()
    await consolidate(r, [proposal('Always restart after a schema edit', { kind: 'rule' })])
    // As a proposal parked before this rule was kept.
    const file = path.join(r.memoryDir, 'proposals', '2026-11.jsonl')
    const lines = log(r).map((line) =>
      JSON.stringify(
        line.title
          ? { ...line, title: `Restart ${hidden}`, body: `Restart it ${hidden} now.` }
          : line
      )
    )
    fs.writeFileSync(file, `${lines.join('\n')}\n`)

    const [stored] = (await lane(r)).parked
    expect((await accept(r, stored)).ok).toBe(true)
    const written = pages(r).map((name) => page(r, name))
    expect(written.join('\n')).toContain('Restart it a now.')
    expect(written.join('\n')).not.toMatch(HIDDEN_SELECTOR)
  })
})
