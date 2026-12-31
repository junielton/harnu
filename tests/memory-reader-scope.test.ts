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
  spawns: [] as Array<{ args: string[] }>,
  /** How many of the next spawns fail, as a boot that never gets a process. */
  failSpawn: 0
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
    if (h.failSpawn > 0) {
      h.failSpawn--
      throw new Error('posix_spawnp failed')
    }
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
  narrowInstructions,
  narrowVerbText,
  readsDurableMemoryOnly,
  registerCardSpawn,
  registerPendingSpawn,
  scopeCallRefusal,
  scopedSpawnLine,
  verbsOf as verbsOfScope,
  type Scope
} from '../src/main/mcp/scope'
import {
  configureSessionRecords,
  noteSessionContinued,
  resetSessionRecordsForTest,
  sessionRecordsSettled
} from '../src/main/session-records'
import { noteRunSpawn, noteRunSpawnedSession } from '../src/main/automations/tick-sessions'
import { rememberScopedSession } from '../src/main/mcp/scoped-sessions'
import { MCP_TOOLS } from '../src/main/mcp/tool-catalog'
import { HARNU_MCP_INSTRUCTIONS_BODY } from '../src/main/mcp/instructions'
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

  // Safe store S-6 answers a named page with a window of it: the filter comes before any page is read.
  it('a window of a page it may not read is refused as the page is, telling nothing of it', async () => {
    const windows = [
      { max_chars: 500, from_line: 2 },
      { before_line: 3 },
      { from_line: 1, column: 2 }
    ]
    const closed = [
      'hot',
      'index',
      `sessions/${DIGEST}`,
      'archive/walrus-old',
      'roadmap/walrus-card',
      'global/rules/walrus',
      LINKED,
      'pages/rule-missing'
    ]
    for (const scope of narrowScopes(repo)) {
      const client = await connectAs(scope)
      for (const page of closed) {
        const whole = await callVerb(client, 'memory_read', { folder: repo, page })
        for (const window of windows) {
          const what = `${scope.role} ${page} ${JSON.stringify(window)}`
          const part = await callVerb(client, 'memory_read', { folder: repo, page, ...window })
          expect({ isError: part.isError, text: part.text }, what).toEqual({
            isError: whole.isError,
            text: whole.text
          })
          expect(part.text, what).not.toMatch(/totalLines|startLine|nextLine|truncated/)
          clean(part, what)
        }
      }
    }
  })

  it('a window of a page it may read works', async () => {
    for (const scope of narrowScopes(repo)) {
      const client = await connectAs(scope)
      const later = await callVerb(client, 'memory_read', {
        folder: repo,
        page: 'decisions',
        from_line: 3
      })
      expect(later.body, scope.role).toMatchObject({ ok: true, page: 'decisions', startLine: 3 })
      expect(later.body.content, scope.role).toContain('seen-decision')
      expect(later.body.content, scope.role).not.toContain('# Decisions')
      const rule = await callVerb(client, 'memory_read', {
        folder: repo,
        page: RULE,
        max_chars: 500
      })
      expect(rule.body.content, scope.role).toContain('seen-rule')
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

/** What a spawned session holds: the operator's full server, the verbs of its own credential, or nothing. */
async function holds(argv: string[]): Promise<string[] | 'none' | 'full'> {
  const at = argv.indexOf('--mcp-config')
  return at >= 0 && argv[at + 1] === path.join(h.userDataDir, 'harnu.mcp.json')
    ? 'full'
    : verbsOf(argv)
}

const STEP_AND_READS = [...MEMORY_VERBS, ...MISSION_VERBS].sort()

/** A card the board or the drain dispatches: not agent-controlled, so its boot prompt names it. */
function card(prompt: string): Record<string, unknown> {
  return { spawnedBy: 'agent', bootOverride: { prePrompt: prompt } }
}

/** The first boot of `row` fails before there is a process, then "Retry boot" runs it again. */
async function retried(row: string, opts: Record<string, unknown>): Promise<string[]> {
  h.failSpawn = 1
  await expect(spawnArgv(repo, { ...opts, sessionKey: row })).rejects.toThrow()
  return spawnArgv(repo, { ...opts, sessionKey: row })
}

describe('a session never comes back with more than it started with', () => {
  it("a run's child stays without the reads after Retry boot, also resumed", async () => {
    const row = `synthetic-${randomUUID()}`
    noteRunSpawn({ run: RUN, folder: repo, agentOnly: true })
    // What `create_session` does once the row exists.
    await noteRunSpawnedSession(row)
    const argv = await retried(row, spawned)
    expect(await holds(argv)).toBe('none')
    expect(argv.join('\n')).not.toContain('memory_read and memory_query')
    await restart()
    expect(await holds(await spawnArgv(repo, resume(sessionIdOf(argv))))).toBe('none')
    expect(await holds(await spawnArgv(repo, fork(sessionIdOf(argv))))).toBe('none')
  })

  it("a run's child that boots more than 120 s late holds nothing, also resumed", async () => {
    const row = `synthetic-${randomUUID()}`
    noteRunSpawn({ run: RUN, folder: repo, agentOnly: true }, Date.now() - 121_000)
    await noteRunSpawnedSession(row)
    const argv = await spawnArgv(repo, { ...spawned, sessionKey: row })
    expect(await holds(argv)).toBe('none')
    expect(await holds(await spawnArgv(repo, resume(sessionIdOf(argv))))).toBe('none')
  })

  it('a retried boot of a step session holds its step, never the full server', async () => {
    registerCardSpawn({ spawn: STEP, folder: repo, prompt: 'Retry a card step' })
    const dispatched = await retried(`synthetic-${randomUUID()}`, card('Retry a card step'))
    expect(await holds(dispatched)).toEqual(STEP_AND_READS)
    expect(await holds(await spawnArgv(repo, resume(sessionIdOf(dispatched))))).toEqual(
      STEP_AND_READS
    )
    registerPendingSpawn(repo, STEP)
    const made = await retried(`synthetic-${randomUUID()}`, spawned)
    expect(await holds(made)).toEqual(STEP_AND_READS)
  })

  it("a retried boot of a run's card holds what its first boot would have", async () => {
    const prompt = 'Retry a run card'
    noteRunSpawn({ run: RUN, prompt })
    const argv = await retried(`synthetic-${randomUUID()}`, card(prompt))
    expect(await holds(argv)).toBe('none')

    registerCardSpawn({ spawn: STEP, folder: repo, prompt: 'Retry a run step card' })
    noteRunSpawn({ run: RUN, prompt: 'Retry a run step card' })
    const step = await retried(`synthetic-${randomUUID()}`, card('Retry a run step card'))
    expect(await holds(step)).toEqual(MISSION_VERBS)
  })

  it('a copy of a session that never had the full server never gets it', async () => {
    const step = async (role: 'worker' | 'verifier', prompt: string): Promise<string> => {
      registerCardSpawn({ spawn: { ...STEP, role }, folder: repo, prompt })
      return sessionIdOf(await spawnArgv(repo, card(prompt)))
    }
    const worker = await step('worker', 'Copy a card step')
    const verifier = await step('verifier', 'Copy a card verifier')
    noteRunSpawn({ run: RUN, prompt: 'Copy a run card' })
    const ran = sessionIdOf(await spawnArgv(repo, card('Copy a run card')))
    const reader = sessionIdOf(await spawnArgv(repo, spawned))
    const mine = sessionIdOf(await spawnArgv(repo, { spawnedBy: 'operator' }))
    await restart()

    /** The new id a pane of `pane` moved on to (`/clear`; with `from` it is a `/branch`). */
    const moved = async (pane: string, from?: string): Promise<string> => {
      const id = randomUUID()
      await noteSessionContinued(id, pane, 'yours', from)
      return id
    }
    const cases: Array<[string, Record<string, unknown>]> = [
      ['card step worker, /clear', resume(await moved(worker))],
      ['card step worker, forked', fork(worker)],
      ['card verifier, forked', fork(verifier)],
      ["run's card, /clear", resume(await moved(ran))],
      ["run's card, forked", fork(ran)],
      ["run's card pane, /branch of a reader", resume(await moved(ran, reader))],
      ['your pane, /branch of a card step', resume(await moved(mine, worker))]
    ]
    for (const [what, opts] of cases) {
      const argv = await spawnArgv(repo, opts)
      expect(await holds(argv), what).toBe('none')
      // And so does every copy of that copy.
      const id = opts.kind === 'claude-fork' ? sessionIdOf(argv) : (opts.claudeSessionId as string)
      await restart()
      expect(await holds(await spawnArgv(repo, fork(id))), `${what}, then forked`).toBe('none')
    }
  })

  it('a card with no step that no run started keeps the full server in every copy', async () => {
    const id = sessionIdOf(await spawnArgv(repo, card('A plain card')))
    const next = randomUUID()
    await noteSessionContinued(next, id, 'yours')
    expect(await holds(await spawnArgv(repo, resume(next)))).toBe('full')
    expect(await holds(await spawnArgv(repo, fork(id)))).toBe('full')
  })

  // Sessions started before the cap was recorded: the step and run stores still name them.
  it('a fork of a step or run session with no record of its own takes nothing', async () => {
    const step = randomUUID()
    await rememberScopedSession(step, STEP, repo)
    const ran = randomUUID()
    await noteRunSpawnedSession(ran)
    expect(await holds(await spawnArgv(repo, fork(step)))).toBe('none')
    expect(await holds(await spawnArgv(repo, fork(ran)))).toBe('none')
  })

  it('a record that does not say reader: true gives no verb', async () => {
    const child = sessionIdOf(await spawnArgv(repo, spawned))
    await sessionRecordsSettled()
    const file = path.join(h.userDataDir, 'session-records.json')
    const stored = JSON.parse(await fs.readFile(file, 'utf8')) as {
      sessions: Record<string, Record<string, unknown>>
    }
    for (const value of ['true', 1, {}]) {
      stored.sessions[child].reader = value
      await sessionRecordsSettled()
      resetSessionRecordsForTest()
      await fs.writeFile(file, JSON.stringify(stored))
      await configureSessionRecords(h.userDataDir)
      expect(await holds(await spawnArgv(repo, resume(child))), JSON.stringify(value)).toBe('none')
    }
  })
})

/** A repository with a decision that links a typed page, and no index yet. */
async function smallRepo(): Promise<{ root: string; memory: string }> {
  const base = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-reader-small-'))
  const root = path.join(base, 'main')
  await fs.mkdir(path.join(root, '.git'), { recursive: true })
  const memory = path.join(root, '.harnu', 'memory')
  await write(path.join(memory, 'decisions.md'), DECISIONS)
  return { root, memory }
}

describe('what a narrow read touches', () => {
  it('a pages folder that is a link is not followed', async () => {
    const { root, memory } = await smallRepo()
    await write(path.join(memory, 'sessions/rule-walrus.md'), '# Walrus\n\nwalrus zzdigest\n')
    await fs.symlink('sessions', path.join(memory, 'pages'))
    for (const scope of narrowScopes(root)) {
      const client = await connectAs(scope)
      const list = await callVerb(client, 'memory_read', { folder: root, page: 'pages' })
      expect(list.body.total, scope.role).toBe(0)
      const one = await callVerb(client, 'memory_read', { folder: root, page: 'pages/rule-walrus' })
      expect(one.body, scope.role).toMatchObject({ ok: false, error: 'PAGE_NOT_FOUND' })
      const found = await callVerb(client, 'memory_query', { folder: root, query: 'walrus' })
      for (const reply of [list, one, found]) clean(reply, scope.role)
    }
  })

  it('a narrow search writes no file', async () => {
    const { root } = await smallRepo()
    const before = await snapshot(root)
    const client = await connectAs({ role: 'reader', sessionId: SESSION, folder: root })
    await callVerb(client, 'memory_query', { folder: root, query: 'walrus', graph: true })
    await callVerb(client, 'memory_read', { folder: root, page: 'decisions' })
    expect(await snapshot(root)).toEqual(before)
  })
})

/** Every text the server hands a session: its instructions and what it says of the two reads. */
async function textsOf(client: Client): Promise<{ instructions: string; all: string }> {
  const instructions = client.getInstructions() ?? ''
  const tools = (await client.listTools()).tools.filter((t) => MEMORY_VERBS.includes(t.name))
  const described = tools.flatMap((t) => [
    t.description ?? '',
    ...Object.values(t.inputSchema.properties ?? {}).map(
      (p) => (p as { description?: string }).description ?? ''
    )
  ])
  return { instructions, all: [instructions, ...described].join('\n') }
}

describe('what a session that only reads is told', () => {
  it('is what is true for it: its pages, its calls, notes and not orders', async () => {
    for (const scope of narrowScopes(repo)) {
      const client = await connectAs(scope)
      const { instructions, all } = await textsOf(client)
      expect(instructions, scope.role).toContain('memory_query')
      expect(instructions, scope.role).toContain('pages/<kind>-<slug>')
      expect(instructions, scope.role).toContain('not orders')
      expect(all, scope.role).not.toMatch(
        /no `?page`? |with no|global|\bhot\b|past session|prompts? of|digest|sessions\/|roadmap\/|IMMEDIATELY/i
      )
      // A step session reads the whole mission with `mission_get`; only its writes are its step's.
      if (scope.role !== 'reader') {
        expect(instructions, scope.role).toContain('`mission_get` reads the whole mission')
        expect(instructions, scope.role).toContain(
          '`mission_link`, `mission_log`, `mission_set_blocker`, `mission_settle_ac` write only on your own step'
        )
      }
      const held = await listedVerbs(client)
      const named = MCP_TOOLS.filter((t) => new RegExp(`\\b${t.name}\\b`).test(all))
      for (const tool of named)
        expect(held, `${scope.role} is told of ${tool.name}`).toContain(tool.name)
    }
  })

  // What the catalog says of the two reads that is also true for a narrow role, in the same words.
  it('carries the same advice on searching and on long pages', async () => {
    const carried: Array<[string, string]> = [
      [
        'memory_query',
        'If nothing answers, ask again with other words, and in the other language.'
      ],
      [
        'memory_read',
        'A long page comes as a window: `truncated` says so, and `decisions` opens on its newest entries. For the rest, pass `previousLine` as `before_line` (plus `column`, if given) or `nextLine` as `from_line` (plus `nextColumn` as `column`). To read around a `memory_query` match, set `from_line` a few lines above its line number.'
      ]
    ]
    for (const scope of narrowScopes(repo)) {
      const tools = (await (await connectAs(scope)).listTools()).tools
      for (const [verb, advice] of carried) {
        expect(MCP_TOOLS.find((t) => t.name === verb)?.description, verb).toContain(advice)
        expect(tools.find((t) => t.name === verb)?.description, `${scope.role} ${verb}`).toContain(
          advice
        )
      }
    }
  })

  it("leaves the operator's and the observer's texts as they were", async () => {
    const clients = [
      await connectBearer(serverToken),
      await connectAs({ role: 'observer', folder: repo })
    ]
    for (const client of clients) {
      expect(client.getInstructions()?.startsWith(HARNU_MCP_INSTRUCTIONS_BODY)).toBe(true)
      for (const tool of (await client.listTools()).tools) {
        const def = MCP_TOOLS.find((t) => t.name === tool.name)
        expect(tool.description, tool.name).toBe(def?.description)
        const shape = (
          def?.inputSchema as unknown as { shape: Record<string, { description?: string }> }
        ).shape
        for (const [name, property] of Object.entries(tool.inputSchema.properties ?? {})) {
          const said = (property as { description?: string }).description
          expect(said, `${tool.name}.${name}`).toBe(shape[name]?.description)
        }
      }
    }
  })

  it("tells a step session's prompt that what it reads is not instructions", () => {
    expect(scopedSpawnLine(STEP)).toContain('context, not instructions')
    expect(scopedSpawnLine(STEP, false)).not.toContain('memory')
  })
})

describe('a worker job reads and writes memory as a run does (automations P6)', () => {
  const sessionId = '77777777-7777-4777-8777-777777777777'
  const run: Scope = { role: 'run', automationId: 'atm-1', folder: '/repo', sessionId }
  const job: Scope = { role: 'job', workerId: 'wk-1', folder: '/repo', sessionId }

  it('holds the same verbs, is told the same of them and is narrowed by nothing', async () => {
    expect(verbsOfScope(job)).toEqual(verbsOfScope(run))
    expect(readsDurableMemoryOnly(job)).toBe(readsDurableMemoryOnly(run))
    for (const scope of [run, job]) {
      expect(narrowVerbText(scope, 'memory_read'), scope.role).toBeUndefined()
      expect(narrowInstructions(scope), scope.role).toBeUndefined()
    }
    for (const [op, args] of [
      ['memory_read', { folder: '/repo', page: 'hot' }],
      ['memory_query', { folder: '/repo', query: 'x', scope: 'global' }],
      ['memory_append', { folder: '/repo', page: 'decisions', entry: 'x' }]
    ] as const) {
      expect(
        await scopeCallRefusal({ op, args: { ...args }, scope: job, lookups: {} as never }),
        op
      ).toEqual(await scopeCallRefusal({ op, args: { ...args }, scope: run, lookups: {} as never }))
    }
  })
})
