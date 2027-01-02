/**
 * T545 F: when the process that holds the terminals dies, a session of another client ends with it: its
 * MCP token is refused and the server its adapter held for it is let go.
 *
 * The real PTY host client and supervisor over a host in this process, the real router, server port and
 * MCP server. node-pty is a fake that never says its process ended: only the host's death can.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => {
  // Read when `pty-host/client` loads.
  process.env.HARNU_PTY_HOST = '1'
  return {
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    spawned: 0,
    userDataDir: ''
  }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => h.userDataDir,
    getAppPath: () => h.userDataDir,
    commandLine: { getSwitchValue: () => '' }
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => void h.handlers.set(name, fn),
    on: () => {}
  }
}))
vi.mock('node-pty', () => ({
  spawn: () => ({
    pid: 4000 + h.spawned++,
    onData: () => {},
    onExit: () => {},
    write: () => {},
    resize: () => {},
    kill: () => {},
    pause: () => {},
    resume: () => {}
  })
}))
vi.mock('../src/main/appimage-env', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  loginPathOnce: async (): Promise<null> => null
}))
vi.mock('../src/main/claude-reader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  scanFolders: async (): Promise<unknown[]> => []
}))

import type { LaunchRequest } from '../src/shared/agent-adapter'
import { registerFactoryForTests } from '../src/main/adapter-registry'
import { resetAdapterRouterForTests, startAdapterRouter } from '../src/main/adapter-router'
import {
  loadExperimentalClients,
  resetExperimentalClientsForTests
} from '../src/main/experimental-clients'
import { createConfirmCore } from '../src/main/mcp/confirm-core'
import { closeMcpServer, registerMcpServer } from '../src/main/mcp/server'
import { registerPtyHandlers, stopHibernationSweep } from '../src/main/pty'
import { startPtyHost, stopPtyHost } from '../src/main/pty-host/client'
import { runPtyHost } from '../src/main/pty-host/entry'
import { createPortPair } from '../src/main/pty-host/protocol'
import type { HostProcess } from '../src/main/pty-host/supervisor'
import { createServerPort, realServerPortDeps } from '../src/main/server-port'
import {
  createServerShapedAdapter,
  SERVER_SHAPED_MANIFEST,
  SERVER_SHAPED_PROVIDER_ID as P
} from './fakes/server-shaped-adapter'

const quiet = { info: () => {}, warn: () => {}, error: () => {} }

/** A host in this process that can die as a killed one does: it answers nothing more. */
function hostInProcess(): HostProcess & { die(): void } {
  const pair = createPortPair()
  let alive = true
  let exited: (code: number) => void = () => {}
  return {
    postMessage: (message, transfer) => {
      if (alive) pair.main.postMessage(message, transfer as never)
    },
    onMessage: (listener) => {
      pair.main.onMessage((message) => {
        if (alive) listener(message)
      })
      runPtyHost(pair.host, { loopDelayMs: () => 0 })
    },
    onExit: (listener) => void (exited = listener),
    kill: () => void (alive = false),
    die: () => {
      alive = false
      exited(139)
    }
  }
}

describe.skipIf(process.platform === 'win32')('the process that holds the terminals dies', () => {
  let dir: string
  let port: ReturnType<typeof createServerPort>
  let undo: () => void
  const hosts: ReturnType<typeof hostInProcess>[] = []
  const asked: LaunchRequest[] = []

  beforeAll(async () => {
    h.userDataDir = mkdtempSync(join(realTmpdir(), 'lost-ud-'))
    dir = mkdtempSync(join(realTmpdir(), 'lost-'))
    mkdirSync(join(dir, '.git'))
    startPtyHost({
      fork: () => {
        const host = hostInProcess()
        hosts.push(host)
        return host
      }
    })
    registerPtyHandlers(() => ({ webContents: { send: (): void => {} } }) as never)
    await registerMcpServer(() => null, {
      bridge: { dispatch: async () => ({}) } as never,
      confirm: createConfirmCore({
        send: () => true,
        setTimer: (fn, ms) => setTimeout(fn, ms),
        clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        now: () => Date.now()
      })
    })
    await loadExperimentalClients(async () => [P], {})
    port = createServerPort({ ...realServerPortDeps(), log: quiet, killGraceMs: 200 })
    const base = createServerShapedAdapter({ dir })
    undo = registerFactoryForTests(P, {
      make: () => ({
        ...base,
        launch: async (req: LaunchRequest) => (asked.push(req), base.launch(req))
      }),
      defaults: { ...SERVER_SHAPED_MANIFEST, mcpRegistration: 'launch' }
    })
    await startAdapterRouter([P], {
      dataDir: '',
      log: quiet,
      runFile: async () => ({ stdout: '', stderr: '' }),
      servers: port
    })
  }, 30_000)

  afterAll(async () => {
    stopHibernationSweep()
    stopPtyHost()
    port.stopAllNow()
    await closeMcpServer()
    undo()
    resetExperimentalClientsForTests()
    resetAdapterRouterForTests()
    delete process.env.HARNU_PTY_HOST
    for (const d of [dir, h.userDataDir]) rmSync(d, { recursive: true, force: true })
  })

  async function open(row: string): Promise<NonNullable<LaunchRequest['mcp']>> {
    await h.handlers.get('pty:create')!(
      {},
      { cwd: dir, cols: 80, rows: 24, sessionKey: row, agent: { provider: P } }
    )
    return asked.at(-1)!.mcp!
  }
  /** What the MCP server answers a new connection with this token. */
  const connects = async (mcp: NonNullable<LaunchRequest['mcp']>): Promise<number> =>
    (
      await fetch(mcp.url, {
        method: 'POST',
        headers: {
          ...mcp.headers,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 't', version: '0' }
          }
        })
      })
    ).status

  it('ends the token of every session it held and lets go of their servers', async () => {
    const before = [await open('synthetic-1'), await open('synthetic-2')]
    expect(await Promise.all(before.map(connects))).toEqual([200, 200])
    expect(port.servers()).toHaveLength(2)

    hosts[0].die()

    const refused = await Promise.all(before.map(connects))
    expect(refused.every((status) => status === 401 || status === 403)).toBe(true)
    await vi.waitFor(() => expect(port.servers()).toEqual([]), { timeout: 2000 })

    // The next host's session is not touched by the end of the first one's.
    const after = await open('synthetic-1')
    expect(hosts).toHaveLength(2)
    expect(await connects(after)).toBe(200)
    expect(port.servers()).toEqual([expect.objectContaining({ holders: 1 })])
  })
})
