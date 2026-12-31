/**
 * T545 F9 (plan D-9): no automation runs on Codex CLI. Its sandbox is not an exact tool allowlist,
 * so `observe` is refused OBSERVE_NOT_SUPPORTED, and `act` stays on the default client
 * (ACT_NOT_SUPPORTED).
 *
 * Against the real scheduler shell, store and `handleToolCall` pipeline, with Codex turned on
 * through the real flag loader and its real adapter. Only the CLI is stubbed: `codex` answers with
 * the pinned 0.180.0 help pages, and any other process a test starts is recorded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  codex: '/b/codex' as string | null,
  helpFails: false,
  /** Every child process the scheduler asked for. */
  spawned: [] as string[],
  ipc: new Map<string, (event: unknown, ...args: never[]) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir,
    getVersion: (): string => '0.0.0'
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {
    static getAllWindows(): unknown[] {
      return []
    }
  },
  ipcMain: {
    handle: (channel: string, fn: (event: unknown, ...args: never[]) => Promise<unknown>): void => {
      h.ipc.set(channel, fn)
    },
    on: (): void => {}
  }
}))
vi.mock('../src/main/claude-cli', () => ({ resolveClaudePath: async () => null }))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))
vi.mock('../src/main/user-projects', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readUserProjects: async (): Promise<unknown> => ({ projects: [] })
}))
vi.mock('../src/main/spawn-runner', async (orig) => ({
  ...((await orig()) as object),
  spawnChild: (bin: string, args: string[]) => {
    h.spawned.push([bin, ...args].join(' '))
    throw new Error('no process in tests')
  }
}))
vi.mock('../src/main/providers/codex/cli', async () => {
  const { readFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const pages: Record<string, string> = {
    '--version': 'version.txt',
    '--help': 'help.txt',
    'app-server --help': 'help-app-server.txt',
    'exec --help': 'help-exec.txt',
    'resume --help': 'help-resume.txt'
  }
  return {
    resolveCodexPath: async () => h.codex,
    codexBinaryStamp: async (bin: string) => `${bin}|1|1`,
    runCodex: async (_bin: string, args: string[]) => {
      const page = pages[args.join(' ')]
      if (!page) throw new Error(`unexpected codex ${args.join(' ')}`)
      if (h.helpFails && page !== 'version.txt') throw new Error('no help')
      return readFileSync(join(__dirname, 'fixtures/codex/0.180.0', page), 'utf8')
    }
  }
})

type Shell = typeof import('../src/main/scheduler-shell')
type Server = typeof import('../src/main/mcp/server')
type Tools = (typeof import('../src/main/mcp/tool-handlers'))['WIRED_TOOLS']

let shell: Shell
let server: Server
let tools: Tools
let folder = ''
const park = vi.fn(() => ({ kind: 'denied', outcome: { reason: 'test' } }))

const storeFile = (): string => path.join(h.userDataDir, 'automations.json')
const bytes = (): Promise<string> => fs.readFile(storeFile(), 'utf8')

async function boot(on = ['codex']): Promise<void> {
  vi.resetModules()
  h.ipc.clear()
  const flags = await import('../src/main/experimental-clients')
  await flags.loadExperimentalClients(async () => on, {})
  shell = await import('../src/main/scheduler-shell')
  const { registerAutomationsIpc } = await import('../src/main/automations/ipc')
  shell.registerScheduler(() => null, { dispatch: async () => ({}) } as never)
  registerAutomationsIpc(() => null)
  await shell.whenSchedulerLoaded()
  server = await import('../src/main/mcp/server')
  await server.registerMcpServer(() => null, {
    bridge: { dispatch: async () => ({}) } as never,
    confirm: { park, rejectAll: () => {} } as never
  })
  tools = (await import('../src/main/mcp/tool-handlers')).WIRED_TOOLS
}

async function call(op: string, args: Record<string, unknown>): Promise<string> {
  const res: CallToolResult = await server.handleToolCall(
    tools.find((t) => t.op === op)!,
    args
  )
  const first = res.content[0]
  return first && first.type === 'text' ? first.text : ''
}

const save = (draft: Record<string, unknown>): Promise<Record<string, unknown>> =>
  h.ipc.get('automations:save')!(null, draft as never) as Promise<Record<string, unknown>>

/** An automation on Claude Code, made by the dialog, so the store has something to lose. */
const onClaude = (over: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
  save({
    name: 'watch',
    triggers: [{ kind: 'interval', everyMinutes: 30 }],
    do: { kind: 'prompt', prompt: 'look' },
    folders: [folder],
    ...over
  })

beforeEach(async () => {
  h.codex = '/b/codex'
  h.helpFails = false
  h.spawned = []
  park.mockClear()
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-codex-auto-ud-'))
  folder = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-codex-auto-repo-'))
  await boot()
})

afterEach(async () => {
  shell.stopSchedulerTicker()
  await server.closeMcpServer()
})

const CODEX = { provider: 'codex', model: 'gpt-5.6-sol' }
const CASES = [
  ['observe', 'OBSERVE_NOT_SUPPORTED'],
  ['act', 'ACT_NOT_SUPPORTED']
] as const
const VERBS = ['create_worker', 'create_automation', 'update_worker', 'update_automation'] as const

function argsFor(op: (typeof VERBS)[number], id: unknown, over: Record<string, unknown>) {
  const interval = { kind: 'interval', everyMinutes: 30 }
  switch (op) {
    case 'create_worker':
      return { folder, name: 'w', prompt: 'look', everyMinutes: 30, ...over }
    case 'create_automation':
      return { folders: [folder], name: 'a', prompt: 'look', triggers: [interval], ...over }
    default:
      return { id, set: over }
  }
}

describe.each(VERBS)('%s on Codex', (op) => {
  it.each(CASES)(
    '%s is refused %s, before any confirm, and nothing is saved',
    async (mode, code) => {
      const { id } = await onClaude()
      const before = await bytes()
      expect(await call(op, argsFor(op, id, { ...CODEX, mode }))).toMatch(new RegExp(`^${code}: `))
      expect(await bytes()).toBe(before)
      expect(park).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['is not installed', () => (h.codex = null)],
    ['cannot be checked', () => (h.helpFails = true)]
  ])('says the same when Codex %s: a check would not change it', async (_, breakIt) => {
    const { id } = await onClaude()
    const before = await bytes()
    breakIt()
    expect(await call(op, argsFor(op, id, { ...CODEX, mode: 'observe' }))).toMatch(
      /^OBSERVE_NOT_SUPPORTED: /
    )
    expect(await call(op, argsFor(op, id, { ...CODEX, mode: 'act' }))).toMatch(
      /^ACT_NOT_SUPPORTED: /
    )
    expect(await bytes()).toBe(before)
  })

  it('never points at the other mode, or at a model: neither would help', async () => {
    const { id } = await onClaude()
    for (const mode of ['observe', 'act']) {
      const said = await call(op, argsFor(op, id, { provider: 'codex', mode }))
      expect(said).toMatch(/^(OBSERVE|ACT)_NOT_SUPPORTED: /)
      expect(said).toContain('Codex CLI')
      expect(said).toContain('Leave provider out')
      expect(said).not.toMatch(/Use mode/)
    }
  })
})

describe('Codex and the automations that exist', () => {
  it('an act automation on Claude Code cannot be moved to Codex', async () => {
    const { id } = await onClaude({ mode: 'act' })
    const before = await bytes()
    for (const op of ['update_worker', 'update_automation'])
      expect(await call(op, { id, set: CODEX })).toMatch(/^ACT_NOT_SUPPORTED: /)
    expect(await bytes()).toBe(before)
  })

  it.each(['observe', 'act'])(
    'one written into the store by hand (%s) starts nothing: its run is skipped, with the reason',
    async (mode) => {
      const { id } = await onClaude()
      shell.stopSchedulerTicker()
      await server.closeMcpServer()
      const doc = JSON.parse(await bytes())
      Object.assign(doc.automations[0], CODEX, { mode })
      await fs.writeFile(storeFile(), JSON.stringify(doc))
      await boot()
      await shell.runAutomationNow(id as string)
      await vi.waitFor(async () => {
        const runs = (await h.ipc.get('automations:runs')!(null, { id } as never)) as Array<
          Record<string, unknown>
        >
        expect(runs.at(-1)).toMatchObject({ status: 'skipped' })
        expect(String(runs.at(-1)!.result)).toContain('Codex CLI')
      })
      expect(h.spawned).toEqual([])
    }
  )

  it('with the flag off Codex is no client at all', async () => {
    shell.stopSchedulerTicker()
    await server.closeMcpServer()
    await boot([])
    const said = await call('create_automation', argsFor('create_automation', '', CODEX))
    expect(said).not.toMatch(/NOT_SUPPORTED/)
    expect(said).toMatch(/^(UNKNOWN_PROVIDER|CLIENT_DISABLED): /)
  })
})
