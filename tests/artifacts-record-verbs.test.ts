// @vitest-environment jsdom
/**
 * Artifacts S-3 — the four verbs that show something write the record.
 *
 * Real on purpose: the MCP server and its handlers, one MCP client per credential, real `pty:create` spawns,
 * real git repos and worktrees, the real store and walks store. Mocked: electron, `node-pty`, the guest-page
 * host, the probes of the operator's machine, and the window behind the command bridge (it answers ok and
 * keeps what it was asked).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { realTmpdir } from './helpers/tmp'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'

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
  /** The store cannot hand out an id. */
  reserveFails: false,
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

vi.mock('../src/main/artifacts/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/artifacts/store')>()
  return {
    ...real,
    createArtifactStore: (...args: Parameters<typeof real.createArtifactStore>) => {
      const store = real.createArtifactStore(...args)
      if (!h.reserveFails) return store
      return {
        ...store,
        reserveId: async (): Promise<string> => {
          throw new Error('cannot reserve')
        }
      }
    }
  }
})

import { closeMcpServer, registerMcpServer } from '../src/main/mcp/server'
import { registerPtyHandlers } from '../src/main/pty'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { clearAuditLog, getAuditLog } from '../src/main/mcp/audit-log'
import { browserRegistry } from '../src/main/browser/browser-service'
import { terminalRegistry } from '../src/main/terminal-registry'
import { configureWalkRuntime, walkServiceFor } from '../src/main/walk/walk-service'
import { recordingIdle } from '../src/main/artifacts/record'
import { createArtifactStore, resetArtifactStores } from '../src/main/artifacts/store'
import { registerBrowserIpc } from '../src/main/browser/browser-ipc'
import { createBrowserAccess } from '../src/main/browser/access'
import { reviveOnShow } from '../src/main/browser/lifecycle'
import { createPageService } from '../src/main/browser/page-service'
import { PAGE_CSP_OFFLINE } from '../src/main/browser/page-url'
import { registerMarkdownReadHandlers } from '../src/main/markdown-read'
import GuidedWalkPane from '../src/renderer/src/components/GuidedWalkPane.vue'
import MarkdownPane from '../src/renderer/src/components/MarkdownPane.vue'
import MissionDropdownStep from '../src/renderer/src/components/MissionDropdownStep.vue'
import TabPaneLayer from '../src/renderer/src/components/TabPaneLayer.vue'
import { i18n } from '../src/renderer/src/i18n'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { newRun, startRun } from '../src/shared/walk-machine'
import { toMachineChecks, type WalkScript } from '../src/shared/walk-schema'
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

/* ---- The window, for the operator's own opens ---------------------------------------------------------------- */

const appWindow = { webContents: { send: (): void => {} }, isDestroyed: (): boolean => false }

/** Main's handler for `channel`, called as the app window calls it. */
const invoke = (channel: string, ...args: unknown[]): unknown =>
  h.handlers.get(channel)!({ sender: appWindow.webContents }, ...args)

let mounted: VueWrapper | null = null

/** A fresh renderer whose page opens and file reads reach main's real handlers. */
function renderer(extra: Record<string, unknown> = {}): void {
  setActivePinia(createPinia())
  const api: Record<string, unknown> = {
    ...paneTabRecordApi().api,
    browserOpenPage: (a: unknown) => invoke('browser:openPage', a),
    markdownRead: (file: string, base?: string) => invoke('markdown:read', { path: file, base }),
    ...extra
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t, k: string) => (k in t ? t[k] : () => () => {})
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    }
  )
  // jsdom has no layout: the tree scrolls its row into view, and the code view measures its text.
  Element.prototype.scrollIntoView = (): void => {}
  Range.prototype.getClientRects = (): DOMRectList => [] as unknown as DOMRectList
  Range.prototype.getBoundingClientRect = (): DOMRect => new DOMRect()
}

/** A click's file read and pane are not done in a fixed number of ticks on a loaded machine. */
const eventually = (check: () => unknown): Promise<unknown> =>
  vi.waitFor(check, { timeout: 10_000, interval: 50 })

/** Click a document's link once it is drawn: the text is read and rendered after the pane mounts. */
async function clickLink(pane: NonNullable<typeof mounted>, href: string): Promise<void> {
  const link = `a[href="${href}"]`
  await eventually(() => expect(pane.find(link).exists()).toBe(true))
  await pane.find(link).trigger('click')
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await flushPromises()
    await settlePaneTabs()
    await nextTick()
  }
}

/** The side panes of `h.repo`, as `type: what it shows`. */
const panesShown = (): string[] =>
  (useHelpersStore().byWorktree.get(h.repo)?.panes ?? [])
    .filter((p) => p.type === 'markdown' || p.type === 'browser')
    .map((p) => {
      const pane = p as unknown as { filePath?: string; payload?: { pagePath?: string } }
      return `${p.type}: ${p.type === 'browser' ? pane.payload?.pagePath : pane.filePath}`
    })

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
  registerBrowserIpc(() => appWindow as never)
  registerMarkdownReadHandlers()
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
        // Only an answer that was recorded names its artifact (AC-38).
        .replace(/,"artifactId":"[^"]*"/, '')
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

/* A snapshot is a second copy, so a link must not carry into the store what the operator never offered. */
describe('a source that is a link is copied only from where agents may read', () => {
  afterEach(() => fs.rm(join(h.userDataDir, 'projects.json'), { force: true }))

  /** `open_file` on `.harnu/out/<name>`, a link to `target`. The verb answers as for any file. */
  async function shownLink(name: string, target: string): Promise<ArtifactRecord[]> {
    const link = join(h.repo, '.harnu', 'out', name)
    mkdirSync(path.dirname(link), { recursive: true })
    await fs.rm(link, { force: true })
    await fs.symlink(target, link)
    expect((await call(await anyone(), 'open_file', { path: link })).ok).toBe(true)
    return records()
  }

  it('a link to a file outside every known folder is not recorded', async () => {
    const outside = file(h.root, 'elsewhere/notes.md', 'theirs')
    expect(await shownLink('notes.md', outside)).toEqual([])
    expect(await fs.readdir(storeDir()).catch(() => [])).toEqual([])
  })

  it('nor one into a folder the operator blocked', async () => {
    const theirs = file(h.repo, 'private/notes.md', 'theirs')
    await fs.writeFile(
      join(h.userDataDir, 'projects.json'),
      JSON.stringify({
        version: 1,
        projects: [{ path: join(h.repo, 'private'), agentDenied: true, worktrees: [] }]
      })
    )
    expect(await shownLink('notes.md', theirs)).toEqual([])
  })

  it('a link into a known folder is recorded with its copy', async () => {
    const theirs = file(h.other, 'docs/api.md', '# API\n')
    const [rec] = await shownLink('api.md', theirs)
    expect(readFileSync(join(storeDir(), rec.snapshot!), 'utf8')).toBe('# API\n')
  })

  it('a board drawn through a directory link to another checkout is not recorded', async () => {
    const theirs = join(h.root, 'their-checkout')
    mkdirSync(join(theirs, '.git'), { recursive: true })
    const canvas = join(h.repo, '.harnu', 'out', 'canvas')
    mkdirSync(path.dirname(canvas), { recursive: true })
    await fs.symlink(theirs, canvas)
    expect((await call(await anyone(), 'draw_canvas', board())).ok).toBe(true)
    expect(await records()).toEqual([])
    expect(h.asked.map((a) => a.payload.artifactId).filter(Boolean)).toEqual([])
  })

  it('a secret is never copied, by its own name or through a link', async () => {
    const env = file(h.repo, '.env', 'TOKEN=sample')
    expect(await shownLink('config.md', env)).toEqual([])
    const own = file(h.repo, '.harnu/out/deploy.key', 'sample')
    await call(await anyone(), 'open_file', { path: own })
    expect(await records()).toEqual([])
  })

  it('nor is a file of the store, through a link', async () => {
    await call(await anyone(), 'open_file', { path: file(h.repo, '.harnu/out/report.md') })
    const first = await only()
    const all = await shownLink('again.md', join(storeDir(), first.snapshot!))
    expect(all.map((r) => r.id)).toEqual([first.id])
  })
})

describe('a failure while the id is reserved', () => {
  afterEach(() => {
    h.reserveFails = false
  })

  it('leaves every verb doing what it does, with the error in the audit log', async () => {
    file(h.repo, '.harnu/out/panel.html', '<title>Panel</title>')
    const c = await anyone()
    h.reserveFails = true
    const calls: [string, Record<string, unknown>][] = [
      ['open_file', { path: file(h.repo, '.harnu/out/report.md') }],
      ['draw_canvas', board()],
      ['browser_open', { path: '.harnu/out/panel.html' }],
      ['walk_open', { script: walkScript() }]
    ]
    for (const [name, args] of calls) expect((await call(c, name, args)).ok, name).toBe(true)

    h.reserveFails = false
    expect(await records()).toEqual([])
    const logged = getAuditLog().filter((r) => r.result === 'artifact-record-failed')
    expect(logged.map((r) => r.tool).sort()).toEqual(calls.map(([name]) => name).sort())
    // Nothing was promised to the tabs either.
    expect(h.asked.map((a) => a.payload.artifactId).filter(Boolean)).toEqual([])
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

describe('an html artifact is rendered', () => {
  const PAGE = '<title>Status</title><link rel="stylesheet" href="status.css">'
  const CSS = 'body { color: green }'

  /** A panel and its stylesheet in the data dir of `root`. */
  const panel = (root: string, name = 'status.html'): string => {
    file(root, '.harnu/out/status.css', CSS)
    return file(root, `.harnu/out/${name}`, PAGE)
  }

  afterEach(() => {
    mounted?.unmount()
    mounted = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('open_file opens it as a page, in an offline panel of the opener, answering as before', async () => {
    const s = await session()
    const source = panel(h.repo)

    const res = await call(s.client, 'open_file', { path: source })

    expect(Object.keys(res).sort()).toEqual(['artifactId', 'ok', 'op', 'path', 'result'])
    expect(res).toMatchObject({ ok: true, op: 'open_file', path: source })
    expect(askedFor('pane.openMarkdown')).toEqual([])
    const [shown] = askedFor('pane.browser')
    const rec = await only()
    expect(rec).toMatchObject({ kind: 'page', title: 'Status', via: 'open_file' })
    expect(shown).toMatchObject({
      worktreePath: h.repo,
      openedBy: 'agent',
      ownerSessionId: s.key,
      pagePath: '.harnu/out/status.html',
      artifactId: rec.id
    })
    expect(shown.pageRoot).toBeUndefined()
    expect(res.result).toEqual({ paneId: shown.paneId })
    expect(browserRegistry.get(shown.paneId as string)).toMatchObject({ allowNetwork: false })
    const got = await served(shown.url as string)
    expect(got).toMatchObject({ status: 200, body: PAGE, csp: PAGE_CSP_OFFLINE })
  })

  it('an .htm file too', async () => {
    await call(await anyone(), 'open_file', { path: panel(h.repo, 'old.htm') })
    expect(askedFor('pane.openMarkdown')).toEqual([])
    expect(askedFor('pane.browser')).toHaveLength(1)
    expect((await only()).kind).toBe('page')
  })

  it('one of another worktree is served from that worktree, with its relative files', async () => {
    await call(await anyone(), 'open_file', { path: panel(h.tree) })

    const [shown] = askedFor('pane.browser')
    expect(shown).toMatchObject({ worktreePath: h.repo, pageRoot: h.tree })
    expect((await only()).source).toEqual({ worktree: h.tree, path: '.harnu/out/status.html' })
    expect((await served(shown.url as string)).body).toBe(PAGE)
    expect((await served(new URL('status.css', shown.url as string).href)).body).toBe(CSS)
  })

  it('with four agent panes open it still succeeds, and the tab loads when seen', async () => {
    const c = await anyone()
    for (let i = 0; i < 4; i++) {
      await call(c, 'browser_open', { url: `http://localhost:300${i}/` })
    }
    const before = browserRegistry.list().map((p) => p.paneId)
    h.asked.length = 0

    const res = await call(c, 'open_file', { path: panel(h.repo) })

    expect(res.ok).toBe(true)
    const [shown] = askedFor('pane.browser')
    expect(before).not.toContain(shown.paneId)
    const pane = browserRegistry.get(shown.paneId as string)!
    // Paused: no page yet, only its address, which a look at the tab loads.
    expect(pane.discarded).toMatchObject({ reason: 'restored', url: shown.url })
    expect(pane.tabs.map((t) => t.discarded?.url)).toEqual([shown.url])
    expect(reviveOnShow(pane.discarded!.reason)).toBe(true)
    expect((await served(pane.discarded!.url)).body).toBe(PAGE)
    expect(before.map((id) => browserRegistry.get(id)!.discarded ?? null)).toEqual([
      null,
      null,
      null,
      null
    ])
  })

  it('showing it again reuses the pane and the record', async () => {
    const a = await session()
    const b = await session()
    const source = panel(h.repo)
    await call(a.client, 'open_file', { path: source })
    const first = askedFor('pane.browser')[0]
    h.asked.length = 0

    await call(b.client, 'open_file', { path: source })

    expect(browserRegistry.list()).toHaveLength(1)
    expect(askedFor('pane.browser')[0]).toMatchObject({
      paneId: first.paneId,
      ownerSessionId: b.key,
      artifactId: first.artifactId
    })
    expect(await only()).toMatchObject({ rev: 2 })
  })

  it('a tracked .html source file still shows its text', async () => {
    await call(await anyone(), 'open_file', { path: join(h.repo, 'docs', 'tracked.html') })
    expect(askedFor('pane.openMarkdown')).toHaveLength(1)
    expect(askedFor('pane.browser')).toEqual([])
    expect(browserRegistry.list()).toEqual([])
    expect(await records()).toEqual([])
  })

  it('a page whose recording fails is still rendered', async () => {
    mkdirSync(join(h.repo, '.harnu', 'out'), { recursive: true })
    writeFileSync(join(h.repo, '.harnu', 'artifacts'), 'a file where the store should be')

    await call(await anyone(), 'open_file', { path: panel(h.repo) })

    expect(askedFor('pane.openMarkdown')).toEqual([])
    expect(askedFor('pane.browser')).toHaveLength(1)
    await recordingIdle()
    expect(getAuditLog().map((e) => e.result)).toContain('artifact-record-failed')
    await fs.rm(join(h.repo, '.harnu', 'artifacts'))
  })

  /* The operator's own open goes through main's handler: what may be shown is decided there. */
  const operatorOpens = (file: string): unknown =>
    invoke('browser:openPage', { folder: h.repo, path: file })

  it('the operator’s open is refused in a folder they blocked', async () => {
    const source = panel(h.tree)
    const projects = join(h.userDataDir, 'projects.json')
    await fs.writeFile(
      projects,
      JSON.stringify({
        version: 1,
        projects: [{ path: h.tree, agentDenied: true, worktrees: [] }]
      })
    )
    try {
      expect(await operatorOpens(source)).toMatchObject({ ok: false })
      expect(browserRegistry.list()).toEqual([])
    } finally {
      await fs.rm(projects)
    }
    expect(await operatorOpens(source)).toMatchObject({ ok: true })
  })

  it('and takes only an artifact of a folder Harnu knows', async () => {
    const tracked = join(h.repo, 'docs', 'tracked.html')
    const unknown = panel(join(h.root, 'elsewhere'))
    for (const path of [tracked, unknown]) {
      expect(await operatorOpens(path), path).toEqual({ ok: false, error: 'PATH_NOT_ALLOWED' })
    }
    expect(browserRegistry.list()).toEqual([])
  })

  it('Explorer opens it as a page, and a tracked .html as text', async () => {
    const source = panel(h.repo)
    const tracked = join(h.repo, 'docs', 'tracked.html')
    const entries = [source, tracked].map((abs) => ({
      name: path.basename(abs),
      path: abs,
      isDir: false
    }))
    renderer({
      explorerListDir: async () => ({ entries }),
      explorerSearch: async () => ({ entries: [] })
    })
    installPaneTabSync()
    useHelpersStore().addExplorerHelper(h.repo, h.repo)
    await settle()
    mounted = mount(TabPaneLayer, {
      props: { folder: h.repo },
      // The browser pane draws a native guest view, which jsdom has none of.
      global: { plugins: [i18n], stubs: { BrowserPane: true } },
      attachTo: document.body
    })
    await settle()

    await mounted.find(`button[title="${source}"]`).trigger('click')
    await settle()
    await mounted.find(`button[title="${tracked}"]`).trigger('click')
    await settle()

    await eventually(() =>
      expect(panesShown()).toEqual(['browser: .harnu/out/status.html', `markdown: ${tracked}`])
    )
    // The operator's pane: nobody's, and nothing recorded.
    expect(browserRegistry.list()).toMatchObject([{ openedBy: 'operator', ownerSessionId: null }])
    expect(await records()).toEqual([])
  })

  it('a link in a document opens it as a page, and one to a tracked .html browses in place', async () => {
    panel(h.repo)
    const doc = file(h.repo, '.harnu/out/index.md', '[panel](status.html)\n')
    renderer()
    installPaneTabSync()
    const helpers = useHelpersStore()
    const paneId = helpers.addMarkdownHelper(h.repo, doc, h.repo)
    await settle()
    const pane = helpers.byWorktree.get(h.repo)!.panes.find((p) => p.id === paneId)!
    mounted = mount(MarkdownPane, {
      props: { pane: pane as never, worktreePath: h.repo },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await clickLink(mounted, 'status.html')
    await settle()

    await eventually(() =>
      expect(panesShown()).toEqual([`markdown: ${doc}`, 'browser: .harnu/out/status.html'])
    )

    mounted.unmount()
    const toTracked = file(h.repo, '.harnu/out/src.md', '[source](../../docs/tracked.html)\n')
    const second = helpers.addMarkdownHelper(h.repo, toTracked, h.repo)
    await settle()
    mounted = mount(MarkdownPane, {
      props: {
        pane: helpers.byWorktree.get(h.repo)!.panes.find((p) => p.id === second) as never,
        worktreePath: h.repo
      },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await clickLink(mounted, '../../docs/tracked.html')
    await settle()

    await eventually(() => expect(mounted!.text()).toContain('Tracked page'))
    expect(panesShown().filter((p) => p.startsWith('browser:'))).toHaveLength(1)
  })

  it('a walk link opens it as a page', async () => {
    const source = panel(h.repo)
    const script = {
      title: 'Read the panel',
      purpose: 'check',
      source: { kind: 'feature', text: 'A status panel.' },
      checks: [
        {
          id: 'c1',
          title: 'The panel shows',
          why: 'It is the feature.',
          where: {
            text: 'The panel.',
            links: [{ label: 'Panel', kind: 'file', target: '.harnu/out/status.html' }]
          },
          do: [{ text: 'Read it.', see: 'Two rows.' }],
          passes: 'Two rows.',
          fails: 'None.',
          nothingFromHere: 'only eyes can tell'
        }
      ]
    } as unknown as WalkScript
    const started = startRun(newRun(toMachineChecks(script), { n: 1 }), 100)
    if (!started.ok) throw new Error('run did not start')
    const load = {
      folder: h.repo,
      walkDir: `${h.repo}/.harnu/walks/wlk-0a1b2c3d`,
      walkId: 'wlk-0a1b2c3d',
      runId: 'run-0a1b2c3d',
      rev: 1,
      script,
      deepenings: [],
      simpler: [],
      added: [],
      run: started.run,
      closeOut: null,
      ownerSessionId: 's1',
      tick: { revealed: [], ticked: {} },
      held: false,
      waitMs: 30_000,
      saved: null,
      criteria: [],
      mission: null
    }
    renderer({
      walkLoad: async () => load,
      walkWatch: async () => true,
      walkReplay: async () => ({ delivered: 0, pending: 0 }),
      walkList: async () => ({ ok: true, walks: [] })
    })
    installPaneTabSync()
    mounted = mount(GuidedWalkPane, {
      props: {
        pane: {
          id: 'p-walk',
          type: 'walk',
          payload: { walkId: load.walkId, runId: load.runId }
        } as never,
        worktreePath: h.repo
      },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await settle()

    const chip = mounted.findAll('button').find((b) => b.text().includes('Panel'))!
    await chip.trigger('click')
    await settle()

    await eventually(() => expect(panesShown()).toEqual(['browser: .harnu/out/status.html']))
    expect(browserRegistry.list()[0]).toMatchObject({ pagePath: '.harnu/out/status.html' })
    expect(existsSync(source)).toBe(true)
  })

  it('a mission evidence link opens it as a page', async () => {
    const source = panel(h.repo, 'evidence.html')
    renderer({
      missionPathKinds: async (paths: string[]) =>
        Object.fromEntries(paths.map((p) => [p, p === source ? 'file' : 'missing'])),
      foldersLoad: async () => []
    })
    installPaneTabSync()
    const sessions = useSessionsStore()
    sessions.folders = [
      { path: h.repo, sessions: [{ sessionId: 'S1', projectPath: h.repo }] }
    ] as never
    sessions.select('S1')
    mounted = mount(MissionDropdownStep, {
      props: {
        missionId: 'mnt-0a1b2c3d',
        step: { id: 'stp-1', title: 'Show the panel', criteria: [], links: [] } as never,
        rawLinks: [{ kind: 'doc', ref: source }] as never
      },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await settle()

    await mounted.get('[data-test="links-toggle"]').trigger('click')
    await mounted.get('[data-test="link-open"]').trigger('click')
    await settle()

    await eventually(() => expect(panesShown()).toEqual(['browser: .harnu/out/evidence.html']))
  })
})
