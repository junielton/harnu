/**
 * Memory safe store S-9 (spec docs/specs/2026-12-29-memory-safe-store/spec.md, AC-19): every place
 * that hands an agent a decision says when that decision is flagged. Invented memories in real git
 * repositories under a tmp dir and a fake home; the real checks, handlers, handoff writer, boot
 * answerer and brief.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({
  userDataDir: '',
  repo: '',
  denied: false,
  /** While set, the checks' `git log` does not answer. */
  hold: null as Promise<void> | null,
  /** Set once the held `git log` has been asked for. */
  asked: false
}))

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
  readUserProjects: async (): Promise<unknown> => ({
    projects: [{ path: h.repo, ...(h.denied ? { agentDenied: true } : {}) }]
  })
}))
vi.mock('../src/main/spawn-runner', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/spawn-runner')>()
  return {
    ...real,
    runFile: (file: string, args: string[], opts: object) => {
      if (!h.hold || !args.includes('--diff-filter=DR')) return real.runFile(file, args, opts)
      h.asked = true
      return h.hold.then(() => real.runFile(file, args, opts))
    }
  }
})

import { handleToolCall } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { dismissMemoryFlag, memoryChecks } from '../src/main/memory-checks'
import {
  appendMemoryEntry,
  queryMemory,
  readMemoryDefault,
  recallForScope
} from '../src/main/mcp/memory-store'
import { windowPage } from '../src/main/mcp/memory-window-core'
import { renderEntryMeta, type EntryMeta } from '../src/main/mcp/memory-entries'
import { renderTypedPage } from '../src/main/mcp/memory-pages-core'
import { MEMORY_READ_MAX_BYTES, memoryDirFor, renderProvenance } from '../src/main/mcp/memory-core'
import { narrowVerbText, type Scope } from '../src/main/mcp/scope'
import {
  BOOT_BLOCK_MAX_CHARS,
  checkMarks,
  markDecisionRows,
  renderBootBlock
} from '../src/main/mcp/handoff-core'
import { createHandoffWriter } from '../src/main/memory-handoff'
import { createSessionStartInjection } from '../src/main/handoff-injection'
import { agentBrief, BRIEF_MAX_CHARS } from '../src/main/handoff-brief'
import {
  configureSessionRecords,
  noteSessionStarted,
  resetSessionRecordsForTest
} from '../src/main/session-records'
import { mkRealTmp } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
/** A day every commit below is made on, and a later one the answers are asked on. */
const WHEN = '2027-01-20T12:00:00Z'
const NOW = new Date(2027, 2, 15, 12).getTime()

const GONE = 'e-aaaaaaaa'
const CLASH_A = 'e-bbbbbbbb'
const CLASH_B = 'e-cccccccc'
const FINE = 'e-dddddddd'
const GOTCHA = 'e-eeeeeeee'
const HIDDEN = 'e-0badf00d'

const GONE_DETAIL = 'src/old.ts was deleted on 2027-01-20'
const CLASH_DETAIL = `${CLASH_A} and ${CLASH_B}: one says it contradicts the other`

const dirs: string[] = []
let repo: string
let memoryDir: string

beforeAll(() => {
  h.userDataDir = mkRealTmp('flags-ud-')
  dirs.push(h.userDataDir)
})
beforeEach(async () => {
  repo = mkRealTmp('flags-repo-')
  dirs.push(repo)
  h.repo = repo
  h.denied = false
  h.hold = null
  memoryDir = memoryDirFor(repo)
  resetSessionRecordsForTest()
  await configureSessionRecords(h.userDataDir)
  await noteSessionStarted(SID, 'spawned', { reader: true, capped: true })
})
afterEach(() => {
  h.hold = null
})
afterAll(async () => {
  await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })))
})

// ---- Fixtures ----------------------------------------------------------------

function git(...args: string[]): void {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith('GIT_') || name.startsWith('GIT_CONFIG')
    )
  )
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: repo, env: { ...env, GIT_AUTHOR_DATE: WHEN, GIT_COMMITTER_DATE: WHEN }, stdio: 'ignore' }
  )
}

async function file(rel: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(repo, rel)), { recursive: true })
  await fs.writeFile(path.join(repo, rel), content)
}

interface Seed {
  id: string
  title: string
  meta?: Partial<EntryMeta>
}

const block = ({ id, title, meta }: Seed): string =>
  `## ${title}\n\nBecause it holds.\n\n` +
  `${renderEntryMeta({ validFrom: '2027-01-01', ...meta, id })}\n` +
  `${renderProvenance({ author: 'agent', at: '2027-01-01' })}\n`

const decisionsPage = (...seeds: Seed[]): Promise<void> =>
  file(
    '.harnu/memory/decisions.md',
    `# Decisions\n> one per entry\n\n${seeds.map(block).join('\n')}`
  )

const gotcha = (name: string, id: string, meta: Record<string, unknown>): Promise<void> =>
  file(
    `.harnu/memory/${name}.md`,
    renderTypedPage(
      {
        id,
        kind: 'gotcha',
        title: 'The widget loads late',
        valid_from: '2027-01-01',
        author: 'agent',
        evidence: [],
        ...meta
      },
      'Wait for the widget.\n'
    )
  )

const SEEDS = {
  gone: {
    id: GONE,
    title: 'Widgets keep the old loader',
    meta: { watches: ['src/old.ts', 'widgets'] }
  },
  clashA: { id: CLASH_A, title: 'Widgets sit on the left', meta: { watches: ['widgets'] } },
  clashB: {
    id: CLASH_B,
    title: 'Panels open on the right',
    meta: { watches: ['widgets'], contradicts: CLASH_A }
  },
  fine: { id: FINE, title: 'Widget names are short', meta: { watches: ['widgets', 'src/a.ts'] } }
}

/** A repository where `src/old.ts` was deleted, on a branch that changed `src/a.ts`. */
async function initRepo(): Promise<void> {
  git('init', '-q', '-b', 'main')
  await file('.gitignore', '.harnu/\n')
  await file('src/a.ts', 'export const a = 1\n')
  await file('src/old.ts', 'export const old = 1\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'start')
  git('rm', '-q', 'src/old.ts')
  git('commit', '-q', '-m', 'drop')
  git('checkout', '-q', '-b', 'card/widgets')
}

/** The flagged memory: one decision whose code is gone, two that clash, one clean, one gotcha. */
async function flagged(): Promise<void> {
  await initRepo()
  await decisionsPage(SEEDS.gone, SEEDS.clashA, SEEDS.clashB, SEEDS.fine)
  // `widgets` as well, so the brief picks it.
  await gotcha('pages/gotcha-late', GOTCHA, { watches: ['src/old.ts', 'widgets'] })
  await warm()
}

/** A memory with nothing to flag. */
async function clean(): Promise<void> {
  await initRepo()
  await decisionsPage(SEEDS.clashA, SEEDS.fine)
  await gotcha('pages/gotcha-late', GOTCHA, { watches: ['src/a.ts'] })
  await warm()
}

/** The checks have answered, git included, before anything is read. */
const warm = async (): Promise<void> => {
  await memoryChecks(memoryDir, repo)
}

// ---- Calls -------------------------------------------------------------------

const handler = (op: string): NonNullable<(typeof WIRED_TOOLS)[number]['handler']> =>
  WIRED_TOOLS.find((t) => t.op === op)!.handler!

type Role = 'reader' | 'worker' | 'verifier' | 'observer'

const callerOf = (role: Role): unknown => ({
  kind: 'scoped',
  scope: {
    role,
    sessionId: SID,
    folder: repo,
    ...(role === 'reader' || role === 'observer'
      ? {}
      : { missionId: 'mnt-aaaaaaaa', stepId: 'stp-1', memory: true })
  }
})

async function call(op: string, args: Record<string, unknown>, role?: Role): Promise<string> {
  const res: CallToolResult = await handler(op)({ folder: repo, ...args }, {
    folder: repo,
    folders: [],
    denyFolders: [],
    bridge: undefined,
    ...(role ? { caller: callerOf(role) } : {})
  } as never)
  const first = res.content[0]
  if (!first || first.type !== 'text') throw new Error('expected text content')
  return first.text
}

interface Flag {
  entryId: string
  kind: string
  detail: string
  other?: string
}

const readPage = async (page: string, role?: Role, extra: object = {}): Promise<string> =>
  call('memory_read', { page, ...extra }, role)
const flagsOf = (text: string): Flag[] => (JSON.parse(text) as { flags?: Flag[] }).flags ?? []
const matchesOf = async (
  query: string,
  extra: object = {},
  role?: Role
): Promise<
  Array<{ page: string; text: string; flags?: Flag[]; supersededBy?: { flags?: Flag[] } }>
> =>
  (JSON.parse(await call('memory_query', { query, ...extra }, role)) as { matches: never[] })
    .matches

const created = (): Promise<string> =>
  call('mission_create', {
    title: 'Widgets',
    doneWhen: 'Every widget is placed and named',
    steps: [{ title: 'Place the widgets', criteria: [{ text: 'Every widget is placed' }] }],
    sessionId: SID
  })

const derive = (): Promise<unknown> =>
  createHandoffWriter({ now: () => NOW, locale: () => 'en', prs: async () => null, log: () => {} })(
    repo,
    SID
  )

async function booted(): Promise<string> {
  const answer = createSessionStartInjection({
    enabled: async () => true,
    pendingWrite: () => undefined,
    snapshot: () => undefined,
    sessions: async () => [],
    globalBlock: async () => '',
    now: () => NOW
  })
  const given = await answer({ source: 'startup', cwd: repo, session_id: SID }, undefined as never)
  return given?.context ?? ''
}

const brief = (): Promise<string> => agentBrief({ cwd: repo, sessionId: SID })

/** The line of a text that names an entry id. */
const lineOf = (text: string, id: string): string =>
  text.split('\n').find((l) => l.includes(id) && l.startsWith('- ')) ?? ''

// ---- AC-19 -------------------------------------------------------------------

describe('flags where decisions are taken up', () => {
  it('a window of decisions carries the flags of the entries it holds', async () => {
    await flagged()
    expect(flagsOf(await readPage('decisions'))).toEqual([
      { entryId: GONE, kind: 'code-gone', detail: GONE_DETAIL },
      { entryId: CLASH_A, kind: 'clash', detail: CLASH_DETAIL, other: CLASH_B },
      { entryId: CLASH_B, kind: 'clash', detail: CLASH_DETAIL, other: CLASH_A }
    ])
    // The last entry alone is clean: its window says nothing.
    const content = await fs.readFile(path.join(memoryDir, 'decisions.md'), 'utf8')
    const from = content.split('\n').findIndex((l) => l === `## ${SEEDS.fine.title}`) + 1
    expect(await readPage('decisions', undefined, { from_line: from })).not.toContain('"flags"')
  })

  it('a window of a typed page carries its flags, whatever lines it holds', async () => {
    await flagged()
    const expected = [{ entryId: GOTCHA, kind: 'code-gone', detail: GONE_DETAIL }]
    expect(flagsOf(await readPage('pages/gotcha-late'))).toEqual(expected)
    expect(flagsOf(await readPage('pages/gotcha-late', undefined, { from_line: 3 }))).toEqual(
      expected
    )
  })

  it('a query match inside a flagged entry carries its flags, and no other does', async () => {
    await flagged()
    const matches = await matchesOf('widget')
    const of = (text: string): Flag[] | undefined =>
      matches.find((m) => m.text.includes(text))?.flags
    expect(of('keep the old loader')).toEqual([
      { entryId: GONE, kind: 'code-gone', detail: GONE_DETAIL }
    ])
    expect(of('sit on the left')).toEqual([
      { entryId: CLASH_A, kind: 'clash', detail: CLASH_DETAIL, other: CLASH_B }
    ])
    expect(of('Widget names are short')).toBeUndefined()
    expect(of('loads late')).toEqual([{ entryId: GOTCHA, kind: 'code-gone', detail: GONE_DETAIL }])
  })

  it('the entry a match names as its successor carries its own flags', async () => {
    await initRepo()
    await decisionsPage(
      { id: FINE, title: 'Gadgets stay red', meta: { supersededBy: GONE } },
      SEEDS.gone
    )
    await warm()
    const stale = (await matchesOf('gadgets stay red'))[0]
    expect(stale.flags).toBeUndefined()
    expect(stale.supersededBy?.flags).toEqual([
      { entryId: GONE, kind: 'code-gone', detail: GONE_DETAIL }
    ])
  })

  it('a recalled entry carries its flags', async () => {
    await flagged()
    const { recall } = JSON.parse(await created()) as {
      recall: Array<{ text: string; flags?: Flag[] }>
    }
    const of = (text: string): Flag[] | undefined => recall.find((r) => r.text === text)?.flags
    expect(of(SEEDS.gone.title)).toEqual([
      { entryId: GONE, kind: 'code-gone', detail: GONE_DETAIL }
    ])
    expect(of(SEEDS.fine.title)).toBeUndefined()
    expect(recall.map((r) => r.text)).toContain(SEEDS.fine.title)
  })

  it('a decision line of the boot handoff ends in its kinds, inside the fence', async () => {
    await flagged()
    await derive()
    const context = await booted()
    expect(lineOf(context, GONE)).toMatch(/\(\[\[decisions\]\]\) \(check: code-gone\)$/)
    expect(lineOf(context, CLASH_A)).toMatch(/ \(check: clash\)$/)
    expect(lineOf(context, FINE)).toMatch(/\(\[\[decisions\]\]\)$/)
    // Only the kind: no sentence, no other entry.
    expect(context).not.toContain('was deleted on')
    expect(context.indexOf('(check:')).toBeGreaterThan(context.indexOf('<harnu-handoff>'))
    expect(context.lastIndexOf('(check:')).toBeLessThan(context.indexOf('</harnu-handoff>'))
    // The page on disk is not marked: a flag can go away.
    expect(await fs.readFile(path.join(memoryDir, 'hot.md'), 'utf8')).not.toContain('(check:')
  })

  it('hot.md read through memory_read ends its decision lines the same way', async () => {
    await flagged()
    await derive()
    const paged = JSON.parse(await readPage('hot')) as { content: string }
    expect(lineOf(paged.content, GONE)).toMatch(/ \(check: code-gone\)$/)
    const whole = JSON.parse(await call('memory_read', {})) as { memory: { hot: string } }
    expect(lineOf(whole.memory.hot, GONE)).toMatch(/ \(check: code-gone\)$/)
  })

  it('a decision line of the agent brief ends in its kinds', async () => {
    await flagged()
    const text = await brief()
    expect(text).toContain(`(decisions · ${GONE}) (check: code-gone)\n`)
    expect(text).toContain(`(decisions · ${CLASH_A}) (check: clash)\n`)
    expect(text).toContain(`(pages/gotcha-late · ${GOTCHA}) (check: code-gone)`)
    expect(text).toContain(`(decisions · ${FINE})\n`)
    expect(text).not.toContain('was deleted on')
  })

  it('an end date and a mark share one row, and the row still ends', () => {
    const row = `- ${GONE} · Old loader ([[decisions]]) · expires=2027-03-20`
    const boot = (today: string): string =>
      renderBootBlock({
        sessionId: SID,
        source: 'startup',
        cwd: repo,
        today,
        hot: `# H\n\n## Recent decisions\n\n${row}\n\n## Notes\n\nkept\n`,
        checks: new Map([[GONE, 'code-gone, clash']])
      })
    expect(boot('2027-03-20')).toContain(`${row} (check: code-gone, clash)\n`)
    expect(boot('2027-03-21')).not.toContain(GONE)
  })

  it('a mark never cuts the handoff: with no room for it, the row goes without', () => {
    const row = `- ${GONE} · Old loader ([[decisions]])`
    const render = (filler: number, checks?: Map<string, string>): string =>
      renderBootBlock({
        sessionId: SID,
        source: 'startup',
        cwd: repo,
        today: '2027-03-15',
        hot: `# H\n\n## Recent decisions\n\n${row}\n\n## Notes\n\n${'x'.repeat(filler)}\nlast line`,
        checks
      })
    const marks = new Map([[GONE, 'code-gone']])
    // As long as a page can be and still be given whole.
    const fill = BOOT_BLOCK_MAX_CHARS - render(0).length
    expect(render(fill).length).toBe(BOOT_BLOCK_MAX_CHARS)
    expect(render(fill, marks)).toBe(render(fill))
    expect(render(fill - 30, marks)).toContain(`${row} (check: code-gone)\n`)
    expect(render(fill - 30, marks)).toContain('last line')
  })

  it('a mark never costs the brief an entry', async () => {
    await initRepo()
    const long = (id: string, pad: number): Seed => ({
      id,
      title: `Loader ${'y'.repeat(pad)}`,
      meta: { watches: ['src/old.ts', 'widgets'] }
    })
    await decisionsPage(long(GONE, 10))
    await warm()
    const short = await brief()
    expect(short).toContain('(check: code-gone)')
    // The entry that fills the brief to its last character stays, whole and unmarked.
    const spare = BRIEF_MAX_CHARS - short.length + ' (check: code-gone)'.length
    await decisionsPage(long(GONE, 10 + spare))
    await warm()
    const full = await brief()
    expect(full).toContain(`Loader ${'y'.repeat(10 + spare)}`)
    expect(full).not.toContain('(check:')
    expect(full.length).toBe(BRIEF_MAX_CHARS)
  })

  it('a dismissed flag leaves every answer', async () => {
    await flagged()
    for (const flag of await memoryChecks(memoryDir, repo)) {
      await dismissMemoryFlag(memoryDir, flag)
    }
    await derive()
    for (const text of [
      await readPage('decisions'),
      await readPage('pages/gotcha-late'),
      await call('memory_query', { query: 'widget' }),
      await created()
    ]) {
      expect(text).not.toContain('"flags"')
    }
    for (const text of [await booted(), await brief(), await readPage('hot')]) {
      expect(text).toContain(GONE)
      expect(text).not.toContain('(check:')
    }
  })

  it('a read does not wait for git, and a later one has the flags', async () => {
    await initRepo()
    // Git is needed for the deleted path; the clash needs none.
    await decisionsPage(SEEDS.gone, SEEDS.clashA, SEEDS.clashB)
    let release!: () => void
    h.hold = new Promise<void>((resolve) => (release = resolve))
    // Were the read to wait for git, the checks would give up after 5 s and hand it the clash.
    expect(await readPage('decisions')).not.toContain('"flags"')
    release()
    h.hold = null
    await warm()
    expect(flagsOf(await readPage('decisions')).map((f) => f.kind)).toEqual([
      'code-gone',
      'clash',
      'clash'
    ])
  })

  it('memory_read says what each kind means and how to fix it', () => {
    const said = MCP_TOOLS.find((t) => t.name === 'memory_read')!.description
    for (const word of ['`flags`', '`expired`', '`code-gone`', '`clash`', '`supersedes`']) {
      expect(said).toContain(word)
    }
  })
})

// ---- Clean memory -------------------------------------------------------------

describe('over a clean memory every answer is what it was', () => {
  it('a read, a query and a recall', async () => {
    await clean()
    for (const page of ['decisions', 'pages/gotcha-late']) {
      const content = await fs.readFile(path.join(memoryDir, `${page}.md`), 'utf8')
      expect(await readPage(page)).toBe(
        JSON.stringify({ ok: true, page, ...windowPage(page, content, {}) })
      )
    }
    const found = await call('memory_query', { query: 'widget', prompts: false })
    const direct = await queryMemory(memoryDir, 'widget', {
      globalRoot: path.join(process.env.HOME!, '.harnu', 'global')
    })
    expect(found).toBe(JSON.stringify({ ok: true, query: 'widget', ...direct }))
    const { recall } = JSON.parse(await created()) as { recall: unknown }
    expect(JSON.stringify(recall)).toBe(
      JSON.stringify(await recallForScope(memoryDir, { paths: [], topics: ['Widgets'] }))
    )
  })

  it('a boot handoff, a hot read and a brief', async () => {
    await clean()
    await derive()
    const hot = await fs.readFile(path.join(memoryDir, 'hot.md'), 'utf8')
    const context = await booted()
    expect(context).toContain(
      renderBootBlock({
        sessionId: SID,
        source: 'startup',
        cwd: repo,
        today: '2027-03-15',
        hot
      }).split('<harnu-handoff>')[1]
    )
    expect(context).not.toContain('(check:')
    expect(await readPage('hot')).toBe(
      JSON.stringify({ ok: true, page: 'hot', ...windowPage('hot', hot, {}) })
    )
    expect(await call('memory_read', {})).toContain(
      JSON.stringify((await readMemoryDefault(memoryDir, undefined, NOW))!.memory.hot)
    )
    const text = await brief()
    expect(text).toContain(`(decisions · ${FINE})\n`)
    expect(text).not.toContain('(check:')
  })
})

// ---- Who may read -------------------------------------------------------------

describe('a flag never tells of an entry the caller may not read', () => {
  /** A typed page that is only a link: a durable-only session may not read what it points to. */
  async function hidden(seeds: Seed[]): Promise<void> {
    await initRepo()
    await decisionsPage(...seeds)
    await gotcha('private/kept', HIDDEN, { watches: ['widgets'], contradicts: CLASH_A })
    await fs.mkdir(path.join(memoryDir, 'pages'), { recursive: true })
    await fs.symlink('../private/kept.md', path.join(memoryDir, 'pages', 'gotcha-kept.md'))
    await warm()
  }

  it.each(['reader', 'worker', 'verifier'] as const)('a %s', async (role) => {
    await hidden([SEEDS.clashA, SEEDS.fine])
    // The full server reads the linked page, so the fixture does flag.
    expect(flagsOf(await readPage('decisions')).map((f) => f.other)).toEqual([HIDDEN])
    expect((await matchesOf('sit on the left'))[0].flags?.[0].other).toBe(HIDDEN)

    const content = await fs.readFile(path.join(memoryDir, 'decisions.md'), 'utf8')
    expect(await readPage('decisions', role)).toBe(
      JSON.stringify({ ok: true, page: 'decisions', ...windowPage('decisions', content, {}) })
    )
    const answer = await call('memory_query', { query: 'widget' }, role)
    expect(answer).not.toContain('"flags"')
    expect(answer).not.toContain(HIDDEN)
    const text = await brief()
    expect(text).toContain(CLASH_A)
    expect(text).not.toContain('(check:')
  })

  it('a reader keeps the flags of what it may read, and no count of what it may not', async () => {
    const against = ['1', '2', '3', '4', '5'].map((n) => ({
      id: `e-1111111${n}`,
      title: `Widgets sit elsewhere ${n}`,
      meta: { contradicts: CLASH_A }
    }))
    await hidden([SEEDS.clashA, ...against, SEEDS.gone])
    const full = flagsOf(await readPage('decisions')).filter((f) => f.entryId === CLASH_A)
    expect(full[4].detail).toContain('(and 1 more)')

    const narrow = flagsOf(await readPage('decisions', 'reader'))
    expect(narrow.filter((f) => f.entryId === CLASH_A)).toHaveLength(5)
    expect(narrow.filter((f) => f.entryId === GONE).map((f) => f.kind)).toEqual(['code-gone'])
    expect(JSON.stringify(narrow)).not.toContain(HIDDEN)
    expect(JSON.stringify(narrow)).not.toContain('more)')
  })

  it('an observe run reads every page, and so every flag', async () => {
    await hidden([SEEDS.clashA])
    expect(flagsOf(await readPage('decisions', 'observer')).map((f) => f.other)).toEqual([HIDDEN])
  })

  it('a search of the global memory alone has no flag', async () => {
    await flagged()
    await fs.mkdir(path.join(process.env.HOME!, '.harnu', 'global', 'rules'), { recursive: true })
    await fs.writeFile(
      path.join(process.env.HOME!, '.harnu', 'global', 'rules', 'widgets.md'),
      '---\nkind: rule\ntitle: Widgets everywhere\norigin: repo-0a1b2c3d\npromoted_at: 2027-01-01\n---\n\nwidget rule\n'
    )
    const answer = await call('memory_query', { query: 'widget', scope: 'global' })
    expect(answer).toContain('global/rules/widgets')
    expect(answer).not.toContain('"flags"')
    expect(answer).not.toContain(GONE)
  })

  it('a blocked folder gets no brief and no read', async () => {
    await flagged()
    h.denied = true
    expect(await brief()).toBe('')
    for (const [name, args] of [
      ['memory_read', { folder: repo, page: 'decisions' }],
      ['memory_query', { folder: repo, query: 'widget' }]
    ] as const) {
      const res = await handleToolCall(
        MCP_TOOLS.find((t) => t.name === name)!,
        args
      )
      const text = JSON.stringify(res.content)
      expect(text).toContain('FOLDER_NOT_ALLOWED')
      expect(text).not.toContain(GONE)
    }
  })
})

// ---- The closing list of the check ---------------------------------------------

const MARK = ' (check: code-gone)'
const marksIn = (text: string): number => text.split('(check:').length - 1
const handoffRow = (id: string): string => `- ${id} · Widgets keep the old loader ([[decisions]])`

describe('the limits hold with several flagged entries', () => {
  it('a window that starts or ends on an edge line of a flagged entry carries its flag', async () => {
    await flagged()
    const gone = (await memoryChecks(memoryDir, repo)).find((f) => f.entryId === GONE)!
    const ids = async (extra: object): Promise<string[]> =>
      flagsOf(await readPage('decisions', undefined, extra)).map((f) => f.entryId)
    expect(await ids({ from_line: gone.endLine })).toContain(GONE)
    expect(await ids({ from_line: gone.endLine + 1 })).not.toContain(GONE)
    expect(await ids({ before_line: gone.startLine + 1 })).toEqual([GONE])
  })

  it('the page-less read stays within its bytes', async () => {
    await flagged()
    const rows = Array.from({ length: 150 }, () => handoffRow(GONE)).join('\n')
    await file('.harnu/memory/hot.md', `# Hot\n\n${rows}\n`)
    for (let i = 0; i < 80; i++) {
      await file(
        `.harnu/memory/roadmap/card-${i}.md`,
        `---\nid: T${i}\ntitle: ${'A long card title '.repeat(6)}${i}\nstatus: in-progress\n---\n\nBody.\n`
      )
    }
    const text = await call('memory_read', {})
    expect(text).toContain('cardsOmitted')
    expect(text).toContain(MARK)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(MEMORY_READ_MAX_BYTES)
  })

  it('a hot window stays within max_chars', async () => {
    await flagged()
    const page = `# Hot\n\n${[GONE, GONE, GONE].map(handoffRow).join('\n')}\n${'x'.repeat(600)}\n`
    await file('.harnu/memory/hot.md', page)
    const content = async (max: number): Promise<string> =>
      (JSON.parse(await readPage('hot', undefined, { max_chars: max })) as { content: string })
        .content
    expect(await content(page.length)).toBe(windowPage('hot', page, {}).content)
    const one = await content(page.length + MARK.length)
    expect(marksIn(one)).toBe(1)
    expect(one.length).toBeLessThanOrEqual(page.length + MARK.length)
  })

  it('two flagged rows of a handoff share the room of one mark', () => {
    const page = [GONE, CLASH_A].map(handoffRow).join('\n')
    const marks = new Map([
      [GONE, 'code-gone'],
      [CLASH_A, 'code-gone']
    ])
    expect(markDecisionRows(page, marks, page.length + MARK.length)).toBe(
      `${handoffRow(GONE)}${MARK}\n${handoffRow(CLASH_A)}`
    )
  })

  it('two flagged rows of a brief share the room of one mark', async () => {
    await initRepo()
    // Titles that share no word, so that neither clashes with the other.
    const entry = (id: string, title: string): Seed => ({
      id,
      title,
      meta: { watches: ['src/old.ts', 'widgets'] }
    })
    const seeds = (pad: number): Seed[] => [
      entry(GONE, `Loader ${'y'.repeat(pad)}`),
      entry(CLASH_A, 'Panels open on the right')
    ]
    await decisionsPage(...seeds(10))
    await warm()
    const both = await brief()
    expect(both.split(MARK).length - 1).toBe(2)
    await decisionsPage(...seeds(10 + BRIEF_MAX_CHARS - both.length + MARK.length))
    await warm()
    const one = await brief()
    expect(one.length).toBe(BRIEF_MAX_CHARS)
    expect(marksIn(one)).toBe(1)
  })

  it('a kind is said once, however many flags of it an entry has', () => {
    const of = (kind: string): { entryId: string; kind: string } => ({ entryId: GONE, kind })
    expect(checkMarks([of('clash'), of('clash'), of('code-gone')])).toEqual(
      new Map([[GONE, 'clash, code-gone']])
    )
  })
})

describe('a check that never answers is waited for 150 ms', { timeout: 30_000 }, () => {
  const realTimeout = setTimeout
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Waits on real time until `ok`; the ceiling is against a hang only. */
  async function settled(ok: () => boolean): Promise<void> {
    for (let i = 0; i < 2000 && !ok(); i++) await new Promise((r) => realTimeout(r, 5))
    expect(ok()).toBe(true)
  }

  /** `run` with the timers held, against a check git never answers. */
  function held<T>(run: () => Promise<T>): { done: boolean; value?: T } {
    h.asked = false
    h.hold = new Promise<void>(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const call: { done: boolean; value?: T } = { done: false }
    void run().then((value) => Object.assign(call, { done: true, value }))
    return call
  }

  it.each([
    ['a read', () => readPage('decisions')],
    ['the boot handoff', () => booted()],
    ['the brief', () => brief()]
  ])('%s', async (_name, run) => {
    await initRepo()
    await decisionsPage(SEEDS.gone, SEEDS.fine)
    await derive()
    const call = held<string>(run)
    await settled(() => h.asked)
    await vi.advanceTimersByTimeAsync(150)
    await settled(() => call.done)
    expect(call.value).toContain(run.toString().includes('readPage') ? '"ok":true' : GONE)
    expect(call.value).not.toContain('(check:')
    expect(call.value).not.toContain('"flags"')
  })

  it('a brief with nothing to mark does not wait at all', async () => {
    await initRepo()
    // Watched, so the checks are asked, and matching nothing of the branch's work.
    await decisionsPage({ id: GONE, title: 'Old loader', meta: { watches: ['src/old.ts'] } })
    const call = held(brief)
    await settled(() => call.done)
    expect(call.value).toBe('')
  })
})

describe('what a narrow role is given and told', () => {
  it('its pages are read once per call', async () => {
    await flagged()
    const reads = vi.spyOn(fs, 'readFile')
    const flags = flagsOf(await readPage('decisions', 'reader'))
    const again = reads.mock.calls.filter(([f]) => String(f).endsWith('gotcha-late.md'))
    reads.mockRestore()
    expect(flags.some((f) => f.other)).toBe(true)
    expect(again).toHaveLength(0)
  })

  it.each(['reader', 'worker', 'verifier'] as const)('a %s is told what `flags` are', (role) => {
    const { scope } = callerOf(role) as { scope: Scope }
    const said = narrowVerbText(scope, 'memory_read')!.description
    for (const word of ['`flags`', '`expired`', '`code-gone`', '`clash`']) {
      expect(said).toContain(word)
    }
  })
})

describe('a mark written back into hot', () => {
  it('is taken off a decision row, and off nothing else', async () => {
    await initRepo()
    const row = `${handoffRow(GONE)} · expires=2027-03-20`
    const prose = 'We said (check: twice) here.'
    await appendMemoryEntry({
      memoryDir,
      page: 'hot',
      entry: `${row} (check: code-gone, clash)\n${handoffRow(CLASH_A)} (check: clash)\n${prose}`,
      author: 'agent',
      now: NOW
    })
    const hot = await fs.readFile(path.join(memoryDir, 'hot.md'), 'utf8')
    expect(hot).toContain(`${row}\n${handoffRow(CLASH_A)}\n${prose}`)
  })
})
