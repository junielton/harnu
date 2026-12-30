// @vitest-environment jsdom
/**
 * Artifacts S-1: every ordinary session holds an MCP credential of its own, and the server reads from it
 * which session is calling (ADR-0031).
 *
 * End to end on purpose: the real `pty:create` argv build and the real MCP server, joined the way the app
 * joins them. Only electron, `node-pty`, the guest-page host and the probes of the operator's machine are
 * mocked. The one case that counts tabs runs the window's command router and stores too (hence jsdom).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest'
import { promises as fs, existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { setActivePinia, createPinia } from 'pinia'
import { realTmpdir } from './helpers/tmp'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  spawns: [] as Array<{ args: string[]; exit: () => void }>,
  userDataDir: '',
  /** What the CLI answers `--version` with: at once, but for the case where it never does. */
  version: (): Promise<null> => Promise.resolve(null),
  /** What the folder scan answers with: empty, but for the case that opens a window over a folder. */
  folders: [] as unknown[],
  /** The window's command router, when a case has a window. */
  route: null as null | ((command: string, payload: unknown) => Promise<unknown>)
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
  spawn: (_command: string, args: string[]): unknown => {
    let onExit: ((e: { exitCode: number; signal: number }) => void) | undefined
    h.spawns.push({ args: [...args], exit: () => onExit?.({ exitCode: 0, signal: 0 }) })
    return {
      pid: 4242,
      onData: (): void => {},
      onExit: (cb: typeof onExit): void => {
        onExit = cb
      },
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
  }
}))
vi.mock('../src/main/claude-cli', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClaudePath: async (): Promise<string> => '/usr/bin/claude',
  resolveClaudeVersion: (): Promise<null> => h.version()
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
  scanFolders: async (): Promise<unknown[]> => h.folders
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

import {
  closeMcpServer,
  registerMcpServer,
  releaseSessionMcp,
  sessionMcpArgs
} from '../src/main/mcp/server'
import { registerPtyHandlers } from '../src/main/pty'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { WIRED_TOOLS, type ToolHandlerCtx } from '../src/main/mcp/tool-handlers'
import { noteRunSpawn } from '../src/main/automations/tick-sessions'
import type { CapabilityManifest } from '../src/shared/agent-adapter'
import { BARE_MANIFEST, createFakeAdapter } from './helpers/fake-adapter'
import { createClaudeProber } from '../src/main/providers/claude/probe'
import { CLAUDE_MANIFEST_DEFAULTS } from '../src/main/providers/claude/adapter'
import { claudeSurfaceSnapshot, helpRunnerFor } from './helpers/claude-help'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { makeCommandRouter } from '../src/renderer/src/stores/command-router'
import { installPaneTabSync } from '../src/renderer/src/lib/pane-tab-sync'

let serverUrl = ''
let serverToken = ''
let repo = ''
let dispatched = 0
const open: Client[] = []

const scopedDir = (): string => path.join(h.userDataDir, 'scoped-mcp')
const sharedConfig = (): string => path.join(h.userDataDir, 'harnu.mcp.json')

interface Spawned {
  argv: string[]
  /** The `--mcp-config` path, or `undefined` when the spawn got no registration. */
  config: string | undefined
  /** The terminal's row id, as the window names it. */
  key: string
  exit: () => void
}

async function spawn(opts: Record<string, unknown> = {}): Promise<Spawned> {
  const key = `synthetic-${randomUUID()}`
  const before = h.spawns.length
  await h.handlers.get('pty:create')!(
    {},
    { cwd: repo, cols: 80, rows: 24, kind: 'claude-new', sessionKey: key, ...opts }
  )
  expect(h.spawns.length).toBe(before + 1)
  const { args, exit } = h.spawns[before]
  const at = args.indexOf('--mcp-config')
  return { argv: args, config: at >= 0 ? args[at + 1] : undefined, key, exit }
}

const rekey = (from: string, to: string): void => {
  h.handlers.get('pty:rekey')!({}, from, to)
}

const bearerIn = async (file: string): Promise<string> => {
  const doc = JSON.parse(await fs.readFile(file, 'utf8')) as {
    mcpServers: { harnu: { headers: { Authorization: string } } }
  }
  return doc.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
}

async function connectAs(bearer: string): Promise<Client> {
  const c = new Client({ name: 'bearer-test', version: '0.0.0' })
  await c.connect(
    new StreamableHTTPClientTransport(new URL(serverUrl), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } }
    })
  )
  open.push(c)
  return c
}

interface Reply {
  isError: boolean
  text: string
  body: Record<string, unknown>
}

async function call(c: Client, name: string, args: Record<string, unknown>): Promise<Reply> {
  const res = (await c.callTool({ name, arguments: args })) as {
    isError?: boolean
    content: Array<{ text?: string }>
  }
  const text = res.content[0]?.text ?? ''
  let body: Record<string, unknown> = {}
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    /* a refusal is plain text */
  }
  return { isError: res.isError === true, text, body }
}

/** The ctx the handler of `mission_list` was given for one call over `c`. */
async function ctxOf(c: Client): Promise<ToolHandlerCtx> {
  const def = WIRED_TOOLS.find((t) => t.op === 'mission_list')!
  const real = def.handler!
  let seen: ToolHandlerCtx | undefined
  def.handler = async (args, ctx) => {
    seen = ctx
    return real(args, ctx)
  }
  try {
    const r = await call(c, 'mission_list', { folder: repo })
    expect(r.isError, r.text).toBe(false)
  } finally {
    def.handler = real
  }
  return seen!
}

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-bearer-ud-'))
  // A leftover of a run that died with its sessions live.
  await fs.mkdir(scopedDir(), { recursive: true })
  await fs.writeFile(path.join(scopedDir(), 'session-leftover.json'), '{}')
  await registerMcpServer(() => null, {
    bridge: {
      dispatch: async (command: string, payload: unknown) =>
        h.route ? h.route(command, payload) : { syntheticId: `synthetic-${++dispatched}` },
      awaitMaterialization: async (syntheticId: string) => ({
        syntheticId,
        sessionId: randomUUID(),
        folder: repo
      })
    } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now()
    })
  })
  registerPtyHandlers(() => null)
  const cfg = JSON.parse(await fs.readFile(sharedConfig(), 'utf8')) as {
    mcpServers: { harnu: { url: string; headers: { Authorization: string } } }
  }
  serverUrl = cfg.mcpServers.harnu.url
  serverToken = cfg.mcpServers.harnu.headers.Authorization.replace(/^Bearer /, '')
})

afterAll(async () => {
  for (const c of open) await c.close().catch(() => {})
  await closeMcpServer()
})

beforeEach(async () => {
  const base = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-bearer-repo-'))
  repo = path.join(base, 'main')
  await fs.mkdir(path.join(repo, '.git'), { recursive: true })
})

describe('one credential per spawn', () => {
  it('a spawn never waits for the CLI to say what it can do', async () => {
    // A CLI that does not answer: the capability probe behind it never settles.
    const answered = h.version
    h.version = () => new Promise<null>(() => {})
    let late: ReturnType<typeof setTimeout> | undefined
    try {
      const s = await Promise.race([
        spawn(),
        new Promise<never>((_resolve, reject) => {
          late = setTimeout(() => reject(new Error('the terminal waited on the CLI')), 2000)
        })
      ])
      expect(s.config).toBeTruthy()
      expect(await bearerIn(s.config!)).not.toBe(serverToken)
    } finally {
      clearTimeout(late)
      h.version = answered
    }
  })

  it('the manifest a spawn reads is the defaults until the probe answers, then its answer', async () => {
    const surface = structuredClone(claudeSurfaceSnapshot())
    surface.options = surface.options.filter((o) => o !== '--mcp-config')
    const prober = createClaudeProber({
      resolveCommand: async () => '/usr/bin/claude',
      resolveVersion: async () => ({ major: 2, minor: 1, patch: 337, prerelease: null }) as never,
      runHelp: helpRunnerFor(surface),
      store: { read: async () => null, write: async () => {} }
    })
    expect(prober.now(CLAUDE_MANIFEST_DEFAULTS)).toEqual({
      ...CLAUDE_MANIFEST_DEFAULTS,
      cliVersion: null
    })
    const probed = await prober.probe(CLAUDE_MANIFEST_DEFAULTS)
    expect(probed.mcpRegistration).toBe('none')
    expect(prober.now(CLAUDE_MANIFEST_DEFAULTS)).toEqual(probed)
  })

  it('two ordinary sessions in one folder get different credentials, in 0600 files', async () => {
    const a = await spawn()
    const b = await spawn()

    expect(a.config).toBeTruthy()
    expect(b.config).toBeTruthy()
    expect(a.config).not.toBe(b.config)
    expect(a.config).not.toBe(sharedConfig())
    for (const s of [a, b]) {
      if (process.platform !== 'win32') {
        expect((await fs.stat(s.config!)).mode & 0o777).toBe(0o600)
      }
    }
    const [first, second] = [await bearerIn(a.config!), await bearerIn(b.config!)]
    expect(first).not.toBe(second)
    // Neither holds the server's own secret, in the header or anywhere in the file.
    for (const s of [a, b]) {
      expect(await fs.readFile(s.config!, 'utf8')).not.toContain(serverToken)
    }
    // The argv carries the path only.
    for (const [s, bearer] of [
      [a, first],
      [b, second]
    ] as const) {
      const line = s.argv.join(' ')
      expect(line).not.toContain(bearer)
      expect(line).not.toContain(serverToken)
      expect(line).toContain('--allowedTools mcp__harnu,mcp__capy')
    }
  })

  it('each credential names its own terminal and cannot borrow another MCP session', async () => {
    const a = await spawn()
    const b = await spawn()
    const ca = await connectAs(await bearerIn(a.config!))
    const cb = await connectAs(await bearerIn(b.config!))
    expect((await ctxOf(ca)).openerSessionId).toBe(a.key)
    expect((await ctxOf(cb)).openerSessionId).toBe(b.key)

    const sid = (ca as unknown as { transport?: { sessionId?: string } }).transport?.sessionId
    expect(sid).toBeTruthy()
    for (const bearer of [await bearerIn(b.config!), serverToken]) {
      const res = await fetch(serverUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          authorization: `Bearer ${bearer}`,
          'mcp-session-id': sid as string
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
      })
      expect(res.status).toBe(403)
    }
  })

  it('a credential signed with another secret, or with its terminal swapped, is refused', async () => {
    const a = await spawn()
    const b = await spawn()
    const [ha, mac] = (await bearerIn(a.config!)).split('.')
    const [hb] = (await bearerIn(b.config!)).split('.')
    await expect(connectAs(`${hb}.${mac}`)).rejects.toBeTruthy()
    await expect(connectAs(`${ha}.${'0'.repeat(mac.length)}`)).rejects.toBeTruthy()
  })
})

describe('attribution adds no authority', () => {
  it('lists the same verbs as the shared credential, and ctx.caller stays absent', async () => {
    const s = await spawn()
    const own = await connectAs(await bearerIn(s.config!))
    const shared = await connectAs(serverToken)

    const names = async (c: Client): Promise<string[]> =>
      (await c.listTools()).tools.map((t) => t.name).sort()
    expect(await names(own)).toEqual(await names(shared))

    const ctx = await ctxOf(own)
    expect(ctx.caller).toBeUndefined()
    expect(ctx.openerSessionId).toBe(s.key)
    const sharedCtx = await ctxOf(shared)
    expect(sharedCtx.caller).toBeUndefined()
    expect(sharedCtx.openerSessionId).toBeUndefined()
  })

  it('a mission verb still judges the id the call declares, and missionHint still comes', async () => {
    const s = await spawn()
    const own = await connectAs(await bearerIn(s.config!))
    const leader = randomUUID()
    const made = await call(own, 'mission_create', {
      folder: repo,
      title: 'Export the report',
      doneWhen: 'The CSV export is merged and a spreadsheet opens it',
      sessionId: leader,
      steps: [
        { title: 'Add the CSV exporter', criteria: [{ text: 'The exporter writes valid CSV' }] }
      ]
    })
    expect(made.isError, made.text).toBe(false)
    const stranger = await call(own, 'mission_get', {
      folder: repo,
      missionId: made.body.id,
      sessionId: randomUUID()
    })
    expect(stranger.isError).toBe(true)
    expect(stranger.text).toContain('NOT_ATTACHED')

    const other = path.join(path.dirname(repo), 'other')
    await fs.mkdir(path.join(other, '.git'), { recursive: true })
    const caller = randomUUID()
    const one = await call(own, 'create_session', { folder: other, sessionId: caller })
    expect(one.isError, one.text).toBe(false)
    expect(one.body.missionHint).toBeUndefined()
    const two = await call(own, 'create_session', {
      folder: other,
      sessionId: caller,
      prePrompt: 'the second one'
    })
    expect(two.body.missionHint, two.text).toBeTruthy()
  })

  it('the spawns denied on purpose still get no registration', async () => {
    expect((await spawn({ agentControlled: true, spawnedBy: 'agent' })).config).toBeUndefined()
    expect((await spawn({ readOnly: true })).config).toBeUndefined()

    const takeBack = noteRunSpawn({ run: 'run-1', prompt: 'drain this card' })
    const run = await spawn({ spawnedBy: 'agent', bootOverride: { prePrompt: 'drain this card' } })
    takeBack()
    expect(run.config).toBeUndefined()
  })

  it('with auto-registration off nobody gets one', async () => {
    const set = h.handlers.get('mcp:autoRegister:set')!
    await set({}, false)
    try {
      expect((await spawn()).config).toBeUndefined()
      expect((await spawn({ spawnedBy: 'agent' })).config).toBeUndefined()
    } finally {
      await set({}, true)
    }
  })
})

describe('file lifecycle and fallback', () => {
  it('leftovers are removed at startup', () => {
    expect(existsSync(path.join(scopedDir(), 'session-leftover.json'))).toBe(false)
  })

  it('the file goes when its terminal ends, and the credential with it', async () => {
    const a = await spawn()
    const b = await spawn()
    const bearer = await bearerIn(a.config!)

    a.exit()

    await vi.waitFor(() => expect(existsSync(a.config!)).toBe(false))
    expect(existsSync(b.config!)).toBe(true)
    await expect(connectAs(bearer)).rejects.toBeTruthy()
  })

  it('a file that cannot be written starts the session with the shared config', async () => {
    await fs.rm(scopedDir(), { recursive: true, force: true })
    // A file where the folder should be: every write under it fails.
    await fs.writeFile(scopedDir(), 'in the way')
    try {
      const s = await spawn()
      expect(s.config).toBe(sharedConfig())
    } finally {
      await fs.rm(scopedDir(), { force: true })
    }
  })
})

describe('any provider through the manifest', () => {
  /**
   * A live terminal of a fake provider: a real PTY in the session index, whose registration is asked for
   * with the fake adapter's manifest, as the PTY host asks the adapter it spawned.
   */
  async function fakeSpawn(
    over: Partial<CapabilityManifest>
  ): Promise<{ key: string; args: string[]; file: string }> {
    const s = await spawn()
    const file = s.config!
    const ptyId = path.basename(file, '.json').slice('session-'.length)
    releaseSessionMcp(ptyId)
    await vi.waitFor(() => expect(existsSync(file)).toBe(false))
    const fake = createFakeAdapter({ ...structuredClone(BARE_MANIFEST), ...over })
    const args = await sessionMcpArgs(ptyId, () => fake.probe())
    return { key: s.key, args, file }
  }

  const configOf = (args: string[]): string => args[args.indexOf('--mcp-config') + 1]

  it("'session' proves the owner as fake:<id>, also when the id arrives late", async () => {
    const s = await fakeSpawn({ mcpRegistration: 'launch', mcpIdentity: 'session' })
    const own = await connectAs(await bearerIn(configOf(s.args)))

    // Until the provider names its session, the row id is all there is.
    expect((await ctxOf(own)).openerSessionId).toBe(s.key)
    rekey(s.key, 'conv-alpha')
    expect((await ctxOf(own)).openerSessionId).toBe('fake:conv-alpha')
    rekey('conv-alpha', 'fake:conv-beta')
    expect((await ctxOf(own)).openerSessionId).toBe('fake:conv-beta')
  })

  it("'shared' proves nothing and never names another session", async () => {
    await spawn()
    const s = await fakeSpawn({ mcpRegistration: 'launch', mcpIdentity: 'shared' })

    expect(configOf(s.args)).toBe(sharedConfig())
    expect(existsSync(s.file)).toBe(false)
    const own = await connectAs(await bearerIn(configOf(s.args)))
    expect((await ctxOf(own)).openerSessionId).toBeUndefined()
  })

  it("mcpRegistration 'none' issues no credential", async () => {
    const s = await fakeSpawn({ mcpRegistration: 'none', mcpIdentity: 'session' })

    expect(s.args).toEqual([])
    expect(existsSync(s.file)).toBe(false)
  })
})

describe('which verbs act again', () => {
  /** Run `calls` over one session and count how many reach the verb's handler (the rest are replays). */
  async function actedTimes(
    op: string,
    args: Record<string, unknown>,
    calls = 2,
    bearer?: string
  ): Promise<number> {
    const def = WIRED_TOOLS.find((t) => t.op === op)!
    const real = def.handler!
    let acted = 0
    def.handler = async () => {
      acted++
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, n: acted }) }] }
    }
    try {
      const own = await connectAs(bearer ?? (await bearerIn((await spawn()).config!)))
      for (let i = 0; i < calls; i++) {
        const r = await call(own, op, { folder: repo, ...args })
        expect(r.isError, r.text).toBe(false)
      }
    } finally {
      def.handler = real
    }
    return acted
  }

  it('open_file, and browser_open of a page, act every time', async () => {
    expect(await actedTimes('open_file', { path: path.join(repo, 'a.md') })).toBe(2)
    expect(await actedTimes('browser_open', { path: 'panel.html' })).toBe(2)
    expect(await actedTimes('browser_open', { html: '<p>x</p>', name: 'x' })).toBe(2)
  })

  /** A window over `repo`, as the app has one: its command router turns what a verb dispatches into tabs. */
  async function openWindow(): Promise<void> {
    setActivePinia(createPinia())
    const api: Record<string, unknown> = {
      ...paneTabRecordApi().api,
      foldersLoad: async () => [],
      userProjectsList: async () => []
    }
    ;(window as unknown as { api: unknown }).api = new Proxy(api, {
      get: (t, p: string) =>
        p in t ? t[p] : p.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    })
    const sessions = useSessionsStore()
    await sessions.init()
    sessions.folders.push({
      path: repo,
      alias: 'main',
      expanded: true,
      pinned: true,
      sessions: []
    } as never)
    installPaneTabSync()
    useHelpersStore()
    const router = makeCommandRouter(buildDispatchActions())
    h.route = (command, payload) => router(command, payload)
    h.folders = [{ path: repo, alias: 'main', sessions: [], isMainWorktree: true }]
  }

  const paneTabs = (): number =>
    Object.values(useTabsStore().layoutOf(repo).tabs).filter((t) => t.kind !== 'session').length

  it('open_file, and browser_open with path or html, run for real and end with one tab each', async () => {
    await openWindow()
    await fs.writeFile(path.join(repo, 'a.md'), '# A\n')
    await fs.writeFile(path.join(repo, 'panel.html'), '<p>panel</p>')
    const own = await connectAs(await bearerIn((await spawn()).config!))
    const twice = async (op: string, args: Record<string, unknown>): Promise<Reply> => {
      const before = paneTabs()
      let last: Reply | undefined
      for (let i = 0; i < 2; i++) {
        last = await call(own, op, { folder: repo, ...args })
        expect(last.isError, last.text).toBe(false)
        await settlePaneTabs()
        await settlePaneTabs()
      }
      expect(paneTabs() - before, `${op} ${JSON.stringify(args)}`).toBe(1)
      return last!
    }
    try {
      await twice('open_file', { path: path.join(repo, 'a.md') })
      // `reused` is the second call's own answer: it acted, and found its pane.
      expect((await twice('browser_open', { path: 'panel.html' })).body.reused).toBe(true)
      expect((await twice('browser_open', { html: '<p>x</p>', name: 'x' })).body.reused).toBe(true)
    } finally {
      h.route = null
      h.folders = []
    }
  })

  it('draw_canvas, walk_open and browser_open of a URL are answered from memory', async () => {
    const box = { ops: [{ op: 'add_node', shape: 'box', label: 'Plan' }] }
    expect(await actedTimes('draw_canvas', box)).toBe(1)
    expect(await actedTimes('walk_open', { script: { title: 'x' } })).toBe(1)
    expect(await actedTimes('browser_open', { url: 'http://localhost:3000/' })).toBe(1)
  })

  it('with nobody proven to be calling, browser_open of a URL acts every time', async () => {
    // Two sessions on the shared credential are one caller to the server: neither is "the same session".
    const url = { url: 'http://localhost:3000/shared' }
    expect(await actedTimes('browser_open', url, 2, serverToken)).toBe(2)
    expect(await actedTimes('browser_open', { ...url, idempotencyKey: 'k' }, 2, serverToken)).toBe(
      2
    )
    // The two other verbs that answer from memory keep doing so.
    const box = { ops: [{ op: 'add_node', shape: 'box', label: 'Shared' }] }
    expect(await actedTimes('draw_canvas', box, 2, serverToken)).toBe(1)
    expect(await actedTimes('walk_open', { script: { title: 'shared' } }, 2, serverToken)).toBe(1)
  })
})
