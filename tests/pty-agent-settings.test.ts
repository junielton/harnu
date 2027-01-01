/**
 * T545 F5, task 4.3: what the PTY host hands a client that takes Harnu's own settings, through the real
 * `pty:create` and `resolveAgentLaunch`, with a client that records its launch requests.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, expect, describe, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  spawned: [] as Array<{ exit: (evt: { exitCode: number }) => void }>,
  userDataDir: '',
  saved: {} as Record<string, unknown>
}))

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userDataDir, getAppPath: () => h.userDataDir },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => void h.handlers.set(name, fn),
    on: (name: string, fn: (...args: unknown[]) => void) => void h.listeners.set(name, fn)
  }
}))
vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const fake = {
      pid: 4000 + h.spawned.length,
      exit: (_evt: { exitCode: number }): void => {},
      onData: (): void => {},
      onExit: (fn: (evt: { exitCode: number }) => void): void => void (fake.exit = fn),
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
    h.spawned.push(fake)
    return fake
  }
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))

vi.mock('../src/main/claude-config', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveClientLaunchConfig: async () => ({ ...h.saved })
}))

import type { LaunchRequest } from '../src/shared/agent-adapter'
import { CODEX_LAUNCH_CATALOG } from '../src/main/providers/codex/launch-catalog'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import { registerPendingSpawn } from '../src/main/mcp/scope'
import { stepVerbsError } from '../src/main/missions/dispatch'
import { resetAdapterRouterForTests, startAdapterRouter } from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { createServerPort, realServerPortDeps } from '../src/main/server-port'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID as P
} from './fakes/server-shaped-adapter'

const quiet = { info: () => {}, warn: () => {}, error: () => {} }
const DOC = 'You are running inside Harnu.'

describe.skipIf(process.platform === 'win32')('Harnu’s settings for another client', () => {
  let dir: string
  let pty: typeof import('../src/main/pty')
  let port: ReturnType<typeof createServerPort>
  let undo: () => void
  const asked: LaunchRequest[] = []

  beforeAll(async () => {
    h.userDataDir = mkdtempSync(join(realTmpdir(), 'settings-ud-'))
    dir = mkdtempSync(join(realTmpdir(), 'settings-'))
    pty = await import('../src/main/pty')
    pty.registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
    pty.setHarnuPreambleProvider(() => DOC)
    await loadExperimentalClients(async () => [P], {})
    port = createServerPort({ ...realServerPortDeps(), log: quiet, killGraceMs: 200 })
    const base = createServerShapedAdapter({ dir })
    const takes = {
      instructionInjection: 'append',
      mcpRegistration: 'launch',
      launch: { models: 'free-text', effort: true, postures: ['ask', 'read-only', 'bypass'] }
    } as const
    const adapter = {
      ...base,
      instructionsOnResume: true as const,
      probe: async () => ({ ...(await base.probe()), ...takes }),
      launch: (req: LaunchRequest) => (asked.push(req), base.launch(req)),
      resume: (req: LaunchRequest & { nativeId: string }) => (asked.push(req), base.resume!(req))
    }
    undo = registerFactoryForTests(P, {
      make: () => adapter,
      defaults: { ...SERVER_SHAPED_MANIFEST, ...takes },
      statics: {
        displayName: 'Fake',
        installCommand: null,
        resumeCommand: null,
        settings: { launch: CODEX_LAUNCH_CATALOG, config: null }
      } as never
    })
    await startAdapterRouter([P], {
      dataDir: '',
      log: quiet,
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: port
    })
  }, 20_000)
  beforeEach(() => void asked.splice(0))
  afterEach(() => {
    for (const p of h.spawned.splice(0)) p.exit({ exitCode: 0 })
  })
  afterAll(() => {
    pty.stopHibernationSweep()
    port.stopAllNow()
    undo()
    resetExperimentalClientsForTests()
    resetAdapterRouterForTests()
    for (const d of [dir, h.userDataDir]) rmSync(d, { recursive: true, force: true })
  })

  let rows = 0
  const open = async (
    over: Record<string, unknown> = {},
    agent: Record<string, unknown> = {}
  ): Promise<LaunchRequest> => {
    await h.handlers.get('pty:create')!(
      {},
      {
        cwd: dir,
        cols: 80,
        rows: 24,
        sessionKey: `synthetic-${++rows}`,
        agent: { provider: P, ...agent },
        ...over
      }
    )
    return asked.at(-1)!
  }

  /** The control server is on, and gives every session that may have it a credential. */
  const withServer = async (run: () => Promise<void>): Promise<void> => {
    pty.setClientMcpProvider(async () => ({
      mcp: { name: 'harnu', url: 'http://127.0.0.1:1/mcp', headers: {} },
      runsAs: () => {},
      end: () => {}
    }))
    try {
      await run()
    } finally {
      pty.setClientMcpProvider(async () => 'server-off')
    }
  }

  it('the environment doc goes along, and the folder’s roadmap line with the MCP server, new and resumed', () =>
    withServer(async () => {
      for (const agent of [{}, { resumeNativeId: 'n-9' }]) {
        const { instructions, mcp } = await open({}, agent)
        expect(instructions).toBe(DOC)
        expect(mcp?.instructions).toContain('Auto-organize')
      }
    }))

  it('a session without the server is not asked to draft cards: it has no verb for it', async () => {
    expect(JSON.stringify(await open())).not.toContain('Auto-organize')
    await withServer(async () => {
      const agents = await open({ spawnedBy: 'agent' })
      expect(agents.instructions).toBe(DOC)
      expect(JSON.stringify(agents)).not.toContain('Auto-organize')
    })
  })

  it('a control server that cannot give one does not stop the session', async () => {
    pty.setClientMcpProvider(async () => {
      throw new Error('the folders could not be read')
    })
    try {
      const { mcp, instructions } = await open()
      expect(mcp).toBeUndefined()
      expect(instructions).toBe(DOC)
      // One started for a mission step says so, with a reason Harnu is sure of.
      registerPendingSpawn(dir, { role: 'worker', missionId: 'mnt-0a1b2c3d', stepId: 'stp-1' })
      const { harnuSessionId } = await open({ spawnedBy: 'agent', agentControlled: true })
      expect(stepVerbsError(harnuSessionId)).toMatch(/Harnu could not give them to its client/)
    } finally {
      pty.setClientMcpProvider(async () => 'server-off')
    }
  })

  it('a session an agent started gets them too, as a Claude one does', async () => {
    expect((await open({ spawnedBy: 'agent' })).instructions).toContain(DOC)
  })

  /** T545 F8: a saved Bypass is the operator's own; who asked for the session decides whether it counts. */
  it.each([
    ['the operator', {}, 'bypass'],
    ['an agent', { spawnedBy: 'agent' }, undefined],
    ['an agent, by the older mark', { agentControlled: true }, undefined]
  ])('a saved Bypass, in a session started by %s', async (_, who, posture) => {
    const folder = mkdtempSync(join(realTmpdir(), 'settings-saved-'))
    h.saved = { posture: 'bypass' }
    try {
      expect((await open({ cwd: folder, ...who })).posture).toBe(posture)
    } finally {
      h.saved = {}
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('with the doc switched off, nothing goes along', async () => {
    pty.setHarnuPreambleProvider(() => '')
    await withServer(async () => {
      const req = await open()
      expect(req).not.toHaveProperty('instructions')
      expect(req.mcp).not.toHaveProperty('instructions')
    })
    pty.setHarnuPreambleProvider(() => DOC)
  })
})
