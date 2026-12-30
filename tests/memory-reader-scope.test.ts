/**
 * Memory chapter 6, S-2 (AC-5, AC-6): what an agent's session can reach in memory, and who gets to
 * reach it at all.
 *
 * | credential                        | memory verbs              | pages                        | search scope            |
 * | --------------------------------- | ------------------------- | ---------------------------- | ----------------------- |
 * | `reader` (child with no step)     | memory_read, memory_query | decisions, typed pages       | this repository         |
 * | `worker`, `verifier`              | memory_read, memory_query | decisions, typed pages       | this repository         |
 * | `worker`, `verifier` of a run     | none                      | none                         | none                    |
 * | `observer`                        | unchanged                 | every page                   | repository and global   |
 * | a run's `create_session` child    | none (no Harnu server)    | none                         | none                    |
 *
 * The page forms `memory_read` accepts today are walked one by one in {@link REACH}. A job session is
 * not on this branch: nothing here starts one.
 *
 * Both halves run on the real MCP transport. The second also drives the real `pty:create`, and connects
 * with the credential each spawn was actually given, read from the config file named on its argv.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawns: [] as Array<{ args: string[] }>
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir,
    commandLine: { getSwitchValue: (): string => '' }
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('node-pty', () => ({
  spawn: (_command: string, args: string[]): unknown => {
    h.spawns.push({ args: [...args] })
    return {
      pid: 4242,
      onData: (): void => {},
      onExit: (): void => {},
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
  }
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude'
}))
vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudeBootArgs: async (
    _cwd: string | undefined,
    base: string[]
  ): Promise<{ args: string[]; env: Record<string, string> }> => ({ args: [...base], env: {} }),
  getResolvedConfig: async (): Promise<Record<string, unknown>> => ({})
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserProjectAutoOrganize: async (): Promise<boolean> => false,
  getUserProjectOrchestratorDefault: async (): Promise<boolean> => false
}))
vi.mock('../src/main/orchestrator-guard', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isArmed: async (): Promise<boolean> => false,
  arm: async (): Promise<void> => {},
  shouldArmAtSpawn: (): boolean => false
}))
vi.mock('../src/main/extensions/extensions-loader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveModeContract: async (): Promise<string> => ''
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
// Every search that asks for prompts gets this one, so a role that must not see them is graded on it.
vi.mock('../src/main/mcp/prompt-index', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  searchPromptIndex: async (): Promise<unknown> => ({
    prompts: [{ sessionId: 'past', at: '2026-01-01T00:00:00Z', text: 'walrus zzprompt' }]
  })
}))

import { registerMcpServer, closeMcpServer } from '../src/main/mcp/server'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import {
  mintScopedBearer,
  registerCardSpawn,
  registerPendingSpawn,
  type Scope
} from '../src/main/mcp/scope'
import {
  configureSessionRecords,
  noteSessionContinued,
  resetSessionRecordsForTest,
  sessionRecordsSettled
} from '../src/main/session-records'
import { noteRunSpawn } from '../src/main/automations/tick-sessions'
import { OBSERVE_MCP_ALLOW } from '../src/main/scheduler-core'
import { callVerb, connectMcp, listedVerbs, type Reply } from './helpers/mcp-client'
import { realTmpdir } from './helpers/tmp'

const SESSION = '5b7d9f11-2a4c-4e6a-8b0d-1c3e5a7c9e21'
const RUN = '55555555-5555-4555-8555-555555555555'
const STEP = { role: 'worker', missionId: 'mnt-aaaaaaaa', stepId: 'stp-1' } as const
const MEMORY_VERBS = ['memory_query', 'memory_read']
const MISSION_VERBS = [
  'mission_get',
  'mission_link',
  'mission_log',
  'mission_set_blocker',
  'mission_settle_ac'
]
/** What no narrow role may ever see, one per kind of page it must not read. */
const SECRETS = [
  'zzhandoff',
  'zzdigest',
  'zzarchive',
  'zzcard',
  'zzlearning',
  'zzindex',
  'zzglobal',
  'zzprompt'
]

const DIGEST = '2026-01-02-walrus-digest'
const RULE = 'pages/rule-walrus-naming'
/** A typed page that is only a link to a digest. */
const LINKED = 'pages/gotcha-walrus-linked'

/** Every page form `memory_read` accepts today, and whether a narrow role may ask for it. */
const REACH: ReadonlyArray<readonly [string | undefined, boolean]> = [
  ['decisions', true],
  ['decisions.md', true],
  ['pages', true],
  [RULE, true],
  [`${RULE}.md`, true],
  [undefined, false],
  ['hot', false],
  ['hot.md', false],
  [' hot ', false],
  ['index', false],
  ['index.md', false],
  ['cards', false],
  ['sessions', false],
  ['learning', false],
  ['roadmap/walrus-card', false],
  [`sessions/${DIGEST}`, false],
  [`archive/walrus-old`, false],
  ['learning/mission', false],
  ['global/rules/walrus', false],
  ['global/gotchas/walrus', false],
  ['../hot', false],
  ['pages/../hot', false],
  ['pages/..', false],
  ['pages\\rule-walrus-naming', false],
  ['/etc/hosts', false],
  ['pages/walrus', false],
  ['decisions/walrus', false],
  ['.index/links.json', false]
]

let serverUrl = ''
let serverToken = ''
/** A repository whose memory has every kind of page. */
let repo = ''
/** The same repository with only the pages a narrow role may see. */
let twin = ''
const open: Client[] = []

async function connectBearer(bearer: string): Promise<Client> {
  const client = await connectMcp(serverUrl, bearer)
  open.push(client)
  return client
}
const connectAs = (scope: Scope): Promise<Client> =>
  connectBearer(mintScopedBearer(serverToken, scope))

const narrowScopes = (folder: string): Scope[] => [
  { role: 'reader', sessionId: SESSION, folder },
  { ...STEP, sessionId: SESSION, folder, memory: true },
  { ...STEP, role: 'verifier', sessionId: SESSION, folder, memory: true }
]

const DECISIONS = `# Decisions

## Walrus exports are CSV

walrus seen-decision. See [[sessions/${DIGEST}]], [[hot]], [[roadmap/walrus-card]] and [[${RULE}]].
`

async function write(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, content)
}

async function makeRepo(everything: boolean): Promise<string> {
  const base = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-reader-repo-'))
  const root = path.join(base, 'main')
  await fs.mkdir(path.join(root, '.git'), { recursive: true })
  const memory = path.join(root, '.harnu', 'memory')
  await write(path.join(memory, 'decisions.md'), DECISIONS)
  await write(
    path.join(memory, `${RULE}.md`),
    '---\nid: e-0a1b2c3d\nkind: rule\ntitle: Walrus naming\nvalid_from: 2026-01-01\nauthor: agent\n---\n\n# Walrus naming\n\nwalrus seen-rule\n'
  )
  if (!everything) return root
  await write(path.join(memory, 'hot.md'), '# Walrus hot\n\nwalrus zzhandoff\n')
  await write(path.join(memory, 'index.md'), '# Walrus index\n\nwalrus zzindex\n')
  await write(path.join(memory, `sessions/${DIGEST}.md`), '# Walrus digest\n\nwalrus zzdigest\n')
  await write(path.join(memory, 'archive/walrus-old.md'), '# Walrus old\n\nwalrus zzarchive\n')
  await write(
    path.join(memory, 'roadmap/walrus-card.md'),
    '---\nstatus: backlog\ntitle: walrus zzcard\n---\n\nwalrus zzcard\n'
  )
  await write(path.join(memory, 'learning/mission.md'), '# Walrus\n\nwalrus zzlearning\n')
  await fs.symlink(`../sessions/${DIGEST}.md`, path.join(memory, `${LINKED}.md`))
  return root
}

/** Every file of a tree with what it holds, so a test can say nothing was written. */
async function snapshot(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { recursive: true, withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const file = path.join(entry.parentPath, entry.name)
    if (entry.isFile()) out.push(`${file}\n${await fs.readFile(file, 'utf8')}`)
    else out.push(file)
  }
  return out.sort()
}

const clean = (reply: Reply, what: string): void => {
  for (const secret of SECRETS) expect(reply.text, what).not.toContain(secret)
}

let realHome: { HOME?: string; USERPROFILE?: string }

beforeAll(async () => {
  realHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  const home = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-reader-home-'))
  process.env.HOME = home
  process.env.USERPROFILE = home
  await write(
    path.join(home, '.harnu', 'global', 'rules', 'walrus.md'),
    '---\nkind: rule\ntitle: Walrus everywhere\norigin: repo-0a1b2c3d\npromoted_at: 2026-01-01\n---\n\nwalrus zzglobal\n'
  )
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-reader-ud-'))
  repo = await makeRepo(true)
  twin = await makeRepo(false)
  await configureSessionRecords(h.userDataDir)
  const pty = await import('../src/main/pty')
  pty.registerPtyHandlers(() => null)
  await registerMcpServer(() => null, {
    bridge: { dispatch: async () => ({}) } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now()
    })
  })
  const cfg = JSON.parse(await fs.readFile(path.join(h.userDataDir, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: { harnu: { url: string; headers: { Authorization: string } } }
  }
  serverUrl = cfg.mcpServers.harnu.url
  serverToken = cfg.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
})

afterAll(async () => {
  for (const client of open) await client.close().catch(() => {})
  await closeMcpServer()
  await sessionRecordsSettled()
  process.env.HOME = realHome.HOME
  process.env.USERPROFILE = realHome.USERPROFILE
})

describe('no handoff no digest no prompts', () => {
  it('the fixtures are live: the full server reads and finds what a narrow role must not', async () => {
    const main = await connectBearer(serverToken)
    const hot = await callVerb(main, 'memory_read', { folder: repo, page: 'hot' })
    expect(hot.text).toContain('zzhandoff')
    const found = await callVerb(main, 'memory_query', {
      folder: repo,
      query: 'walrus',
      limit: 20
    })
    for (const secret of ['zzdigest', 'zzglobal', 'zzprompt']) {
      expect(found.text).toContain(secret)
    }
  })

  it('memory_read answers only for decisions and typed pages, and says what to ask for', async () => {
    for (const scope of narrowScopes(repo)) {
      const client = await connectAs(scope)
      for (const [page, allowed] of REACH) {
        const what = `${scope.role} ${JSON.stringify(page)}`
        const res = await callVerb(client, 'memory_read', {
          folder: repo,
          ...(page === undefined ? {} : { page })
        })
        clean(res, what)
        if (allowed) {
          expect(res.isError, `${what}: ${res.text}`).toBe(false)
          expect(res.body.ok, `${what}: ${res.text}`).toBe(true)
          expect(res.text, what).toMatch(/seen-decision|seen-rule|Walrus naming/)
        } else {
          expect(res.isError, what).toBe(true)
          expect(res.text, what).toContain('MEMORY_SCOPE')
          expect(res.text, what).toContain("page: 'decisions'")
          expect(res.text, what).toContain('memory_query')
        }
      }
    }
  })

  // An empty page is not a form the verb accepts: its schema refuses it before the scope is asked.
  it('an empty page is refused by the schema', async () => {
    const client = await connectAs({ role: 'reader', sessionId: SESSION, folder: repo })
    const res = await callVerb(client, 'memory_read', { folder: repo, page: '' })
    expect(res.isError).toBe(true)
    clean(res, 'empty page')
  })

  it('a link to a digest is not followed, and is not counted as a page', async () => {
    for (const scope of narrowScopes(repo)) {
      const client = await connectAs(scope)
      const linked = await callVerb(client, 'memory_read', { folder: repo, page: LINKED })
      clean(linked, scope.role)
      expect(linked.body).toMatchObject({ ok: false, error: 'PAGE_NOT_FOUND' })
      const list = await callVerb(client, 'memory_read', { folder: repo, page: 'pages' })
      clean(list, scope.role)
      expect(list.body.total).toBe(1)
    }
  })

  it('memory_query finds the decision and the typed page, whatever scope it asks for', async () => {
    const before = await snapshot(path.join(repo, '.harnu'))
    for (const scope of narrowScopes(repo)) {
      const client = await connectAs(scope)
      for (const extra of [{}, { scope: 'repo' }, { scope: 'all' }, { prompts: true }]) {
        const what = `${scope.role} ${JSON.stringify(extra)}`
        const res = await callVerb(client, 'memory_query', {
          folder: repo,
          query: 'walrus',
          limit: 20,
          ...extra
        })
        expect(res.isError, `${what}: ${res.text}`).toBe(false)
        clean(res, what)
        const pages = (res.body.pages as Array<{ page: string }>).map((p) => p.page)
        expect(pages.sort(), what).toEqual(['decisions', RULE])
        for (const match of res.body.matches as Array<{ page: string }>) {
          expect(['decisions', RULE], what).toContain(match.page)
        }
        expect(res.body, what).not.toHaveProperty('prompts')
        expect(res.body, what).not.toHaveProperty('promptIndex')
      }
      const global = await callVerb(client, 'memory_query', {
        folder: repo,
        query: 'walrus',
        scope: 'global'
      })
      expect(global.isError, scope.role).toBe(true)
      expect(global.text).toContain('MEMORY_SCOPE')
      clean(global, scope.role)
    }
    // Nothing was written by any read or search: not the index, not a scaffold.
    expect(await snapshot(path.join(repo, '.harnu'))).toEqual(before)
  })

  it('no count or flag tells the other pages exist: the answer is the one of a memory without them', async () => {
    const full = await connectAs({ role: 'reader', sessionId: SESSION, folder: repo })
    const bare = await connectAs({ role: 'reader', sessionId: SESSION, folder: twin })
    for (const query of ['walrus', 'seen', 'walrus digest hot', 'zzhandoff']) {
      const ask = { query, limit: 20 }
      const a = await callVerb(full, 'memory_query', { folder: repo, ...ask })
      const b = await callVerb(bare, 'memory_query', { folder: twin, ...ask })
      expect(a.body, query).toEqual(b.body)
    }
  })
})

/** Drive the real `pty:create` and return the argv it spawned. */
async function spawnArgv(cwd: string, opts: Record<string, unknown>): Promise<string[]> {
  const create = h.handlers.get('pty:create')
  if (!create) throw new Error('pty:create was not registered')
  const before = h.spawns.length
  await create({}, { cwd, cols: 80, rows: 24, kind: 'claude-new', ...opts })
  expect(h.spawns.length).toBe(before + 1)
  return h.spawns[h.spawns.length - 1].args
}

const sessionIdOf = (argv: string[]): string => argv[argv.indexOf('--session-id') + 1]

/** The verbs a spawned session can list, with the credential on its own argv; `none` without one. */
async function verbsOf(argv: string[]): Promise<string[] | 'none'> {
  const at = argv.indexOf('--mcp-config')
  if (at < 0) return 'none'
  const config = JSON.parse(await fs.readFile(argv[at + 1], 'utf8')) as {
    mcpServers: { harnu: { headers: { Authorization: string } } }
  }
  const bearer = config.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
  expect(bearer, 'never the full server').not.toBe(serverToken)
  return listedVerbs(await connectBearer(bearer))
}

const spawned = { agentControlled: true, spawnedBy: 'agent' }
const resume = (id: string): Record<string, unknown> => ({
  kind: 'claude-resume',
  claudeSessionId: id
})
const fork = (id: string): Record<string, unknown> => ({
  kind: 'claude-fork',
  claudeSessionId: id
})

/** The app quits and starts again: what was recorded is read back from disk. */
async function restart(): Promise<void> {
  await sessionRecordsSettled()
  resetSessionRecordsForTest()
  await configureSessionRecords(h.userDataDir)
}

describe('a child without a step keeps the two reads', () => {
  it('at its first start, and is told their names', async () => {
    const argv = await spawnArgv(repo, spawned)
    expect(await verbsOf(argv)).toEqual(MEMORY_VERBS)
    const prompt = argv[argv.indexOf('--append-system-prompt') + 1]
    expect(prompt).toContain('memory_read and memory_query')
    expect(argv.join('\n')).not.toContain('scp_')
  })

  it('on resume, after an app restart, and in a fork of it and of that fork', async () => {
    const child = sessionIdOf(await spawnArgv(repo, spawned))
    // The operator's own resume says nothing of who opened it.
    expect(await verbsOf(await spawnArgv(repo, resume(child)))).toEqual(MEMORY_VERBS)
    await restart()
    expect(await verbsOf(await spawnArgv(repo, resume(child)))).toEqual(MEMORY_VERBS)
    const copy = sessionIdOf(await spawnArgv(repo, fork(child)))
    expect(copy).not.toBe(child)
    await restart()
    expect(await verbsOf(await spawnArgv(repo, resume(copy)))).toEqual(MEMORY_VERBS)
    expect(await verbsOf(await spawnArgv(repo, fork(copy)))).toEqual(MEMORY_VERBS)
  })

  it('after the session moved on to a new id (/clear), twice resumed', async () => {
    const child = sessionIdOf(await spawnArgv(repo, spawned))
    const next = '7c1a9e35-2b44-4d8f-a6e0-5d3b9f2c4a18'
    await noteSessionContinued(next, child, 'spawned')
    await restart()
    expect(await verbsOf(await spawnArgv(repo, resume(next)))).toEqual(MEMORY_VERBS)
    expect(await verbsOf(await spawnArgv(repo, resume(next)))).toEqual(MEMORY_VERBS)
  })

  // The base's rule for a pane that moved on: `/clear` is the pane's, `/branch` takes the fewer
  // rights of the pane and of the conversation on screen.
  it('a /branch is a reader when the fewer rights are a reader’s, and never more', async () => {
    const child = sessionIdOf(await spawnArgv(repo, spawned))
    const mine = sessionIdOf(await spawnArgv(repo, { spawnedBy: 'operator' }))
    noteRunSpawn({ run: RUN, folder: repo, agentOnly: true })
    const ran = sessionIdOf(await spawnArgv(repo, spawned))

    /** The verbs of the id a pane of `pane` moved on to; `from` is what was on screen (`/branch`). */
    const moved = async (pane: string, from?: string): Promise<string[] | 'none' | 'full'> => {
      const id = randomUUID()
      await noteSessionContinued(id, pane, 'spawned', from)
      const argv = await spawnArgv(repo, resume(id))
      const at = argv.indexOf('--mcp-config')
      return argv[at + 1] === path.join(h.userDataDir, 'harnu.mcp.json') ? 'full' : verbsOf(argv)
    }

    expect(await moved(mine, child), 'yours, branching a reader').toEqual(MEMORY_VERBS)
    expect(await moved(child, mine), 'a reader, branching yours').toEqual(MEMORY_VERBS)
    expect(await moved(child, ran), 'a reader, branching a run’s').toBe('none')
    expect(await moved(ran, child), 'a run’s, branching a reader').toBe('none')
    expect(await moved(ran, mine), 'a run’s, branching yours').toBe('none')
    expect(await moved(child), '/clear in a reader').toEqual(MEMORY_VERBS)
    expect(await moved(mine), '/clear in yours, whatever was on screen').toBe('full')
    expect(await moved(mine, mine), 'yours, branching yours').toBe('full')
  })

  it('a read-only companion of it takes nothing', async () => {
    const child = sessionIdOf(await spawnArgv(repo, spawned))
    const argv = await spawnArgv(repo, { ...resume(child), readOnly: true })
    expect(argv).not.toContain('--mcp-config')
  })
})

describe('runs observers and jobs are unchanged', () => {
  it('the observer holds the observe list, and still reads every page', async () => {
    const observer = await connectAs({ role: 'observer', folder: repo })
    const allowed = OBSERVE_MCP_ALLOW.filter((n) => n.startsWith('mcp__harnu__')).map((n) =>
      n.slice('mcp__harnu__'.length)
    )
    expect(await listedVerbs(observer)).toEqual([...allowed].sort())
    const hot = await callVerb(observer, 'memory_read', { folder: repo, page: 'hot' })
    expect(hot.text).toContain('zzhandoff')
    const found = await callVerb(observer, 'memory_query', {
      folder: repo,
      query: 'walrus',
      limit: 20
    })
    expect(found.text).toContain('zzglobal')
  })

  it("a run's create_session child gets no verb, at first start, on resume, moved on or forked", async () => {
    noteRunSpawn({ run: RUN, folder: repo, agentOnly: true })
    const first = await spawnArgv(repo, spawned)
    expect(await verbsOf(first)).toBe('none')
    expect(first.join('\n')).not.toContain('memory_read and memory_query')
    const child = sessionIdOf(first)
    expect(await verbsOf(await spawnArgv(repo, resume(child)))).toBe('none')

    const next = '9d3b1f57-6a22-4c9e-b1d4-8e2a7c5f3b90'
    await noteSessionContinued(next, child, 'spawned')
    expect(await verbsOf(await spawnArgv(repo, resume(next)))).toBe('none')
    expect(await verbsOf(await spawnArgv(repo, resume(next)))).toBe('none')

    const copy = sessionIdOf(await spawnArgv(repo, fork(child)))
    expect(await verbsOf(await spawnArgv(repo, resume(copy)))).toBe('none')
  })

  it("a run's step session keeps the five mission verbs and no memory verb", async () => {
    const prompt = 'Work on card run-step-memory'
    registerCardSpawn({ spawn: STEP, folder: repo, prompt })
    noteRunSpawn({ run: RUN, prompt })
    const first = await spawnArgv(repo, { spawnedBy: 'agent', bootOverride: { prePrompt: prompt } })
    expect(await verbsOf(first)).toEqual(MISSION_VERBS)
    expect(first.join('\n')).not.toContain('memory_read')
    const id = sessionIdOf(first)
    expect(await verbsOf(await spawnArgv(repo, resume(id)))).toEqual(MISSION_VERBS)
  })

  it('a step session nobody ran holds the two reads too, at first start and on resume', async () => {
    registerPendingSpawn(repo, STEP)
    const first = await spawnArgv(repo, spawned)
    const both = [...MEMORY_VERBS, ...MISSION_VERBS].sort()
    expect(await verbsOf(first)).toEqual(both)
    expect(await verbsOf(await spawnArgv(repo, resume(sessionIdOf(first))))).toEqual(both)
    // A fork of a step session gets neither its step nor memory, as before.
    const copy = await spawnArgv(repo, fork(sessionIdOf(first)))
    expect(await verbsOf(copy)).toBe('none')
    expect(await verbsOf(await spawnArgv(repo, resume(sessionIdOf(copy))))).toBe('none')
  })

  it("an operator's own session keeps the full server", async () => {
    const argv = await spawnArgv(repo, { spawnedBy: 'operator' })
    const at = argv.indexOf('--mcp-config')
    expect(argv[at + 1]).toBe(path.join(h.userDataDir, 'harnu.mcp.json'))
  })
})
