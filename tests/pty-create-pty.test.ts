/**
 * T475 (agent terminals B0, AC-B0-2) — `createPty` is callable without an IPC event.
 *
 * Spawns a `shell` PTY straight through the exported `createPty`, with injected
 * `getWindow` / `flushNow` / `runPolicy` fakes and `node-pty` stubbed, and checks the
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
        if (h.exitAtOnce) setImmediate(() => cb('first words'))
      },
      onExit: (cb: (e: { exitCode: number; signal?: number }) => void): void => {
        h.exitCbs.push(cb)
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
      reason: 'natural'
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
