/**
 * The memory stays inside its project; a tracked link is not followed (BUG-394). Every verb and
 * every part of Harnu that reads or writes a project's memory, against real repositories made
 * here, under a fake home.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

const h = vi.hoisted(() => ({
  userData: '',
  projects: [] as string[],
  ipc: new Map<string, (event: unknown, args: unknown) => unknown>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userData,
    getAppPath: (): string => h.userData
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, args: unknown) => unknown): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('node-pty', () => ({ spawn: (): unknown => ({}) }))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({
    projects: h.projects.map((p) => ({ path: p }))
  })
}))

import { handleToolCall, registerMcpServer } from '../src/main/mcp/server'
import { WIRED_TOOLS } from '../src/main/mcp/tool-handlers'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { _resetIdempotencyRegistry } from '../src/main/mcp/idempotency-registry'
import {
  migrateMemory,
  readMemoryForFolder,
  resolveMemoryLocation
} from '../src/main/mcp/memory-store'
import { acceptProposal, globalRoot, proposeGlobalPage } from '../src/main/mcp/memory-global-store'
import { renderTypedPage } from '../src/main/mcp/memory-pages-core'
import { createDigestEngine, type DigestEngineDeps } from '../src/main/mcp/digest-engine'
import { emptyFacts } from '../src/main/mcp/digest-transcript'
import { hasDigest, heldBrief, indexImported, writeDigest } from '../src/main/memory-digest'
import { createHandoffWriter } from '../src/main/memory-handoff'
import { createSessionStartInjection } from '../src/main/handoff-injection'
import { recordMemoryDrafts } from '../src/main/mission-record'
import {
  registerRoadmapHandlers,
  resolveRoadmap,
  scanArtifactConventions
} from '../src/main/roadmap-ipc'
import { memoryNotFollowed, asker, type Ask } from '../src/main/mcp/memory-folder-link'
import { registerMemoryLocationHandlers } from '../src/main/memory-location-ipc'
import { registerMemoryReadHandlers } from '../src/main/memory-ipc'
import { registerMemoryHistoryHandlers } from '../src/main/memory-history-ipc'
import { createDigestImporter, importFirstOpen } from '../src/main/mcp/digest-import'
import { agentBrief } from '../src/main/handoff-brief'
import { loadCaptureIgnore } from '../src/main/mcp/capture-ignore-read'
import { setPromptIndex, type PromptIndex } from '../src/main/mcp/prompt-index'
import { globalStartAllowed } from '../src/main/handoff-global'
import { configureSessionRecords, noteSessionStarted } from '../src/main/session-records'
import { setMemoryConsolidation } from '../src/main/memory-runner/runtime'
import { setLazyDataDirMigration } from '../src/main/data-dir'
import { defaultPrWatchDeps, runPrWatchPass } from '../src/main/roadmap-pr-watch'
import { migrateDataDir } from '../src/main/migrations/data-dir'
import { registerMemoryClosedNotice } from '../src/main/memory-closed-notice'
import { realTmpdir } from './helpers/tmp'
import { useFakeHome } from './helpers/fake-home'

// Real git: the 5 s default is too short on a loaded machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

useFakeHome()

const OUTSIDE = 'OUTSIDE-CONTENT that is no page of this memory'
const HOT = 'MEMORY-HOT where we left off'
const SESSION = '7d2ce4e5-af5f-48d9-b20c-ade2f1608e8c'
const NOW = Date.parse('2026-11-02T10:00:00Z')

let root: string

beforeAll(async () => {
  const base = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-boundary-ud-'))
  h.userData = base
  await registerMcpServer(() => null, {
    bridge: { dispatch: vi.fn(async () => ({})) } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
      isFocused: () => false
    })
  })
})

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-boundary-'))
  h.projects = []
  _resetIdempotencyRegistry()
})
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-C', cwd, ...args], {
    stdio: 'ignore',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.test',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.test'
    }
  })
}

async function put(file: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}

interface Project {
  repo: string
  memory: string
  /** A folder outside the project, standing for what is the person's own. */
  away: string
}

const CARD = [
  '---',
  'id: BUG-1',
  'title: A card',
  'status: in-progress',
  'kind: bug',
  'complexity: trivial',
  'executedIn: card/a',
  'substrate: worktree',
  '---',
  '',
  'Body.',
  ''
].join('\n')

/** A repository with a memory of its own, untracked, as Harnu leaves one. */
async function project(name: string): Promise<Project> {
  const repo = path.join(root, name)
  const memory = path.join(repo, '.harnu', 'memory')
  await put(path.join(repo, 'README.md'), 'x\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', 'README.md')
  git(repo, 'commit', '-qm', 'start')
  await put(path.join(memory, 'hot.md'), `# Where we left off\n\n${HOT}\n`)
  await put(path.join(memory, 'decisions.md'), '# Decisions\n')
  await put(path.join(memory, 'sessions', '2026-11-01-aaaaaaaa.md'), '# A session\n')
  await put(path.join(memory, 'roadmap', 'bug-1-a-card.md'), CARD)
  h.projects.push(repo)
  return { repo, memory, away: path.join(root, `${name}-own`) }
}

/** The whole memory moved to a folder of the person's, and a link to it left in its place. */
async function linkMemory(p: Project): Promise<string> {
  const to = path.join(p.away, 'memory')
  await fs.mkdir(p.away, { recursive: true })
  await fs.rename(p.memory, to)
  await fs.symlink(to, p.memory)
  await put(path.join(to, 'other.md'), OUTSIDE)
  return to
}

/** `rel` of the memory replaced by a link to `to`. */
async function linkPage(p: Project, rel: string, to: string): Promise<void> {
  const link = path.join(p.memory, rel)
  await fs.mkdir(path.dirname(link), { recursive: true })
  await fs.rm(link, { recursive: true, force: true })
  await fs.symlink(to, link)
}

/** A link that git tracks: added to the project and committed. */
function track(p: Project, rel = ''): void {
  git(p.repo, 'add', '-f', path.posix.join('.harnu/memory', rel))
  git(p.repo, 'commit', '-qm', 'a link')
}

/** Every file under `dir` and what it holds. */
async function held(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const e of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue
    const file = path.join(e.parentPath, e.name)
    out[path.relative(dir, file)] = await fs.readFile(file, 'utf8')
  }
  return out
}

async function call(op: string, p: Project, args: Record<string, unknown> = {}): Promise<string> {
  const def = WIRED_TOOLS.find((t) => t.op === op)!
  const res: CallToolResult = await handleToolCall(def, { folder: p.repo, ...args })
  return res.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n')
}

const VERBS: [string, Record<string, unknown>][] = [
  ['memory_read', {}],
  ['memory_read', { page: 'hot' }],
  ['memory_query', { query: 'left' }],
  ['memory_append', { page: 'decisions', entry: 'A decision.' }],
  ['memory_append', { page: 'hot', entry: 'A new hot.' }],
  ['create_card', { title: 'Another', kind: 'bug', complexity: 'trivial', body: 'Body text.' }],
  ['update_card', { slug: 'bug-1-a-card', appendBody: 'More.' }],
  ['move_card', { slug: 'bug-1-a-card', to: 'review' }]
]

describe('a memory folder that is a tracked link is not read or written', () => {
  async function tracked(): Promise<{ p: Project; to: string }> {
    const p = await project('tracked')
    const to = await linkMemory(p)
    track(p)
    return { p, to }
  }

  it.skipIf(process.platform === 'win32').each(VERBS)(
    'by %s: the answer says why and names the link, and nothing changes',
    async (op, args) => {
      const { p, to } = await tracked()
      const before = await held(to)

      const answer = await call(op, p, args)

      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).toContain('.harnu/memory')
      expect(answer).not.toContain(HOT)
      expect(answer).not.toContain('OUTSIDE-CONTENT')
      expect(await held(to)).toEqual(before)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'the same call works once the link is a folder again, with no restart',
    async () => {
      const { p, to } = await tracked()
      const args = { page: 'decisions', entry: 'A decision.' }
      expect(await call('memory_append', p, args)).toContain('MEMORY_LINK_TRACKED')

      await fs.rm(p.memory)
      await fs.rename(to, p.memory)

      expect(await call('memory_append', p, args)).toContain('"ok":true')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'by the pane: it says why and names the link, and shows nothing of it',
    async () => {
      const { p } = await tracked()

      const data = await readMemoryForFolder(p.repo)

      expect(data).toMatchObject({
        notFollowed: { link: '.harnu/memory', why: 'tracked' },
        hot: null,
        hotPreview: '',
        decisions: null,
        timeline: []
      })
    }
  )

  it.skipIf(process.platform === 'win32').each(['startup', 'compact'])(
    'by a session start (%s): the session starts, with no memory of the project',
    async (source) => {
      const { p } = await tracked()
      const answerer = createSessionStartInjection({
        enabled: async () => true,
        globalBlock: async () => 'GLOBAL-BLOCK',
        sessions: async () => []
      })

      const answer = await answerer(
        { source, cwd: p.repo, session_id: SESSION },
        { role: 'inject' }
      )

      expect(answer?.context).toBe('GLOBAL-BLOCK')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'by the handoff file, a digest, the link index and a mission record: nothing is written',
    async () => {
      const { p, to } = await tracked()
      const before = await held(to)
      const write = createHandoffWriter({
        now: () => NOW,
        locale: () => 'en',
        prs: async () => null,
        log: () => {}
      })

      await expect(write(p.repo, SESSION)).resolves.toBeUndefined()
      await expect(
        writeDigest(p.repo, 'sessions/2026-11-02-bbbbbbbb', '# Digest\n', SESSION)
      ).rejects.toThrow('MEMORY_LINK_TRACKED')
      await expect(hasDigest(p.repo, SESSION)).rejects.toThrow('MEMORY_LINK_TRACKED')
      await expect(indexImported(p.repo)).rejects.toThrow('MEMORY_LINK_TRACKED')
      const drafts = [{ id: 'd1', page: 'decisions', entry: 'x', mission: 'mnt-00000001' }]
      const recorded = await recordMemoryDrafts(p.repo, drafts as never, ['d1'], NOW)

      expect(recorded.written).toEqual([])
      expect(recorded.failed[0]?.error).toContain('MEMORY_LINK_TRACKED')
      expect(await held(to)).toEqual(before)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'by the board: it is not listed, and the project’s own documents still are',
    async () => {
      const { p } = await tracked()
      await put(path.join(p.repo, 'docs', 'adr', 'BUG-1-x.md'), 'x\n')

      await expect(resolveRoadmap(p.repo)).rejects.toThrow('MEMORY_LINK_TRACKED')
      expect(await scanArtifactConventions(p.repo, 'BUG-1')).toEqual({
        prd: null,
        adr: 'docs/adr/BUG-1-x.md'
      })
    }
  )

  it.skipIf(process.platform === 'win32')('by moving the memory elsewhere', async () => {
    const { p, to } = await tracked()
    const before = await held(to)
    const central = path.join(root, 'central')

    const report = await migrateMemory({
      folder: p.repo,
      from: { mode: 'in-project' },
      to: { mode: 'central', root: central }
    })

    expect(report).toMatchObject({ ok: false })
    expect(report.detail).toContain('MEMORY_LINK_TRACKED')
    expect(await held(to)).toEqual(before)
    await expect(fs.stat(central)).rejects.toThrow()
  })

  it.skipIf(process.platform === 'win32')(
    'by the check of a global page, which reads the names of the memory',
    async () => {
      const p = await project('global')
      const name = 'rule-retry'
      await put(
        path.join(p.memory, 'pages', `${name}.md`),
        renderTypedPage(
          {
            id: 'e-0a1b2c3d',
            kind: 'rule',
            title: 'Retry once',
            valid_from: '2026-12-01',
            author: 'agent',
            evidence: ['[[decisions]]']
          },
          'Retry the call once, as UTF-8 asks.\n'
        )
      )
      const root2 = globalRoot()
      const proposed = await proposeGlobalPage(root2, {
        checkout: p.repo,
        memoryDir: p.memory,
        page: `pages/${name}`,
        proposedBy: 'agent',
        now: new Date(NOW)
      })
      if (!proposed.ok) throw new Error(`${proposed.error}: ${proposed.detail}`)
      await linkMemory(p)
      track(p)

      const accepted = await acceptProposal(root2, proposed.proposalId, { now: new Date(NOW) })

      expect(accepted).toMatchObject({ ok: false })
      expect(JSON.stringify(accepted)).toContain('MEMORY_LINK_TRACKED')
    }
  )

  it.skipIf(process.platform === 'win32').each(['.capy', '.capy/memory'])(
    'by the copy of an older data folder, where %s is the link',
    async (at) => {
      const p = await project('older')
      await fs.rm(path.join(p.repo, '.harnu'), { recursive: true })
      const to = path.join(p.away, 'data')
      await put(path.join(to, at === '.capy' ? 'memory/hot.md' : 'hot.md'), 'see .capy/x\n')
      const link = path.join(p.repo, at)
      await fs.mkdir(path.dirname(link), { recursive: true })
      await fs.symlink(to, link)
      git(p.repo, 'add', '-f', at)
      git(p.repo, 'commit', '-qm', 'a link')
      const before = await held(to)

      const res = await migrateDataDir(p.repo)

      expect(res).toMatchObject({ outcome: 'error' })
      expect(JSON.stringify(res)).toContain('MEMORY_LINK_TRACKED')
      await expect(fs.lstat(path.join(p.repo, '.harnu'))).rejects.toThrow()
      expect(await held(to)).toEqual(before)
    }
  )
})

describe('a page inside the memory that is a tracked link leading out of it', () => {
  /** Where the link leads: out of the project, or into the project and out of the memory. */
  const places: [string, (p: Project) => string][] = [
    ['out of the project', (p) => path.join(p.away, 'page.md')],
    ['into the project', (p) => path.join(p.repo, 'docs', 'page.md')]
  ]

  it.skipIf(process.platform === 'win32').each(places)(
    'leading %s: neither it nor anything of that memory is read or written',
    async (_, to) => {
      const p = await project('page')
      const target = to(p)
      await put(target, OUTSIDE)
      await linkPage(p, 'pages/rule-x.md', target)
      track(p, 'pages/rule-x.md')

      for (const [op, args] of [
        ['memory_read', { page: 'pages/rule-x' }],
        ['memory_read', { page: 'hot' }],
        ['memory_append', { page: 'pages/rule-x', entry: 'More.' }],
        ['memory_query', { query: 'OUTSIDE' }]
      ] as const) {
        const answer = await call(op, p, args)
        expect(answer).toContain('MEMORY_LINK_TRACKED')
        expect(answer).toContain('.harnu/memory/pages/rule-x.md')
        expect(answer).not.toContain('OUTSIDE-CONTENT')
      }
      expect(await fs.readFile(target, 'utf8')).toBe(OUTSIDE)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'whose target is not made yet: it is not made',
    async () => {
      const p = await project('dangling')
      const target = path.join(p.away, 'not-yet.md')
      await fs.mkdir(p.away, { recursive: true })
      await linkPage(p, 'hot.md', target)
      track(p, 'hot.md')

      const answer = await call('memory_append', p, { page: 'hot', entry: 'A new hot.' })

      expect(answer).toContain('MEMORY_LINK_TRACKED')
      await expect(fs.lstat(target)).rejects.toThrow()
    }
  )

  it.skipIf(process.platform === 'win32')('that is a folder of pages', async () => {
    const p = await project('folder')
    const to = path.join(p.away, 'board')
    await put(path.join(to, 'keep.md'), OUTSIDE)
    await linkPage(p, 'roadmap', to)
    track(p, 'roadmap')

    const answer = await call('create_card', p, {
      title: 'Another',
      kind: 'bug',
      complexity: 'trivial',
      body: 'Body text.'
    })

    expect(answer).toContain('.harnu/memory/roadmap')
    expect(await held(to)).toEqual({ 'keep.md': OUTSIDE })
  })

  it.skipIf(process.platform === 'win32')(
    'reached through another link of the memory',
    async () => {
      const p = await project('chain')
      await put(path.join(p.away, 'page.md'), OUTSIDE)
      // The first link stays inside the memory; only the one it leads to is tracked.
      await linkPage(p, 'pages/rule-second.md', path.join(p.away, 'page.md'))
      track(p, 'pages/rule-second.md')
      await linkPage(p, 'pages/rule-first.md', 'rule-second.md')

      expect(await call('memory_read', p, { page: 'pages/rule-first' })).toContain(
        '.harnu/memory/pages/rule-second.md'
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'found through a folder link of the person’s own that leads into the project',
    async () => {
      const p = await project('through')
      const docs = path.join(p.repo, 'docs', 'notes')
      await put(path.join(p.away, 'page.md'), OUTSIDE)
      await fs.mkdir(docs, { recursive: true })
      await fs.symlink(path.join(p.away, 'page.md'), path.join(docs, 'rule-deep.md'))
      git(p.repo, 'add', '-f', 'docs/notes/rule-deep.md')
      git(p.repo, 'commit', '-qm', 'a link')
      await linkPage(p, 'pages', docs)

      expect(await call('memory_read', p, { page: 'pages/rule-deep' })).toContain(
        'docs/notes/rule-deep.md'
      )
    }
  )

  it.skipIf(process.platform === 'win32')(
    'a tracked link from inside the memory to inside it works',
    async () => {
      const p = await project('inside')
      await linkPage(p, 'pages/rule-x.md', path.join('..', 'decisions.md'))
      track(p, 'pages/rule-x.md')

      expect(await call('memory_read', p, { page: 'hot' })).toContain(HOT)
    }
  )
})

describe('a person’s own linked memory folder works as before', () => {
  it.skipIf(process.platform === 'win32')('read, written and shown', async () => {
    const p = await project('own')
    const to = await linkMemory(p)

    expect(await call('memory_read', p, { page: 'hot' })).toContain(HOT)
    expect(await call('memory_append', p, { page: 'decisions', entry: 'MINE.' })).toContain(
      '"ok":true'
    )
    expect(await fs.readFile(path.join(to, 'decisions.md'), 'utf8')).toContain('MINE.')
    expect((await readMemoryForFolder(p.repo)).hot).toContain(HOT)
    expect((await readMemoryForFolder(p.repo)).notFollowed).toBeUndefined()
  })

  it.skipIf(process.platform === 'win32')(
    'a page of the person’s own that is a link out is written through',
    async () => {
      const p = await project('own-page')
      const target = path.join(p.away, 'hot.md')
      await put(target, 'MINE\n')
      await linkPage(p, 'hot.md', target)

      expect(await call('memory_append', p, { page: 'hot', entry: 'WRITTEN.' })).toContain(
        '"ok":true'
      )
      expect(await fs.readFile(target, 'utf8')).toContain('WRITTEN.')
    }
  )

  it('central storage works as before', async () => {
    const p = await project('central')
    const central = path.join(root, 'storage')
    await migrateMemory({
      folder: p.repo,
      from: { mode: 'in-project' },
      to: { mode: 'central', root: central }
    })

    expect((await fs.readdir(central)).length).toBe(1)
  })

  it('a memory with no link asks git nothing', async () => {
    const p = await project('plain')
    const found = process.env.PATH
    process.env.PATH = path.join(root, 'empty')
    try {
      await expect(resolveMemoryLocation(p.repo)).resolves.toMatchObject({ memoryDir: p.memory })
    } finally {
      process.env.PATH = found
    }
  })
})

describe('when git gives no answer', () => {
  it.skipIf(process.platform === 'win32').each(['the folder', 'a page'])(
    'the link (%s) is named as unchecked, never as an empty memory, and nothing is written',
    async (what) => {
      const p = await project('unknown')
      if (what === 'the folder') await linkMemory(p)
      else {
        await put(path.join(p.away, 'page.md'), 'MINE\n')
        await linkPage(p, 'pages/rule-x.md', path.join(p.away, 'page.md'))
      }
      const decisions = await fs.readFile(path.join(p.memory, 'decisions.md'), 'utf8')
      const found = process.env.PATH
      process.env.PATH = path.join(root, 'empty')
      try {
        const answer = await call('memory_append', p, { page: 'decisions', entry: 'x' })
        expect(answer).toContain('MEMORY_LINK_UNKNOWN')
        expect(answer).not.toContain('MEMORY_LINK_TRACKED')
        expect((await readMemoryForFolder(p.repo)).notFollowed?.why).toBe('unknown')
      } finally {
        process.env.PATH = found
      }
      expect(await fs.readFile(path.join(p.memory, 'decisions.md'), 'utf8')).toBe(decisions)
    }
  )
})

describe('many projects, the closed one in the middle', () => {
  it.skipIf(process.platform === 'win32')(
    'the pull request pass skips it and moves the cards of the others',
    async () => {
      const [a, b, c] = [await project('one'), await project('two'), await project('three')]
      await linkMemory(b)
      track(b)
      const moved: string[] = []

      await runPrWatchPass({
        ...defaultPrWatchDeps(),
        enabled: async () => true,
        findPrs: async () => ({
          ghAvailable: true,
          branches: { 'card/a': [{ number: 7, state: 'OPEN', branch: 'card/a' }] } as never
        }),
        move: async (folder) => {
          moved.push(folder)
          return { ok: true, moved: true } as never
        },
        notify: () => {}
      })

      expect(moved).toEqual([a.repo, c.repo])
    }
  )

  it.skipIf(process.platform === 'win32')(
    'the catch-up of digests skips it without a notice per session, and writes the others',
    async () => {
      const [a, b, c] = [await project('one'), await project('two'), await project('three')]
      await linkMemory(b)
      track(b)
      const folders: Record<string, string> = { s1: a.repo, s2: b.repo, s3: c.repo }
      const notify = vi.fn()
      const written: string[] = []
      const facts = {
        ...emptyFacts(),
        userTurns: 5,
        firstAt: '2026-11-02T08:00:00.000Z',
        lastAt: '2026-11-02T09:00:00.000Z'
      }
      const engine = createDigestEngine({
        resolveSession: async (id) => ({
          transcriptPath: `/t/${id}.jsonl`,
          folder: folders[id]!,
          created: '2026-11-02T07:00:00.000Z'
        }),
        readFacts: async () => ({ facts, offset: 1 }),
        readTruth: async () => ({ titles: {} }) as never,
        gatherGit: async () => ({ kind: 'no-repo' }) as never,
        writeDigest: async (folder, page, entry, id) => {
          const res = await writeDigest(folder, page, entry, id)
          written.push(folder)
          return res
        },
        writeHandoff: async () => undefined,
        captureRefusal: async () => null,
        memoryCheckout: async (folder) => folder,
        hasDigest,
        notify,
        now: () => NOW + 2 * 60 * 60 * 1000,
        setTimer: () => 0,
        clearTimer: () => {}
      } as DigestEngineDeps)

      await engine.catchUp(
        ['s1', 's2', 's3'].map((sessionId) => ({
          sessionId,
          folder: folders[sessionId]!,
          transcriptPath: `/t/${sessionId}.jsonl`,
          mtimeMs: NOW
        }))
      )
      await engine.digestNow('s2', 'compacted' as never)
      engine.close()

      expect(written.sort()).toEqual([a.repo, c.repo].sort())
      expect(notify).not.toHaveBeenCalled()
    }
  )

  it.skipIf(process.platform === 'win32')(
    'the person is told once for each project, naming the link and what to do',
    async () => {
      const [a, b] = [await project('one'), await project('two')]
      for (const p of [a, b]) {
        await linkMemory(p)
        track(p)
      }
      const told: { folderPath: string; description: string }[] = []
      const stop = registerMemoryClosedNotice(async (notice) => {
        told.push(notice)
      })

      for (const p of [a, a, b, a]) {
        await expect(resolveMemoryLocation(p.repo)).rejects.toThrow('MEMORY_LINK_TRACKED')
      }
      await vi.waitFor(() => expect(told).toHaveLength(2))
      stop()

      expect(told.map((n) => n.folderPath).sort()).toEqual([a.repo, b.repo].sort())
      expect(told[0]!.description).toContain('.harnu/memory')
      expect(told[0]!.description).toContain('git rm --cached')
    }
  )
})

describe('the unchecked way to the memory folder', () => {
  it('is imported only by what shows where it is or looks for the checkout', async () => {
    const src = path.join(__dirname, '..', 'src')
    const users: string[] = []
    for (const e of await fs.readdir(src, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || !/\.(ts|vue)$/.test(e.name)) continue
      const file = path.join(e.parentPath, e.name)
      if (/\bmemoryPlace\b/.test(await fs.readFile(file, 'utf8'))) {
        users.push(path.relative(src, file).split(path.sep).join('/'))
      }
    }

    expect(users.sort()).toEqual([
      'main/mcp/memory-store.ts',
      'main/memory-location-ipc.ts',
      'main/roadmap-ipc.ts',
      'main/roadmap-pr-watch.ts'
    ])
  })
})

const posixOnly = process.platform === 'win32'

/** A link from the memory's `rel` to a page of the person's, added to the project's repository. */
async function trackedPage(p: Project, rel: string): Promise<void> {
  await put(path.join(p.away, 'page.md'), OUTSIDE)
  await linkPage(p, rel, path.join(p.away, 'page.md'))
  track(p, rel)
}

async function withoutGit<T>(run: () => Promise<T>): Promise<T> {
  const found = process.env.PATH
  process.env.PATH = path.join(root, 'empty')
  try {
    return await run()
  } finally {
    process.env.PATH = found
  }
}

describe('while the copy of an older data folder is held back', () => {
  beforeEach(() => setLazyDataDirMigration(true))
  afterEach(() => setLazyDataDirMigration(false))

  /** A project whose memory is still in the older data folder. */
  async function older(name: string): Promise<Project> {
    const p = await project(name)
    await fs.rm(path.join(p.repo, '.harnu'), { recursive: true })
    p.memory = path.join(p.repo, '.capy', 'memory')
    return p
  }

  it.skipIf(posixOnly)(
    'by a tracked link: closed with the link named, nothing is made, and copied once it is gone',
    async () => {
      const p = await older('held')
      await put(path.join(p.memory, 'hot.md'), 'OLD-HOT\n')
      await put(path.join(p.away, 'page.md'), OUTSIDE)
      await linkPage(p, 'pages/rule-x.md', path.join(p.away, 'page.md'))
      git(p.repo, 'add', '-f', '.capy/memory/pages/rule-x.md')
      git(p.repo, 'commit', '-qm', 'a link')

      const answer = await call('memory_read', p)
      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).toContain('.capy/memory/pages/rule-x.md')
      expect(answer).not.toContain('No project memory')
      expect((await readMemoryForFolder(p.repo)).notFollowed?.why).toBe('tracked')
      expect(await call('memory_append', p, { page: 'hot', entry: 'NEW.' })).toContain(
        'MEMORY_LINK_TRACKED'
      )
      await expect(fs.lstat(path.join(p.repo, '.harnu', 'memory'))).rejects.toThrow()

      git(p.repo, 'rm', '-q', '--cached', '.capy/memory/pages/rule-x.md')
      await fs.rm(path.join(p.memory, 'pages', 'rule-x.md'))

      expect(await call('memory_read', p, { page: 'hot' })).toContain('OLD-HOT')
    }
  )

  it.skipIf(posixOnly)(
    'with something else already in the new data folder: still closed, and copied once it is gone',
    async () => {
      const p = await older('held-out')
      await put(path.join(p.memory, 'hot.md'), 'OLD-HOT\n')
      await put(path.join(p.away, 'page.md'), OUTSIDE)
      await linkPage(p, 'pages/rule-x.md', path.join(p.away, 'page.md'))
      git(p.repo, 'add', '-f', '.capy/memory/pages/rule-x.md')
      expect(await call('memory_read', p)).toContain('MEMORY_LINK_TRACKED')

      await put(path.join(p.repo, '.harnu', 'out', 'report.md'), 'A report.\n')
      const answer = await call('memory_read', p)
      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).not.toContain('No project memory')

      git(p.repo, 'rm', '-q', '--cached', '.capy/memory/pages/rule-x.md')
      await fs.rm(path.join(p.memory, 'pages', 'rule-x.md'))

      expect(await call('memory_read', p, { page: 'hot' })).toContain('OLD-HOT')
      expect(await fs.readFile(path.join(p.repo, '.harnu', 'out', 'report.md'), 'utf8')).toBe(
        'A report.\n'
      )
    }
  )

  it.skipIf(posixOnly)(
    'found with the new data folder already there, as after a restart: closed, not empty',
    async () => {
      const p = await older('restarted')
      await put(path.join(p.repo, '.harnu', 'out', 'report.md'), 'A report.\n')
      await put(path.join(p.memory, 'hot.md'), 'OLD-HOT\n')
      await put(path.join(p.away, 'page.md'), OUTSIDE)
      await linkPage(p, 'pages/rule-x.md', path.join(p.away, 'page.md'))
      git(p.repo, 'add', '-f', '.capy/memory/pages/rule-x.md')

      const answer = await call('memory_read', p)

      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).not.toContain('No project memory')
    }
  )

  /** What a restart of Harnu forgets. */
  const restart = (): void => setLazyDataDirMigration(true)
  const report = (p: Project): Promise<void> =>
    put(path.join(p.repo, '.harnu', 'out', 'report.md'), 'A report.\n')

  it.skipIf(posixOnly)(
    'and Harnu restarts before the link is gone: the old memory is still copied',
    async () => {
      const p = await older('owed')
      await report(p)
      await put(path.join(p.memory, 'hot.md'), 'OLD-HOT\n')
      await put(path.join(p.away, 'page.md'), OUTSIDE)
      await linkPage(p, 'pages/rule-x.md', path.join(p.away, 'page.md'))
      git(p.repo, 'add', '-f', '.capy/memory/pages/rule-x.md')
      expect(await call('memory_read', p)).toContain('MEMORY_LINK_TRACKED')

      restart()
      git(p.repo, 'rm', '-q', '--cached', '.capy/memory/pages/rule-x.md')
      await fs.rm(path.join(p.memory, 'pages', 'rule-x.md'))

      expect(await call('memory_read', p, { page: 'hot' })).toContain('OLD-HOT')
    }
  )

  it.skipIf(posixOnly)(
    'of a person’s own linked memory, and Harnu restarts: the old memory is still copied',
    async () => {
      const p = await older('owed-own')
      await report(p)
      const to = path.join(p.away, 'memory')
      await put(path.join(to, 'hot.md'), 'OLD-HOT\n')
      await fs.rm(p.memory, { recursive: true, force: true })
      await fs.mkdir(path.dirname(p.memory), { recursive: true })
      await fs.symlink(to, p.memory)
      await withoutGit(async () => {
        expect(await call('memory_read', p)).toContain('MEMORY_LINK_UNKNOWN')
      })

      restart()

      expect(await call('memory_read', p, { page: 'hot' })).toContain('OLD-HOT')
      expect((await fs.lstat(path.join(p.repo, '.harnu', 'memory'))).isSymbolicLink()).toBe(true)
    }
  )

  it.skipIf(posixOnly)(
    'but a memory that was copied once and then deleted is never copied back',
    async () => {
      const p = await older('moved')
      await put(path.join(p.memory, 'hot.md'), 'OLD-HOT\n')
      expect(await call('memory_read', p, { page: 'hot' })).toContain('OLD-HOT')

      // Deleted by hand; the older folder is still there.
      await fs.rm(path.join(p.repo, '.harnu', 'memory'), { recursive: true })
      restart()

      expect(await call('memory_read', p)).toContain('No project memory')
      await expect(fs.lstat(path.join(p.repo, '.harnu', 'memory'))).rejects.toThrow()
    }
  )

  it.skipIf(posixOnly)(
    'because git gave no answer: could not check, never empty, and copied at the next call',
    async () => {
      const p = await older('slow')
      const to = path.join(p.away, 'data')
      await put(path.join(to, 'memory', 'hot.md'), 'OLD-HOT\n')
      await fs.symlink(to, path.join(p.repo, '.capy'))

      await withoutGit(async () => {
        const answer = await call('memory_read', p)
        expect(answer).toContain('MEMORY_LINK_UNKNOWN')
        expect(answer).not.toContain('No project memory')
        expect(await call('memory_append', p, { page: 'hot', entry: 'NEW.' })).toContain(
          'MEMORY_LINK_UNKNOWN'
        )
      })
      await expect(fs.lstat(path.join(p.repo, '.harnu', 'memory'))).rejects.toThrow()

      expect(await call('memory_read', p, { page: 'hot' })).toContain('OLD-HOT')
    }
  )
})

describe('where the memory is, when it is closed', () => {
  it.skipIf(posixOnly)('nothing of it is offered to be moved', async () => {
    const p = await project('located')
    h.projects = [p.repo]
    registerMemoryLocationHandlers()
    const where = async (): Promise<boolean> => {
      const out = (await h.ipc.get('memoryLocation:getForFolder')!(null, {
        folder: p.repo
      })) as { ok: boolean; exists: boolean }
      expect(out.ok).toBe(true)
      return out.exists
    }
    await put(path.join(p.away, 'page.md'), OUTSIDE)
    expect(await where()).toBe(true)

    await linkPage(p, 'pages/rule-x.md', path.join(p.away, 'page.md'))
    git(p.repo, 'add', '-f', '.harnu/memory/pages/rule-x.md')

    expect(await where()).toBe(false)
  })
})

describe('the notice waits for the window', () => {
  it.skipIf(posixOnly).each(['the send fails', 'the window answers not ok'])(
    'every closed project is told once, when %s at first',
    async (how) => {
      const closed: Project[] = []
      for (const name of ['one', 'two', 'three']) {
        const p = await project(name)
        await linkMemory(p)
        track(p)
        closed.push(p)
      }
      let up = false
      let tries = 0
      const told: string[] = []
      const stop = registerMemoryClosedNotice(async (notice) => {
        tries++
        if (!up) {
          if (how === 'the send fails') throw new Error('no window to dispatch')
          return { ok: false }
        }
        told.push(notice.folderPath)
        return { ok: true }
      })
      for (const p of closed) {
        await expect(resolveMemoryLocation(p.repo)).rejects.toThrow('MEMORY_LINK_TRACKED')
      }
      await vi.waitFor(() => expect(tries).toBeGreaterThanOrEqual(3))
      expect(told).toEqual([])

      up = true

      await vi.waitFor(() => expect(told).toHaveLength(3), { timeout: 10_000 })
      for (const p of closed) {
        await expect(resolveMemoryLocation(p.repo)).rejects.toThrow('MEMORY_LINK_TRACKED')
      }
      await new Promise((done) => setTimeout(done, 200))
      stop()
      expect(told.sort()).toEqual(closed.map((p) => p.repo).sort())
    },
    20_000
  )
})

describe('whose link it is', () => {
  it.skipIf(posixOnly).each(['.harnu', '.harnu/memory'])(
    'the person’s own link at %s over files git tracks is theirs',
    async (at) => {
      const p = await project('moved')
      git(p.repo, 'add', '-f', '.harnu/memory/hot.md', '.harnu/memory/decisions.md')
      git(p.repo, 'commit', '-qm', 'the memory')
      const link = path.join(p.repo, at)
      const to = path.join(p.away, 'moved')
      await fs.mkdir(p.away, { recursive: true })
      await fs.rename(link, to)
      await fs.symlink(to, link)

      expect(await call('memory_read', p, { page: 'hot' })).toContain(HOT)
      expect(await call('memory_append', p, { page: 'decisions', entry: 'MINE.' })).toContain(
        '"ok":true'
      )
      expect((await readMemoryForFolder(p.repo)).notFollowed).toBeUndefined()
    }
  )

  it.skipIf(posixOnly)(
    'the person’s own link where git tracks a plain page is theirs',
    async () => {
      const p = await project('own-page')
      const page = path.join(p.memory, 'pages', 'shared.md')
      await put(page, 'Tracked.\n')
      git(p.repo, 'add', '-f', '.harnu/memory/pages/shared.md')
      git(p.repo, 'commit', '-qm', 'a page')
      await put(path.join(p.away, 'shared.md'), 'Theirs.\n')
      await fs.rm(page)
      await fs.symlink(path.join(p.away, 'shared.md'), page)

      expect(await call('memory_read', p, { page: 'hot' })).toContain(HOT)
      expect((await readMemoryForFolder(p.repo)).notFollowed).toBeUndefined()
    }
  )

  it.skipIf(posixOnly)('a link the index holds under other letters is still closed', async () => {
    const p = await project('letters')
    await linkMemory(p)
    const ask: Ask = async () => '120000 0123456789 0\t.harnu/MEMÓRY\0'

    expect(await memoryNotFollowed(p.memory, ask)).toMatchObject({ why: 'tracked' })
  })
})

describe('what the person is told to do', () => {
  it.skipIf(posixOnly)('a plain path gets a command, and the command works', async () => {
    const p = await project('command')
    await trackedPage(p, 'pages/rule-x.md')

    const answer = await call('memory_read', p)

    expect(answer).toContain('git rm --cached -- .harnu/memory/pages/rule-x.md')
    git(p.repo, 'rm', '-q', '--cached', '--', '.harnu/memory/pages/rule-x.md')
    expect(await call('memory_read', p, { page: 'hot' })).toContain(HOT)
  })

  it.skipIf(posixOnly).each(['$(touch x).md', 'rule x.md', "rule'x.md", 'rule-ú.md'])(
    'a path that is not made of plain characters (%s) gets words only',
    async (name) => {
      const p = await project('words')
      await trackedPage(p, `pages/${name}`)

      const answer = await call('memory_read', p)

      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).not.toContain('git rm')
      expect(answer).toContain('stop tracking it')
      expect((await readMemoryForFolder(p.repo)).notFollowed).not.toHaveProperty('untrack')
    }
  )

  it.skipIf(posixOnly)(
    'a link another repository holds is told with its folder and no command',
    async () => {
      const p = await project('other')
      const to = path.join(p.away, 'kept')
      await fs.mkdir(p.away, { recursive: true })
      await fs.rename(p.memory, to)
      await fs.symlink(to, p.memory)
      await put(path.join(p.away, 'page.md'), OUTSIDE)
      git(to, 'init', '-q', '-b', 'main')
      await fs.mkdir(path.join(to, 'pages'))
      await fs.symlink(path.join(p.away, 'page.md'), path.join(to, 'pages', 'rule-x.md'))
      git(to, 'add', 'pages/rule-x.md')

      const answer = await call('memory_read', p)

      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).toContain(to)
      expect(answer).not.toContain('git rm')
      expect((await readMemoryForFolder(p.repo)).notFollowed).toMatchObject({ folder: to })
    }
  )
})

describe('a name a project chose', () => {
  it.skipIf(posixOnly)(
    'loses line breaks and control characters, and reaches the board as a field',
    async () => {
      const p = await project('name')
      await trackedPage(p, 'pages/a\nNOTE "x"\u0007.md')
      registerRoadmapHandlers(() => null)

      const answer = await call('memory_read', p)
      const board = (await h.ipc.get('roadmap:load')!({}, { folder: p.repo })) as {
        closed?: { link: string; why: string }
      }

      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).not.toContain('\nNOTE')
      expect(answer).not.toContain('\u0007')
      expect(board.closed?.why).toBe('tracked')
      expect(board.closed?.link).toMatch(/^\.harnu\/memory\/pages\/a.NOTE "x".\.md$/)
    }
  )

  it.skipIf(posixOnly)('the board’s summary says closed, not empty', async () => {
    const p = await project('peek')
    await linkMemory(p)
    track(p)
    registerRoadmapHandlers(() => null)

    const peek = await h.ipc.get('roadmap:peek')!({}, { folder: p.repo })

    expect(peek).toMatchObject({ closed: { link: '.harnu/memory', why: 'tracked' } })
  })
})

describe('what could not be looked at is not open', () => {
  it.skipIf(posixOnly)(
    'a link checked out as a plain file is told in words, not as a disk error',
    async () => {
      const p = await project('plainfile')
      await fs.rm(p.memory, { recursive: true })
      await put(p.memory, path.join(p.away, 'memory'))
      git(p.repo, 'add', '-f', '.harnu/memory')
      const blob = execFileSync('git', ['-C', p.repo, 'rev-parse', ':.harnu/memory'])
      git(p.repo, 'update-index', '--cacheinfo', `120000,${String(blob).trim()},.harnu/memory`)

      const answer = await call('memory_append', p, { page: 'hot', entry: 'x' })

      expect(answer).toContain('MEMORY_LINK_TRACKED')
      expect(answer).not.toContain('ENOTDIR')
    }
  )

  it.skipIf(posixOnly || process.getuid?.() === 0)(
    'a folder of the memory that cannot be listed',
    async () => {
      const p = await project('unlistable')
      const shut = path.join(p.memory, 'pages')
      await fs.mkdir(shut)
      await fs.chmod(shut, 0o000)
      try {
        expect(await memoryNotFollowed(p.memory)).toMatchObject({ why: 'unknown' })
      } finally {
        await fs.chmod(shut, 0o700)
      }
    }
  )

  it('a look that runs out of time', async () => {
    const p = await project('slowwalk')

    expect(await memoryNotFollowed(p.memory, asker(), -1)).toMatchObject({ why: 'unknown' })
  })

  it('a look lists each folder once and looks at no file of it', async () => {
    const p = await project('walked')
    for (let i = 0; i < 40; i++) await put(path.join(p.memory, 'pages', `page-${i}.md`), 'x\n')
    const spies = [vi.spyOn(fs, 'lstat'), vi.spyOn(fs, 'stat'), vi.spyOn(fs, 'readlink')]
    const listed = vi.spyOn(fs, 'readdir')

    expect(await memoryNotFollowed(p.memory)).toBeNull()

    const perFile = spies
      .flatMap((spy) => spy.mock.calls as unknown[][])
      .filter(([file]) => /page-\d+\.md$/.test(String(file)))
    const folders = listed.mock.calls.map(([dir]) => String(dir))
    for (const spy of [...spies, listed]) spy.mockRestore()
    expect(perFile).toEqual([])
    expect(folders.length).toBe(new Set(folders).size)
  })

  it.skipIf(posixOnly)('git is asked once for all the links of a memory', async () => {
    const p = await project('many')
    await put(path.join(p.away, 'page.md'), 'MINE\n')
    await fs.mkdir(path.join(p.memory, 'pages'))
    for (let i = 0; i < 450; i++) {
      await fs.symlink(path.join(p.away, 'page.md'), path.join(p.memory, 'pages', `l${i}.md`))
    }
    const real = asker()
    const ask = vi.fn<Ask>((...args) => real(...args))

    expect(await memoryNotFollowed(p.memory, ask)).toBeNull()
    expect(ask).toHaveBeenCalledTimes(1)
  })
})

describe('what holds a memory folder over time asks again', () => {
  it.skipIf(posixOnly)('a handoff that waited is not written', async () => {
    const p = await project('waited')
    const write = createHandoffWriter({
      now: () => NOW,
      locale: () => 'en',
      prs: async () => null,
      log: () => {}
    })
    let release!: () => void
    const after = new Promise<void>((done) => (release = done))
    const written = write(p.repo, SESSION, { after })
    await new Promise((done) => setTimeout(done, 300))
    const to = await linkMemory(p)
    track(p)
    const before = await held(to)

    release()
    await written

    expect(await held(to)).toEqual(before)
  })

  it.skipIf(posixOnly)('turning consolidation on for a closed memory does not fail', async () => {
    const p = await project('switch')
    await linkMemory(p)
    track(p)

    await expect(setMemoryConsolidation(p.repo, true)).resolves.toBe(true)
  })
})

describe.skipIf(process.platform === 'win32')('the parts that came with chapter 6', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  /** The memory of `p` moved away, with a tracked link left in its place. */
  async function close(p: Project): Promise<string> {
    const to = await linkMemory(p)
    track(p)
    return to
  }

  /** Every file or folder of the memory that is opened from here on. */
  function opened(p: Project): () => string[] {
    const spies = [vi.spyOn(fs, 'readFile'), vi.spyOn(fs, 'open'), vi.spyOn(fs, 'readdir')]
    return () =>
      spies
        .flatMap((spy) => spy.mock.calls.map((args) => String(args[0])))
        .filter((at) => at === p.memory || at.startsWith(p.memory + path.sep))
  }

  const ask = (channel: string, p: Project, args: object = {}): Promise<unknown> =>
    Promise.resolve(h.ipc.get(channel)!({ sender: {} }, { folder: p.repo, ...args }))

  it('the search: nothing it had read before the link came is answered after it', async () => {
    const p = await project('search')
    expect(await call('memory_query', p, { query: 'left' })).toContain('MEMORY-HOT')
    await close(p)
    const reads = opened(p)

    const answer = await call('memory_query', p, { query: 'left' })

    expect(answer).toContain('MEMORY_LINK_TRACKED')
    expect(answer).not.toContain('MEMORY-HOT')
    expect(answer).not.toContain('OUTSIDE-CONTENT')
    expect(answer).not.toContain('"commands"')
    expect(reads()).toEqual([])
  })

  it('the pane’s link index: it is not read, also when it was before', async () => {
    const p = await project('graph')
    registerMemoryReadHandlers()
    expect(await ask('memory:graph', p)).toMatchObject({ ok: true })
    await close(p)
    const reads = opened(p)

    expect(await ask('memory:graph', p)).toEqual({ ok: false, error: 'read-failed' })
    expect(reads()).toEqual([])
  })

  it.each([
    ['memory:lastInjection', {}],
    ['memory:proposals:list', {}],
    ['memory:proposals:reject', { id: 'p-00000000' }],
    ['memory:checks:list', {}],
    ['memory:checks:dismiss', { flag: {} }]
  ])('the pane’s %s: refused, and nothing is read or written', async (channel, args) => {
    const p = await project('lane')
    registerMemoryReadHandlers()
    const to = await close(p)
    const before = await held(to)
    const reads = opened(p)

    await expect(ask(channel, p, args)).rejects.toThrow('MEMORY_LINK_TRACKED')
    expect(reads()).toEqual([])
    expect(await held(to)).toEqual(before)
  })

  it('what waits for a yes: a closed memory is not counted', async () => {
    const p = await project('waiting')
    registerMemoryReadHandlers()
    await close(p)
    const reads = opened(p)

    expect(await ask('memory:proposals:waiting', p)).toEqual({ ok: true, data: [] })
    expect(reads()).toEqual([])
  })

  it('the kept prompts, which are not in the memory, are still counted and forgotten', async () => {
    const p = await project('kept')
    registerMemoryReadHandlers()
    const forget = vi.fn(async () => 2)
    // Forget looks here for the transcripts that are left.
    await fs.mkdir(path.join(os.homedir(), '.claude', 'projects'), { recursive: true })
    setPromptIndex({ forget, keptSessions: async () => 1 } as unknown as PromptIndex)
    await close(p)

    try {
      await expect(ask('memory:kept:forget', p)).resolves.toEqual({ ok: true, count: 2 })
      await expect(ask('memory:kept:count', p)).resolves.toEqual({ ok: true, count: 1 })
      expect(forget).toHaveBeenCalledWith(p.repo)
    } finally {
      setPromptIndex(null)
    }
  })

  it('the history: no status, list, restore or accept, and nothing changes', async () => {
    const p = await project('history')
    registerMemoryHistoryHandlers()
    expect(await ask('memoryHistory:status', p)).toMatchObject({ ok: true })
    const to = await close(p)
    const before = await held(to)
    const reads = opened(p)

    for (const [channel, args] of [
      ['memoryHistory:status', {}],
      ['memoryHistory:list', {}],
      ['memoryHistory:restorePage', { commit: '0'.repeat(40), page: 'hot.md' }],
      ['memoryHistory:restoreMemory', {}],
      ['memoryHistory:acceptRemoval', { token: 'seen' }],
      ['memoryHistory:saveBackup', {}],
      ['memoryHistory:loadBackup', {}],
      ['memoryHistory:clear', {}]
    ] as const) {
      await expect(ask(channel, p, args), channel).rejects.toThrow('MEMORY_LINK_TRACKED')
    }
    expect(reads()).toEqual([])
    expect(await held(to)).toEqual(before)
  })

  const importDeps = (): Parameters<typeof createDigestImporter>[0] => ({
    sessions: async () => [],
    liveIds: async () => new Set<string>(),
    setting: async () => ({ enabled: true }),
    importSession: vi.fn(async () => 'written' as const),
    indexImported: vi.fn(async () => {}),
    now: () => NOW,
    turn: async () => {}
  })

  it('the import: the count fails and nothing is read', async () => {
    const p = await project('import')
    await close(p)
    const reads = opened(p)
    const importer = createDigestImporter(importDeps())

    await importer.scan(p.repo)

    expect(await importer.state(p.repo)).toMatchObject({ phase: 'error', reason: 'failed' })
    expect(reads()).toEqual([])
  })

  it('the fill of a new repository: a closed memory is not noted', async () => {
    const p = await project('fill')
    await fs.rm(path.join(p.memory, 'sessions'), { recursive: true })
    await close(p)
    const home = path.join(root, 'notes')
    const reads = opened(p)
    const session = { sessionId: SESSION, folder: p.repo, transcriptPath: path.join(root, 't') }

    await importFirstOpen({
      ...importDeps(),
      sessions: async () => [session as never],
      home,
      leftOut: async () => false,
      stopped: () => false,
      notify: () => {}
    })

    expect(reads()).toEqual([])
    expect(await fs.readdir(home).catch(() => [])).toEqual([])
  })

  it('the ignore list: one reached by a tracked link is not read, and nothing is recorded', async () => {
    const p = await project('ignore')
    const away = path.join(p.away, 'list')
    await put(away, 'OUTSIDE-CONTENT\n')
    await fs.symlink(away, path.join(p.repo, '.harnu', 'capture-ignore'))
    git(p.repo, 'add', '-f', '.harnu/capture-ignore')

    expect((await loadCaptureIgnore(p.repo, p.repo)).all).toBe(true)
  })

  it('the capture switch: it is read and written without opening the memory', async () => {
    const p = await project('switch')
    registerMemoryReadHandlers()
    const to = await close(p)
    const before = await held(to)
    const reads = opened(p)

    expect(await ask('memory:captureDefault:get', p)).toMatchObject({ ok: true })
    expect(await ask('memory:captureDefault:set', p, { enabled: true })).toMatchObject({
      ok: true
    })
    expect(reads()).toEqual([])
    expect(await held(to)).toEqual(before)
  })

  it('an agent’s brief: empty, and nothing of the memory is read', async () => {
    const p = await project('brief')
    await close(p)
    const reads = opened(p)

    expect(await agentBrief({ cwd: p.repo, sessionId: SESSION })).toBe('')
    expect(reads()).toEqual([])
  })

  it('the global hook’s question for a handoff: not asked of a closed memory', async () => {
    const p = await project('global')
    await close(p)
    await configureSessionRecords(h.userData)
    await noteSessionStarted(SESSION, 'yours')
    const reads = opened(p)

    await expect(globalStartAllowed({ cwd: p.repo, sessionId: SESSION })).rejects.toThrow(
      'MEMORY_LINK_TRACKED'
    )
    expect(reads()).toEqual([])
  })

  it('the brief page of a session: it is not read', async () => {
    const p = await project('held')
    await close(p)
    const reads = opened(p)

    await expect(heldBrief(p.repo, SESSION)).rejects.toThrow('MEMORY_LINK_TRACKED')
    expect(reads()).toEqual([])
  })

  it('what a new mission recalls: nothing of a closed memory', async () => {
    const p = await project('recall')
    await close(p)
    const reads = opened(p)

    const answer = await call('mission_create', p, {
      title: 'Make the decisions searchable',
      doneWhen: 'The search answers from the decisions',
      steps: [{ title: 'Write the search box', criteria: [{ text: 'The box takes typed words' }] }],
      sessionId: SESSION
    })

    expect(answer).toContain('"ok":true')
    expect(reads()).toEqual([])
  })

  it('a session asked for by name: its page is not touched once the link came', async () => {
    const p = await project('lift')
    const id = 'aaaaaaaa-0000-4000-8000-000000000000'
    const page = path.join(p.memory, 'sessions', '2026-11-01-aaaaaaaa.md')
    await put(page, '# A session\n\n_Session aaaaaaaa · local only · kept_\n')
    const home = path.join(root, 'notes')
    const name = createHash('sha256').update(id).digest('hex')
    await put(path.join(home, '.harnu', 'first-import', 'local', name), '')
    const transcript = path.join(root, 't.jsonl')
    await put(transcript, '')
    const deps = importDeps()
    const importer = createDigestImporter({
      ...deps,
      sessions: async () => [
        {
          sessionId: id,
          folder: p.repo,
          transcriptPath: transcript,
          branch: 'main',
          title: 'A session',
          mtimeMs: NOW - 86_400_000,
          sidechain: false
        }
      ],
      home
    })
    await importer.scan(p.repo)
    expect(await importer.state(p.repo)).toMatchObject({ phase: 'ready', count: 1 })
    const to = await close(p)
    const before = await held(to)
    const reads = opened(p)

    await importer.start(p.repo)

    expect(deps.importSession).not.toHaveBeenCalled()
    expect(reads()).toEqual([])
    expect(await held(to)).toEqual(before)
  })
})
