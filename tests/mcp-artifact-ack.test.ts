/**
 * Artifacts S-6 — the four verbs that show something say which record they wrote (`artifactId`).
 *
 * Real on purpose: the MCP server and its handlers, one MCP client per credential, a real git repo, the real
 * store and walks store. Mocked: electron, `node-pty`, the guest-page host, the probes of the operator's
 * machine, and the window behind the command bridge (it answers ok).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs, mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import * as path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  /** While set, the store's `record` waits for it: a disk that stalls. */
  stall: null as Promise<void> | null,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  userDataDir: '',
  root: '',
  repo: ''
}))

vi.mock('../src/main/artifacts/store', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/artifacts/store')>()
  return {
    ...real,
    createArtifactStore: (folder: string) => {
      const store = real.createArtifactStore(folder)
      return {
        ...store,
        record: async (input: Parameters<typeof store.record>[0]) => {
          await h.stall
          return store.record(input)
        }
      }
    }
  }
})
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
    net: { fetch: async (): Promise<Response> => new Response('') }
  }
})
vi.mock('node-pty', () => ({ spawn: (): unknown => ({}) }))
vi.mock('../src/main/browser/view-host', async (importOriginal) => ({
  ...(await importOriginal<object>()),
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
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => [
    { path: h.repo, alias: 'example-web', isMainWorktree: true, sessions: [] }
  ]
}))

import { closeMcpServer, registerMcpServer } from '../src/main/mcp/server'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { browserRegistry } from '../src/main/browser/browser-service'
import { configureWalkRuntime } from '../src/main/walk/walk-service'
import { recordingIdle } from '../src/main/artifacts/record'
import { createArtifactStore, resetArtifactStores } from '../src/main/artifacts/store'
import { registerBrowserIpc } from '../src/main/browser/browser-ipc'
import { registerMarkdownReadHandlers } from '../src/main/markdown-read'
import type { ArtifactRecord } from '../src/shared/artifacts'

const join = path.join
let serverUrl = ''
let client: Client

async function raw(
  name: string,
  args: Record<string, unknown>
): Promise<{ isError: boolean; body: Record<string, unknown>; text: string }> {
  const res = (await client.callTool({ name, arguments: { folder: h.repo, ...args } })) as {
    isError?: boolean
    content: Array<{ type: string; text?: string }>
  }
  const text = res.content.find((x) => x.type === 'text')?.text ?? ''
  return {
    isError: res.isError === true,
    body: res.isError ? {} : (JSON.parse(text) as Record<string, unknown>),
    text
  }
}

async function call(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await raw(name, args)
  expect(res.isError, `${name}: ${res.text}`).toBe(false)
  return res.body
}

/** Read at once, with no wait: an answer that names a record names one that is already there. */
const records = (): Promise<ArtifactRecord[]> => createArtifactStore(h.repo).read()

function file(rel: string, body = '# Report\n'): string {
  const abs = join(h.repo, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, body)
  return abs
}

/** The fields `browser_open` answered for a page, before this slice. */
const PANEL_FIELDS = [
  'flagged',
  'ok',
  'op',
  'openedBy',
  'origin',
  'ownerSessionId',
  'paneId',
  'path',
  'reused',
  'state',
  'tabId',
  'url'
]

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

let boards = 0
const board = (): Record<string, unknown> => ({
  ops: [{ op: 'add_node', shape: 'box', label: `Plan ${++boards}` }]
})

/** A call of each verb that records, and the fields its answer had before this slice. */
const VERBS: Array<[string, () => [string, Record<string, unknown>], string[]]> = [
  [
    'open_file',
    () => ['open_file', { path: file('.harnu/out/report.md') }],
    ['ok', 'op', 'path', 'result']
  ],
  [
    'open_file of a page',
    () => ['open_file', { path: file('.harnu/out/page.html', '<title>P</title>') }],
    ['ok', 'op', 'path', 'result']
  ],
  [
    'draw_canvas',
    () => ['draw_canvas', board()],
    [
      'applied',
      'edgeCount',
      'edgeStyle',
      'keys',
      'moved',
      'nodeCount',
      'ok',
      'op',
      'opened',
      'overlaps',
      'path',
      'picture',
      'pictureError',
      'shapes'
    ]
  ],
  [
    'walk_open',
    () => ['walk_open', { script: walkScript() }],
    ['checks', 'ok', 'op', 'opened', 'rejected', 'runId', 'toWalk', 'walkId']
  ],
  [
    'browser_open with a path',
    () => {
      file('.harnu/out/panel.html', '<title>Panel</title>')
      return ['browser_open', { path: '.harnu/out/panel.html' }]
    },
    PANEL_FIELDS
  ],
  [
    'browser_open with html',
    () => ['browser_open', { html: '<title>N</title>', name: 'numbers' }],
    PANEL_FIELDS
  ]
]

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(join(realTmpdir(), 'ack-verb-ud-'))
  h.root = await fs.mkdtemp(join(realTmpdir(), 'ack-verb-'))
  h.repo = join(h.root, 'example-web')
  mkdirSync(h.repo)
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: h.repo, stdio: 'pipe' })
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'dev@example.com')
  git('config', 'user.name', 'Dev')
  writeFileSync(join(h.repo, 'README.md'), '# Example web\n')
  git('add', '.')
  git('commit', '-qm', 'init')
  configureWalkRuntime({
    deliver: async () => ({ status: 'delivered' }) as never,
    openPane: async () => true
  })
  await registerMcpServer(() => null, {
    bridge: {
      dispatch: async () => ({ ok: true }),
      awaitMaterialization: async () => null
    } as never,
    confirm: createConfirmCore({
      send: () => true,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
      newId: () => randomUUID()
    })
  })
  registerBrowserIpc(() => ({ webContents: { send: () => {} }, isDestroyed: () => false }) as never)
  registerMarkdownReadHandlers()
  const shared = JSON.parse(await fs.readFile(join(h.userDataDir, 'harnu.mcp.json'), 'utf8')) as {
    mcpServers: { harnu: { url: string; headers: { Authorization: string } } }
  }
  serverUrl = shared.mcpServers.harnu.url
  client = new Client({ name: 'artifacts-test', version: '0.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(serverUrl), {
      requestInit: { headers: { Authorization: shared.mcpServers.harnu.headers.Authorization } }
    })
  )
})

beforeEach(async () => {
  await recordingIdle()
  await fs.rm(join(h.repo, '.harnu'), { recursive: true, force: true })
  resetArtifactStores()
  for (const p of browserRegistry.list()) browserRegistry.remove(p.paneId)
})

afterAll(async () => {
  await client.close().catch(() => {})
  await closeMcpServer()
  await fs.rm(h.userDataDir, { recursive: true, force: true })
  await fs.rm(h.root, { recursive: true, force: true })
})

describe('existing verbs add artifactId and keep their fields', () => {
  it.each(VERBS)('%s', async (_name, make, before) => {
    const [verb, args] = make()

    const res = await call(verb, args)

    const all = await records()
    expect(all).toHaveLength(1)
    expect(res.artifactId).toBe(all[0].id)
    expect(Object.keys(res).sort()).toEqual([...before, 'artifactId'].sort())
    expect(res.ok).toBe(true)
  })

  it.each(VERBS)(
    '%s omits it when the record could not be written',
    async (_name, make, before) => {
      const [verb, args] = make()
      mkdirSync(join(h.repo, '.harnu'), { recursive: true })
      writeFileSync(join(h.repo, '.harnu', 'artifacts'), 'a file where the store should be')

      const res = await call(verb, args)

      expect(Object.keys(res).sort()).toEqual(before)
    }
  )

  it('a call that records nothing has no artifactId', async () => {
    const source = file('docs/notes.md')
    expect(Object.keys(await call('open_file', { path: source })).sort()).toEqual([
      'ok',
      'op',
      'path',
      'result'
    ])
    expect(await call('browser_open', { url: 'http://localhost:3000/' })).not.toHaveProperty(
      'artifactId'
    )
    expect(await records()).toEqual([])
  })

  it.each([
    ['draw_canvas', board],
    ['walk_open', (): Record<string, unknown> => ({ script: walkScript() })]
  ])('%s does not repeat from memory the id of an artifact removed since', async (verb, make) => {
    const args = make()
    const first = await call(verb, args)
    expect(await call(verb, args)).toEqual(first)
    await createArtifactStore(h.repo).remove(first.artifactId as string, (p) =>
      fs.rm(p, { recursive: true, force: true })
    )

    const again = await call(verb, args)

    expect(again.artifactId).not.toBe(first.artifactId)
    expect((await records()).map((r) => r.id)).toEqual([again.artifactId])
  })
})

describe('a store that stalls does not hold the verbs', () => {
  let release: () => void = () => {}
  beforeEach(() => {
    h.stall = new Promise<void>((resolve) => (release = resolve))
  })
  afterEach(async () => {
    release()
    h.stall = null
    await recordingIdle()
  })

  it.each(VERBS)(
    '%s answers with its old fields after 2 s, and records when it can',
    async (_name, make, before) => {
      const [verb, args] = make()
      const at = performance.now()

      const res = await call(verb, args)

      const took = performance.now() - at
      expect(took).toBeGreaterThanOrEqual(1900)
      expect(took).toBeLessThan(4000)
      expect(Object.keys(res).sort()).toEqual(before)
      expect(await records()).toEqual([])
      release()
      await recordingIdle()
      expect(await records()).toHaveLength(1)
    },
    15000
  )

  it('save_artifact goes on waiting: the record is its result', async () => {
    const source = file('docs/notes.md')
    let answered = false
    const answer = call('save_artifact', { kind: 'doc', title: 'Notes', path: source }).then(
      (res) => {
        answered = true
        return res
      }
    )

    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(answered).toBe(false)
    release()

    expect((await answer).artifactId).toBe((await records())[0].id)
  }, 15000)
})
