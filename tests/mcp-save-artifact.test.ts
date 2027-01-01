/**
 * Artifacts S-6 — `save_artifact` (spec "The verb").
 *
 * Real on purpose: the MCP server and its handlers, one MCP client per credential, real `pty:create` spawns,
 * real git repos and worktrees, the real store, the real page protocol. Mocked: electron, `node-pty`, the
 * guest-page host, the probes of the operator's machine, and the window behind the command bridge (it answers
 * ok and keeps what it was asked).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  userDataDir: '',
  root: '',
  repo: '',
  tree: '',
  /** A second repo in the sidebar. */
  other: '',
  /** A sidebar folder with no git. */
  plain: '',
  /** A sidebar folder that is a link to a repo. */
  linked: '',
  /** What the window was asked to do, in order. */
  asked: [] as Array<{ command: string; payload: Record<string, unknown> }>,
  /** The confirms the operator was shown. */
  prompts: [] as Array<{ id: string; prompt: string }>,
  /** The window answers that it could not open the pane. */
  noPane: false
}))

vi.mock('electron', () => {
  const keep = (channel: string, fn: (...args: unknown[]) => unknown): void => {
    h.handlers.set(channel, fn)
  }
  return {
    app: {
      isPackaged: false,
      getPath: (): string => h.userDataDir,
      getAppPath: (): string => h.userDataDir,
      commandLine: { getSwitchValue: (): string => '' }
    },
    dialog: {},
    shell: {},
    BrowserWindow: class {},
    ipcMain: { handle: keep, on: keep },
    net: {
      fetch: async (url: string): Promise<Response> => {
        const { readFile } = await import('node:fs/promises')
        const { fileURLToPath } = await import('node:url')
        return new Response(await readFile(fileURLToPath(url)))
      }
    }
  }
})
vi.mock('node-pty', () => ({
  spawn: (): unknown => ({
    pid: 4242,
    onData: (): void => {},
    onExit: (): void => {},
    write: (): void => {},
    resize: (): void => {},
    kill: (): void => {},
    pause: (): void => {},
    resume: (): void => {}
  })
}))
vi.mock('../src/main/browser/view-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // No guest page exists in a test: every call of the host is accepted and answers nothing.
  BrowserViewHost: class {
    constructor() {
      return new Proxy({}, { get: () => () => null })
    }
  }
}))
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude',
  resolveClaudeVersion: async (): Promise<null> => null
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
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => [
    { path: h.repo, alias: 'example-web', isMainWorktree: true, sessions: [] },
    { path: h.tree, alias: 'feature', isMainWorktree: false, sessions: [] },
    { path: h.other, alias: 'api-gateway', isMainWorktree: true, sessions: [] },
    { path: h.plain, alias: 'notes', isMainWorktree: false, sessions: [] },
    { path: h.linked, alias: 'portal', isMainWorktree: true, sessions: [] }
  ]
}))

import { closeMcpServer, registerMcpServer } from '../src/main/mcp/server'
import { registerPtyHandlers } from '../src/main/pty'
import { createConfirmCore, type ConfirmCore } from '../src/main/mcp/confirm-core'
import { writeMcpAsk } from '../src/main/mcp/prefs'
import { clearAuditLog, getAuditLog } from '../src/main/mcp/audit-log'
import { browserRegistry } from '../src/main/browser/browser-service'
import { terminalRegistry } from '../src/main/terminal-registry'
import { recordingIdle } from '../src/main/artifacts/record'
import { createArtifactStore, resetArtifactStores } from '../src/main/artifacts/store'
import { registerBrowserIpc } from '../src/main/browser/browser-ipc'
import { createBrowserAccess } from '../src/main/browser/access'
import { createPageService } from '../src/main/browser/page-service'
import { PAGE_CSP_OFFLINE } from '../src/main/browser/page-url'
import { registerMarkdownReadHandlers } from '../src/main/markdown-read'
import type { ArtifactRecord } from '../src/shared/artifacts'

const join = path.join
let serverUrl = ''
let mainBearer = ''
let confirm: ConfirmCore
const open: Client[] = []

/* ---- Callers ------------------------------------------------------------------------------------------------ */

const bearerIn = async (file: string): Promise<string> => {
  const doc = JSON.parse(await fs.readFile(file, 'utf8')) as {
    mcpServers: { harnu: { headers: { Authorization: string } } }
  }
  return doc.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
}

async function connectAs(bearer: string): Promise<Client> {
  const c = new Client({ name: 'artifacts-test', version: '0.0.0' })
  await c.connect(
    new StreamableHTTPClientTransport(new URL(serverUrl), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } }
    })
  )
  open.push(c)
  return c
}

/** An ordinary session, spawned the way the window spawns one. */
async function session(): Promise<{ key: string; client: Client }> {
  const scoped = join(h.userDataDir, 'scoped-mcp')
  const key = `synthetic-${randomUUID()}`
  const before = new Set(await fs.readdir(scoped).catch(() => []))
  await h.handlers.get('pty:create')!(
    {},
    { cwd: h.repo, cols: 80, rows: 24, kind: 'claude-new', sessionKey: key }
  )
  const made = (await fs.readdir(scoped)).filter((f) => f.startsWith('session-') && !before.has(f))
  expect(made).toHaveLength(1)
  return { key, client: await connectAs(await bearerIn(join(scoped, made[0]))) }
}

/** A caller that proves no session: the shared bearer. */
const anyone = (): Promise<Client> => connectAs(mainBearer)

interface Answer {
  isError: boolean
  body: Record<string, unknown>
  text: string
}

async function raw(c: Client, name: string, args: Record<string, unknown>): Promise<Answer> {
  const res = (await c.callTool({ name, arguments: { folder: h.repo, ...args } })) as {
    isError?: boolean
    content: Array<{ type: string; text?: string }>
  }
  const text = res.content.find((x) => x.type === 'text')?.text ?? ''
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    /* a refusal in plain words */
  }
  return { isError: res.isError === true, body, text }
}

/** A `save_artifact` that works. */
async function save(c: Client, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await raw(c, 'save_artifact', args)
  expect(res.isError, res.text).toBe(false)
  await recordingIdle()
  return res.body
}

/* ---- Files and records -------------------------------------------------------------------------------------- */

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'dev@example.com')
  git(dir, 'config', 'user.name', 'Dev')
  writeFileSync(join(dir, 'README.md'), '# Example web\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'init')
}

function file(root: string, rel: string, body: string | Buffer = '# Report\n'): string {
  const abs = join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

function link(at: string, target: string): string {
  mkdirSync(path.dirname(at), { recursive: true })
  symlinkSync(target, at)
  return at
}

const storeDir = (root = h.repo): string => join(root, '.harnu', 'artifacts')

async function records(folder = h.repo): Promise<ArtifactRecord[]> {
  await recordingIdle()
  return createArtifactStore(folder).read()
}

async function only(folder = h.repo): Promise<ArtifactRecord> {
  const all = await records(folder)
  expect(all).toHaveLength(1)
  return all[0]
}

/** Every file under `dir`, relative to it, sorted. A link is listed, never followed. */
async function filesUnder(dir: string, under = ''): Promise<string[]> {
  const out: string[] = []
  for (const e of await fs.readdir(join(dir, under), { withFileTypes: true }).catch(() => [])) {
    const rel = under ? `${under}/${e.name}` : e.name
    if (e.isDirectory()) out.push(...(await filesUnder(dir, rel)))
    else out.push(rel)
  }
  return out.sort()
}

/** The pane commands the window got. */
const panes = (): Array<{ command: string; payload: Record<string, unknown> }> =>
  h.asked.filter((a) => a.command === 'pane.openMarkdown' || a.command === 'pane.browser')

const block = (...folders: string[]): Promise<void> =>
  fs.writeFile(
    join(h.userDataDir, 'projects.json'),
    JSON.stringify({
      version: 1,
      projects: folders.map((p) => ({ path: p, agentDenied: true, worktrees: [] }))
    })
  )

const forget = (id: string): Promise<unknown> =>
  createArtifactStore(h.repo).remove(id, (p) => fs.rm(p, { recursive: true, force: true }))

/** A refusal writes no record, no file of a store and asks the window for nothing. */
async function refused(
  c: Client,
  args: Record<string, unknown>,
  expected: RegExp
): Promise<Answer> {
  const before = await filesUnder(storeDir())
  const shown = panes().length
  const res = await raw(c, 'save_artifact', args)
  await recordingIdle()
  expect(res.isError, res.text).toBe(true)
  expect(res.text).toMatch(expected)
  expect(await filesUnder(storeDir())).toEqual(before)
  expect(panes()).toHaveLength(shown)
  return res
}

/** What a guest page asking for `url` gets, from the real protocol handler over the open panes. */
async function served(url: string): Promise<{ status: number; body: string; csp: string | null }> {
  const service = createPageService({
    registry: browserRegistry,
    access: createBrowserAccess(() => Date.now()),
    getHost: () => ({}) as never,
    now: () => Date.now(),
    getBridge: () => undefined
  })
  let handler!: (request: Request) => Promise<Response>
  service.hooks.registerProtocol(
    { protocol: { handle: (_s: string, fn: typeof handler) => (handler = fn) } } as never,
    'agent'
  )
  const request = new Request(url)
  service.hooks.onRequest('agent', null, request.url)
  const res = await handler(request)
  return {
    status: res.status,
    body: await res.text(),
    csp: res.headers.get('Content-Security-Policy')
  }
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(join(realTmpdir(), 'save-verb-ud-'))
  h.root = await fs.mkdtemp(join(realTmpdir(), 'save-verb-'))
  h.repo = join(h.root, 'example-web')
  initRepo(h.repo)
  h.tree = join(h.root, 'feature-tree')
  git(h.repo, 'worktree', 'add', '-q', '-b', 'feature/x', h.tree)
  h.other = join(h.root, 'api-gateway')
  initRepo(h.other)
  h.plain = join(h.root, 'notes')
  mkdirSync(h.plain)
  initRepo(join(h.root, 'real-portal'))
  h.linked = link(join(h.root, 'portal'), join(h.root, 'real-portal'))
  confirm = createConfirmCore({
    send: (req: unknown) => {
      h.prompts.push(req as { id: string; prompt: string })
      return true
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
    newId: () => randomUUID()
  })
  await registerMcpServer(() => null, {
    bridge: {
      dispatch: async (command: string, payload: unknown) => {
        h.asked.push({ command, payload: payload as Record<string, unknown> })
        return h.noPane ? { ok: false, error: 'PANE_NOT_OPENED' } : { ok: true }
      },
      awaitMaterialization: async () => null
    } as never,
    confirm
  })
  registerPtyHandlers(() => null)
  registerBrowserIpc(() => ({ webContents: { send: () => {} }, isDestroyed: () => false }) as never)
  registerMarkdownReadHandlers()
  const shared = JSON.parse(await fs.readFile(join(h.userDataDir, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: { harnu: { url: string; headers: { Authorization: string } } }
  }
  serverUrl = shared.mcpServers.harnu.url
  mainBearer = shared.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
})

beforeEach(async () => {
  await recordingIdle()
  for (const dir of [h.repo, h.tree, h.other, join(h.root, 'real-portal')]) {
    await fs.rm(join(dir, '.harnu'), { recursive: true, force: true })
  }
  await fs.rm(h.plain, { recursive: true, force: true })
  mkdirSync(h.plain)
  resetArtifactStores()
  clearAuditLog()
  h.asked.length = 0
  h.prompts.length = 0
  h.noPane = false
  for (const p of browserRegistry.list()) browserRegistry.remove(p.paneId)
  for (const t of terminalRegistry.list()) terminalRegistry.forget(t.terminalId)
})

afterEach(async () => {
  await writeMcpAsk(false)
  await fs.rm(join(h.userDataDir, 'projects.json'), { force: true })
})

afterAll(async () => {
  await Promise.all(open.map((c) => c.close().catch(() => {})))
  await closeMcpServer()
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(h.root, { recursive: true, force: true })
})

/* ---- AC-35 --------------------------------------------------------------------------------------------------- */

describe('content is written, recorded and opened', () => {
  const PLAN = '# Another heading\n\nShip it on Monday.\n'

  it('a doc is written as Markdown, recorded as the opener’s and opened in a tab of the folder', async () => {
    const s = await session()

    const res = await save(s.client, { kind: 'doc', title: 'Release plan: v2!', content: PLAN })

    const rec = await only()
    const written = join(storeDir(), rec.id, 'files', 'release-plan-v2.md')
    expect(res).toEqual({
      ok: true,
      op: 'save_artifact',
      artifactId: rec.id,
      kind: 'doc',
      path: written,
      rev: 1,
      created: true,
      opened: true
    })
    expect(await fs.readFile(written, 'utf8')).toBe(PLAN)
    expect(rec).toMatchObject({
      kind: 'doc',
      title: 'Release plan: v2!',
      titleSet: true,
      via: 'save_artifact',
      source: null,
      snapshot: `${rec.id}/files/release-plan-v2.md`,
      sessionId: s.key,
      worktree: { path: h.repo, branch: 'main' },
      rev: 1,
      bytes: Buffer.byteLength(PLAN)
    })
    expect(panes()).toEqual([
      {
        command: 'pane.openMarkdown',
        payload: {
          worktreePath: h.repo,
          filePath: written,
          ownerSessionId: s.key,
          artifactId: rec.id
        }
      }
    ])
  })

  it('a caller that proves no session owns nothing', async () => {
    await save(await anyone(), { kind: 'doc', title: 'Plan', content: PLAN })

    expect((await only()).sessionId).toBeNull()
    expect(panes()[0].payload.ownerSessionId).toBeUndefined()
  })

  it.each([
    ['Naïve Façade — Résumé', 'naïve-façade-résumé.md'],
    ['!!! ???', 'artifact.md'],
    ['../../etc/passwd', 'etc-passwd.md'],
    ['.env', 'env.md'],
    [`${'word '.repeat(30)}`, `${'word-'.repeat(11)}word.md`]
  ])('the title %j names the file %j', async (title, name) => {
    const res = await save(await anyone(), { kind: 'doc', title, content: PLAN })

    const rec = await only()
    expect(res.path).toBe(join(storeDir(), rec.id, 'files', name))
  })

  const PAGE = '<title>Numbers</title><p>4 of 6</p>'

  it('a page is written as HTML and opened rendered', async () => {
    const s = await session()

    const res = await save(s.client, { kind: 'page', title: 'Numbers', content: PAGE })

    const rec = await only()
    const files = join(storeDir(), rec.id, 'files')
    expect(res).toMatchObject({ kind: 'page', path: join(files, 'numbers.html'), opened: true })
    expect(await fs.readFile(join(files, 'numbers.html'), 'utf8')).toBe(PAGE)
    expect(panes().map((p) => p.command)).toEqual(['pane.browser'])
    const shown = panes()[0].payload
    expect(shown).toMatchObject({
      worktreePath: h.repo,
      ownerSessionId: s.key,
      artifactId: rec.id,
      pagePath: 'numbers.html',
      pageRoot: files
    })
    expect(await served(shown.url as string)).toMatchObject({
      status: 200,
      body: PAGE,
      csp: PAGE_CSP_OFFLINE
    })
  })

  it('from a linked worktree it is filed in the one store, under that worktree, and rendered there', async () => {
    const res = await save(await anyone(), {
      folder: h.tree,
      kind: 'page',
      title: 'Numbers',
      content: PAGE
    })

    const rec = await only()
    expect(rec.worktree).toEqual({ path: h.tree, branch: 'feature/x' })
    expect(res.path).toBe(join(storeDir(), rec.id, 'files', 'numbers.html'))
    const shown = panes()[0].payload
    expect(shown.worktreePath).toBe(h.tree)
    expect((await served(shown.url as string)).body).toBe(PAGE)
  })

  it('with `open: false` nothing opens', async () => {
    for (const kind of ['doc', 'page']) {
      const res = await save(await anyone(), {
        kind,
        title: kind,
        content: PAGE,
        open: false
      })
      expect(res).toMatchObject({ opened: false, created: true })
    }
    expect(panes()).toEqual([])
    expect(browserRegistry.list()).toEqual([])
    expect(await records()).toHaveLength(2)
  })

  it('every later call with that artifactId updates it, and one without mints a new id', async () => {
    const s = await session()
    const first = await save(s.client, { kind: 'doc', title: 'Release plan', content: 'one\n' })

    const second = await save(s.client, {
      kind: 'doc',
      title: 'Release plan, final',
      content: 'two\n',
      artifactId: first.artifactId
    })

    // The same file under its first name: the title changes, the path the operator has open does not.
    expect(second).toMatchObject({
      artifactId: first.artifactId,
      path: first.path,
      rev: 2,
      created: false,
      opened: true
    })
    expect(await fs.readFile(second.path as string, 'utf8')).toBe('two\n')
    expect(await only()).toMatchObject({ title: 'Release plan, final', rev: 2, bytes: 4 })
    expect(await filesUnder(join(storeDir(), first.artifactId as string))).toEqual([
      'files/release-plan.md',
      'meta.json'
    ])

    const third = await save(s.client, { kind: 'doc', title: 'Release plan', content: 'two\n' })

    expect(third.artifactId).not.toBe(first.artifactId)
    expect(third.created).toBe(true)
    expect(await records()).toHaveLength(2)
  })

  it('its title survives a later `open_file` of the same source', async () => {
    const c = await anyone()
    const written = await save(c, { kind: 'doc', title: 'Release plan', content: PLAN })

    await raw(c, 'open_file', { path: written.path })
    await recordingIdle()

    expect(await only()).toMatchObject({ title: 'Release plan', via: 'open_file', rev: 2 })
  })

  it('also for a saved path, until another `save_artifact` gives a new one', async () => {
    const c = await anyone()
    const source = file(h.repo, '.harnu/out/notes.md', '# The heading of the file\n')
    await save(c, { kind: 'doc', title: 'Release plan', path: source })

    await raw(c, 'open_file', { path: source })
    await recordingIdle()
    expect(await only()).toMatchObject({ title: 'Release plan', rev: 2 })

    await save(c, { kind: 'doc', title: 'Notes', path: source })
    expect(await only()).toMatchObject({ title: 'Notes', rev: 3 })
  })

  it('writes nothing through a link, inside the store either', async () => {
    const c = await anyone()
    const theirs = file(h.root, 'elsewhere/theirs.md', 'theirs\n')
    const first = await save(c, { kind: 'doc', title: 'Plan', content: 'one\n' })
    const update = { kind: 'doc', title: 'Plan', artifactId: first.artifactId }
    const own = join(storeDir(), first.artifactId as string)

    // The file itself is now a link out: the link is replaced, its target is left alone.
    await fs.rm(first.path as string)
    symlinkSync(theirs, first.path as string)
    await save(c, { ...update, content: 'two\n' })
    expect(await fs.readFile(theirs, 'utf8')).toBe('theirs\n')
    expect((await fs.lstat(first.path as string)).isFile()).toBe(true)
    expect(await fs.readFile(first.path as string, 'utf8')).toBe('two\n')

    // `files/` is now a link to a directory outside: nothing lands there.
    await fs.rm(join(own, 'files'), { recursive: true })
    symlinkSync(path.dirname(theirs), join(own, 'files'))
    await save(c, { ...update, content: 'three\n' })
    expect(await filesUnder(path.dirname(theirs))).toEqual(['theirs.md'])
    expect(await fs.readFile(first.path as string, 'utf8')).toBe('three\n')
  })
})

/* ---- AC-36 --------------------------------------------------------------------------------------------------- */

describe('path and content rules', () => {
  it('a file inside the known roots is copied as a snapshot', async () => {
    const s = await session()
    const source = file(h.repo, 'docs/report.md', '# First\n')

    const res = await save(s.client, { kind: 'doc', title: 'Report', path: source })

    const rec = await only()
    expect(res).toEqual({
      ok: true,
      op: 'save_artifact',
      artifactId: rec.id,
      kind: 'doc',
      path: source,
      rev: 1,
      created: true,
      opened: true
    })
    expect(rec).toMatchObject({
      via: 'save_artifact',
      title: 'Report',
      titleSet: true,
      source: { worktree: h.repo, path: 'docs/report.md' },
      snapshot: `${rec.id}/files/report.md`,
      sessionId: s.key
    })
    expect(panes()).toEqual([
      {
        command: 'pane.openMarkdown',
        payload: {
          worktreePath: h.repo,
          filePath: source,
          ownerSessionId: s.key,
          artifactId: rec.id
        }
      }
    ])
    writeFileSync(source, '# Second\n')
    expect(await fs.readFile(join(storeDir(), rec.snapshot!), 'utf8')).toBe('# First\n')
  })

  it('a page is rendered, a canvas and an image open in their panes', async () => {
    const c = await anyone()
    const page = file(h.repo, 'docs/status.html', '<title>Status</title>')
    const canvas = file(h.repo, 'docs/canvas/map.harnucanvas.json', '{}')
    const image = file(h.repo, 'docs/shot.png', Buffer.from('89504e470d0a1a0a00000000', 'hex'))

    await save(c, { kind: 'page', title: 'Status', path: page })
    await save(c, { kind: 'canvas', title: 'Map', path: canvas })
    await save(c, { kind: 'image', title: 'Shot', path: image })

    expect(panes().map((p) => p.command)).toEqual([
      'pane.browser',
      'pane.openMarkdown',
      'pane.openMarkdown'
    ])
    expect((await records()).map((r) => r.kind).sort()).toEqual(['canvas', 'image', 'page'])
    expect((await records()).every((r) => r.snapshot !== null)).toBe(true)
    expect((await served(panes()[0].payload.url as string)).body).toBe('<title>Status</title>')
  })

  it('the record goes to the store of the caller’s repo, wherever the file is', async () => {
    const theirs = file(h.other, 'docs/api.md')

    await save(await anyone(), { kind: 'doc', title: 'API', path: theirs })

    expect((await only()).source).toEqual({ worktree: h.other, path: 'docs/api.md' })
    expect(await records(h.other)).toEqual([])
  })

  it('a path outside the known roots gets the answer `open_file` gives for it', async () => {
    const c = await anyone()
    const outside = file(h.root, 'elsewhere/x.md')
    const theirs = await raw(c, 'open_file', { path: outside })

    const ours = await refused(c, { kind: 'doc', title: 'X', path: outside }, /./)

    expect(ours.text).toBe(theirs.text)
    expect(ours.body.error).toBe('MARKDOWN_OUTSIDE_ROOTS')
  })

  it('takes content of 1 MiB and refuses one byte more, counted in bytes', async () => {
    const c = await anyone()
    const mib = 1024 * 1024

    await save(c, { kind: 'doc', title: 'At the cap', content: 'é'.repeat(mib / 2), open: false })
    await refused(
      c,
      { kind: 'doc', title: 'Over', content: 'é'.repeat(mib / 2) + 'x' },
      /^BAD_ARGS: .*1 MiB/
    )
  })

  // Delta 2: 1 MiB arrives over HTTP however much JSON escaping grows it, and is saved byte for byte.
  it.each([
    ['accents', 'é'.repeat(512 * 1024)],
    ['text JSON escapes six times over', '\u0001'.repeat(1024 * 1024)],
    ['quotes, backslashes and newlines', '"\\\n'.repeat(349_525) + 'x']
  ])('1 MiB of %s is saved byte for byte, and one byte more is refused', async (name, content) => {
    const c = await anyone()
    expect(Buffer.byteLength(content)).toBe(1024 * 1024)

    const res = await save(c, { kind: 'doc', title: `Exact ${name}`, content, open: false })

    expect((await fs.readFile(res.path as string)).equals(Buffer.from(content, 'utf8'))).toBe(true)
    await refused(
      c,
      { kind: 'doc', title: `Over ${name}`, content: content + 'x' },
      /^BAD_ARGS: .*1 MiB/
    )
  })

  it('writes a long text exactly as sent, whatever the request was split into', async () => {
    // Over several network chunks, with two-byte characters at every place a chunk can end.
    const content = 'naïve café. '.repeat(30_000)

    const res = await save(await anyone(), { kind: 'doc', title: 'Long', content, open: false })

    expect((await fs.readFile(res.path as string, 'utf8')) === content).toBe(true)
  })

  it('wants exactly one of `path` and `content`', async () => {
    const c = await anyone()
    const source = file(h.repo, 'docs/report.md')

    await refused(c, { kind: 'doc', title: 'T', path: source, content: 'x' }, /^BAD_ARGS: /)
    await refused(c, { kind: 'doc', title: 'T' }, /^BAD_ARGS: /)
  })

  it.each(['canvas', 'image'])('takes no `content` for a %s', async (kind) => {
    await refused(await anyone(), { kind, title: 'T', content: 'x' }, /^BAD_ARGS: .*`path`/)
  })

  it.each([
    ['docs/a.md', 'page', 'doc'],
    ['docs/a.html', 'doc', 'page'],
    ['docs/a.png', 'doc', 'image'],
    ['docs/canvas/a.harnucanvas.json', 'doc', 'canvas']
  ])('for %s the kind %s is refused and %s is named', async (rel, kind, right) => {
    const source = file(h.repo, rel)

    await refused(
      await anyone(),
      { kind, title: 'T', path: source },
      new RegExp(`^BAD_ARGS: .*"${right}"`)
    )
  })

  it('takes no `artifactId` with a `path`', async () => {
    const c = await anyone()
    const first = await save(c, { kind: 'doc', title: 'With a path', content: 'one' })
    const source = file(h.repo, 'docs/report.md')

    await refused(
      c,
      { kind: 'doc', title: 'T', path: source, artifactId: first.artifactId },
      /^BAD_ARGS: .*artifactId/
    )
  })

  it('wants a title', async () => {
    const c = await anyone()

    await refused(c, { kind: 'doc', title: '  ', content: 'x' }, /^BAD_ARGS: .*title/)
    await refused(c, { kind: 'doc', title: 'x'.repeat(201), content: 'x' }, /^BAD_ARGS: .*title/)
  })

  it('an artifactId that is unknown, removed, of another repo or not made from content writes nothing', async () => {
    const c = await anyone()
    const update = { kind: 'doc', title: 'T', content: 'x' }
    const removed = await save(c, { kind: 'doc', title: 'Gone', content: 'one' })
    await forget(removed.artifactId as string)
    const theirs = await save(c, { folder: h.other, kind: 'doc', title: 'Theirs', content: 'two' })
    const fromPath = await save(c, {
      kind: 'doc',
      title: 'Report',
      path: file(h.repo, 'docs/report.md')
    })

    for (const artifactId of [
      'art-00000000',
      'not-an-id',
      '../../x',
      removed.artifactId,
      theirs.artifactId,
      fromPath.artifactId
    ]) {
      await refused(c, { ...update, artifactId }, /^ARTIFACT_NOT_FOUND/)
    }
    expect(await fs.readFile(theirs.path as string, 'utf8')).toBe('two')
  })

  it('an artifactId of another kind is BAD_ARGS and writes nothing', async () => {
    const c = await anyone()
    const doc = await save(c, { kind: 'doc', title: 'Other kind', content: 'one' })

    await refused(
      c,
      { kind: 'page', title: 'Other kind', content: '<p>x</p>', artifactId: doc.artifactId },
      /^BAD_ARGS: .*"doc"/
    )
    expect(await fs.readFile(doc.path as string, 'utf8')).toBe('one')
  })

  describe('a path no verb may keep is refused', () => {
    const tried = async (source: string): Promise<void> => {
      const c = await anyone()
      await refused(c, { kind: 'doc', title: 'T', path: source }, /PATH_NOT_ALLOWED|BAD_ARGS/)
      expect(await records()).toEqual([])
    }

    it('an .env file', async () => tried(file(h.repo, '.harnu/out/.env', 'A=1\n')))

    it('a link to a secret-named file', async () => {
      const secret = file(h.repo, 'docs/id_ed25519', 'key\n')
      await tried(link(join(h.repo, '.harnu/out/notes.md'), secret))
    })

    it('a link out of every known folder', async () => {
      const outside = file(h.root, 'elsewhere/theirs.md')
      await tried(link(join(h.repo, '.harnu/out/theirs.md'), outside))
    })

    it('a link into a folder the operator blocked', async () => {
      const theirs = file(h.other, 'docs/api.md')
      await block(h.other)
      await tried(link(join(h.repo, '.harnu/out/api.md'), theirs))
    })

    it('a file in a folder the operator blocked', async () => {
      const theirs = file(h.other, 'docs/api.md')
      await block(h.other)
      await tried(theirs)
    })

    it('a snapshot of another repo’s store', async () => {
      const c = await anyone()
      const theirs = await save(c, { folder: h.other, kind: 'doc', title: 'T', content: 'two' })
      h.asked.length = 0
      await tried(theirs.path as string)
      expect((await records(h.other))[0]).toMatchObject({ title: 'T', rev: 1 })
    })

    it('a directory', async () => {
      mkdirSync(join(h.repo, 'docs/folder.md'), { recursive: true })
      await tried(join(h.repo, 'docs/folder.md'))
    })

    it('a file that is not there', async () => tried(join(h.repo, 'docs/nothing.md')))

    it('a binary file the viewer cannot show', async () =>
      tried(file(h.repo, 'docs/build.zip', Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]))))

    it('a folder Harnu does not know is refused before anything is written', async () => {
      const unknown = join(h.root, 'nobody')
      mkdirSync(unknown)

      await refused(
        await anyone(),
        { folder: unknown, kind: 'doc', title: 'T', content: 'x' },
        /PANE_FOLDER_UNKNOWN/
      )
      expect(await filesUnder(unknown)).toEqual([])
    })
  })
})

/* ---- AC-37 --------------------------------------------------------------------------------------------------- */

describe('gate and repeated calls', () => {
  const PLAN = { kind: 'doc', title: 'Release plan', content: 'one\n' }

  it('a blocked folder is refused with FOLDER_NOT_ALLOWED', async () => {
    await block(h.repo)

    await refused(await anyone(), PLAN, /FOLDER_NOT_ALLOWED/)
  })

  it('it runs without a confirm', async () => {
    await save((await session()).client, PLAN)

    expect(h.prompts).toEqual([])
  })

  it('with "Ask before agent actions" on it shows its confirm text, and saves on Allow', async () => {
    await writeMcpAsk(true)
    const c = (await session()).client

    const answer = raw(c, 'save_artifact', PLAN)
    await vi.waitFor(() => expect(h.prompts).toHaveLength(1))
    expect(h.prompts[0].prompt).toBe(`Save the artifact "Release plan" (doc) in ${h.repo}`)
    expect(await records()).toEqual([])
    confirm.respond(h.prompts[0].id, 'allow')
    expect((await answer).body).toMatchObject({ ok: true, op: 'save_artifact', opened: true })

    await vi.waitFor(async () => expect(await records()).toHaveLength(1))
  })

  it('an identical call with new content by the same session is answered with the same artifactId', async () => {
    const s = await session()
    const first = await save(s.client, PLAN)

    const again = await save(s.client, PLAN)

    expect(again).toEqual(first)
    expect(await only()).toMatchObject({ rev: 1 })
    expect(panes()).toHaveLength(1)
  })

  it('by another session it saves again', async () => {
    const [one, two] = [await session(), await session()]
    const first = await save(one.client, PLAN)

    const second = await save(two.client, PLAN)

    expect(second.artifactId).not.toBe(first.artifactId)
    expect((await records()).map((r) => r.sessionId).sort()).toEqual([one.key, two.key].sort())
  })

  it('after Remove it saves again', async () => {
    const s = await session()
    const first = await save(s.client, PLAN)
    await forget(first.artifactId as string)

    const again = await save(s.client, PLAN)

    expect(again.created).toBe(true)
    expect(again.artifactId).not.toBe(first.artifactId)
    expect((await only()).id).toBe(again.artifactId)
    expect(await fs.readFile(again.path as string, 'utf8')).toBe('one\n')
  })

  it('two identical calls at once after Remove save one artifact, not two', async () => {
    const s = await session()
    const args = { ...PLAN, title: 'Raced plan' }
    const first = await save(s.client, args)
    await forget(first.artifactId as string)

    await Promise.all([raw(s.client, 'save_artifact', args), raw(s.client, 'save_artifact', args)])
    await recordingIdle()

    expect(await records()).toHaveLength(1)
  })

  it('an update always writes: A, then B, then A again ends as A', async () => {
    const s = await session()
    const { artifactId, path: written } = await save(s.client, PLAN)
    const a = { ...PLAN, artifactId, content: 'A' }

    await save(s.client, a)
    await save(s.client, { ...a, content: 'B' })
    const last = await save(s.client, a)

    expect(last.rev).toBe(4)
    expect(await fs.readFile(written as string, 'utf8')).toBe('A')
  })

  it('one with a `path` whose file changed raises `rev`', async () => {
    const s = await session()
    const source = file(h.repo, 'docs/report.md', '# First\n')
    const args = { kind: 'doc', title: 'Report', path: source }
    const first = await save(s.client, args)

    writeFileSync(source, '# Second\n')
    const second = await save(s.client, args)

    expect(second).toMatchObject({ artifactId: first.artifactId, rev: 2, created: false })
    const rec = await only()
    expect(await fs.readFile(join(storeDir(), rec.snapshot!), 'utf8')).toBe('# Second\n')
  })
})

/* ---- Left over from S-3 -------------------------------------------------------------------------------------- */

describe('a file over 10 MiB is recorded by reference (AC-4)', () => {
  it('the verb succeeds, the record has no snapshot and no copy is made', async () => {
    const big = file(h.repo, '.harnu/out/big.md', 'x'.repeat(10 * 1024 * 1024 + 1))

    const res = await save(await anyone(), { kind: 'doc', title: 'Big', path: big })

    const rec = await only()
    expect(res).toMatchObject({ artifactId: rec.id, rev: 1, created: true, path: big })
    expect(rec).toMatchObject({
      snapshot: null,
      bytes: 10 * 1024 * 1024 + 1,
      source: { worktree: h.repo, path: '.harnu/out/big.md' }
    })
    expect(await filesUnder(join(storeDir(), rec.id))).toEqual(['meta.json'])
  })
})

describe('what a snapshot may take, through the verbs (S-3 leftovers)', () => {
  /** A checkout outside every known folder, linked into the folder with no git. */
  const vendored = (): string => {
    const outside = join(h.root, `vendor-${randomUUID()}`)
    initRepo(outside)
    file(outside, '.harnu/out/notes.md')
    link(join(h.plain, 'vendor'), outside)
    return join(h.plain, 'vendor', '.harnu', 'out', 'notes.md')
  }

  it('a directory link out of a folder with no git does not make its checkout the source’s own', async () => {
    const c = await anyone()
    const source = vendored()

    await refused(c, { folder: h.plain, kind: 'doc', title: 'T', path: source }, /PATH_NOT_ALLOWED/)
    await raw(c, 'open_file', { folder: h.plain, path: source })

    expect(await records(h.plain)).toEqual([])
    expect(await filesUnder(storeDir(h.plain))).toEqual([])
  })

  it('a project reached through a symlinked path is still recorded', async () => {
    const source = file(h.linked, 'docs/report.md')

    await save(await anyone(), { folder: h.linked, kind: 'doc', title: 'T', path: source })

    expect((await only(h.linked)).snapshot).toMatch(/files\/report\.md$/)
  })

  it('a link named .env to an ordinary file is not copied, by either verb', async () => {
    const c = await anyone()
    const ordinary = file(h.repo, 'docs/report.md')
    const named = link(join(h.repo, '.harnu/out/.env'), ordinary)

    await refused(c, { kind: 'doc', title: 'T', path: named }, /PATH_NOT_ALLOWED/)
    await raw(c, 'open_file', { path: named })

    expect(await records()).toEqual([])
  })
})

/* ---- Delta 4 ------------------------------------------------------------------------------------------------- */

describe('a folder blocked while the confirm waits (AC-37)', () => {
  /** Ask, block while the operator has not answered, then Allow. */
  async function blockedOnAllow(
    c: Client,
    args: Record<string, unknown>,
    blocked: string
  ): Promise<void> {
    await writeMcpAsk(true)
    const before = await filesUnder(storeDir())
    const shown = panes().length
    clearAuditLog()
    h.prompts.length = 0

    const answer = raw(c, 'save_artifact', args)
    await vi.waitFor(() => expect(h.prompts).toHaveLength(1))
    await block(blocked)
    confirm.respond(h.prompts[0].id, 'allow')
    const res = await answer
    await recordingIdle()

    expect(res.isError, res.text).toBe(true)
    expect(res.text).toMatch(/FOLDER_NOT_ALLOWED/)
    expect(await filesUnder(storeDir())).toEqual(before)
    expect(panes()).toHaveLength(shown)
    expect(getAuditLog().at(-1)).toMatchObject({
      tool: 'save_artifact',
      verdict: 'deny',
      result: 'CONFIRM_FOLDER_NOT_ALLOWED'
    })
  }

  const PLAN = { kind: 'doc', title: 'Parked plan', content: 'one\n' }

  it('nothing is written for `content`', async () => {
    await blockedOnAllow((await session()).client, PLAN, h.repo)
  })

  it('an update by `artifactId` leaves the artifact as it was', async () => {
    const c = (await session()).client
    const first = await save(c, PLAN)

    await blockedOnAllow(c, { ...PLAN, artifactId: first.artifactId, content: 'two\n' }, h.repo)

    expect(await fs.readFile(first.path as string, 'utf8')).toBe('one\n')
  })

  it('a `path` in another folder is not saved for a blocked caller', async () => {
    const source = file(h.other, 'docs/r.md')

    await blockedOnAllow(
      (await session()).client,
      { kind: 'doc', title: 'Theirs', path: source },
      h.repo
    )
  })

  it('a `path` in a folder blocked meanwhile is refused the same way', async () => {
    const source = file(h.other, 'docs/r.md')

    await blockedOnAllow(
      (await session()).client,
      { kind: 'doc', title: 'Theirs', path: source },
      h.other
    )
  })

  it('a `path` that is a link into a folder blocked meanwhile is refused', async () => {
    const source = link(join(h.repo, 'docs/linked.md'), file(h.other, 'docs/r.md'))
    try {
      await blockedOnAllow(
        (await session()).client,
        { kind: 'doc', title: 'Theirs', path: source },
        h.other
      )
    } finally {
      await fs.rm(source)
    }
  })
})

describe('a file the pane cannot show for its size', () => {
  const MIB = 1024 * 1024
  const png = (bytes: number): Buffer =>
    Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(bytes - 8)])

  it.each([
    ['doc', '.harnu/out/long.md', (): Buffer => Buffer.alloc(2 * MIB + 1, 'x')],
    ['page', '.harnu/out/long.html', (): Buffer => Buffer.alloc(8 * MIB + 1, 'x')],
    ['image', '.harnu/out/long.png', (): Buffer => png(2 * MIB + 1)],
    [
      'canvas',
      '.harnu/out/canvas/long.harnucanvas.json',
      (): Buffer => Buffer.from('{"version":1,"nodes":[],"edges":[]}' + ' '.repeat(2 * MIB))
    ]
  ])('a %s over the limit is kept and listed, and no tab is opened', async (kind, rel, body) => {
    const source = file(h.repo, rel, body())

    const res = await save(await anyone(), { kind, title: 'Long', path: source })

    expect(res).toMatchObject({ ok: true, opened: false, openError: 'TOO_LARGE_TO_SHOW' })
    expect(panes()).toEqual([])
    expect(await only()).toMatchObject({ id: res.artifactId, kind })
  })

  it.each([
    ['doc', '.harnu/out/just.md', 2 * MIB],
    // A page has the live panel's limit, which is higher than the viewer's.
    ['page', '.harnu/out/middle.html', 3 * MIB]
  ])('a %s the pane can show opens', async (kind, rel, bytes) => {
    const source = file(h.repo, rel, Buffer.alloc(bytes, 'x'))

    const res = await save(await anyone(), { kind, title: 'Fits', path: source })

    expect(res.opened).toBe(true)
    expect(res).not.toHaveProperty('openError')
    expect(panes()).toHaveLength(1)
  })

  it('a call that asked for no tab says nothing of the size', async () => {
    const source = file(h.repo, '.harnu/out/long.md', Buffer.alloc(2 * MIB + 1, 'x'))

    const res = await save(await anyone(), {
      kind: 'doc',
      title: 'Long',
      path: source,
      open: false
    })

    expect(res.opened).toBe(false)
    expect(res).not.toHaveProperty('openError')
  })
})

describe('a pane that does not open', () => {
  it.each(['doc', 'page'])('a saved %s answers `opened: false`', async (kind) => {
    h.noPane = true

    const res = await save(await anyone(), { kind, title: 'Unseen', content: 'one\n' })

    expect(res).toMatchObject({ ok: true, opened: false })
    expect(res).not.toHaveProperty('openError')
    expect(await only()).toMatchObject({ id: res.artifactId })
  })
})

describe('a title whose name the disk refuses', () => {
  it.each(['doc', 'page'])('60 four-byte letters name a %s in at most 200 bytes', async (kind) => {
    const title = '\u{20000}'.repeat(60)

    const res = await save(await anyone(), { kind, title, content: 'one\n', open: false })

    const name = path.basename(res.path as string)
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(200)
    expect(name).toMatch(/^\u{20000}+\.(md|html)$/u)
    // Cut where it must, not further.
    expect(Buffer.byteLength(name)).toBeGreaterThan(196)
  })

  it.each(['con', 'PRN', 'aux', 'Nul', 'com1', 'com9', 'lpt1', 'lpt9'])(
    'a title that names the Windows device %s gets `artifact-` in front',
    async (title) => {
      const res = await save(await anyone(), { kind: 'doc', title, content: 'one\n', open: false })

      expect(path.basename(res.path as string)).toBe(`artifact-${title.toLowerCase()}.md`)
    }
  )

  it.each(['console', 'com0', 'com10', 'con report'])('%s keeps its own name', async (title) => {
    const res = await save(await anyone(), { kind: 'doc', title, content: 'one\n', open: false })

    expect(path.basename(res.path as string)).toBe(`${title.replace(' ', '-')}.md`)
  })
})
