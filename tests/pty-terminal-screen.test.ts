/* eslint-disable no-control-regex -- the assertions match terminal escape replies (ESC [ …) */
/**
 * T480 (agent terminals B3) — the PTY layer's side of the screen model, with the real
 * `registerPtyHandlers` / `createPty` and only electron's `ipcMain`/`app`/`webContents` and
 * `node-pty` stubbed.
 *
 * AC-B3-7 (one answerer across the replay handover), AC-B3-9 (the PTY pauses on a model backlog
 * and resumes), AC-B3-11 (reload / crash reset), and the resolved tombstone snapshot.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { Terminal } from '@xterm/headless'
import { realTmpdir } from './helpers/tmp'
import type { ScreenHost } from '../src/main/pty-host/screen-host'

interface FakeProc {
  write: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  resume: ReturnType<typeof vi.fn>
  emitData: (d: string) => void
  emitExit: (code: number) => void
}

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  appListeners: new Map<string, (...args: unknown[]) => void>(),
  procs: [] as unknown[],
  /** The screen models of the PTY host, which runs in this process under vitest. */
  hostScreens: undefined as ScreenHost | undefined
}))

vi.mock('../src/main/pty-host/screen-host', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/main/pty-host/screen-host')>()
  return {
    ...real,
    createScreenHost: (...args: Parameters<typeof real.createScreenHost>): ScreenHost =>
      (h.hostScreens = real.createScreenHost(...args))
  }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (): string => h.userDataDir,
    getAppPath: (): string => h.userDataDir,
    on: (event: string, fn: (...args: unknown[]) => void): void => {
      h.appListeners.set(event, fn)
    }
  },
  dialog: {},
  shell: {},
  BrowserWindow: class {},
  webContents: { getAllWebContents: (): unknown[] => [] },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      h.handlers.set(channel, fn)
    },
    on: (channel: string, fn: (...args: unknown[]) => void): void => {
      h.listeners.set(channel, fn)
    }
  }
}))

vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    const dataCbs: Array<(d: string) => void> = []
    const exitCbs: Array<(e: { exitCode: number }) => void> = []
    const proc = {
      pid: 4242,
      onData: (cb: (d: string) => void): void => {
        dataCbs.push(cb)
      },
      onExit: (cb: (e: { exitCode: number }) => void): void => {
        exitCbs.push(cb)
      },
      write: vi.fn(),
      resize: vi.fn(),
      kill: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
      emitData: (d: string): void => dataCbs.forEach((cb) => cb(d)),
      emitExit: (code: number): void => exitCbs.forEach((cb) => cb({ exitCode: code }))
    }
    h.procs.push(proc)
    return proc
  }
}))

let cwd: string
let pty: typeof import('../src/main/pty')
let registry: typeof import('../src/main/terminal-registry').terminalRegistry
let screen: typeof import('../src/main/terminal-screen')
let ipc: typeof import('../src/main/terminal-ipc')
const TOMBSTONE_MS = 10 * 60_000

const deps = (): Parameters<typeof import('../src/main/pty').createPty>[1] => ({
  getWindow: () => ({ webContents: { send: vi.fn() } }) as never,
  runPolicy: vi.fn(() => [] as string[])
})
const lastProc = (): FakeProc => h.procs[h.procs.length - 1] as FakeProc
const CPR = /^\x1b\[\d+;\d+R$/

async function spawnTerminal(
  id = 'h-a',
  origin: 'agent' | 'operator' = 'agent'
): Promise<{ ptyId: string; proc: FakeProc }> {
  const ptyId = await pty.createPty(
    {
      kind: 'shell',
      cmd: '/bin/sh',
      cwd,
      cols: 120,
      rows: 30,
      terminal: { terminalId: id, folder: cwd, origin, ownerSessionId: null }
    },
    deps()
  )
  return { ptyId, proc: lastProc() }
}

/** Let the model parse everything fed so far (and so emit its replies). */
const settle = async (id = 'h-a'): Promise<void> => {
  // The model reads the host's coalesced copy: flush it, then wait for the parser.
  await pty.flushTerminalPty(id)
  // One barrier gives up after BARRIER_TIMEOUT_MS (it answers `true`), which on a loaded runner
  // can land mid-parse of a multi-MiB backlog. Re-arm until it reports a full drain.
  while (await screen.screenModelFor(id)!.barrier()) {
    /* still parsing */
  }
}
const replies = (proc: FakeProc): string[] => proc.write.mock.calls.map((c) => c[0] as string)

beforeAll(async () => {
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-term-screen-ud-'))
  cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-term-screen-cwd-'))
  pty = await import('../src/main/pty')
  registry = (await import('../src/main/terminal-registry')).terminalRegistry
  screen = await import('../src/main/terminal-screen')
  ipc = await import('../src/main/terminal-ipc')
  pty.registerPtyHandlers(() => null)
  ipc.registerTerminalIpc({ dispatch: vi.fn(async () => undefined) }, (url) =>
    url.startsWith('file:///app/')
  )
})

beforeEach(() => {
  h.procs.length = 0
})

afterEach(() => {
  for (const r of registry.list()) {
    registry.forget(r.terminalId)
    screen.dropScreenModel(r.terminalId)
  }
})

describe('the model is born with an agent terminal', () => {
  it('exists for an agent terminal, not for an operator one or an ordinary shell', async () => {
    await spawnTerminal('h-a', 'agent')
    await spawnTerminal('h-op', 'operator')
    await pty.createPty({ kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 }, deps())
    expect(screen.screenModelFor('h-a')).toBeDefined()
    expect(screen.screenModelFor('h-op')).toBeUndefined()
  })

  it('follows every byte the PTY produces and every resize', async () => {
    const { ptyId, proc } = await spawnTerminal()
    proc.emitData('hello\r\nworld\r\n')
    h.listeners.get('pty:resize')!({}, ptyId, 100, 40)
    const r = await screen.screenModelFor('h-a')!.read({ mode: 'tail' })
    expect(r).toMatchObject({ ok: true, text: 'hello\nworld', size: { cols: 100, rows: 40 } })
  })
})

describe('AC-B3-7: exactly one answerer across the replay handover', () => {
  // The answerer is the PTY host's model, before and after a pane adopts: main's model and the
  // pane's xterm answer nothing, so nothing is handed over.
  it('with no renderer xterm attached, a DSR/DA query the shell printed is answered once', async () => {
    const { proc } = await spawnTerminal()
    expect(registry.get('h-a')!.rendererAttached).toBe(false)
    proc.emitData('\x1b[6n\x1b[c')
    await settle()
    expect(replies(proc).filter((r) => CPR.test(r))).toHaveLength(1)
    expect(replies(proc).filter((r) => /^\x1b\[\?[\d;]+c$/.test(r))).toHaveLength(1)
  })

  it('a query before the replay handover and one after it are answered once each', async () => {
    const { ptyId, proc } = await spawnTerminal()
    proc.emitData('before\x1b[6n') // inside the replayed bytes
    const replay = (await h.handlers.get('pty:replay')!({}, ptyId)) as { data: string }
    expect(registry.get('h-a')!.rendererAttached).toBe(true)
    expect(replay.data).toContain('before')
    proc.emitData('after\x1b[6n') // live bytes the adopting xterm no longer answers
    await settle()
    expect(replies(proc).filter((r) => CPR.test(r))).toHaveLength(2)
  })

  it('a query fed just before the handover is still answered once, even if the parse lags it', async () => {
    const { ptyId, proc } = await spawnTerminal()
    proc.emitData('x\x1b[6n') // fed, NOT yet parsed (no await)
    await h.handlers.get('pty:replay')!({}, ptyId) // the handover happens first
    await settle()
    expect(replies(proc).filter((r) => CPR.test(r))).toHaveLength(1)
  })

  it('terminal:xtermGone changes nothing about who answers', async () => {
    const { ptyId, proc } = await spawnTerminal()
    await h.handlers.get('pty:replay')!({}, ptyId)
    proc.emitData('\x1b[6n')
    await settle()
    expect(replies(proc).filter((r) => CPR.test(r))).toHaveLength(1)
    h.listeners.get('terminal:xtermGone')!({}, 'h-a')
    expect(registry.get('h-a')!.rendererAttached).toBe(false)
    proc.emitData('\x1b[6n')
    await settle()
    expect(replies(proc).filter((r) => CPR.test(r))).toHaveLength(2)
  })

  it('replaying an ordinary shell touches no registry state', async () => {
    const ptyId = await pty.createPty(
      { kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 },
      deps()
    )
    await expect(h.handlers.get('pty:replay')!({}, ptyId)).resolves.toMatchObject({ data: '' })
  })
})

describe('AC-B3-11: rendererAttached is reset on reload and crash', () => {
  function fakeWindow(): {
    emit: (event: string, ...args: unknown[]) => void
  } {
    const on = new Map<string, (...args: unknown[]) => void>()
    const wc = {
      getType: (): string => 'window',
      on: (event: string, fn: (...args: unknown[]) => void): void => {
        on.set(event, fn)
      }
    }
    h.appListeners.get('web-contents-created')!({}, wc)
    return { emit: (event, ...args) => on.get(event)!(...args) }
  }

  it('render-process-gone: every record goes false and the model answers a query again', async () => {
    const a = await spawnTerminal('h-a')
    await spawnTerminal('h-b')
    await h.handlers.get('pty:replay')!({}, a.ptyId)
    registry.setRendererAttached('h-b', true)
    const win = fakeWindow()
    win.emit('render-process-gone', {}, { reason: 'crashed' })
    expect(registry.list().map((r) => r.rendererAttached)).toEqual([false, false])
    a.proc.emitData('\x1b[6n')
    await settle('h-a')
    expect(replies(a.proc).filter((r) => CPR.test(r))).toHaveLength(1)
  })

  it('a main-frame navigation to the renderer (a reload) resets; same-document and sub-frame ones do not', async () => {
    const a = await spawnTerminal('h-a')
    const win = fakeWindow()
    const url = 'file:///app/index.html'
    for (const details of [
      { isMainFrame: true, isSameDocument: true, url },
      { isMainFrame: false, isSameDocument: false, url }
    ]) {
      await h.handlers.get('pty:replay')!({}, a.ptyId)
      win.emit('did-start-navigation', details)
      expect(registry.get('h-a')!.rendererAttached).toBe(true)
    }
    win.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url })
    expect(registry.get('h-a')!.rendererAttached).toBe(false)
  })

  it('a navigation Harnu is about to BLOCK (a dropped file) does not reset: the xterms are still alive', async () => {
    const a = await spawnTerminal('h-a')
    const win = fakeWindow()
    await h.handlers.get('pty:replay')!({}, a.ptyId)
    win.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'file:///home/u/dropped.html'
    })
    expect(registry.get('h-a')!.rendererAttached).toBe(true)
    a.proc.emitData('\x1b[6n')
    await settle('h-a')
    expect(replies(a.proc).filter((r) => CPR.test(r))).toHaveLength(1)
  })

  it('once the new pane adopts there is exactly one answerer again', async () => {
    const a = await spawnTerminal('h-a')
    const win = fakeWindow()
    win.emit('render-process-gone', {}, {})
    a.proc.emitData('\x1b[6n') // no pane yet
    await h.handlers.get('pty:replay')!({}, a.ptyId) // the reloaded pane adopts
    a.proc.emitData('\x1b[6n')
    await settle('h-a')
    expect(replies(a.proc).filter((r) => CPR.test(r))).toHaveLength(2)
  })

  it('ignores a webContents that is not a window', () => {
    const wc = { getType: (): string => 'webview', on: vi.fn() }
    h.appListeners.get('web-contents-created')!({}, wc)
    expect(wc.on).not.toHaveBeenCalled()
  })
})

describe('AC-B3-9: backpressure pauses and resumes the PTY', () => {
  /**
   * 64 KiB the models count and the terminal does not parse. The marks are in MiB and two models read
   * each byte (main's and the host's). Parsing them for real is all these tests would spend time on,
   * and CI measures coverage, which slows the parser ten times: up to 5.4 s there, for bytes whose
   * content nothing here looks at. The write queue and its callbacks stay the terminal's own.
   */
  const FLOOD = 'a'.repeat(64 * 1024)
  const FLOOD_ONLY = /^a{65536,}$/
  let writes: { mockRestore(): void }

  beforeEach(() => {
    const write = Terminal.prototype.write
    writes = vi.spyOn(Terminal.prototype, 'write').mockImplementation(function (
      this: Terminal,
      data,
      done
    ) {
      const flood = typeof data === 'string' && FLOOD_ONLY.test(data)
      return write.call(this, flood ? '' : data, done)
    })
  })
  afterEach(() => writes.mockRestore())

  /** Both models have parsed what was printed: main's by its barrier, the host's by its answer. */
  async function bothCaughtUp(proc: FakeProc): Promise<void> {
    const answered = new Promise<void>((resolve) => proc.write.mockImplementation(() => resolve()))
    proc.emitData('\x1b[6n')
    await settle()
    await answered
  }
  const backlog = (): number => screen.screenModelFor('h-a')!.backlogBytes

  it('pauses above 4 MiB of unparsed bytes and resumes below 1 MiB', async () => {
    const { proc } = await spawnTerminal()
    for (let i = 0; i < 80 && !proc.pause.mock.calls.length; i++) proc.emitData(FLOOD)
    expect(proc.pause).toHaveBeenCalledTimes(1)
    expect(backlog()).toBeGreaterThan(screen.BACKLOG_HIGH_BYTES)
    expect(proc.resume).not.toHaveBeenCalled()
    await bothCaughtUp(proc)
    expect(proc.resume).toHaveBeenCalledTimes(1)
  })

  it('a PTY the renderer paused stays paused when the model catches up (and vice versa)', async () => {
    const { ptyId, proc } = await spawnTerminal()
    h.listeners.get('pty:flow:pause')!({}, ptyId)
    expect(proc.pause).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 80; i++) proc.emitData(FLOOD)
    expect(backlog()).toBeGreaterThan(screen.BACKLOG_HIGH_BYTES) // the model is over its mark too
    expect(h.hostScreens!.behind(ptyId)).toBe(true) // and so is the host's own
    await bothCaughtUp(proc)
    expect(backlog()).toBe(0)
    expect(h.hostScreens!.behind(ptyId)).toBe(false)
    expect(proc.resume).not.toHaveBeenCalled() // the renderer's pause still holds
    h.listeners.get('pty:flow:resume')!({}, ptyId)
    expect(proc.resume).toHaveBeenCalledTimes(1)
  })

  it("an ordinary PTY keeps today's pause/resume", async () => {
    const ptyId = await pty.createPty(
      { kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24 },
      deps()
    )
    const proc = lastProc()
    h.listeners.get('pty:flow:pause')!({}, ptyId)
    h.listeners.get('pty:flow:resume')!({}, ptyId)
    expect(proc.pause).toHaveBeenCalledTimes(1)
    expect(proc.resume).toHaveBeenCalledTimes(1)
  })
})

describe('the tombstone snapshot is the resolved screen', () => {
  it('terminal:status paints resolved text, not escape codes', async () => {
    const { proc } = await spawnTerminal()
    proc.emitData('\x1b[31mred\x1b[0m\r\nprogress 1%\rprogress 100%\r\n')
    proc.emitExit(1)
    const status = await ipc.terminalStatusResolved(registry, 'h-a')
    // CRLF, because the pane writes it into an xterm with no convertEol (a bare LF would stair-step).
    expect(status).toMatchObject({
      known: true,
      state: 'exited',
      snapshot: 'red\r\nprogress 100%'
    })
  })

  it('painted into an xterm, every line starts at column 0 (no staircase)', async () => {
    const { proc } = await spawnTerminal()
    proc.emitData('red\r\nprogress 100%\r\nthird\r\n')
    proc.emitExit(1)
    const status = await ipc.terminalStatusResolved(registry, 'h-a')
    const pane = new Terminal({ cols: 40, rows: 5, allowProposedApi: true })
    await new Promise<void>((r) => pane.write((status as { snapshot: string }).snapshot, r))
    const rows = [0, 1, 2].map((y) => pane.buffer.active.getLine(y)!.translateToString(true))
    expect(rows).toEqual(['red', 'progress 100%', 'third'])
    pane.dispose()
  })

  it('a running terminal carries no snapshot', async () => {
    await spawnTerminal()
    const status = await ipc.terminalStatusResolved(registry, 'h-a')
    expect(status).toMatchObject({ known: true, state: 'running' })
    expect(status).not.toHaveProperty('snapshot')
  })
})

describe('the model is freed when the tombstone window ends (T480)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a natural exit drops the model at exit + the tombstone window, not before', async () => {
    vi.useFakeTimers()
    const { proc } = await spawnTerminal()
    proc.emitExit(0)
    vi.advanceTimersByTime(TOMBSTONE_MS - 1)
    expect(screen.screenModelFor('h-a')).toBeDefined()
    vi.advanceTimersByTime(2)
    expect(screen.screenModelFor('h-a')).toBeUndefined()
  })

  it('an operator close drops it on the same clock', async () => {
    vi.useFakeTimers()
    await spawnTerminal()
    expect(pty.closeTerminalPty('h-a')).toBe(true)
    expect(screen.screenModelFor('h-a')).toBeDefined() // the tombstone is still readable
    vi.advanceTimersByTime(TOMBSTONE_MS + 1)
    expect(screen.screenModelFor('h-a')).toBeUndefined()
  })

  it('a terminal that has not exited keeps its model', async () => {
    vi.useFakeTimers()
    await spawnTerminal()
    vi.advanceTimersByTime(TOMBSTONE_MS * 3)
    expect(screen.screenModelFor('h-a')).toBeDefined()
  })
})

describe('a terminal id bound to a new PTY (typing path S-3a)', () => {
  it('keeps the old PTY’s still-coalesced output off the new screen', async () => {
    const first = await spawnTerminal('h-a')
    first.proc.emitData('printed by the old shell\r\n') // still in the host's coalesce window
    registry.forget('h-a')
    screen.dropScreenModel('h-a')
    const second = await spawnTerminal('h-a')
    second.proc.emitData('printed by the new shell\r\n')
    await new Promise((resolve) => setTimeout(resolve, 40))
    await settle('h-a')
    await expect(screen.screenModelFor('h-a')!.read({ mode: 'tail' })).resolves.toMatchObject({
      text: 'printed by the new shell'
    })
  })
})
