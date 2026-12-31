/**
 * Artifacts S-3 — the four verbs that show something write the record.
 *
 * Real on purpose: the MCP server and its handlers, one MCP client per credential, real `pty:create` spawns,
 * real git repos and worktrees, the real store and walks store. Mocked: electron, `node-pty`, the guest-page
 * host, the probes of the operator's machine, and the window behind the command bridge (it answers ok and
 * keeps what it was asked).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  /** A session Harnu knows from disk, with the title main shows for it. */
  declared: 'd0000000-0000-4000-8000-000000000001',
  /** What the window was asked to do, in order. */
  asked: [] as Array<{ command: string; payload: Record<string, unknown> }>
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
    ipcMain: { handle: keep, on: keep }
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
    {
      path: h.repo,
      alias: 'example-web',
      isMainWorktree: true,
      sessions: [{ sessionId: h.declared, summary: 'Fix the search box' }]
    },
    { path: h.tree, alias: 'feature', isMainWorktree: false, sessions: [] },
    { path: h.other, alias: 'api-gateway', isMainWorktree: true, sessions: [] }
  ]
}))

import { closeMcpServer, registerMcpServer } from '../src/main/mcp/server'
import { registerPtyHandlers } from '../src/main/pty'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { clearAuditLog, getAuditLog } from '../src/main/mcp/audit-log'
import { browserRegistry } from '../src/main/browser/browser-service'
import { terminalRegistry } from '../src/main/terminal-registry'
import { configureWalkRuntime, walkServiceFor } from '../src/main/walk/walk-service'
import { recordingIdle } from '../src/main/artifacts/record'
import { createArtifactStore, resetArtifactStores } from '../src/main/artifacts/store'
import type { ArtifactRecord } from '../src/shared/artifacts'

let serverUrl = ''
let mainBearer = ''
const open: Client[] = []

/* ---- Callers ------------------------------------------------------------------------------------------------ */

interface Session {
  /** The row id the window named at spawn: what the connection proves until the provider names it. */
  key: string
  client: Client
}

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
async function session(cwd = h.repo, key = `synthetic-${randomUUID()}`): Promise<Session> {
  const scoped = path.join(h.userDataDir, 'scoped-mcp')
  const before = new Set(await fs.readdir(scoped).catch(() => []))
  await h.handlers.get('pty:create')!(
    {},
    { cwd, cols: 80, rows: 24, kind: 'claude-new', sessionKey: key }
  )
  const made = (await fs.readdir(scoped)).filter((f) => f.startsWith('session-') && !before.has(f))
  expect(made).toHaveLength(1)
  return { key, client: await connectAs(await bearerIn(path.join(scoped, made[0]))) }
}

/** A caller that proves no session: the shared bearer. */
const anyone = (): Promise<Client> => connectAs(mainBearer)

async function raw(
  c: Client,
  name: string,
  args: Record<string, unknown>
): Promise<{ isError: boolean; body: Record<string, unknown>; text: string }> {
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

/** A call that works, with the recording it started finished. */
async function call(
  c: Client,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = await raw(c, name, args)
  expect(res.isError, `${name}: ${res.text}`).toBe(false)
  await recordingIdle()
  return res.body
}

/* ---- Things to show ----------------------------------------------------------------------------------------- */

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', args, { cwd, stdio: 'pipe' })
}

function initRepo(dir: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 'dev@example.com')
  git(dir, 'config', 'user.name', 'Dev')
  writeFileSync(join(dir, 'README.md'), '# Example web\n')
  mkdirSync(join(dir, 'docs'), { recursive: true })
  writeFileSync(join(dir, 'docs', 'tracked.md'), '# Tracked doc\n')
  writeFileSync(join(dir, 'docs', 'tracked.html'), '<title>Tracked page</title>')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'init')
}
const join = path.join

function file(root: string, rel: string, body: string | Buffer = '# Report\n'): string {
  const abs = join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

let walks = 0
const walkScript = (): Record<string, unknown> => ({
  title: `Try search ${++walks}`,
  purpose: 'check',
  source: { kind: 'feature', text: `search box ${walks}` },
  checks: [
    {
      id: 'c1',
      title: 'Check c1',
      why: 'It is the feature.',
      where: { text: 'Notes page' },
      do: [{ text: 'Type `standup`.', see: 'Two rows stay.' }],
      passes: 'Two rows.',
      fails: 'More rows.',
      check: { how: 'count the rows' }
    }
  ]
})

/** A board nothing drew before: an identical call is answered from the first one and records nothing. */
let boards = 0
const board = (): Record<string, unknown> => ({
  ops: [{ op: 'add_node', shape: 'box', label: `Plan ${++boards}` }]
})

/* ---- What was recorded and what the window was asked --------------------------------------------------------- */

async function records(folder = h.repo): Promise<ArtifactRecord[]> {
  await recordingIdle()
  return createArtifactStore(folder).read()
}

async function only(folder = h.repo): Promise<ArtifactRecord> {
  const all = await records(folder)
  expect(all).toHaveLength(1)
  return all[0]
}

const askedFor = (command: string): Array<Record<string, unknown>> =>
  h.asked.filter((a) => a.command === command).map((a) => a.payload)

/** The one open the call made, whichever verb it was. */
function opened(): Record<string, unknown> {
  const all = h.asked.filter((a) =>
    ['pane.openMarkdown', 'pane.browser', 'walk:open'].includes(a.command)
  )
  expect(all).toHaveLength(1)
  return all[0].payload
}

const storeDir = (): string => join(h.repo, '.harnu', 'artifacts')

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(join(realTmpdir(), 'harnu-artifacts-ud-'))
  h.root = await fs.mkdtemp(join(realTmpdir(), 'harnu-artifacts-verbs-'))
  h.repo = join(h.root, 'example-web')
  initRepo(h.repo)
  h.tree = join(h.root, 'feature-tree')
  git(h.repo, 'worktree', 'add', '-q', '-b', 'feature/x', h.tree)
  h.other = join(h.root, 'api-gateway')
  initRepo(h.other)
  configureWalkRuntime({
    deliver: async () => ({ status: 'delivered' }) as never,
    openPane: async (a) => {
      h.asked.push({ command: 'walk:open', payload: { ...a } })
      return true
    }
  })
  await registerMcpServer(() => null, {
    bridge: {
      dispatch: async (command: string, payload: unknown) => {
        h.asked.push({ command, payload: payload as Record<string, unknown> })
        return { ok: true }
      },
      awaitMaterialization: async () => null
    } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      newId: () => randomUUID()
    })
  })
  registerPtyHandlers(() => null)
  const shared = JSON.parse(await fs.readFile(join(h.userDataDir, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: { harnu: { url: string; headers: { Authorization: string } } }
  }
  serverUrl = shared.mcpServers.harnu.url
  mainBearer = shared.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
})

beforeEach(async () => {
  await recordingIdle()
  for (const dir of [h.repo, h.tree]) {
    await fs.rm(join(dir, '.harnu'), { recursive: true, force: true })
  }
  resetArtifactStores()
  clearAuditLog()
  h.asked.length = 0
  for (const p of browserRegistry.list()) browserRegistry.remove(p.paneId)
  for (const t of terminalRegistry.list()) terminalRegistry.forget(t.terminalId)
})

afterAll(async () => {
  await Promise.all(open.map((c) => c.close().catch(() => {})))
  await closeMcpServer()
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(h.root, { recursive: true, force: true })
})

/* ------------------------------------------------------------------------------------------------------------- */

describe('each verb records the right kind', () => {
  it('open_file records a document and an image under a data dir, with their title and source', async () => {
    const c = await anyone()
    const doc = file(h.repo, '.harnu/out/report.md', '# Search box report\n')
    await call(c, 'open_file', { path: doc })
    const first = await only()
    expect(first).toMatchObject({
      kind: 'doc',
      title: 'Search box report',
      via: 'open_file',
      source: { worktree: h.repo, path: '.harnu/out/report.md' },
      snapshot: `${first.id}/files/report.md`,
      worktree: { path: h.repo, branch: 'main' }
    })
    expect(readFileSync(join(storeDir(), first.snapshot!), 'utf8')).toBe('# Search box report\n')
    expect(opened().artifactId).toBe(first.id)

    h.asked.length = 0
    await call(c, 'open_file', { path: file(h.repo, '.harnu/out/shot.png', 'png') })
    const image = (await records()).find((r) => r.kind === 'image')!
    expect(image).toMatchObject({ title: 'shot', via: 'open_file' })
    expect(opened().artifactId).toBe(image.id)
  })

  it('open_file records a file of another worktree’s data dir in the one store', async () => {
    const c = await anyone()
    await call(c, 'open_file', { path: file(h.tree, '.harnu/out/notes.md') })
    expect((await only()).source).toEqual({ worktree: h.tree, path: '.harnu/out/notes.md' })
    expect(existsSync(join(h.tree, '.harnu', 'artifacts'))).toBe(false)
  })

  it('open_file leaves a tracked source file, Harnu’s own state and another repo alone', async () => {
    const c = await anyone()
    await call(c, 'open_file', { path: join(h.repo, 'docs', 'tracked.md') })
    await call(c, 'open_file', { path: join(h.repo, 'README.md') })
    await call(c, 'open_file', { path: file(h.repo, '.harnu/memory/hot.md') })
    await call(c, 'open_file', { path: file(h.repo, '.harnu/walks/wlk-1/notes.md') })
    await call(c, 'open_file', { path: file(h.repo, '.harnu/artifacts/index.json', '{}') })
    await call(c, 'open_file', { path: file(h.other, '.harnu/out/theirs.md') })
    expect(askedFor('pane.openMarkdown')).toHaveLength(6)
    expect(askedFor('pane.openMarkdown').filter((p) => p.artifactId !== undefined)).toEqual([])
    expect(await records()).toEqual([])
    expect(await records(h.other)).toEqual([])
  })

  it('open_file records nothing it refuses: a binary file and one over the viewer’s size cap', async () => {
    const c = await anyone()
    await call(c, 'open_file', { path: file(h.repo, '.harnu/out/blob.bin', Buffer.alloc(64)) })
    const huge = file(h.repo, '.harnu/out/huge.md', 'x'.repeat(2 * 1024 * 1024 + 1))
    await call(c, 'open_file', { path: huge })
    await call(c, 'open_file', { path: join(h.repo, '.harnu', 'out', 'missing.md') })
    expect(await records()).toEqual([])
    expect(askedFor('pane.openMarkdown').filter((p) => p.artifactId !== undefined)).toEqual([])
  })

  it('draw_canvas records its board, and keeps one record for the same board', async () => {
    const c = await anyone()
    const drawn = board()
    await call(c, 'draw_canvas', drawn)
    const rec = await only()
    expect(rec).toMatchObject({
      kind: 'canvas',
      title: 'board',
      via: 'draw_canvas',
      source: { worktree: h.repo, path: '.harnu/out/canvas/board.harnucanvas.json' },
      snapshot: `${rec.id}/files/board.harnucanvas.json`
    })
    expect(opened().artifactId).toBe(rec.id)

    await call(c, 'draw_canvas', { ...drawn, open: false })
    expect(await only()).toMatchObject({ id: rec.id, rev: 2 })
  })

  it('draw_canvas records a board it was told not to open', async () => {
    await call(await anyone(), 'draw_canvas', {
      ...board(),
      path: 'docs/canvas/map.harnucanvas.json',
      open: false
    })
    expect((await only()).source!.path).toBe('docs/canvas/map.harnucanvas.json')
    expect(h.asked.filter((a) => a.command === 'pane.openMarkdown')).toEqual([])
  })

  it('browser_open records a path panel and an html panel, never a url', async () => {
    const c = await anyone()
    await call(c, 'browser_open', { url: 'http://localhost:3000/' })
    expect(await records()).toEqual([])
    expect(opened().artifactId).toBeUndefined()

    h.asked.length = 0
    file(h.repo, 'docs/panel.html', '<title>Status panel</title><img src="dot.png">')
    file(h.repo, 'docs/dot.png', 'png')
    await call(c, 'browser_open', { path: 'docs/panel.html' })
    const panel = await only()
    expect(panel).toMatchObject({
      kind: 'page',
      title: 'Status panel',
      via: 'browser_open',
      source: { worktree: h.repo, path: 'docs/panel.html' },
      snapshot: `${panel.id}/files/docs/panel.html`
    })
    expect(existsSync(join(storeDir(), panel.id, 'files', 'docs', 'dot.png'))).toBe(true)
    expect(opened().artifactId).toBe(panel.id)

    // The pane that already shows the file is reused, and is told the same id.
    h.asked.length = 0
    await call(c, 'browser_open', { path: 'docs/panel.html' })
    expect(opened().artifactId).toBe(panel.id)
    expect(await only()).toMatchObject({ id: panel.id, rev: 2 })

    h.asked.length = 0
    await call(c, 'browser_open', { html: '<title>Numbers</title><p>4 of 6</p>', name: 'numbers' })
    const written = (await records()).find((r) => r.id !== panel.id)!
    expect(written).toMatchObject({
      kind: 'page',
      title: 'Numbers',
      source: { worktree: h.repo, path: '.harnu/out/panels/numbers.html' }
    })
    expect(opened().artifactId).toBe(written.id)
  })

  it('walk_open records the walk by reference, and the pane is told its id', async () => {
    const res = await call(await anyone(), 'walk_open', { script: walkScript() })
    const rec = await only()
    expect(rec).toMatchObject({
      kind: 'walk',
      title: `Try search ${walks}`,
      via: 'walk_open',
      source: null,
      snapshot: null,
      walk: { walkId: res.walkId }
    })
    expect(opened().artifactId).toBe(rec.id)
  })

  it('a call made in a worktree is filed under that worktree and branch, in the one store', async () => {
    const c = await anyone()
    await call(c, 'draw_canvas', { ...board(), folder: h.tree })
    const rec = await only()
    expect(rec.worktree).toEqual({ path: h.tree, branch: 'feature/x' })
    expect(rec.source!.worktree).toBe(h.tree)
  })

  it('a source over every viewer’s cap leaves each verb’s answer as it was', async () => {
    // Over the 10 MiB snapshot cap: `open_file` still succeeds (its pane says the file is too large) and
    // `browser_open` still refuses it. Neither records it, so by-reference records come from the store alone.
    const big = file(
      h.repo,
      '.harnu/out/big.html',
      '<title>Big</title>' + ' '.repeat(10 * 1024 * 1024)
    )
    const c = await anyone()
    expect((await call(c, 'open_file', { path: big })).ok).toBe(true)
    expect((await raw(c, 'browser_open', { path: big })).body.error).toBe('PATH_NOT_ALLOWED')
    expect(await records()).toEqual([])
  })

  it('a refused call records nothing', async () => {
    const c = await anyone()
    const outside = file(h.root, 'elsewhere/x.html', '<p>x</p>')
    expect((await raw(c, 'browser_open', { path: outside })).isError).toBe(true)
    expect((await raw(c, 'open_file', { path: outside })).isError).toBe(true)
    expect((await raw(c, 'walk_open', { script: { title: 'broken' } })).isError).toBe(true)
    expect(
      (await raw(c, 'draw_canvas', { ops: [{ op: 'remove_node', id: 'n-nope' }] })).isError
    ).toBe(true)
    expect(await records()).toEqual([])
  })
})

describe('recording failure never fails a verb', () => {
  /** The same call with a working store and with one that cannot be written to. */
  const bothWays = async (
    name: string,
    args: () => Record<string, unknown>,
    reset: () => Promise<void> = async () => {},
    /** Changes nothing the verb does; without it an identical call is answered from the first one. */
    again: Record<string, unknown> = {}
  ): Promise<void> => {
    const c = await anyone()
    const shape = (res: { isError: boolean; text: string }): string =>
      `${res.isError} ` +
      res.text
        .replace(/"(paneId|walkId|runId|id|tabId)":"[^"]*"/g, '"$1":"_"')
        .replace(/"(n|e)-[0-9a-f]{4}"/g, '"$1"')
    const call1 = args()
    const good = await raw(c, name, call1)
    await recordingIdle()
    expect((await records()).length).toBe(1)

    await fs.rm(join(h.repo, '.harnu', 'artifacts'), { recursive: true, force: true })
    await reset()
    resetArtifactStores()
    clearAuditLog()
    writeFileSync(join(h.repo, '.harnu', 'artifacts'), 'a file where the store should be')
    const bad = await raw(c, name, { ...call1, ...again })
    await recordingIdle()

    expect(bad.isError).toBe(false)
    expect(shape(bad)).toBe(shape(good))
    const logged = getAuditLog().filter((r) => r.result === 'artifact-record-failed')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ tool: name, folder: h.repo })
    await fs.rm(join(h.repo, '.harnu', 'artifacts'))
  }
  const forgetPanes = async (): Promise<void> => {
    for (const p of browserRegistry.list()) browserRegistry.remove(p.paneId)
  }

  it('open_file', async () => {
    const doc = file(h.repo, '.harnu/out/report.md')
    await bothWays('open_file', () => ({ path: doc }))
  })

  it('draw_canvas', async () => {
    await bothWays(
      'draw_canvas',
      board,
      () => fs.rm(join(h.repo, '.harnu', 'out'), { recursive: true, force: true }),
      { open: true }
    )
  })

  it('browser_open', async () => {
    file(h.repo, '.harnu/out/panel.html', '<title>Panel</title>')
    await bothWays('browser_open', () => ({ path: '.harnu/out/panel.html' }), forgetPanes)
  })

  it('walk_open', async () => {
    const script = walkScript()
    await bothWays(
      'walk_open',
      () => ({ script }),
      () => fs.rm(join(h.repo, '.harnu', 'walks'), { recursive: true, force: true }),
      { sessionId: h.declared }
    )
  })
})

describe('session attribution', () => {
  const doc = (): string => file(h.repo, '.harnu/out/report.md')

  it('the session the connection proves, for every verb, whatever id the call declares', async () => {
    const a = await session()
    await call(a.client, 'open_file', { path: doc() })
    await call(a.client, 'draw_canvas', board())
    file(h.repo, '.harnu/out/panel.html', '<title>Panel</title>')
    await call(a.client, 'browser_open', {
      path: '.harnu/out/panel.html',
      ownerSessionId: h.declared
    })
    await call(a.client, 'walk_open', { script: walkScript(), sessionId: h.declared })
    const all = await records()
    expect(all.map((r) => [r.via, r.sessionId]).sort()).toEqual([
      ['browser_open', a.key],
      ['draw_canvas', a.key],
      ['open_file', a.key],
      ['walk_open', a.key]
    ])
  })

  it('else the id the call declared, with the title main shows for that session', async () => {
    const c = await anyone()
    file(h.repo, '.harnu/out/panel.html', '<title>Panel</title>')
    await call(c, 'browser_open', {
      path: '.harnu/out/panel.html',
      ownerSessionId: `claude:${h.declared}`
    })
    await call(c, 'walk_open', { script: walkScript(), sessionId: h.declared })
    for (const rec of await records()) {
      expect(rec.sessionId).toBe(h.declared)
      expect(rec.sessionName).toBe('Fix the search box')
    }
    expect(await records()).toHaveLength(2)
  })

  it('else nobody, although a session is live in that very worktree', async () => {
    await session(h.tree)
    await session(h.repo)
    const c = await anyone()
    await call(c, 'open_file', { folder: h.tree, path: file(h.tree, '.harnu/out/n.md') })
    await call(c, 'draw_canvas', board())
    file(h.repo, '.harnu/out/panel.html', '<title>Panel</title>')
    await call(c, 'browser_open', { path: '.harnu/out/panel.html' })
    await call(c, 'walk_open', { script: walkScript() })
    const all = await records()
    expect(all).toHaveLength(4)
    for (const rec of all) {
      expect(rec.sessionId, rec.via).toBeNull()
      expect(rec.sessionName, rec.via).toBeNull()
    }
  })

  it('another session showing the same source takes the record', async () => {
    const a = await session()
    const b = await session()
    await call(a.client, 'open_file', { path: doc() })
    await call(b.client, 'open_file', { path: doc() })
    expect((await only()).sessionId).toBe(b.key)
  })

  it('a walk refused because one is live takes nothing over', async () => {
    const a = await session()
    const script = walkScript()
    const first = await call(a.client, 'walk_open', { script })
    await walkServiceFor(h.repo).operate({
      walkId: first.walkId as string,
      runId: first.runId as string,
      op: 'start'
    } as never)
    const b = await session()
    expect((await raw(b.client, 'walk_open', { script })).isError).toBe(true)
    expect((await only()).sessionId).toBe(a.key)
  })
})
