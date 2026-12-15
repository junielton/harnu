/**
 * T475 (agent terminals B0, AC-B0-2) — `createPty` is callable without an IPC event.
 *
 * Spawns a `shell` PTY straight through the exported `createPty`, with injected
 * `getWindow` / `runPolicy` fakes and `node-pty` stubbed, and checks the
 * spawn, the returned id, the session registration and the data/exit wiring.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { realTmpdir } from './helpers/tmp'

const h = vi.hoisted(() => ({
  userDataDir: '',
  spawns: [] as Array<{ command: string; args: string[]; opts: Record<string, unknown> }>,
  dataCbs: [] as Array<(d: string) => void>,
  exitCbs: [] as Array<(e: { exitCode: number; signal?: number }) => void>,
  exitAtOnce: false,
  printAtOnce: false,
  flusher: null as import('../src/main/pty-flush').PtyFlusher | null
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  ipcMain: { handle: (): void => {}, on: (): void => {} }
}))

// The drain lives in the PTY host core now: capture the flusher it builds, to watch it drain.
vi.mock('../src/main/pty-flush', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/pty-flush')>()
  return {
    ...real,
    createPtyFlusher: (deps: Parameters<typeof real.createPtyFlusher>[0]) => {
      const flusher = real.createPtyFlusher(deps)
      h.flusher = flusher
      return flusher
    }
  }
})

vi.mock('node-pty', () => ({
  spawn: (command: string, args: string[], opts: Record<string, unknown>): unknown => {
    h.spawns.push({ command, args: [...args], opts })
    return {
      pid: 4242,
      onData: (cb: (d: string) => void): void => {
        h.dataCbs.push(cb)
        // Printed before the spawn is even answered: main holds it until `start()`.
        if (h.printAtOnce) cb('first words')
        if (h.exitAtOnce) setImmediate(() => cb('first words'))
      },
      onExit: (cb: (e: { exitCode: number; signal?: number }) => void): void => {
        h.exitCbs.push(cb)
        // And ended already, so the host drains and reports it before the spawn returns.
        if (h.printAtOnce) cb({ exitCode: 1 })
        // A process that dies at once: node-pty reports it on the very next turn.
        if (h.exitAtOnce) setImmediate(() => cb({ exitCode: 1 }))
      },
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {}
    }
  }
}))

let cwd: string
let createPty: typeof import('../src/main/pty').createPty

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-create-pty-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-create-pty-cwd-'))
  createPty = (await import('../src/main/pty')).createPty
})

beforeEach(() => {
  h.spawns.length = 0
  h.dataCbs.length = 0
  h.exitCbs.length = 0
  h.exitAtOnce = false
  h.printAtOnce = false
  vi.restoreAllMocks()
})

function fakeDeps(): {
  send: ReturnType<typeof vi.fn>
  runPolicy: ReturnType<typeof vi.fn>
  deps: Parameters<typeof createPty>[1]
} {
  const send = vi.fn()
  const runPolicy = vi.fn(() => [] as string[])
  const deps = {
    getWindow: () => ({ webContents: { send } }) as never,
    runPolicy
  }
  return { send, runPolicy, deps }
}

describe('createPty — callable without an IPC event', () => {
  it('spawns a shell PTY and returns its id', async () => {
    const { deps, runPolicy } = fakeDeps()
    const id = await createPty(
      { kind: 'shell', cmd: '/bin/sh', args: ['-c', 'true'], cwd, cols: 90, rows: 28 },
      deps
    )
    expect(typeof id).toBe('string')
    expect(id.length).toBeGreaterThan(0)
    expect(h.spawns).toHaveLength(1)
    expect(h.spawns[0]).toMatchObject({
      command: '/bin/sh',
      args: ['-c', 'true'],
      opts: { name: 'xterm-256color', cwd, cols: 90, rows: 28 }
    })
    // No sessionKey → no capacity policy run (a plain shell is not fleet growth).
    expect(runPolicy).not.toHaveBeenCalled()
  })

  it('drains the pending output when the process exits, then announces pty:exit', async () => {
    const { deps, send } = fakeDeps()
    const id = await createPty({ kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 }, deps)
    expect(h.exitCbs).toHaveLength(1)
    const flush = vi.spyOn(h.flusher!, 'flush')
    h.dataCbs[0]('last words')
    h.exitCbs[0]({ exitCode: 0 })
    expect(flush).toHaveBeenCalledWith(id)
    // Drained before the exit is announced, so the renderer sees every byte first.
    expect(flush.mock.invocationCallOrder[0]).toBeLessThan(send.mock.invocationCallOrder.at(-1)!)
    expect(send).toHaveBeenCalledWith('pty:exit', {
      id,
      exitCode: 0,
      signal: undefined,
      reason: 'natural',
      // The offset main applied: the page shows the exit after the output through it (S-4a).
      seq: 'last words'.length
    })
  })

  it('drains the output at once when the watermark is hit', async () => {
    const { deps } = fakeDeps()
    const id = await createPty({ kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 }, deps)
    const flush = vi.spyOn(h.flusher!, 'flush')
    h.dataCbs[0]('x'.repeat(256 * 1024))
    expect(flush).toHaveBeenCalledWith(id)
  })

  it('spawns once for two creates of one session key that overlap', async () => {
    const { deps } = fakeDeps()
    const opts = {
      kind: 'shell' as const,
      cmd: '/bin/sh',
      cwd,
      cols: 80,
      rows: 24,
      sessionKey: 'create-pty-overlap-key'
    }
    const [first, second] = await Promise.all([createPty(opts, deps), createPty(opts, deps)])
    expect(second).toBe(first)
    expect(h.spawns).toHaveLength(1)
  })

  it('announces no output and no exit before the create is answered', async () => {
    const { deps, send } = fakeDeps()
    const order: string[] = []
    send.mockImplementation((channel: string) => order.push(channel))
    const flush = vi.spyOn(h.flusher!, 'flush')
    h.exitAtOnce = true
    await createPty({ kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 }, deps)
    order.push('answered')
    // Nothing was drained yet, so neither the output nor the exit has been reported.
    expect(flush).not.toHaveBeenCalled()
    await new Promise((resolve) => setImmediate(resolve))
    expect(order).toEqual(['answered', 'pty:exit'])
    expect(flush).toHaveBeenCalled()
  })

  it('with a sessionKey: runs the cap policy, announces readiness, and dedups a second call', async () => {
    const { deps, runPolicy, send } = fakeDeps()
    const opts = {
      kind: 'shell' as const,
      cmd: '/bin/sh',
      cwd,
      cols: 80,
      rows: 24,
      sessionKey: 'create-pty-test-key'
    }
    const id = await createPty(opts, deps)
    expect(runPolicy).toHaveBeenCalledWith('cap')
    expect(send).toHaveBeenCalledWith('pty:sessionReady', {
      sessionKey: 'create-pty-test-key',
      ptyId: id
    })
    const again = await createPty(opts, deps)
    expect(again).toBe(id)
    expect(h.spawns).toHaveLength(1)
  })
})

describe('createPty over the PTY host process (S-3b-1)', () => {
  /** `pty.ts` with the switch on, over a host in this process. */
  async function hosted(
    schedule: (deliver: () => void) => void = (deliver) => void setImmediate(deliver)
  ): Promise<{
    createPty: typeof createPty
    handlers: typeof import('../src/main/pty')
    posted: Array<{ type: string; id?: string }>
    /** While on, what main posts is lost on the way. */
    lose(on: boolean): void
    stop(): void
  }> {
    vi.stubEnv('HARNU_PTY_HOST', '1')
    vi.resetModules()
    const pty = await import('../src/main/pty')
    const client = await import('../src/main/pty-host/client')
    const { createPortPair } = await import('../src/main/pty-host/protocol')
    const { runPtyHost } = await import('../src/main/pty-host/entry')
    const posted: Array<{ type: string; id?: string }> = []
    let lost = false
    client.startPtyHost({
      fork: () => {
        const pair = createPortPair(schedule)
        return {
          postMessage: (message): void => {
            posted.push(message as { type: string; id?: string })
            if (!lost) pair.main.postMessage(message)
          },
          onMessage: (listener): void => {
            pair.main.onMessage(listener)
            runPtyHost(pair.host, { loopDelayMs: () => 0 })
          },
          onExit: (): void => {},
          kill: (): void => {}
        }
      }
    })
    return {
      createPty: pty.createPty,
      handlers: pty,
      posted,
      lose: (on) => void (lost = on),
      stop: () => {
        client.stopPtyHost()
        vi.unstubAllEnvs()
      }
    }
  }

  const shell = (): Parameters<typeof createPty>[0] => ({
    kind: 'shell',
    cmd: '/bin/sh',
    cwd,
    cols: 80,
    rows: 24
  })

  it('output and exit of a new pty follow the create answer over the asynchronous port', async () => {
    const a = await hosted()
    h.exitAtOnce = true
    const { send, deps } = fakeDeps()
    // The output copy reaches the window through the handlers' own subscription.
    a.handlers.registerPtyHandlers(deps.getWindow)
    await a.createPty(shell(), deps)
    const channels = (): string[] => send.mock.calls.map((c) => c[0] as string)
    expect(channels().filter((c) => c.startsWith('pty:data') || c === 'pty:exit')).toEqual([])
    await vi.waitFor(() => expect(channels()).toContain('pty:exit'))
    expect(channels()).toContain('pty:data')
    a.handlers.stopHibernationSweep()
    a.stop()
  })

  it('sends what a new pty said before it was wired at once, before the create answers', async () => {
    // F-293: the create answer and the window events use different pipes, so main orders nothing
    // by waiting; the preload keeps what arrives early.
    const a = await hosted((deliver) => deliver())
    h.printAtOnce = true
    const { send, deps } = fakeDeps()
    a.handlers.registerPtyHandlers(deps.getWindow)
    await a.createPty(shell(), deps)
    const late = (c: string): boolean => c === 'pty:data' || c === 'pty:exit'
    expect(send.mock.calls.map((c) => c[0] as string).filter(late)).toEqual([
      'pty:data',
      'pty:exit'
    ])
    a.handlers.stopHibernationSweep()
    a.stop()
  })

  it("a destroy releases the pty's record in the core", async () => {
    const a = await hosted()
    const { deps } = fakeDeps()
    const id = await a.createPty(shell(), deps)
    a.handlers.discardTerminalPty(id)
    expect(a.posted.filter((m) => m.type === 'release' && m.id === id)).toHaveLength(1)
    a.stop()
  })

  it('a key with an unconfirmed spawn is refused', async () => {
    const a = await hosted()
    const { deps } = fakeDeps()
    const opts = { ...shell(), sessionKey: 'synthetic-unconfirmed' }
    a.lose(true)
    vi.useFakeTimers()
    try {
      const first = expect(a.createPty(opts, deps)).rejects.toThrow('pty.hostDown')
      await vi.waitFor(() => expect(a.posted.map((m) => m.type)).toContain('spawn'))
      await vi.advanceTimersByTimeAsync(10_000)
      await first
      a.lose(false)
      const posted = a.posted.length
      await expect(a.createPty(opts, deps)).rejects.toThrow('pty.hostDown')
      // Refused before anything was asked of the host.
      expect(a.posted.slice(posted).map((m) => m.type)).not.toContain('spawn')
    } finally {
      vi.useRealTimers()
      a.stop()
    }
  })
})
