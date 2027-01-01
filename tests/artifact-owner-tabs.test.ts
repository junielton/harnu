// @vitest-environment jsdom
/**
 * Artifacts S-1: a tab an agent opens stores the session that opened it.
 *
 * End to end on purpose: real `pty:create` spawns, each with its own credential, a real MCP client per
 * session, the real server and handlers, and behind the bridge the real renderer command router, stores and
 * saved tab layout, joined the way the app joins them. Mocked: electron, `node-pty`, the guest-page host and
 * the probes of the operator's machine.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { promises as fs, mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { setActivePinia, createPinia, type Pinia } from 'pinia'
import { realTmpdir } from './helpers/tmp'
import { paneTabRecordApi, lastSavedLayout, settlePaneTabs } from './helpers/pane-tab-record'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  userDataDir: '',
  /** The tab half of the view host, set once the real pane registry is imported. */
  tabs: {} as Record<string, (...args: never[]) => unknown>,
  repo: '',
  /** A session Harnu knows from disk: what a caller may declare as an owner. */
  declared: 'd0000000-0000-4000-8000-000000000001',
  /** The renderer of the test in progress: the command router, and what listens for `walk:open`. */
  route: null as null | ((command: string, payload: unknown) => unknown),
  walkOpen: null as null | ((p: unknown) => void)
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
  // No guest page exists in a test: every call of the host is accepted and answers nothing, except that
  // opening and closing a tab keeps the pane's record true, as the real host does.
  BrowserViewHost: class {
    constructor() {
      return new Proxy(h.tabs, { get: (t, k: string) => (k in t ? t[k] : () => null) })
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
    { path: h.repo, alias: 'repo', sessions: [{ sessionId: h.declared }], isMainWorktree: true }
  ]
}))

import { closeMcpServer, registerMcpServer, writeScopedMcpConfig } from '../src/main/mcp/server'
import { registerPtyHandlers } from '../src/main/pty'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { browserRegistry } from '../src/main/browser/browser-service'
import { addTab, removeTab } from '../src/main/browser/tabs'
import { terminalRegistry } from '../src/main/terminal-registry'
import { registerWalkIpc } from '../src/main/walk/walk-ipc'
import { registerTabLayoutsHandlers } from '../src/main/tab-layouts-store'
import { registerHelpersHandlers } from '../src/main/helpers-ipc'
import { configureWalkRuntime, walkServiceFor } from '../src/main/walk/walk-service'
import type { UserTurnPayload } from '../src/main/browser/page-delivery'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { makeCommandRouter } from '../src/renderer/src/stores/command-router'
import { ensurePanes, installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'
import { repairLayout, type Tab, type TabKind } from '../src/renderer/src/lib/tab-layout'
import { replaceAll as replaceClaims } from '../src/renderer/src/lib/identity-claims'
import { recordingIdle } from '../src/main/artifacts/record'
import { registerArtifactTabHandlers } from '../src/main/artifacts/list'
import { createArtifactStore, resetArtifactStores } from '../src/main/artifacts/store'
import { encodePathToSlug } from '../src/shared/claude-slug'

h.tabs.newTab = (paneId: string) => {
  const added = addTab(browserRegistry.get(paneId)!, {})
  return added.ok ? { ok: true, tabId: added.tabId } : added
}
h.tabs.closeTab = (paneId: string, tabId: string) => {
  const removed = removeTab(browserRegistry.get(paneId)!, tabId)
  return removed.ok ? { ok: true, paneClosed: removed.paneEmpty } : removed
}

let serverUrl = ''
let serverToken = ''
const open: Client[] = []
const turns: UserTurnPayload[] = []
/** What the renderer registered on the watcher, so a test can land a transcript as the watcher does. */
const watched = new Map<string, (p: unknown) => void>()
let record: ReturnType<typeof paneTabRecordApi>
let saved: Record<string, unknown>

/* ---- The sessions ------------------------------------------------------------------------------------------- */

interface Session {
  /** The row id the window named at spawn: what is proven until the provider names the session. */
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
  const c = new Client({ name: 'owner-test', version: '0.0.0' })
  await c.connect(
    new StreamableHTTPClientTransport(new URL(serverUrl), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } }
    })
  )
  open.push(c)
  return c
}

/** An ordinary Claude session in the repo, spawned the way the window spawns one. */
async function session(key = `synthetic-${randomUUID()}`): Promise<Session> {
  const before = new Set(await fs.readdir(path.join(h.userDataDir, 'scoped-mcp')).catch(() => []))
  await h.handlers.get('pty:create')!(
    {},
    { cwd: h.repo, cols: 80, rows: 24, kind: 'claude-new', sessionKey: key }
  )
  const made = (await fs.readdir(path.join(h.userDataDir, 'scoped-mcp'))).filter(
    (f) => f.startsWith('session-') && !before.has(f)
  )
  expect(made).toHaveLength(1)
  return {
    key,
    client: await connectAs(await bearerIn(path.join(h.userDataDir, 'scoped-mcp', made[0])))
  }
}

async function call(
  c: Client,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const res = (await c.callTool({ name, arguments: { folder: h.repo, ...args } })) as {
    isError?: boolean
    content: Array<{ text?: string }>
  }
  const text = res.content[0]?.text ?? ''
  expect(res.isError === true, `${name}: ${text}`).toBe(false)
  return JSON.parse(text) as Record<string, unknown>
}

/* ---- The things a session opens ----------------------------------------------------------------------------- */

const file = (name: string, content = '# Report\n'): string => {
  const at = path.join(h.repo, name)
  mkdirSync(path.dirname(at), { recursive: true })
  writeFileSync(at, content)
  return at
}

let walks = 0
const walkScript = (): Record<string, unknown> => ({
  title: `Search box ${++walks}`,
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

/** Open one of each kind the spec names, and answer with what was asked. */
async function openEachKind(c: Client): Promise<void> {
  file('docs/report.md')
  file('docs/shot.png', 'png')
  await call(c, 'open_file', { path: path.join(h.repo, 'docs/report.md') })
  await call(c, 'open_file', { path: path.join(h.repo, 'docs/shot.png') })
  await call(c, 'draw_canvas', { ops: [{ op: 'add_node', shape: 'box', label: 'Plan' }] })
  await call(c, 'browser_open', { url: 'http://localhost:3000/' })
  await call(c, 'walk_open', { script: walkScript() })
  await call(c, 'spawn_terminal', {})
}

/* ---- What the window ends up with --------------------------------------------------------------------------- */

const tabsOf = (): Tab[] =>
  Object.values(useTabsStore().layoutOf(h.repo).tabs).filter((t) => t.kind !== 'session')

const tabOfKind = (kind: TabKind, target?: string): Tab => {
  const found = tabsOf().filter(
    (t) => t.kind === kind && (target === undefined || t.target?.endsWith(target))
  )
  expect(found, `one ${kind} tab ${target ?? ''}`).toHaveLength(1)
  return found[0]
}

const ownersByKind = (): Record<string, string | undefined> =>
  Object.fromEntries(
    tabsOf().map((t) => [t.target ? path.basename(t.target) : t.kind, t.ownerSessionId])
  )

/** Let the fire-and-forget parts (walk pane answer, layout writes, store loads) run. */
const settle = async (): Promise<void> => {
  await settlePaneTabs()
  await settlePaneTabs()
}

/** Which window is alive, and where its stores are. */
let windowNo = 0
let live: Pinia

/** A fresh window over `saved` layouts: what an app restart is for the renderer. */
async function bootRenderer(): Promise<void> {
  const mine = ++windowNo
  live = createPinia()
  setActivePinia(live)
  watched.clear()
  replaceClaims([])
  record = paneTabRecordApi(saved)
  record.tabLayoutsSet.mockImplementation((folder: string, layout: unknown) => {
    saved[folder] = layout
  })
  const api: Record<string, unknown> = {
    ...record.api,
    foldersLoad: async () => [],
    userProjectsList: async () => [],
    onWalkOpen: (cb: (p: unknown) => void) => {
      h.walkOpen = cb
      return () => {}
    },
    walkOpened: (p: unknown) => h.handlers.get('walk:opened')!({}, p),
    artifactsMatch: (p: unknown) => h.handlers.get('artifacts:match')!({}, p),
    ptyRekey: (from: string, to: string) => h.handlers.get('pty:rekey')!({}, from, to)
  }
  // A restart destroys the old window, so a reply still on its way never arrives. Delivered here, it would run a
  // store action of the old window, and Pinia would make that window's stores the active ones again.
  const whileAlive = (reply: unknown): unknown =>
    reply instanceof Promise
      ? reply.then((value) => (mine === windowNo ? value : new Promise(() => {})))
      : reply
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t, p: string) {
      if (p.startsWith('on') && !(p in t)) {
        return (cb: (x: unknown) => void) => {
          watched.set(p, cb)
          return () => {}
        }
      }
      const fn = p in t ? t[p] : vi.fn(async () => null)
      if (p.startsWith('on') || typeof fn !== 'function') return fn
      return (...args: unknown[]) => whileAlive(fn(...args))
    }
  })
  const sessions = useSessionsStore()
  await sessions.init()
  // What the session host does when a row changes id (`lib/session-host.ts`), which draws terminals and so
  // is not mounted here: tell main.
  sessions.registerMigrateHandler((from, to) => window.api.ptyRekey(from, to))
  sessions.folders.push({
    path: h.repo,
    alias: 'repo',
    expanded: true,
    pinned: true,
    sessions: []
  } as never)
  installPaneTabSync()
  useHelpersStore()
  // A restart stops the old window's timers too. Here they still run (the pane alert, 1.5 s later), and Pinia
  // makes a store's own window the active one before each action: hand the lookups back to the live window.
  for (const store of [useSessionsStore(), useHelpersStore(), useTabsStore()]) {
    store.$onAction(({ after }) => {
      if (mine !== windowNo) after(() => setActivePinia(live))
    })
  }
  const router = makeCommandRouter(buildDispatchActions())
  h.route = (command, payload) => router(command, payload)
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-owner-ud-'))
  h.repo = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-owner-repo-'))
  // Its own git root: walks are saved at the main checkout, and a temp dir can sit inside a stray one.
  await fs.mkdir(path.join(h.repo, '.git'))
  const window = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, payload: unknown) => {
        if (channel === 'walk:open') h.walkOpen?.(payload)
      }
    }
  }
  const walkIpc = registerWalkIpc(() => window as never)
  configureWalkRuntime({
    deliver: async (turn) => {
      turns.push(turn)
      return { status: 'delivered' } as never
    },
    openPane: (a) => walkIpc.openPane(a)
  })
  await registerMcpServer(() => null, {
    bridge: {
      dispatch: async (command: string, payload: unknown) => h.route!(command, payload),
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
  registerArtifactTabHandlers()
  const shared = JSON.parse(
    await fs.readFile(path.join(h.userDataDir, 'harnu.mcp.json'), 'utf8')
  ) as { mcpServers: { harnu: { url: string; headers: { Authorization: string } } } }
  serverUrl = shared.mcpServers.harnu.url
  serverToken = shared.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
})

beforeEach(async () => {
  saved = {}
  turns.length = 0
  // The repo keeps its files; walks of an earlier test must not be "live" for this one.
  // A verb does not wait for its artifact record: let those end before the store is removed.
  await recordingIdle()
  await fs.rm(path.join(h.repo, '.harnu'), { recursive: true, force: true })
  for (const p of browserRegistry.list()) browserRegistry.remove(p.paneId)
  // And no terminal of an earlier test counts against the folder's cap.
  for (const t of terminalRegistry.list()) terminalRegistry.forget(t.terminalId)
  await bootRenderer()
})

afterAll(async () => {
  await recordingIdle()
  await Promise.all(open.map((c) => c.close().catch(() => {})))
  await closeMcpServer()
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(h.repo, { recursive: true, force: true })
})

const KINDS = ['file', 'canvas', 'browser', 'walk', 'terminal']

describe('owner of each kind of tab', () => {
  it('a session that passes no id owns the file, image, canvas, page, walk and terminal it opens', async () => {
    const a = await session()
    const before = Date.now()
    await openEachKind(a.client)
    await settle()

    const tabs = tabsOf()
    expect(tabs.map((t) => t.kind).sort()).toEqual([...KINDS, 'file'].sort())
    for (const tab of tabs) {
      expect(tab.ownerSessionId, `${tab.kind} ${tab.target ?? ''}`).toBe(a.key)
      expect(tab.openedAt).toBeGreaterThanOrEqual(before)
    }
    // The same owner is what main answers events to, and what was saved.
    expect(browserRegistry.list().map((p) => p.ownerSessionId)).toEqual([a.key])
    const walk = (await walkServiceFor(h.repo).store.listWalks())[0]
    const runs = await walkServiceFor(h.repo).store.listRuns(walk.walkId)
    expect(runs.map((r) => r.ownerSessionId)).toEqual([a.key])
    const onDisk = Object.values(lastSavedLayout(record.tabLayoutsSet, h.repo)!.tabs)
    expect(onDisk.map((t) => t.ownerSessionId)).toEqual(tabs.map(() => a.key))
  })

  it('an automation run owns what it opens, under the session its credential names', async () => {
    const run = randomUUID()
    const config = await writeScopedMcpConfig({
      role: 'run',
      automationId: 'auto-1',
      folder: h.repo,
      sessionId: run
    })
    const c = await connectAs(await bearerIn(config!))
    file('docs/run.md')
    await call(c, 'open_file', { path: path.join(h.repo, 'docs/run.md') })
    await call(c, 'spawn_terminal', {})
    await settle()

    expect(tabOfKind('file', 'run.md').ownerSessionId).toBe(run)
    expect(tabOfKind('terminal').ownerSessionId).toBe(run)
  })

  it('a worker owns what it opens, under the session its credential names', async () => {
    const worker = randomUUID()
    const config = await writeScopedMcpConfig({
      role: 'job',
      workerId: 'wk-1a2b3c4d',
      folder: h.repo,
      sessionId: worker
    })
    const c = await connectAs(await bearerIn(config!))
    file('docs/worker.md')
    await call(c, 'open_file', { path: path.join(h.repo, 'docs/worker.md') })
    await call(c, 'spawn_terminal', {})
    await settle()

    expect(tabOfKind('file', 'worker.md').ownerSessionId).toBe(worker)
    expect(tabOfKind('terminal').ownerSessionId).toBe(worker)
  })

  it('an automation run owns every kind it opens: image, canvas, page and walk too', async () => {
    const run = randomUUID()
    const config = await writeScopedMcpConfig({
      role: 'run',
      automationId: 'auto-1',
      folder: h.repo,
      sessionId: run
    })
    await openEachKind(await connectAs(await bearerIn(config!)))
    await settle()

    const tabs = tabsOf()
    expect(tabs.map((t) => t.kind).sort()).toEqual([...KINDS, 'file'].sort())
    for (const tab of tabs) {
      expect(tab.ownerSessionId, `${tab.kind} ${tab.target ?? ''}`).toBe(run)
    }
    expect(browserRegistry.list().map((p) => p.ownerSessionId)).toEqual([run])
    const { store } = walkServiceFor(h.repo)
    const walk = (await store.listWalks())[0]
    expect((await store.listRuns(walk.walkId)).map((r) => r.ownerSessionId)).toEqual([run])
  })

  it('a proven opener wins over a declared id', async () => {
    const a = await session()
    await call(a.client, 'browser_open', {
      url: 'http://localhost:3000/',
      ownerSessionId: h.declared
    })
    await call(a.client, 'spawn_terminal', { ownerSessionId: h.declared })
    await call(a.client, 'walk_open', { script: walkScript(), sessionId: h.declared })
    await settle()

    for (const kind of ['browser', 'terminal', 'walk'] as const) {
      expect(tabOfKind(kind).ownerSessionId, kind).toBe(a.key)
    }
  })

  it('a declared id is still checked first', async () => {
    const a = await session()
    const res = (await a.client.callTool({
      name: 'spawn_terminal',
      arguments: { folder: h.repo, ownerSessionId: 'nobody-knows-this' }
    })) as { isError?: boolean; content: Array<{ text?: string }> }

    expect(res.isError).toBe(true)
    expect(res.content[0].text).toContain('SESSION_NOT_FOUND')
  })

  it('a declared id is the fallback, and with nothing proven or declared the owner is unknown', async () => {
    const shared = await connectAs(serverToken)
    file('docs/shared.md')
    await call(shared, 'open_file', { path: path.join(h.repo, 'docs/shared.md') })
    await call(shared, 'browser_open', {
      url: 'http://localhost:3000/',
      ownerSessionId: h.declared
    })
    await settle()

    expect(tabOfKind('file', 'shared.md').ownerSessionId).toBeUndefined()
    expect(tabOfKind('browser').ownerSessionId).toBe(h.declared)
  })

  it('the latest opener of a target that already has a tab becomes its owner', async () => {
    const a = await session()
    const b = await session()
    const at = file('docs/twice.md')
    await call(a.client, 'open_file', { path: at })
    await settle()
    const first = tabOfKind('file', 'twice.md')
    expect(first.ownerSessionId).toBe(a.key)

    await new Promise((r) => setTimeout(r, 5))
    await call(b.client, 'open_file', { path: at })
    await settle()
    const second = tabOfKind('file', 'twice.md')
    expect(second.id).toBe(first.id)
    expect(second.ownerSessionId).toBe(b.key)
    expect(second.openedAt).toBeGreaterThan(first.openedAt!)
  })

  it("an operator's tab has no owner until an agent opens the same target", async () => {
    const at = file('docs/mine.md')
    useHelpersStore().addMarkdownHelper(h.repo, at, h.repo)
    await settle()
    expect(tabOfKind('file', 'mine.md').ownerSessionId).toBeUndefined()

    const a = await session()
    await call(a.client, 'open_file', { path: at })
    await settle()
    expect(tabOfKind('file', 'mine.md').ownerSessionId).toBe(a.key)
  })

  it('a page reused by browser_open, and a tab added to a pane, take the latest opener', async () => {
    const a = await session()
    const b = await session()
    file('docs/board.html', '<p>board</p>')
    await call(a.client, 'browser_open', { path: 'docs/board.html' })
    await settle()
    const page = tabOfKind('browser')
    expect(page.ownerSessionId).toBe(a.key)

    await call(b.client, 'browser_open', { path: 'docs/board.html' })
    await settle()
    expect(tabOfKind('browser').id).toBe(page.id)
    expect(tabOfKind('browser').ownerSessionId).toBe(b.key)
    expect(browserRegistry.get(page.id)!.ownerSessionId).toBe(b.key)

    const opened = await call(a.client, 'browser_open', { url: 'http://localhost:3000/' })
    await call(b.client, 'browser_open', {
      paneId: opened.paneId,
      url: 'http://localhost:3000/two'
    })
    await settle()
    expect(useTabsStore().layoutOf(h.repo).tabs[String(opened.paneId)].ownerSessionId).toBe(b.key)
    expect(browserRegistry.get(String(opened.paneId))!.ownerSessionId).toBe(b.key)
  })
})

describe('owner follows the terminal', () => {
  const landTranscript = async (id: string): Promise<void> => {
    watched.get('onSessionAdded')!({ slug: encodePathToSlug(h.repo), sessionId: id })
    await settle()
  }

  it('the real id of a new session, then /clear: tabs, pane, walk run and turns follow', async () => {
    const sessions = useSessionsStore()
    sessions.createNewSession(h.repo)
    const row = sessions.folders.find((f) => f.path === h.repo)!.sessions[0].sessionId
    const a = await session(row)
    await openEachKind(a.client)
    await settle()
    expect(Object.values(ownersByKind())).toEqual(Array(6).fill(row))

    const everyOwnerIs = async (id: string): Promise<void> => {
      expect(Object.values(ownersByKind()), 'tabs').toEqual(Array(6).fill(id))
      expect(browserRegistry.list().map((p) => p.ownerSessionId)).toEqual([id])
      expect(terminalRegistry.list().map((t) => t.ownerSessionId)).toContain(id)
      const { store } = walkServiceFor(h.repo)
      const walk = (await store.listWalks())[0]
      await vi.waitFor(async () =>
        expect((await store.listRuns(walk.walkId)).map((r) => r.ownerSessionId)).toEqual([id])
      )
    }

    // The provider names the session: the window moves the row and tells main (`pty:rekey`).
    const real = randomUUID()
    await landTranscript(real)
    await everyOwnerIs(real)

    // `/clear`: the window acts on the identity claim for the terminal's new session.
    const cleared = randomUUID()
    replaceClaims([{ key: real, sid: cleared, cause: 'clear', act: true }])
    await landTranscript(cleared)
    await everyOwnerIs(cleared)

    // A walk turn is addressed to the terminal's current session.
    const { store } = walkServiceFor(h.repo)
    const walk = (await store.listWalks())[0]
    const [run] = await store.listRuns(walk.walkId)
    const svc = walkServiceFor(h.repo)
    await svc.operate({ walkId: walk.walkId, runId: run.runId, op: 'start' })
    await svc.operate({ walkId: walk.walkId, runId: run.runId, op: 'done' })
    await svc.idle()
    expect(turns.map((t) => t.sessionId)).toEqual([cleared])

    // And what the session opens from now on is its own, under the new id.
    file('docs/after.md')
    await call(a.client, 'open_file', { path: path.join(h.repo, 'docs/after.md') })
    await settle()
    expect(tabOfKind('file', 'after.md').ownerSessionId).toBe(cleared)
  })

  /* ---- What is saved, for a folder the window has not loaded --------------------------------------------- */

  /** The window's saved layouts go to main's real store, as in the app. */
  const useMainStore = (): void => {
    registerTabLayoutsHandlers()
    ;(record.api.tabLayoutsGet as ReturnType<typeof vi.fn>).mockImplementation(
      async (folder: string) => h.handlers.get('tabLayouts:get')!({}, folder)
    )
    record.tabLayoutsSet.mockImplementation((folder: string, layout: unknown) => {
      h.handlers.get('tabLayouts:set')!({}, { folder, layout: structuredClone(layout) })
    })
  }

  type Saved = { tabs: Record<string, Tab> }
  const inMain = async (): Promise<Saved> =>
    (await h.handlers.get('tabLayouts:get')!({}, h.repo)) as Saved
  const savedOwners = async (): Promise<Record<string, unknown[]>> =>
    Object.fromEntries(
      Object.values((await inMain()).tabs)
        .filter((t) => t.kind !== 'session')
        .map((t) => [t.kind, [t.ownerSessionId, t.payload?.ownerSessionId]])
    )

  it('after a restart, /clear moves the owner in a folder that is not loaded', async () => {
    useMainStore()
    const sessions = useSessionsStore()
    sessions.createNewSession(h.repo)
    const row = sessions.folders.find((f) => f.path === h.repo)!.sessions[0].sessionId
    const a = await session(row)
    const real = randomUUID()
    await landTranscript(real)
    await call(a.client, 'open_file', { path: file('docs/far.md') })
    await call(a.client, 'browser_open', { url: 'http://localhost:3000/far' })
    await settle()
    const before = structuredClone(await inMain())

    // The app restarts: the folder's layout is in main only.
    await bootRenderer()
    useMainStore()
    useSessionsStore()
      .folders.find((f) => f.path === h.repo)!
      .sessions.push({ sessionId: real, created: new Date().toISOString() } as never)
    const cleared = randomUUID()
    replaceClaims([{ key: real, sid: cleared, cause: 'clear', act: true }])
    await landTranscript(cleared)

    const moved = { file: [cleared, undefined], browser: [cleared, cleared] }
    expect(await savedOwners()).toEqual(moved)

    // A save the window sent with the old id, still on its way when the id changed.
    h.handlers.get('tabLayouts:set')!({}, { folder: h.repo, layout: before })
    expect(await savedOwners()).toEqual(moved)

    await useTabsStore().load(h.repo)
    await settle()
    expect(tabOfKind('file', 'far.md').ownerSessionId).toBe(cleared)
    expect(tabOfKind('browser').ownerSessionId).toBe(cleared)
  })

  it('a browser pane still kept in helpers.json gets the new owner, and keeps it', async () => {
    registerHelpersHandlers()
    const old = randomUUID()
    const next = randomUUID()
    const last = randomUUID()
    const state = {
      splitVisible: true,
      splitRatio: 0.6,
      panes: [
        {
          id: 'h-old-pane',
          type: 'browser',
          cwd: h.repo,
          ratio: 1,
          payload: { url: 'http://localhost:3000/', ownerSessionId: old }
        }
      ]
    }
    const push = async (): Promise<unknown> =>
      h.handlers.get('helpers:set')!({}, { worktreePath: h.repo, state: structuredClone(state) })
    const owner = async (): Promise<unknown> =>
      (
        (await h.handlers.get('helpers:get')!({}, { worktreePath: h.repo })) as {
          panes: Array<{ payload: { ownerSessionId: string } }>
        }
      ).panes[0].payload.ownerSessionId
    await push()

    h.handlers.get('pty:rekey')!({}, old, next)
    await vi.waitFor(async () => expect(await owner()).toBe(next))
    // Two changes in a row: what still names the first id reaches the last one.
    h.handlers.get('pty:rekey')!({}, next, last)
    await push()
    expect(await owner()).toBe(last)
  })

  it('the old conversation, resumed in another terminal, owns what it saves again', async () => {
    useMainStore()
    const old = randomUUID()
    h.handlers.get('pty:rekey')!({}, old, randomUUID())
    await session(old)
    const layout = { tabs: { t1: { id: 't1', kind: 'file', ownerSessionId: old } } }
    h.handlers.get('tabLayouts:set')!({}, { folder: h.repo, layout })
    expect((await inMain()).tabs.t1.ownerSessionId).toBe(old)
  })
})

describe('owner in the saved layout', () => {
  it('survives a restart', async () => {
    const a = await session()
    const at = file('docs/kept.md')
    await call(a.client, 'open_file', { path: at })
    await settle()
    const before = tabOfKind('file', 'kept.md')

    await bootRenderer()
    await useTabsStore().load(h.repo)

    const after = tabOfKind('file', 'kept.md')
    expect(after.ownerSessionId).toBe(a.key)
    expect(after.openedAt).toBe(before.openedAt)
  })

  it('a layout saved before this version loads with no owner and no error', () => {
    const layout = repairLayout({
      version: 1,
      tabs: { t1: { id: 't1', kind: 'file', target: '/r/a.md', openedBy: 'agent' } },
      groups: { g1: { id: 'g1', tabOrder: ['t1'], activeTabId: 't1', recentTabIds: ['t1'] } },
      root: { type: 'group', groupId: 'g1' },
      activeGroupId: 'g1'
    })

    expect(layout.tabs.t1).toEqual({ id: 't1', kind: 'file', target: '/r/a.md', openedBy: 'agent' })
  })

  it('a damaged owner or time is dropped, and the tab stays', () => {
    const layout = repairLayout({
      tabs: {
        t1: { id: 't1', kind: 'file', target: '/r/a.md', ownerSessionId: 7, openedAt: 'now' }
      },
      groups: {},
      root: null
    })

    expect(layout.tabs.t1).toEqual({ id: 't1', kind: 'file', target: '/r/a.md' })
  })
})

describe('same call from two sessions', () => {
  it('both act, for open_file, browser_open, draw_canvas and walk_open', async () => {
    const a = await session()
    const b = await session()
    const at = file('docs/same.md')

    await call(a.client, 'open_file', { path: at })
    await call(b.client, 'open_file', { path: at })
    await settle()
    expect(tabOfKind('file', 'same.md').ownerSessionId).toBe(b.key)

    const url = 'http://localhost:3000/same'
    const one = await call(a.client, 'browser_open', { url })
    const two = await call(b.client, 'browser_open', { url })
    expect(two.paneId).not.toBe(one.paneId)

    const ops = [{ op: 'add_node', shape: 'box', label: 'Same' }]
    await call(a.client, 'draw_canvas', { ops })
    const drawn = await call(b.client, 'draw_canvas', { ops })
    expect(drawn.nodeCount).toBe(2)

    const script = walkScript()
    const first = await call(a.client, 'walk_open', { script })
    // The second acts too: it is refused for the live walk, or makes its own, never handed A's answer.
    const second = (await b.client.callTool({
      name: 'walk_open',
      arguments: { folder: h.repo, script }
    })) as { content: Array<{ text?: string }> }
    expect(JSON.parse(second.content[0].text!).walkId).not.toBe(first.walkId)
  })

  it('a pane closed since is not answered from memory', async () => {
    const a = await session()
    const url = 'http://localhost:3000/again'
    const one = await call(a.client, 'browser_open', { url })
    const held = await call(a.client, 'browser_open', { url })
    expect(held.paneId).toBe(one.paneId)

    await call(a.client, 'browser_close', { paneId: one.paneId })
    const two = await call(a.client, 'browser_open', { url })
    expect(two.paneId).not.toBe(one.paneId)
    expect(browserRegistry.get(two.paneId as string)).toBeDefined()
  })

  it('a tab closed since, in a pane still open, is not answered from memory', async () => {
    const a = await session()
    const pane = await call(a.client, 'browser_open', { url: 'http://localhost:3000/host' })
    const add = { paneId: pane.paneId, url: 'http://localhost:3000/tabbed' }
    const one = await call(a.client, 'browser_open', add)
    const held = await call(a.client, 'browser_open', add)
    expect(held.tabId).toBe(one.tabId)

    await call(a.client, 'browser_close', { paneId: pane.paneId, tabId: one.tabId })
    const two = await call(a.client, 'browser_open', add)
    expect(two.tabId).not.toBe(one.tabId)
    expect(browserRegistry.get(pane.paneId as string)!.tabs.map((t) => t.tabId)).toContain(
      two.tabId
    )
  })
})

describe('tab and record', () => {
  const records = async (): Promise<Array<{ id: string; source: string; walkId?: string }>> => {
    await recordingIdle()
    return (await createArtifactStore(h.repo).read()).map((r) => ({
      id: r.id,
      source: r.source ? path.join(r.source.worktree, r.source.path) : '',
      walkId: r.walk?.walkId
    }))
  }
  const idOf = async (rel: string): Promise<string> => {
    const found = (await records()).find((r) => r.source === path.join(h.repo, rel))
    expect(found, rel).toBeDefined()
    return found!.id
  }
  const tabAt = (end: string): Tab & { artifactId?: string } => {
    const tab = tabsOf().find((t) => (t.target ?? String(t.payload?.pagePath ?? '')).endsWith(end))
    expect(tab, end).toBeDefined()
    return tab!
  }

  /** A data-dir document, image and page, a board, a walk, a dev server and a source file. */
  async function openArtifacts(c: Client): Promise<void> {
    for (const rel of ['.harnu/out/report.md', '.harnu/out/shot.png', 'docs/source.md']) {
      file(rel, rel.endsWith('.png') ? 'png' : '# Text\n')
      await call(c, 'open_file', { path: path.join(h.repo, rel) })
    }
    file('.harnu/out/status.html', '<title>Status</title>')
    await call(c, 'open_file', { path: path.join(h.repo, '.harnu/out/status.html') })
    file('panel.html', '<title>Panel</title>')
    await call(c, 'browser_open', { path: 'panel.html' })
    await call(c, 'draw_canvas', { ops: [{ op: 'add_node', shape: 'box', label: 'Plan' }] })
    await call(c, 'walk_open', { script: walkScript() })
    await call(c, 'browser_open', { url: 'http://localhost:3000/' })
    await settle()
    // A walk's pane arrives on a message of its own, which a loaded machine delivers late.
    await eventually(() => expect(tabsOf()).toHaveLength(8))
  }

  // Shorter than the test's 5 s, so a wait that never ends says which assertion it was waiting for.
  const eventually = <T>(check: () => T | Promise<T>): Promise<T> =>
    vi.waitFor(check, { timeout: 4_000, interval: 50 })

  const RECORDED = [
    '.harnu/out/report.md',
    '.harnu/out/shot.png',
    '.harnu/out/status.html',
    'panel.html',
    '.harnu/out/canvas/board.harnucanvas.json'
  ]

  const expectIds = async (): Promise<void> => {
    for (const rel of RECORDED) expect(tabAt(rel).artifactId, rel).toBe(await idOf(rel))
    const walk = tabsOf().find((t) => t.kind === 'walk')!
    expect(walk.artifactId).toBe((await records()).find((r) => r.walkId === walk.target)!.id)
    expect(tabAt('source.md').artifactId).toBeUndefined()
    const site = tabsOf().find((t) => t.kind === 'browser' && !t.payload?.pagePath)!
    expect(site.artifactId).toBeUndefined()
  }

  /** The saved layout as a version before this one wrote it: no tab has an id. */
  const forgetIds = (): void => {
    const layout = saved[h.repo] as { tabs: Record<string, { artifactId?: string }> }
    for (const tab of Object.values(layout.tabs)) delete tab.artifactId
  }

  it('a tab an agent opens on a recorded artifact stores the record’s id', async () => {
    await openArtifacts((await session()).client)
    await eventually(expectIds)
  })

  it('a tab saved without one is matched by its source path, and keeps it', async () => {
    await openArtifacts((await session()).client)
    forgetIds()
    // Main still holds the panes; the window is new.
    await bootRenderer()
    await ensurePanes(h.repo)
    await settle()

    await eventually(expectIds)
    const onDisk = Object.values(lastSavedLayout(record.tabLayoutsSet, h.repo)!.tabs)
    expect(onDisk.filter((t) => 'artifactId' in t)).toHaveLength(RECORDED.length + 1)
  })

  it('a saved id comes back with the layout, not from matching again', async () => {
    await openArtifacts((await session()).client)
    await bootRenderer()
    const api = window.api as unknown as { artifactsMatch: () => Promise<Record<string, string>> }
    api.artifactsMatch = async () => ({})
    await ensurePanes(h.repo)
    await settle()

    await eventually(expectIds)
  })

  it('a tab already open on the file takes the id when an agent shows it', async () => {
    file('.harnu/out/held.md')
    useHelpersStore().addMarkdownHelper(h.repo, path.join(h.repo, '.harnu/out/held.md'), h.repo)
    await settle()
    expect(tabAt('held.md').artifactId).toBeUndefined()

    await call((await session()).client, 'open_file', {
      path: path.join(h.repo, '.harnu/out/held.md')
    })
    await settle()

    const held = await idOf('.harnu/out/held.md')
    await eventually(() => expect(tabAt('held.md').artifactId).toBe(held))
  })

  it('a tab whose recording failed behaves as one without an id', async () => {
    const a = await session()
    // A file where the store's directory should be: the id goes out, the record is never written.
    mkdirSync(path.join(h.repo, '.harnu'), { recursive: true })
    writeFileSync(path.join(h.repo, '.harnu/artifacts'), 'blocked')
    file('.harnu/out/lost.md')
    await call(a.client, 'open_file', { path: path.join(h.repo, '.harnu/out/lost.md') })
    await settle()
    await recordingIdle()
    const lost = await eventually(() => tabAt('lost.md'))
    expect(lost.ownerSessionId).toBe(a.key)

    // After a restart the store works again and the same file is recorded, under another id.
    await fs.rm(path.join(h.repo, '.harnu/artifacts'))
    resetArtifactStores()
    await createArtifactStore(h.repo).record({
      worktree: h.repo,
      via: 'open_file',
      sessionId: null,
      sessionName: null,
      target: { file: path.join(h.repo, '.harnu/out/lost.md') }
    })
    const id = await idOf('.harnu/out/lost.md')
    expect(id).not.toBe(lost.artifactId)
    await bootRenderer()
    await ensurePanes(h.repo)
    await settle()

    await eventually(() => expect(tabAt('lost.md').artifactId).toBe(id))
  })
})
