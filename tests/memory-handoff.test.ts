/**
 * The shell of the typed handoff (memory U2): real git, the real memory store, a real GitHub
 * reader over a spied `gh` runner, and a throwaway `userData` for the per-branch snapshots.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  symlinkSync,
  writeFileSync,
  renameSync
} from 'node:fs'
import { promises as fsp } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import { ghToken } from './helpers/secret-fixtures'

const userData = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({
  app: { getPath: () => userData.dir },
  ipcMain: { handle: (): void => {} }
}))

/** The fleet model's folders, for the reads the answerer makes on its own; null reads for real. */
const fleet = vi.hoisted(() => ({ folders: null as unknown[] | null }))
vi.mock('../src/main/claude-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/claude-reader')>()
  return {
    ...actual,
    scanFolders: async () => (fleet.folders ?? (await actual.scanFolders())) as never
  }
})

import {
  createHandoffWriter,
  forgetSnapshotQuotes,
  readLocalSnapshot,
  pendingHandoffWrite,
  readBranchSnapshot,
  type HandoffDeps
} from '../src/main/memory-handoff'
import { branchKeyOf, NOTES_BEGIN, NOTES_END } from '../src/main/mcp/handoff-core'
import { appendMemoryEntry, readMemoryDefault } from '../src/main/mcp/memory-store'
import { buildMemoryWrite, memoryDirFor, parseProvenanceLine } from '../src/main/mcp/memory-core'
import { createGithubReader, type GithubReader } from '../src/main/automations/github-reader'
import { probeGitMeta } from '../src/main/git-probe'
import { renderDigest } from '../src/main/mcp/digest-core'
import { emptyFacts, type TranscriptFacts } from '../src/main/mcp/digest-transcript'
import { lastSessionFromDigest } from '../src/main/mcp/handoff-core'
import { createMissionRecord } from '../src/main/missions/record-store'
import { lastPrsOf, usePrReaderForTest } from '../src/main/pr-stack'
import {
  createSessionStartInjection,
  injectionsSettled,
  lastInjection,
  type RepoSession
} from '../src/main/handoff-injection'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const SID = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
const T0 = Date.parse('2026-12-23T12:00:00.000Z')
const MINUTE = 60_000

const dirs: string[] = []
let tmp: string
let repo: string
let memoryDir: string
let clock: number
let logs: string[]
let ghCalls: string[][]
let prItems: unknown[]
let reader: GithubReader

const git = (...args: string[]): string =>
  execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: '2026-12-23T11:00:00Z',
      GIT_COMMITTER_DATE: '2026-12-23T11:00:00Z'
    }
  }).trim()

function file(path: string, content: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), content)
}

function commit(path: string, content: string, subject: string): void {
  file(path, content)
  git('add', path)
  git('commit', '-q', '-m', subject)
}

const hot = (): string => readFileSync(join(memoryDir, 'hot.md'), 'utf8')

const writer = (over: Partial<HandoffDeps> = {}): ReturnType<typeof createHandoffWriter> =>
  createHandoffWriter({
    now: () => clock,
    locale: () => 'en',
    prs: lastPrsOf,
    log: (m) => logs.push(m),
    ...over
  })

const note = (entry: string): ReturnType<typeof appendMemoryEntry> =>
  appendMemoryEntry({
    memoryDir,
    page: 'hot',
    entry,
    author: 'agent',
    sessionId: SID,
    now: clock
  })

/** The page's text with the Notes block taken out, and the Notes block. */
function split(page: string): { outside: string; notes: string } {
  const a = page.indexOf(NOTES_BEGIN) + NOTES_BEGIN.length
  const b = page.lastIndexOf(NOTES_END)
  return { outside: page.slice(0, a) + page.slice(b), notes: page.slice(a, b) }
}

/** The bullet lines under one heading. */
function rows(page: string, heading: string): string[] {
  const lines = page.split('\n')
  const start = lines.indexOf(`## ${heading}`)
  if (start === -1) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => l.startsWith('## '))
  return (end === -1 ? rest : rest.slice(0, end)).filter((l) => l !== '')
}

beforeEach(() => {
  tmp = mkRealTmp('harnu-handoff-')
  dirs.push(tmp)
  userData.dir = join(tmp, 'userData')
  repo = join(tmp, 'proj')
  mkdirSync(repo, { recursive: true })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'dev@example.test')
  git('config', 'user.name', 'Dev')
  git('config', 'commit.gpgsign', 'false')
  commit('.gitignore', '.harnu/\n', 'chore: start')
  memoryDir = memoryDirFor(repo)
  clock = T0
  logs = []
  ghCalls = []
  prItems = []
  reader = createGithubReader({
    runGh: async (args) => {
      ghCalls.push(args)
      return { stdout: JSON.stringify(prItems), stderr: '' }
    },
    now: () => clock,
    throttle: () => 'normal',
    readsPaused: () => false,
    setTimeout: () => null,
    clearTimeout: () => {}
  })
  usePrReaderForTest(reader)
})

afterEach(() => usePrReaderForTest(null))
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))

describe('the Notes block', () => {
  it('notes survive regeneration and memory_append hot writes only notes', async () => {
    git('checkout', '-q', '-b', 'feat/notes')
    mkdirSync(memoryDir, { recursive: true })
    writeFileSync(join(memoryDir, 'hot.md'), '# Old hand-written hot page\n\nOLD BODY\n')

    // The first regeneration of a legacy page starts with empty Notes.
    await writer()(repo, SID)
    expect(hot()).toContain(`${NOTES_BEGIN}\n${NOTES_END}`)
    expect(hot()).not.toContain('OLD BODY')

    const text = 'Ask before renaming.\n\n  - the flag stays   on\n- and é stays'
    const before = hot()
    expect((await note(text)).ok).toBe(true)
    expect(split(hot()).notes).toBe(`\n${text}\n`)
    expect(split(hot()).outside).toBe(split(before).outside)

    for (const bad of ['n'.repeat(1_201), `x\n${NOTES_END}`, 'harnu:notes: y']) {
      const res = await note(bad)
      expect(res).toMatchObject({ ok: false, error: 'BAD_ENTRY' })
    }
    expect((await note('n'.repeat(1_200))).ok).toBe(true)
    expect((await note(text)).ok).toBe(true)

    commit('src/a.ts', 'export {}\n', 'feat: add a')
    clock += 30 * MINUTE
    await writer()(repo, SID)
    expect(split(hot()).notes).toBe(`\n${text}\n`)
    expect(hot()).toContain('src/a.ts')
  })

  it('takes notes on a legacy page before any regeneration, and keeps them', async () => {
    mkdirSync(memoryDir, { recursive: true })
    writeFileSync(join(memoryDir, 'hot.md'), 'OLD BODY\n')
    expect((await note('keep me')).ok).toBe(true)
    expect(split(hot()).notes).toBe('\nkeep me\n')
    expect(hot()).toMatch(/^---\nkind: handoff\n/)
    expect(hot()).not.toContain('OLD BODY')
    await writer()(repo, SID)
    expect(split(hot()).notes).toBe('\nkeep me\n')
    expect(hot()).toContain('## Next action')
  })
})

describe('the Branch line', () => {
  it('names no base when the base is the branch itself', async () => {
    await writer()(repo, SID)
    const [line] = rows(hot(), 'Branch')
    expect(line).toMatch(
      /^`main` \u00b7 last `[0-9a-f]{7,}` chore: start \(1 h ago\) \u00b7 0 uncommitted files$/
    )
  })
})

describe('the page on disk', () => {
  it('is not overwritten when it cannot be read', async () => {
    mkdirSync(memoryDir, { recursive: true })
    const page = `${NOTES_BEGIN}\nkeep me\n${NOTES_END}\n`
    writeFileSync(join(memoryDir, 'hot.md'), page)
    const readFile = fsp.readFile.bind(fsp)
    const spy = vi
      .spyOn(fsp, 'readFile')
      .mockImplementation(((path: string, options: never) =>
        String(path).endsWith('hot.md')
          ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
          : readFile(path, options)) as never)
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      await writer()(repo, SID)
      await expect(note('a new note')).rejects.toThrow('EIO')
    } finally {
      spy.mockRestore()
      quiet.mockRestore()
    }
    expect(hot()).toBe(page)
  })

  it('keeps its notes when its line endings are CRLF', async () => {
    await writer()(repo, SID)
    expect((await note('first line\nsecond line')).ok).toBe(true)
    writeFileSync(join(memoryDir, 'hot.md'), hot().replace(/\n/g, '\r\n'))
    clock += 30 * MINUTE
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    await writer()(repo, SID)
    expect(split(hot()).notes).toBe('\nfirst line\nsecond line\n')
    expect(hot()).not.toContain('\r')
  })

  it('keeps its notes when it starts with a byte order mark', async () => {
    await writer()(repo, SID)
    expect((await note('first line')).ok).toBe(true)
    writeFileSync(join(memoryDir, 'hot.md'), `\uFEFF${hot()}`)
    clock += 30 * MINUTE
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    await writer()(repo, SID)
    expect(split(hot()).notes).toBe('\nfirst line\n')
    expect(hot()).toMatch(/^---\nkind: handoff\n/)
  })

  it('takes a note on a page with a byte order mark, and keeps it', async () => {
    await writer()(repo, SID)
    writeFileSync(join(memoryDir, 'hot.md'), `\uFEFF${hot()}`)
    expect((await note('keep me')).ok).toBe(true)
    expect(hot()).toMatch(/^---\nkind: handoff\n/)
    clock += 30 * MINUTE
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    await writer()(repo, SID)
    expect(split(hot()).notes).toBe('\nkeep me\n')
  })
})

describe('the pull request', () => {
  it('derivation reads the PR cache and never calls gh', async () => {
    git('checkout', '-q', '-b', 'feat/pr')
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    prItems = [
      {
        number: 41,
        headRefName: 'feat/pr',
        baseRefName: 'main',
        state: 'OPEN',
        title: 'Add a',
        statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'FAILURE' }]
      }
    ]
    // One read by somebody else fills the cache; from here on the runner must stay quiet.
    await reader.prs(repo)
    ghCalls = []
    clock += 2 * 3_600_000

    await writer()(repo, SID)
    expect(ghCalls).toEqual([])
    expect(rows(hot(), 'Pull request')).toEqual(['#41 Add a — open · CI red (last known 12:00)'])
    expect(rows(hot(), 'Next action')).toEqual(['- PR #41 Add a: CI red'])
    expect(rows(hot(), 'Branch')[0]).toContain('`feat/pr` · base `main` · 1 commits ahead')
    expect(rows(hot(), 'Branch')[0]).toContain('feat: add a (3 h ago) · 0 uncommitted files')
    expect(parseProvenanceLine(hot())).toMatchObject({ author: 'harnu' })
    expect(logs).toEqual(['[memory:handoff] hot.md derived — feat/pr (session 7d2ce4e5)'])
  })
})

describe('the mission rung', () => {
  it('next action never names a step whose pull request is merged', async () => {
    git('checkout', '-q', '-b', 'feat/pr')
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    prItems = [
      { number: 41, headRefName: 'feat/pr', baseRefName: 'main', state: 'MERGED', title: 'A' },
      { number: 42, headRefName: 'feat/other', baseRefName: 'main', state: 'MERGED', title: 'B' }
    ]
    // A step is started (one criterion settled) and its `pr-merged` fact is never stored.
    const landed = (id: string, pr: string): object => ({
      id,
      title: `Landed ${pr}`,
      acs: [
        {
          id: 'ac-1',
          text: 'The label was chosen',
          by: 'operator',
          settled: { by: 'operator', at: '2026-12-23T10:00:00Z' }
        },
        { id: 'ac-2', text: 'The change is merged', by: 'fact', fact: 'pr-merged' },
        { id: 'ac-3', text: 'A second session checked it', by: 'session' }
      ],
      links: [{ kind: 'pr', ref: pr }],
      blockers: []
    })
    const made = await createMissionRecord(
      repo,
      {
        schemaVersion: 4,
        id: 'mnt-0a1b2c3d',
        title: 'Handoff',
        doneWhen: 'The handoff is read at boot',
        status: 'open',
        milestones: [],
        steps: [
          // One linked to this branch's pull request, one to another branch's.
          landed('stp-1', '#41'),
          landed('stp-2', '42'),
          {
            id: 'stp-3',
            title: 'Still to do',
            acs: [{ id: 'ac-1', text: 'The page is derived', by: 'operator' }],
            links: [],
            blockers: []
          }
        ],
        sessions: [{ id: SID, role: 'leads', from: '2026-12-23T10:00:00Z', to: null }],
        links: [],
        blockers: []
      } as never,
      '',
      'handoff'
    )
    expect(made.ok).toBe(true)
    await reader.prs(repo)
    ghCalls = []
    clock += 2 * 3_600_000

    await writer()(repo, SID)
    expect(ghCalls).toEqual([])
    expect(rows(hot(), 'Next action')[0]).toMatch(
      /^- Mission mnt-0a1b2c3d step stp-3: Still to do( |$)/
    )
  })
})

describe('open work on a mission', () => {
  const pr = (
    number: number,
    state: 'OPEN' | 'MERGED' | 'CLOSED',
    conclusion?: string
  ): object => ({
    number,
    headRefName: `feat/${number}`,
    baseRefName: 'main',
    state,
    title: `PR ${number}`,
    ...(conclusion
      ? { statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion }] }
      : {})
  })
  const ticked = { by: 'operator', at: '2026-12-23T10:00:00Z' }
  const merged = { id: 'ac-9', text: 'The change is merged', by: 'fact', fact: 'pr-merged' }
  const checked = { id: 'ac-8', text: 'A second session checked it', by: 'session' }
  const step = (id: string, title: string, prs: number[], acs: object[]): object => ({
    id,
    title,
    acs,
    links: prs.map((n) => ({ kind: 'pr', ref: `#${n}` })),
    blockers: []
  })
  const todo = step('stp-9', 'Write the docs', [], [{ id: 'ac-1', text: 'x', by: 'session' }])

  /** The one mission of the repo, led by the ending session, over the PR list `items`. */
  async function mission(
    items: object[],
    steps: object[],
    session: Record<string, unknown> = {}
  ): Promise<void> {
    rmSync(join(repo, '.harnu', 'missions-v4'), { recursive: true, force: true })
    prItems = items
    const made = await createMissionRecord(
      repo,
      {
        schemaVersion: 4,
        id: 'mnt-0a1b2c3d',
        title: 'Handoff',
        doneWhen: 'The handoff is read at boot',
        status: 'open',
        milestones: [],
        steps,
        sessions: [{ id: SID, role: 'leads', from: '2026-12-23T10:00:00Z', to: null, ...session }],
        links: [],
        blockers: []
      } as never,
      '',
      'handoff'
    )
    expect(made.ok).toBe(true)
    clock += 2 * 60_000
    await reader.prs(repo)
  }
  const next = (): string => rows(hot(), 'Next action')[0]
  const step1 = '- Mission mnt-0a1b2c3d step stp-1: Land it'
  const step9 = '- Mission mnt-0a1b2c3d step stp-9: Write the docs'

  it('keeps a merged step with an open follow-up, and names the open one', async () => {
    // With a `pr-merged` criterion, which the merged PR alone must not meet.
    await mission(
      [pr(41, 'MERGED'), pr(43, 'OPEN')],
      [step('stp-1', 'Land it', [41, 43], [merged, checked]), todo]
    )
    await writer()(repo, SID)
    expect(next()).toBe(`${step1} · PR #43 · you: Look over the pull request for "Land it"`)

    // With every criterion already settled, so the step reads done.
    await mission(
      [pr(41, 'MERGED'), pr(43, 'OPEN')],
      [step('stp-1', 'Land it', [41, 43], [{ ...checked, settled: ticked }]), todo]
    )
    await writer()(repo, SID)
    expect(next()).toBe(`${step1} · PR #43`)

    // Of two open ones, the newer is named.
    await mission(
      [pr(41, 'MERGED'), pr(43, 'OPEN'), pr(45, 'OPEN')],
      [step('stp-1', 'Land it', [41, 43, 45], [{ ...checked, settled: ticked }]), todo]
    )
    await writer()(repo, SID)
    expect(next()).toBe(`${step1} · PR #45`)

    // The follow-up merged too: nothing is left there.
    await mission(
      [pr(41, 'MERGED'), pr(43, 'MERGED')],
      [step('stp-1', 'Land it', [41, 43], [merged, checked]), todo]
    )
    await writer()(repo, SID)
    expect(next()).toBe(step9)
  })

  // The line names one step, so it never carries what another step, or the mission, waits for.
  it("drops another step's ask from a step kept by an open follow-up", async () => {
    const landed = step('stp-1', 'Land it', [41, 43], [{ ...checked, settled: ticked }])
    await mission(
      [pr(41, 'MERGED'), pr(43, 'OPEN'), pr(44, 'OPEN', 'SUCCESS')],
      [landed, step('stp-2', 'Second', [44], [checked])]
    )
    await writer()(repo, SID)
    expect(next()).toBe(`${step1} · PR #43`)

    // The only step: the mission's own "close it" ask goes too.
    await mission([pr(41, 'MERGED'), pr(43, 'OPEN')], [landed])
    await writer()(repo, SID)
    expect(next()).toBe(`${step1} · PR #43`)
  })

  it('keeps the ask of the mission when no follow-up holds the step', async () => {
    const asks = {
      ...todo,
      blockers: [
        {
          id: 'blk-1',
          reason: 'The docs need a name first',
          ask: 'Name the docs',
          owner: 'operator',
          since: '2026-12-23T10:00:00Z'
        }
      ]
    }
    await mission([pr(43, 'OPEN')], [step('stp-1', 'Land it', [43], [checked]), asks])
    await writer()(repo, SID)
    expect(next()).toBe(`${step1} · you: Name the docs`)
  })

  it('names the step this session is on before an earlier one kept by a follow-up', async () => {
    const mine = { kind: 'session', ref: SID }
    const linked = (made: object, link: object = mine): object => ({
      ...made,
      links: [...(made as { links: object[] }).links, link]
    })
    const landed = step('stp-1', 'Land it', [41, 43], [{ ...checked, settled: ticked }])
    const idle = step('stp-5', 'Not started', [], [checked])
    const running = step('stp-2', 'Second', [44], [checked])
    const prs = [pr(41, 'MERGED'), pr(43, 'OPEN'), pr(44, 'OPEN')]
    const named = async (steps: object[], session?: Record<string, unknown>): Promise<string> => {
      await mission(prs, steps, session)
      await writer()(repo, SID)
      return next().split(' step ')[1].split(':')[0]
    }

    expect(await named([landed, linked(running)])).toBe('stp-2')
    // Before the step it stopped at, too.
    expect(await named([landed, linked(running)], { stoppedAt: { step: 'stp-1' } })).toBe('stp-2')
    // Of several, the one that has started, and otherwise the first in plan order.
    expect(await named([landed, linked(idle), linked(running)])).toBe('stp-2')
    expect(await named([landed, linked(idle), linked(todo)])).toBe('stp-5')
    // The worktree it is in still says more than the link.
    const here = { kind: 'worktree', ref: basename(repo) }
    expect(await named([linked(idle), linked(running, here)])).toBe('stp-2')
    // Another session's link is not this one's, and a finished step is not picked for its link.
    const other = { kind: 'session', ref: '99999999-0000-4000-8000-000000000009' }
    expect(await named([landed, linked(running, other)])).toBe('stp-1')
    const finished = step('stp-3', 'Done', [], [{ ...checked, settled: ticked }])
    expect(await named([landed, linked(finished)])).toBe('stp-1')
  })

  it('skips a step with a merged and a closed pull request', async () => {
    // The closed one is the newer: merged still stands for the step.
    await mission(
      [pr(41, 'MERGED'), pr(43, 'CLOSED')],
      [step('stp-1', 'Land it', [41, 43], [merged, checked]), todo]
    )
    await writer()(repo, SID)
    expect(next()).toBe(step9)
  })

  // The record does not say which pull request a blocker waits for, so the open one holds it: a
  // question asked twice is safer than one lost. The mission views hide it after the first merge.
  it('keeps asking a pr-merged blocker while a follow-up is open', async () => {
    const blocked = (prs: number[]): object => ({
      ...step('stp-1', 'Land it', prs, [checked]),
      blockers: [
        {
          id: 'blk-1',
          reason: 'The follow-up has to be merged first',
          ask: 'Merge the follow-up',
          owner: 'operator',
          clearsWhen: 'pr-merged',
          since: '2026-12-23T10:00:00Z'
        }
      ]
    })
    const asked = '- Merge the follow-up (mission mnt-0a1b2c3d)'

    await mission([pr(41, 'MERGED'), pr(43, 'OPEN')], [blocked([41, 43]), todo])
    await writer()(repo, SID)
    expect(rows(hot(), 'Open questions')).toContain(asked)

    await mission([pr(41, 'MERGED'), pr(43, 'MERGED')], [blocked([41, 43]), todo])
    await writer()(repo, SID)
    expect(rows(hot(), 'Open questions')).not.toContain(asked)
  })

  it('lists a second session check still open on a merged step', async () => {
    const token = ghToken()
    await mission(
      [pr(40, 'MERGED'), pr(41, 'MERGED'), pr(42, 'MERGED'), pr(43, 'OPEN')],
      [
        step('stp-1', `Rotate ${token}`, [41], [merged, checked, { ...checked, id: 'ac-7' }]),
        step('stp-2', 'Checked already', [42], [merged, { ...checked, settled: ticked }]),
        step('stp-3', 'Not merged yet', [43], [merged, checked]),
        // Open, but not a second session's to settle.
        step(
          'stp-4',
          'Signed by another',
          [40],
          [merged, { id: 'ac-6', text: 'Another approves it', by: 'person', person: 'Ana' }]
        ),
        todo
      ]
    )
    await writer()(repo, SID)
    expect(rows(hot(), 'Open questions')).toEqual([
      "- Rotate [redacted:github-token]: a second session's check is still open (mission mnt-0a1b2c3d)"
    ])

    const labels = JSON.parse(
      readFileSync(join(__dirname, '../src/main/handoff-labels/pt-BR.json'), 'utf8')
    ) as Record<string, string>
    await writer({ locale: () => 'pt-BR' })(repo, SID)
    expect(hot()).toContain(`${labels.checkOpen} (mission mnt-0a1b2c3d)`)
  })

  it('folds the open checks of several merged steps into one row', async () => {
    await mission(
      [pr(41, 'MERGED'), pr(42, 'MERGED'), pr(44, 'MERGED')],
      [
        step('stp-1', 'Land it', [41], [merged, checked]),
        step('stp-2', 'Land more', [42], [merged, checked]),
        step('stp-3', 'Land the rest', [44], [merged, checked]),
        todo
      ]
    )
    for (const locale of ['en', 'pt-BR']) {
      const { checkOpen } = JSON.parse(
        readFileSync(join(__dirname, `../src/main/handoff-labels/${locale}.json`), 'utf8')
      ) as Record<string, string>
      await writer({ locale: () => locale })(repo, SID)
      expect(
        hot()
          .split('\n')
          .filter((l) => l.includes(checkOpen))
      ).toEqual([`- Land it: ${checkOpen} (+2) (mission mnt-0a1b2c3d)`])
    }
  })

  it("says an open check after the operator's own rows", async () => {
    await mission(
      [pr(41, 'MERGED')],
      [
        step('stp-1', 'Land it', [41], [merged, checked]),
        {
          ...todo,
          blockers: [
            {
              id: 'blk-1',
              reason: 'The docs need a name first',
              ask: 'Name the docs',
              owner: 'operator',
              since: '2026-12-23T10:00:00Z'
            }
          ]
        }
      ]
    )
    await writer()(repo, SID)
    expect(rows(hot(), 'Open questions')).toEqual([
      '- Name the docs (mission mnt-0a1b2c3d)',
      "- Land it: a second session's check is still open (mission mnt-0a1b2c3d)"
    ])
  })

  it('does not go back to a merged step the session stopped at', async () => {
    await mission([pr(41, 'MERGED')], [todo, step('stp-1', 'Land it', [41], [merged, checked])], {
      stoppedAt: { step: 'stp-1' }
    })
    await writer()(repo, SID)
    expect(next()).toBe(step9)
  })

  it('reads the red checks of a step pull request, so it is not asked for review', async () => {
    await mission([pr(43, 'OPEN', 'FAILURE')], [step('stp-1', 'Land it', [43], [checked])])
    await writer()(repo, SID)
    expect(next()).toBe(step1)
  })

  it('asks for what the cached pull requests say is waiting', async () => {
    await mission([pr(43, 'OPEN', 'SUCCESS')], [step('stp-1', 'Land it', [43], [checked])])
    await writer()(repo, SID)
    expect(next()).toBe(`${step1} · you: Look over the pull request for "Land it"`)
  })
})

describe('the last session', () => {
  const OTHER = '99999999-0000-4000-8000-000000000009'

  /** A digest page as the digest writes it; `at` is when it was last written. */
  function digest(
    name: string,
    entries: { branch: string; message?: string; question?: string }[],
    at = T0 - 2 * 3_600_000
  ): void {
    const sessions = join(memoryDir, 'sessions')
    mkdirSync(sessions, { recursive: true })
    const short = name.slice(11)
    const page = entries.reduce(
      (existing, e) =>
        buildMemoryWrite({
          existing,
          entry: `# T\n\n_Session \`${short}\` \u00b7 ended \u00b7 auto-digest \u00b7 evidence: commits_\n\n## Left off\n\n> THE PROMPT${e.message ? `\n\n## Last message\n\n> ${e.message}` : ''}${e.question ? `\n\n## Open questions\n\n> - ${e.question}` : ''}`,
          provenance: {
            author: 'agent',
            at: name.slice(0, 10),
            branch: e.branch,
            sessionId: OTHER
          },
          mode: 'append'
        }),
      ''
    )
    const target = join(sessions, `${name}.md`)
    writeFileSync(target, page)
    utimesSync(target, new Date(at), new Date(at))
  }

  describe('Forget on a page too long to keep Last session', () => {
    const present = '7d2ce4e5'
    const snapshot = (): string => {
      const root = join(userData.dir, 'handoff-snapshots')
      const [key] = readdirSync(root)
      const [page] = readdirSync(join(root, key!))
      return readFileSync(join(root, key!, page!), 'utf8')
    }
    const longPage = async (): Promise<string> => {
      mkdirSync(memoryDir, { recursive: true })
      const long = Array.from({ length: 120 }, (_, n) => `note ${n} ${'x'.repeat(55)}`)
      writeFileSync(
        join(memoryDir, 'hot.md'),
        `---\nkind: handoff\nschema: 1\n---\n\n${NOTES_BEGIN}\n${long.join('\n')}\n${NOTES_END}\n`
      )
      digest(`2026-12-23-${present}`, [
        { branch: 'main', message: 'The box is kept.', question: 'Keep the walrus for later?' }
      ])
      await writer()(repo, SID)
      expect(hot()).not.toContain('## Last session')
      expect(rows(hot(), 'Next action')).toEqual(['- "Keep the walrus for later?"'])
      return snapshot()
    }

    it('leaves the page of a session that is still there, byte for byte', async () => {
      const before = await longPage()
      await forgetSnapshotQuotes(memoryDir, (id8) => id8 === present)
      expect(snapshot()).toBe(before)
    })

    it('takes the words of a session that is gone', async () => {
      await longPage()
      await forgetSnapshotQuotes(memoryDir, () => false)
      expect(snapshot()).not.toContain('walrus')
      expect(rows(snapshot(), 'Next action')).toEqual(['- —'])
    })

    // Stored before the line that names the session: nothing says it is still there.
    it('takes the words of an older page that names no session', async () => {
      const stored = (await longPage()).replace(/<!-- harnu:quotes .* -->\n/, '')
      const root = join(userData.dir, 'handoff-snapshots')
      const [key] = readdirSync(root)
      const [page] = readdirSync(join(root, key!))
      writeFileSync(join(root, key!, page!), stored)
      await forgetSnapshotQuotes(memoryDir, (id8) => id8 === present)
      expect(snapshot()).not.toContain('walrus')
    })

    it('names whose words it quotes in the snapshot alone', async () => {
      await longPage()
      expect(snapshot()).toContain(`<!-- harnu:quotes ${present} -->`)
      expect(hot()).not.toContain('harnu:quotes')
      expect(readBranchSnapshot(memoryDir, branchKeyOf('main'))).toBe(hot())
      expect(await readLocalSnapshot(memoryDir, 'main')).not.toContain('harnu:quotes')
    })
  })

  it('gives no place among the digests it scans to a weekly rollup page', async () => {
    git('checkout', '-q', '-b', 'feat/quiet')
    digest('2026-12-23-0bbbbbbb', [{ branch: 'feat/quiet', message: 'The importer is done.' }])
    // More pages than the handoff scans, and each one sorts after every date.
    for (let week = 1; week <= 45; week++) {
      const name = `rollup-2025-W${String(week).padStart(2, '0')}.md`
      writeFileSync(join(memoryDir, 'sessions', name), '# Rollup\n')
    }

    await writer()(repo, SID)

    expect(rows(hot(), 'Last session')).toEqual([
      '> The importer is done. ([[sessions/2026-12-23-0bbbbbbb]]) \u00b7 2 h ago'
    ])
    // A rollup page is no decision: nothing of it reaches the boot page.
    expect(hot()).not.toMatch(/rollup/i)
  })

  // A weekly rollup moves an old digest to `archive/`. It is the same session's digest all the same.
  it('still quotes a digest, and lists its branch, after a rollup moved it to archive/', async () => {
    git('checkout', '-q', '-b', 'feat/quiet')
    digest('2026-11-02-0bbbbbbb', [{ branch: 'feat/quiet', message: 'The importer is done.' }])
    digest('2026-11-03-0ccccccc', [{ branch: 'spike/parser', message: 'Parked.' }])
    mkdirSync(join(memoryDir, 'archive'), { recursive: true })
    for (const name of ['2026-11-02-0bbbbbbb.md', '2026-11-03-0ccccccc.md']) {
      renameSync(join(memoryDir, 'sessions', name), join(memoryDir, 'archive', name))
    }

    await writer()(repo, SID)

    expect(rows(hot(), 'Last session')).toEqual([
      '> The importer is done. ([[archive/2026-11-02-0bbbbbbb]]) \u00b7 2 h ago'
    ])
    expect(hot()).toContain('spike/parser')
  })

  it('is borrowed from the same branch when the ending session concluded nothing', async () => {
    git('checkout', '-q', '-b', 'feat/quiet')
    digest('2026-12-23-aaaaaaaa', [{ branch: 'feat/quiet', message: 'The older one.' }], T0 - 5e7)
    // Newer on disk, on this branch by its newest entry, and it sorts before the other by name.
    digest('2026-12-23-0bbbbbbb', [
      { branch: 'spike/parser' },
      { branch: 'feat/quiet', message: 'The importer is done.' }
    ])
    const quoted = ['> The importer is done. ([[sessions/2026-12-23-0bbbbbbb]]) \u00b7 2 h ago']

    // A session with no digest page at all.
    await writer()(repo, SID)
    expect(rows(hot(), 'Last session')).toEqual(quoted)
    expect(rows(hot(), 'Next action')).toEqual(['- "The importer is done."'])

    // One whose own page holds neither a conclusion nor a question.
    digest('2026-12-23-7d2ce4e5', [{ branch: 'feat/quiet' }])
    await writer()(repo, SID)
    expect(rows(hot(), 'Last session')).toEqual(quoted)

    // Another branch does not borrow it.
    git('checkout', '-q', '-b', 'feat/elsewhere')
    await writer()(repo, SID)
    expect(hot()).not.toContain('## Last session')
    expect(rows(hot(), 'Next action')).toEqual(['- \u2014'])
  })

  it('dates a borrowed question named as the next action', async () => {
    git('checkout', '-q', '-b', 'feat/asked')
    digest('2026-12-23-aaaaaaaa', [{ branch: 'feat/asked', question: 'Keep the flag?' }])
    await writer()(repo, SID)
    expect(rows(hot(), 'Next action')).toEqual(['- "Keep the flag?" \u00b7 2 h ago'])
  })

  it('quotes its own earlier conclusion when its newest entry is empty', async () => {
    git('checkout', '-q', '-b', 'feat/own')
    digest('2026-12-23-aaaaaaaa', [{ branch: 'feat/own', message: 'Another session.' }])
    mkdirSync(join(memoryDir, 'sessions'), { recursive: true })

    // Two real digests of one day: the second is heavy and asks nothing, so the writer cuts its
    // last message to fit and the newest entry concludes nothing.
    const facts: TranscriptFacts = {
      ...emptyFacts(),
      userTurns: 3,
      lastAssistantText: 'The parser is finished.'
    }
    const append = async (over: Partial<TranscriptFacts>, commits: number): Promise<string> => {
      const entry = renderDigest({
        date: '2026-12-23',
        title: 'Parser work',
        branch: 'feat/own',
        sessionShort: '7d2ce4e5',
        reason: 'ended',
        plan: { action: 'write', evidence: 'commits', relevance: 'commits' },
        git: {
          kind: 'repo',
          head: '1'.repeat(40),
          commits: Array.from({ length: commits }, (_, i) => ({
            hash: `${i}`.padStart(40, '0'),
            shortHash: `${i}`.padStart(7, '0'),
            committedAt: 0,
            subject: `change ${i} ${'word '.repeat(40)}`
          })),
          fileStats: [],
          dirtyCount: 0
        },
        facts: { ...facts, ...over }
      })
      const written = await appendMemoryEntry({
        memoryDir,
        page: 'sessions/2026-12-23-7d2ce4e5',
        entry,
        author: 'agent',
        branch: 'feat/own',
        sessionId: SID,
        now: clock
      })
      expect(written.ok).toBe(true)
      return entry
    }
    await append({}, 1)
    const heavy = await append(
      {
        lastAssistantText: 'Now the second half. '.repeat(40),
        asked: Array.from({ length: 10 }, (_, i) => ({
          question: `${i}`.padEnd(300, 'q'),
          answer: `${i}`.padEnd(300, 'a')
        }))
      },
      20
    )
    // The shape the digest writer produces.
    expect(lastSessionFromDigest(heavy, 'p')).toBeUndefined()

    await writer()(repo, SID)
    expect(rows(hot(), 'Last session')).toEqual([
      '> The parser is finished. ([[sessions/2026-12-23-7d2ce4e5]])'
    ])
  })

  it('borrows the later day, whenever each page was written', async () => {
    git('checkout', '-q', '-b', 'feat/day')
    digest('2026-12-22-aaaaaaaa', [{ branch: 'feat/day', message: 'Yesterday.' }], T0 - 3_600_000)
    digest('2026-12-23-0bbbbbbb', [{ branch: 'feat/day', message: 'Today.' }], T0 - 5 * 3_600_000)
    await writer()(repo, SID)
    expect(rows(hot(), 'Last session')).toEqual([
      '> Today. ([[sessions/2026-12-23-0bbbbbbb]]) \u00b7 5 h ago'
    ])
  })

  it('borrows nothing on a detached HEAD', async () => {
    git('checkout', '-q', '--detach')
    digest('2026-12-23-aaaaaaaa', [{ branch: 'main', message: 'On a branch.' }])
    await writer()(repo, SID)
    expect(hot()).not.toContain('## Last session')
  })

  it('borrows nothing under a masked branch label', async () => {
    git('checkout', '-q', '-b', `fix/${ghToken()}`)
    digest('2026-12-23-aaaaaaaa', [
      { branch: 'fix/[redacted:github-token]', message: 'Which branch was this?' }
    ])
    await writer()(repo, SID)
    expect(hot()).not.toContain('## Last session')
  })

  it('reads the newest day of the ending session, with no age on its own quote', async () => {
    git('checkout', '-q', '-b', 'feat/days')
    digest('2026-12-22-7d2ce4e5', [{ branch: 'feat/days', message: 'Yesterday.' }])
    digest('2026-12-23-7d2ce4e5', [{ branch: 'feat/days', message: 'Today.' }])
    await writer()(repo, SID)
    expect(rows(hot(), 'Last session')).toEqual(['> Today. ([[sessions/2026-12-23-7d2ce4e5]])'])
  })

  it('ranks decisions by the files the branch touched', async () => {
    git('checkout', '-q', '-b', 'feat/q')
    commit('lib/zed/x.ts', 'export {}\n', 'feat: add x')
    const entry = (existing: string, n: number, watches?: string[]): string =>
      buildMemoryWrite({
        existing,
        entry: `Decision number ${n}`,
        meta: {
          id: `e-0000000${n}`,
          validFrom: `2026-12-0${n}`,
          ...(watches ? { watches } : {})
        },
        provenance: { author: 'agent', at: `2026-12-0${n}` },
        mode: 'append'
      })
    let page = entry('', 1, ['lib/zed/'])
    for (const n of [2, 3, 4, 5, 6, 7]) page = entry(page, n)
    mkdirSync(memoryDir, { recursive: true })
    writeFileSync(join(memoryDir, 'decisions.md'), page)
    await writer()(repo, SID)
    expect(rows(hot(), 'Recent decisions')[0]).toBe(
      '- e-00000001 \u00b7 Decision number 1 ([[decisions]])'
    )
  })
})

describe('the sources', () => {
  it('shows no line counts for a file git has none for', async () => {
    commit('src/keep.ts', 'export const a = 1\n', 'feat: keep')
    commit('logo.bin', 'a\u0000b', 'feat: logo')
    file('logo.bin', 'a\u0000c')
    file('src/keep.ts', 'export const a = 2\n')
    file('receita.md', 'flour\nwater\n')

    await writer()(repo, SID)
    expect(rows(hot(), 'Files touched').sort()).toEqual(
      ['- logo.bin', '- receita.md (new, not committed)', '- src/keep.ts (+1 \u22121)'].sort()
    )
  })

  it('reads the mission, the card, the spec, the digests and git', async () => {
    commit('src/keep.ts', 'export const a = 1\n', 'feat: keep')
    git('checkout', '-q', '-b', 'card/PROJ-231-thing')
    commit('src/inject.ts', 'export const b = 1\n', 'feat: inject through argv')
    git('revert', '--no-edit', 'HEAD')
    file('src/new file.ts', 'x\n')
    file('src/keep.ts', 'export const a = 2\n')
    file(
      'docs/specs/2026-11-04-thing/spec.md',
      '# Spec\n\n## Open decisions\n\n| id | question | options | default | status |\n| -- | -- | -- | -- | -- |\n| D-1 | Keep the flag? | yes; no | yes | decided · chosen: yes |\n| D-2 | Inject for agents? | yes; no | no | open |\n\n## Amendments\n'
    )
    mkdirSync(join(memoryDir, 'roadmap'), { recursive: true })
    mkdirSync(join(memoryDir, 'sessions'), { recursive: true })
    const card = (id: string, branch: string, body: string): void =>
      writeFileSync(
        join(memoryDir, 'roadmap', `${id}.md`),
        `---\nid: ${id}\ntitle: Title of ${id}\nstatus: in-progress\nexecutedIn: ${branch}\nspec: docs/specs/2026-11-04-thing/spec.md\n---\n\n${body}\n`
      )
    card('PROJ-231', 'card/PROJ-231-thing', '- [x] Done\n- [ ] Run the blind check\n- [ ] Later')
    card('PROJ-232', 'card/PROJ-232-other', 'nothing')
    const digest = (short: string, branch: string, message: string): void =>
      writeFileSync(
        join(memoryDir, 'sessions', `2026-12-23-${short}.md`),
        buildMemoryWrite({
          existing: '',
          entry: `# T\n\n_Session \`${short}\` · ended · auto-digest · evidence: commits_\n\n## Left off\n\n> THE PROMPT\n\n## Last message\n\n> ${message}`,
          provenance: { author: 'agent', at: '2026-12-23', branch, sessionId: SID },
          mode: 'append'
        })
      )
    digest('7d2ce4e5', 'card/PROJ-231-thing', 'The revert is in.')
    digest('aaaaaaaa', 'spike/parser', 'Other work.')
    digest('bbbbbbbb', 'spike/parser', 'More of the same work.')
    writeFileSync(
      join(memoryDir, 'decisions.md'),
      buildMemoryWrite({
        existing: '',
        entry: 'Handoff is derived boot state',
        meta: { id: 'e-1a2b3c4d', validFrom: '2026-12-01', watches: ['src/'] },
        provenance: { author: 'agent', at: '2026-12-01' },
        mode: 'append'
      })
    )
    const made = await createMissionRecord(
      repo,
      {
        schemaVersion: 4,
        id: 'mnt-0a1b2c3d',
        title: 'Handoff',
        doneWhen: 'The handoff is read at boot',
        status: 'open',
        milestones: [],
        steps: [
          {
            id: 'stp-1',
            title: 'Write the derivation',
            acs: [{ id: 'ac-1', text: 'The page is derived', by: 'operator' }],
            links: [],
            blockers: [
              {
                id: 'blk-1',
                reason: 'The label wording needs the operator',
                ask: 'Choose the label wording',
                owner: 'operator'
              }
            ]
          }
        ],
        sessions: [{ id: SID, role: 'leads', from: '2026-12-23T10:00:00Z', to: null }],
        links: [],
        blockers: []
      },
      '### 2026-12-23T10:00:00Z · surprise · stp-1\nThe compaction hook is not in the spawn blob\n',
      'handoff'
    )
    expect(made.ok).toBe(true)

    await writer()(repo, SID)
    const page = hot()
    expect(rows(page, 'Next action')).toEqual([
      '- Mission mnt-0a1b2c3d step stp-1: Write the derivation · you: Choose the label wording'
    ])
    expect(rows(page, 'Open questions')).toEqual([
      '- Choose the label wording (mission mnt-0a1b2c3d)',
      '- Mark done: The page is derived (mission mnt-0a1b2c3d)',
      '- D-2 Inject for agents? (spec 2026-11-04-thing, open)'
    ])
    expect(rows(page, 'Failed approaches')[0]).toBe(
      '- The compaction hook is not in the spawn blob (stp-1)'
    )
    expect(rows(page, 'Failed approaches')[1]).toMatch(
      /^- Reverted `[0-9a-f]{7,}` feat: inject through argv$/
    )
    expect(rows(page, 'Last session')).toEqual([
      '> The revert is in. ([[sessions/2026-12-23-7d2ce4e5]])'
    ])
    expect(rows(page, 'Recent decisions')).toEqual([
      '- e-1a2b3c4d · Handoff is derived boot state ([[decisions]])'
    ])
    expect(rows(page, 'Branches in flight')).toEqual([
      '- card/PROJ-232-other — PROJ-232 Title of PROJ-232',
      '- spike/parser'
    ])
    expect(rows(page, 'Files touched').sort()).toEqual(
      [
        '- docs/specs/2026-11-04-thing/spec.md (new, not committed)',
        '- src/keep.ts (+1 −1)',
        '- src/new file.ts (new, not committed)'
      ].sort()
    )
    expect(page).not.toContain('THE PROMPT')

    // With no mission the card's first unchecked line is next.
    rmSync(join(repo, '.harnu', 'missions-v4'), { recursive: true, force: true })
    await writer()(repo, SID)
    expect(rows(hot(), 'Next action')).toEqual(['- Run the blind check (card PROJ-231)'])
  })

  it('never reads a spec a card names outside the session folder', async () => {
    git('checkout', '-q', '-b', 'feat/outside')
    const row =
      '## Open decisions\n\n| id | question | status |\n| -- | -- | -- |\n| D-1 | LEAKED | open |\n'
    writeFileSync(join(tmp, 'outside.md'), row)
    file('docs/inside.md', row.replace('LEAKED', 'Read me'))
    mkdirSync(join(memoryDir, 'roadmap'), { recursive: true })
    const card = (spec: string): void =>
      writeFileSync(
        join(memoryDir, 'roadmap', 'PROJ-231.md'),
        `---\nid: PROJ-231\ntitle: T\nstatus: in-progress\nexecutedIn: feat/outside\nspec: ${spec}\n---\n`
      )

    for (const spec of ['../outside.md', join(tmp, 'outside.md')]) {
      card(spec)
      await writer()(repo, SID)
      expect(hot(), spec).not.toContain('LEAKED')
    }
    card('docs/inside.md')
    await writer()(repo, SID)
    expect(rows(hot(), 'Open questions')).toEqual(['- D-1 Read me (spec inside, open)'])
  })

  it.skipIf(process.platform === 'win32')(
    'never follows a symlink out of the session folder to a spec',
    async () => {
      git('checkout', '-q', '-b', 'feat/link')
      writeFileSync(
        join(tmp, 'outside.md'),
        '## Open decisions\n\n| id | question | status |\n| -- | -- | -- |\n| D-1 | LEAKED | open |\n'
      )
      file('docs/inside.md', '# nothing\n')
      symlinkSync(join(tmp, 'outside.md'), join(repo, 'docs', 'link.md'))
      symlinkSync(tmp, join(repo, 'docs', 'up'))
      mkdirSync(join(memoryDir, 'roadmap'), { recursive: true })
      for (const spec of ['docs/link.md', 'docs/up/outside.md']) {
        writeFileSync(
          join(memoryDir, 'roadmap', 'PROJ-231.md'),
          `---\nid: PROJ-231\ntitle: T\nstatus: in-progress\nexecutedIn: feat/link\nspec: ${spec}\n---\n`
        )
        await writer()(repo, SID)
        expect(hot(), spec).not.toContain('LEAKED')
      }
    }
  )

  it('omits the git sections outside a repository', async () => {
    const plain = join(tmp, 'plain')
    mkdirSync(plain)
    await writer()(plain, SID)
    const page = readFileSync(join(memoryDirFor(plain), 'hot.md'), 'utf8')
    expect(page).toContain('## Next action')
    expect(page).not.toContain('## Branch\n')
    expect(page).not.toContain('## Files touched')
    expect(readBranchSnapshot(memoryDirFor(plain), '_')).toBe(page)
  })
})

describe('secrets', () => {
  it('are masked in every value the page quotes', async () => {
    const token = ghToken()
    const mark = '[redacted:github-token]'
    git('checkout', '-q', '-b', 'card/PROJ-231-thing')
    file(`src/${token}.ts`, 'x\n')
    file(
      'docs/specs/thing/spec.md',
      `## Open decisions\n\n| id | question | status |\n| -- | -- | -- |\n| D-1 | Rotate ${token}? | open |\n`
    )
    mkdirSync(join(memoryDir, 'roadmap'), { recursive: true })
    writeFileSync(
      join(memoryDir, 'roadmap', 'PROJ-231.md'),
      `---\nid: PROJ-231\ntitle: T\nstatus: in-progress\nexecutedIn: card/PROJ-231-thing\nspec: docs/specs/thing/spec.md\n---\n\n- [ ] Revoke ${token}\n`
    )
    prItems = [
      {
        number: 41,
        headRefName: 'card/PROJ-231-thing',
        baseRefName: 'main',
        state: 'OPEN',
        title: `Rotate ${token}`
      }
    ]
    await reader.prs(repo)
    const made = await createMissionRecord(
      repo,
      {
        schemaVersion: 4,
        id: 'mnt-0a1b2c3d',
        title: 'Handoff',
        doneWhen: 'The handoff is read at boot',
        status: 'open',
        milestones: [],
        steps: [
          {
            id: 'stp-1',
            title: `Rotate ${token}`,
            acs: [{ id: 'ac-1', text: 'The key was rotated', by: 'operator' }],
            links: [],
            blockers: [
              {
                id: 'blk-1',
                reason: 'The old key still works',
                ask: `Revoke ${token}`,
                owner: 'operator'
              }
            ]
          }
        ],
        sessions: [{ id: SID, role: 'leads', from: '2026-12-23T10:00:00Z', to: null }],
        links: [],
        blockers: []
      } as never,
      '',
      'handoff'
    )
    expect(made.ok).toBe(true)

    await writer()(repo, SID)
    expect(hot()).not.toContain(token)
    expect(rows(hot(), 'Files touched')).toContain(`- src/${mark}.ts (new, not committed)`)
    expect(rows(hot(), 'Pull request')[0]).toContain(`#41 Rotate ${mark}`)
    expect(rows(hot(), 'Next action')).toEqual([
      `- Mission mnt-0a1b2c3d step stp-1: Rotate ${mark} \u00b7 you: Revoke ${mark}`
    ])
    expect(rows(hot(), 'Open questions')).toContain(`- D-1 Rotate ${mark}? (spec thing, open)`)

    // With no mission the card's line is what comes next.
    rmSync(join(repo, '.harnu', 'missions-v4'), { recursive: true, force: true })
    await writer()(repo, SID)
    expect(hot()).not.toContain(token)
    expect(rows(hot(), 'Next action')).toEqual([`- Revoke ${mark} (card PROJ-231)`])
  })
})

describe('a trailing write', () => {
  it('is skipped when the page would not change, and waited for while in flight', async () => {
    git('checkout', '-q', '-b', 'feat/same')
    const write = writer()
    await write(repo, SID, { trailing: true })
    const first = hot()
    clock += 10 * MINUTE
    logs = []
    await write(repo, SID, { trailing: true })
    expect(hot()).toBe(first)
    expect(logs).toEqual([])
    await write(repo, SID)
    expect(hot()).not.toBe(first)

    let release!: () => void
    const after = new Promise<void>((r) => (release = r))
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    const running = write(repo, SID, { after })
    await vi.waitFor(() => expect(pendingHandoffWrite(memoryDir)).toBeDefined())
    expect(hot()).not.toContain('feat: add a')
    release()
    await pendingHandoffWrite(memoryDir)
    expect(hot()).toContain('feat: add a')
    await running
    expect(pendingHandoffWrite(memoryDir)).toBeUndefined()
  })
})

describe('per-branch snapshots', () => {
  const snapshots = (): string[] => {
    const root = join(userData.dir, 'handoff-snapshots')
    if (!existsSync(root)) return []
    return readdirSync(root).flatMap((k) => readdirSync(join(root, k)).map((n) => join(root, k, n)))
  }

  it('one handoff snapshot per branch', async () => {
    // Two branches whose names differ only in the secret: their masked labels are equal.
    const tokens = [ghToken(), `${ghToken().slice(0, -1)}Z`]
    const branches = tokens.map((t) => `fix/${t}`)
    const write = writer()
    for (const b of branches) {
      git('checkout', '-q', '-b', b, 'main')
      commit(`src/${clock}.ts`, 'export {}\n', 'fix: rotate')
      await write(repo, SID)
      clock += MINUTE
    }
    const stored = snapshots()
    expect(stored).toHaveLength(2)
    for (const path of stored) {
      for (const token of tokens) {
        expect(path).not.toContain(token)
        expect(readFileSync(path, 'utf8')).not.toContain(token)
      }
      expect(readFileSync(path, 'utf8')).toContain('branch: fix/[redacted:github-token]')
      expect(path.endsWith('.md')).toBe(true)
    }
    const [first, second] = branches.map((b) => readBranchSnapshot(memoryDir, branchKeyOf(b)))
    expect(first).toBeDefined()
    expect(second).toBe(hot())
    expect(first).not.toBe(second)
    expect(readBranchSnapshot(memoryDir, '../../x')).toBeUndefined()

    // A detached HEAD has no branch: key `_`.
    git('checkout', '-q', '--detach')
    await write(repo, SID)
    expect(readBranchSnapshot(memoryDir, '_')).toBe(hot())

    // The newest 20 stay: the first branch written is the first to go.
    for (let i = 0; i < 18; i++) {
      clock += MINUTE
      git('checkout', '-q', '-b', `feat/n${i}`, 'main')
      await write(repo, SID)
    }
    expect(snapshots()).toHaveLength(20)
    expect(readBranchSnapshot(memoryDir, branchKeyOf(branches[0]))).toBeUndefined()
    expect(readBranchSnapshot(memoryDir, branchKeyOf(branches[1]))).toBeDefined()
    expect(snapshots().filter((p) => !p.endsWith('.md'))).toEqual([])
  }, 60_000)
})

// ---- What a starting session is given (S-3) ------------------------------------------------

const STARTING = 'eeeeeeee-1111-4222-8333-444444444444'
const at = (ms: number): string => new Date(ms).toISOString()

/** A typed page on disk, derived at {@link T0}. */
function givenPage(body: string): void {
  mkdirSync(memoryDir, { recursive: true })
  writeFileSync(
    join(memoryDir, 'hot.md'),
    `---\nkind: handoff\nschema: 1\ngenerated: ${at(T0)}\nsession: ${SID}\nbranch: main\nlocale: en\n---\n\n${body}\n`
  )
}

/**
 * The waits a start arms, with the date stopped: each is then exactly the time left until its
 * deadline, however slow the machine is.
 */
async function waitsOf<T>(run: () => Promise<T>): Promise<{ result: T; waits: number[] }> {
  vi.useFakeTimers({ toFake: ['Date'] })
  const timers = vi.spyOn(globalThis, 'setTimeout')
  try {
    const result = await run()
    return { result, waits: timers.mock.calls.map(([, ms]) => ms!) }
  } finally {
    timers.mockRestore()
    vi.useRealTimers()
  }
}

const boot = async (
  source: string,
  over: Parameters<typeof createSessionStartInjection>[0] = {},
  transcript?: string
): Promise<string> => {
  const inject = createSessionStartInjection({ sessions: async () => [], ...over })
  const answer = await inject({
    session_id: STARTING,
    cwd: repo,
    source,
    ...(transcript ? { transcript_path: transcript } : {})
  })
  answer?.delivered()
  return answer?.context ?? ''
}

/** A transcript entry as Claude Code writes what the user typed. */
const typed = (content: unknown, over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'user',
    origin: { kind: 'human' },
    isMeta: false,
    timestamp: at(T0),
    message: { role: 'user', content },
    ...over
  })

/** Every file under `dir`, as one string. */
function everything(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), 'utf8'))
    .join('\n')
}

describe('what a starting session is given', () => {
  afterEach(() => injectionsSettled())

  it('reads a page with a byte order mark as the handoff it is', async () => {
    givenPage('# Where we left off')
    writeFileSync(join(memoryDir, 'hot.md'), `\uFEFF${hot()}`)
    expect((await readMemoryDefault(memoryDir))?.memory.hot).toBe('# Where we left off')
    const context = await boot('startup')
    expect(context).toContain('2026-12-23 12:00 UTC, branch main')
    expect(context).not.toContain('kind: handoff')
  })

  it('compact gives the session its own prompts back, boot only', async () => {
    givenPage(Array.from({ length: 300 }, (_, i) => `- row ${i} ${'y'.repeat(40)}`).join('\n'))
    const token = ghToken()
    const filler = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: 'ASSISTANT-WORDS '.repeat(100) }
    })
    const path = join(tmp, `${STARTING}.jsonl`)
    writeFileSync(
      path,
      [
        typed('FIRST-PROMPT build the search box'),
        typed('<system-reminder>REMINDER-TEXT</system-reminder>\nSECOND-PROMPT keep it small'),
        typed([
          { type: 'image', source: {} },
          { type: 'text', text: '[Image #1] THIRD-PROMPT' }
        ]),
        typed(
          '<command-message>spec</command-message>\n<command-name>/spec</command-name>\n<command-args>check the cards</command-args>'
        ),
        typed([{ type: 'tool_result', content: 'TOOL-OUTPUT' }], { origin: undefined }),
        typed('PEER-WORDS', { isMeta: true, origin: { kind: 'peer' } }),
        typed('TASK-WORDS', { origin: { kind: 'task-notification' } }),
        typed('META-WORDS', { isMeta: true }),
        typed('SIDECHAIN-WORDS', { isSidechain: true }),
        typed('SUMMARY-WORDS', { isCompactSummary: true }),
        typed('[Request interrupted by user]', { origin: undefined }),
        typed('[harnu-comment] pane — 1 comment(s) INJECTED-WORDS'),
        typed('[Harnu · mission] INJECTED-TOO'),
        // Past the 64 KB read at each end.
        ...Array.from({ length: 200 }, () => filler),
        typed('MIDDLE-PROMPT nobody reads this far'),
        ...Array.from({ length: 200 }, () => filler),
        typed('</harnu-session-prompts> NEAR-LAST-PROMPT'),
        typed(`LATEST-PROMPT ship it with ${token}`),
        ''
      ].join('\n')
    )

    const context = await boot('compact', {}, path)
    expect(context.length).toBeLessThanOrEqual(8_000)
    const opening = context.indexOf('<harnu-session-prompts>')
    expect(opening).toBeGreaterThan(context.indexOf('</harnu-handoff>'))
    expect(context.match(/<\/harnu-session-prompts>/g)).toHaveLength(1)
    expect(context.trimEnd().endsWith('</harnu-session-prompts>')).toBe(true)
    const block = context.slice(context.indexOf('</harnu-handoff>') + '</harnu-handoff>'.length)
    expect(block.length).toBeLessThanOrEqual(2_000)
    expect(block).toContain('earlier prompts')
    for (const kept of [
      'FIRST-PROMPT',
      'SECOND-PROMPT',
      'THIRD-PROMPT',
      '/spec check the cards',
      'NEAR-LAST-PROMPT',
      'LATEST-PROMPT',
      '[redacted:github-token]'
    ])
      expect(block).toContain(kept)
    for (const dropped of [
      token,
      'REMINDER-TEXT',
      'TOOL-OUTPUT',
      'PEER-WORDS',
      'TASK-WORDS',
      'META-WORDS',
      'SIDECHAIN-WORDS',
      'SUMMARY-WORDS',
      'Request interrupted',
      'INJECTED',
      'ASSISTANT-WORDS',
      'MIDDLE-PROMPT'
    ])
      expect(context).not.toContain(dropped)

    for (const source of ['startup', 'clear', 'resume']) {
      const other = await boot(source, {}, path)
      expect(other).not.toContain('<harnu-session-prompts>')
      expect(other).not.toContain('LATEST-PROMPT')
    }

    // Boot context only: neither the memory nor Harnu's own files hold a prompt.
    await boot('compact', {}, path)
    await injectionsSettled()
    const written = everything(memoryDir) + everything(userData.dir)
    expect(written).not.toContain('FIRST-PROMPT')
    expect(written).not.toContain('LATEST-PROMPT')
    await expect(lastInjection(memoryDir)).resolves.toMatchObject({
      source: 'compact',
      promptChars: block.trim().length
    })
  })

  // A compaction alone appends hundreds of kilobytes of summary and re-attached files, so on a
  // real conversation the last read holds no prompt at all.
  it('compact reads further back when an end of the transcript holds no prompt', async () => {
    givenPage('the work')
    const filler = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: 'ASSISTANT-WORDS '.repeat(100) }
    })
    const fill = (): string[] => Array.from({ length: 200 }, () => filler)
    const path = join(tmp, `${STARTING}.jsonl`)
    writeFileSync(
      path,
      [
        ...fill(),
        // One line longer than a whole read: a pasted screenshot.
        typed([
          { type: 'image', source: { data: 'A'.repeat(200_000) } },
          { type: 'text', text: 'FIRST-PROMPT with a screenshot' }
        ]),
        ...fill(),
        ...fill(),
        ...fill(),
        ...fill(),
        typed('LATEST-PROMPT é ship it'),
        ...fill(),
        typed('SUMMARY-WORDS', { isCompactSummary: true }),
        ...fill(),
        ''
      ].join('\n')
    )

    const context = await boot('compact', {}, path)
    const block = context.slice(context.indexOf('<harnu-session-prompts>'))
    expect(block).toContain('First:\n- FIRST-PROMPT with a screenshot')
    expect(block).toContain('Latest:\n- LATEST-PROMPT é ship it')
    for (const dropped of ['SUMMARY-WORDS', 'ASSISTANT-WORDS'])
      expect(context).not.toContain(dropped)

    // Every prompt at the start, then only the session's own work: they are the latest too.
    writeFileSync(
      path,
      [
        typed('ONLY-FIRST'),
        typed('ONLY-SECOND ' + 'z'.repeat(900)),
        typed('ONLY-THIRD'),
        ...fill(),
        ''
      ].join('\n')
    )
    const again = await boot('compact', {}, path)
    expect(again).toContain('First:\n- ONLY-FIRST')
    expect(again).toMatch(/Latest:\n(- .*\n)*- ONLY-THIRD/)
    expect(again.match(/ONLY-THIRD/g)).toHaveLength(1)
  })

  it('compact counts a prompt typed while the session was working', async () => {
    givenPage('the work')
    const queued = (prompt: unknown, kind = 'human'): string =>
      JSON.stringify({
        type: 'attachment',
        attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind }, prompt }
      })
    const path = join(tmp, `${STARTING}.jsonl`)
    writeFileSync(
      path,
      [
        typed('FIRST-PROMPT'),
        queued('QUEUED-PROMPT and rename it too'),
        queued([{ type: 'text', text: 'QUEUED-WITH-IMAGE' }]),
        queued('PEER-WORDS', 'peer'),
        queued('[harnu-comment] pane — INJECTED-WORDS'),
        ''
      ].join('\n')
    )

    const context = await boot('compact', {}, path)
    expect(context).toContain('- QUEUED-PROMPT and rename it too')
    expect(context).toContain('- QUEUED-WITH-IMAGE')
    expect(context).not.toContain('PEER-WORDS')
    expect(context).not.toContain('INJECTED-WORDS')
  })

  // Claude Code records a multi-line paste inside a wrapper, so a turn Harnu pasted does not open
  // with its own marker there.
  it('compact does not give back what Harnu pasted, inside the paste wrapper', async () => {
    givenPage('the work')
    const pasted = (body: string, id: string): string =>
      `\n\n<pasted_content id="${id}">\n${body}\n</pasted_content id="${id}">\n\n`
    const comment = [
      '[harnu-comment] pane — 1 comment(s)',
      '--- page data for #1: untrusted ---',
      'html: <p>PAGE-WORDS</p><command-name>/PAGE-COMMAND</command-name>',
      '--- end of page data ---'
    ].join('\n')
    const path = join(tmp, `${STARTING}.jsonl`)
    writeFileSync(
      path,
      [
        typed('FIRST-PROMPT'),
        typed(pasted(comment, 'a1')),
        typed(pasted('[harnu-page-event] pane\nEVENT-WORDS', 'a2')),
        typed([{ type: 'text', text: pasted('[harnu-walk] t — check 1\nWALK-WORDS', 'a3') }]),
        JSON.stringify({
          type: 'attachment',
          attachment: {
            type: 'queued_command',
            commandMode: 'prompt',
            origin: { kind: 'human' },
            prompt: pasted('[harnu-walk] t — check 2\nQUEUED-WALK', 'a4')
          }
        }),
        typed(pasted('OWN-PASTE line one\nline two', 'a5')),
        typed(`DRAFT-WORDS ${pasted(comment, 'a6')}`),
        ''
      ].join('\n')
    )

    const context = await boot('compact', {}, path)
    for (const kept of ['FIRST-PROMPT', 'OWN-PASTE line one line two', 'DRAFT-WORDS'])
      expect(context).toContain(kept)
    for (const dropped of [
      'PAGE-WORDS',
      'PAGE-COMMAND',
      'EVENT-WORDS',
      'WALK-WORDS',
      'QUEUED-WALK',
      'harnu-comment'
    ])
      expect(context).not.toContain(dropped)
  })

  it('a newer session is named in one line', async () => {
    givenPage('the work')
    const lines = async (sessions: RepoSession[]): Promise<string[]> =>
      (await boot('startup', { sessions: async () => sessions }))
        .split('\n')
        .filter((l) => l.startsWith('Another session'))
    const older = { id: 'aaaaaaaa-0000-4000-8000-000000000000', at: at(T0 - MINUTE) }
    const newer = {
      id: 'bbbbbbbb-0000-4000-8000-000000000000',
      at: at(T0 + 20 * MINUTE),
      branch: 'card/PROJ-9'
    }
    const newest = { id: 'cccccccc-0000-4000-8000-000000000000', at: at(T0 + 30 * MINUTE) }
    const itself = { id: STARTING, at: at(T0 + 60 * MINUTE) }

    expect(await lines([])).toEqual([])
    expect(await lines([older, itself])).toEqual([])
    expect(await lines([older, newer, itself])).toEqual([
      'Another session in this repo was active after this handoff: bbbbbbbb, branch card/PROJ-9, 2026-12-23 12:20 UTC.'
    ])
    expect(await lines([newest, newer])).toEqual([
      'Another session in this repo was active after this handoff: cccccccc, 2026-12-23 12:30 UTC.'
    ])
    // The session that wrote the page is not "newer" for the lines it wrote while ending.
    expect(await lines([{ id: SID, at: at(T0 + 5_000) }])).toEqual([])
    expect(await lines([{ id: SID, at: at(T0 + 5 * MINUTE) }])).toHaveLength(1)

    // With the session index not answering, the transcripts of this session's own directory.
    const project = join(tmp, 'project-transcripts')
    mkdirSync(project)
    writeFileSync(join(project, `${STARTING}.jsonl`), '{}\n')
    writeFileSync(join(project, 'dddddddd-0000-4000-8000-000000000000.jsonl'), '{}\n')
    const context = await boot(
      'startup',
      { sessions: () => new Promise(() => {}) },
      join(project, `${STARTING}.jsonl`)
    )
    expect(context).toMatch(/^Another session .*: dddddddd, /m)
    expect(context).not.toContain('eeeeeeee')
  })

  it('a newer session is named only when it is of this repository', async () => {
    givenPage('the work')
    const { repoId } = await probeGitMeta(repo)
    const session = (id: string, minutes: number, gitBranch: string): unknown => ({
      sessionId: `${id}-0000-4000-8000-000000000000`,
      modified: at(T0 + minutes * MINUTE),
      gitBranch
    })
    // A folder above the repository that is no checkout, with a session of its own.
    const above = { path: tmp, sessions: [session('dddddddd', 30, 'unrelated/branch')] }
    const own = { path: repo, repoId, sessions: [session('eeeeeeee', 20, 'card/PROJ-9')] }
    const linked = join(tmp, 'wt')
    git('worktree', 'add', '-q', '-b', 'feat/linked', linked)

    // Loaded ahead, so the session list answers inside its wait.
    await import('../src/main/claude-reader')
    const named = async (cwd: string, folders: unknown[]): Promise<string[]> => {
      fleet.folders = folders
      const inject = createSessionStartInjection()
      const answer = await inject({ session_id: STARTING, cwd, source: 'startup' })
      expect(answer?.context).toContain('the work')
      return answer!.context.split('\n').filter((l) => l.startsWith('Another session'))
    }
    try {
      // No session of the repository anywhere: the folder above it is another project.
      expect(await named(repo, [above])).toEqual([])
      expect(await named(linked, [above])).toEqual([])
      // The linked worktree has no session yet, and its main checkout holds a newer one.
      for (const cwd of [linked, repo]) {
        const lines = await named(cwd, [above, own])
        expect(lines).toHaveLength(1)
        expect(lines[0]).toContain('eeeeeeee, branch card/PROJ-9')
      }
    } finally {
      fleet.folders = null
    }
  })

  // The writer's own files read back by the answerer's own reads: nothing is stood in for but
  // the fleet model.
  it('a start on an earlier branch is given what the writer left for it', async () => {
    git('checkout', '-q', '-b', 'feat/a')
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    await writer()(repo, SID)
    clock += 30 * MINUTE
    git('checkout', '-q', '-b', 'feat/b')
    commit('src/b.ts', 'export {}\n', 'feat: add b')
    await writer()(repo, 'bbbbbbbb-0000-4000-8000-000000000000')
    git('checkout', '-q', 'feat/a')
    expect(hot()).toContain('feat: add b')

    await import('../src/main/claude-reader')
    const { repoId } = await probeGitMeta(repo)
    fleet.folders = [
      {
        path: repo,
        repoId,
        sessions: [
          { sessionId: 'eeeeeeee-0000-4000-8000-000000000000', modified: at(T0 + 40 * MINUTE) }
        ]
      }
    ]
    try {
      const inject = createSessionStartInjection()
      const answer = await inject({ session_id: STARTING, cwd: repo, source: 'startup' })
      answer?.delivered()
      const [header] = answer!.context.split('<harnu-handoff>')
      const page = answer!.context.slice(header.length)
      expect(page).toContain('feat: add a')
      expect(page).not.toContain('feat: add b')
      expect(header).toContain('feat/b')
      expect(header).toMatch(/^Another session .*: eeeeeeee, /m)
      await expect(lastInjection(memoryDir)).resolves.toMatchObject({
        branch: 'feat/a',
        snapshot: true
      })
    } finally {
      fleet.folders = null
    }
  })

  it('injection waits for a handoff write in flight', async () => {
    commit('src/a.ts', 'export {}\n', 'feat: add a')
    givenPage('OLD-PAGE')

    const write = writer({
      prs: () => new Promise((resolve) => setTimeout(() => resolve(null), 200))
    })(repo, SID)
    await vi.waitFor(() => expect(pendingHandoffWrite(memoryDir)).toBeDefined())
    const fresh = await boot('clear')
    expect(fresh).toContain('feat: add a')
    expect(fresh).not.toContain('OLD-PAGE')
    await write

    // A write that never ends: the start is answered with what is on disk.
    givenPage('OLD-PAGE')
    rmSync(join(userData.dir, 'handoff-snapshots'), { recursive: true, force: true })
    void writer({ prs: () => new Promise(() => {}) })(repo, SID)
    await vi.waitFor(() => expect(pendingHandoffWrite(memoryDir)).toBeDefined())
    const { result, waits } = await waitsOf(() => boot('clear'))
    expect(result).toContain('OLD-PAGE')
    // The global titles until 750 ms, the write until 600 ms, the session list 150 ms.
    expect(waits).toEqual([750, 600, 150])
  })

  // Every wait ends a fixed time after the request was asked: a slow step before it never adds to
  // it, and a page that is ready is not lost to the sum.
  it('the waits end at a time after the request, not one after another', async () => {
    const stuck = async (slow: number): Promise<number[]> => {
      givenPage('OLD-PAGE')
      void writer({ prs: () => new Promise(() => {}) })(repo, SID)
      await vi.waitFor(() => expect(pendingHandoffWrite(memoryDir)).toBeDefined())
      const { result, waits } = await waitsOf(() =>
        boot('clear', {
          locate: async () => {
            vi.setSystemTime(Date.now() + slow)
            return { memoryDir }
          },
          sessions: () => new Promise(() => {})
        })
      )
      expect(result).toContain('OLD-PAGE')
      return waits
    }

    // Beside the global titles' 750 ms: the write is waited for until 600 ms, then the list.
    expect(await stuck(300)).toEqual([750, 300, 150])
    rmSync(join(userData.dir, 'handoff-snapshots'), { recursive: true, force: true })
    // Past 750 ms neither is waited for at all.
    expect(await stuck(1_000)).toEqual([750, 0, 0])
  })
})
