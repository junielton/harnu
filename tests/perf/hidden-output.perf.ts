// @vitest-environment jsdom
/**
 * Hidden terminals cost the renderer no writes (spec 2026-12-09 typing path, S-5b, AC-28).
 *
 * The whole data path, joined as the app joins it: the real `pty.ts`, host client, supervisor,
 * host core (the hidden gate) and link manager, the real preload (`src/preload/index.ts`) and the
 * real `lib/session-host.ts`. Only electron, `node-pty`, xterm and its metrics are faked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { realTmpdir } from '../helpers/tmp'
import type { HostProcess } from '../../src/main/pty-host/supervisor'

type Ipc = (event: unknown, ...args: unknown[]) => unknown

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  renderer: new Map<string, Set<(event: unknown, ...args: unknown[]) => unknown>>(),
  procs: [] as { emitData(data: string): void }[],
  terminals: [] as { element: HTMLElement | undefined; writes: number }[]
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
  webUtils: {},
  webFrame: { getZoomFactor: () => 1, setZoomFactor: () => {} },
  contextBridge: { exposeInMainWorld: () => {} },
  ipcMain: {
    handle: (channel: string, fn: Ipc): void => void h.handlers.set(channel, fn),
    on: (channel: string, fn: Ipc): void => void h.listeners.set(channel, fn)
  },
  ipcRenderer: {
    on: (channel: string, fn: Ipc): void => {
      if (!h.renderer.has(channel)) h.renderer.set(channel, new Set())
      h.renderer.get(channel)!.add(fn)
    },
    off: (channel: string, fn: Ipc): void => void h.renderer.get(channel)?.delete(fn),
    invoke: async (channel: string, ...args: unknown[]): Promise<unknown> =>
      h.handlers.get(channel)?.({}, ...args),
    send: (channel: string, ...args: unknown[]): void =>
      void setImmediate(() => h.listeners.get(channel)?.({}, ...args))
  }
}))
vi.mock('@electron-toolkit/preload', () => ({ electronAPI: {} }))

vi.mock('node-pty', () => ({
  spawn: (): unknown => {
    let data: (d: string) => void = () => {}
    const proc = {
      pid: 6000 + h.procs.length,
      onData: (cb: (d: string) => void): void => void (data = cb),
      onExit: (): void => {},
      write: (): void => {},
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => {},
      resume: (): void => {},
      emitData: (d: string): void => data(d)
    }
    h.procs.push(proc)
    return proc
  }
}))

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    element: HTMLElement | undefined
    cols = 80
    rows = 24
    options: Record<string, unknown>
    writes = 0
    buffer = { active: { length: 0, baseY: 0, getLine: () => undefined } }
    constructor(options: Record<string, unknown>) {
      this.options = { ...options }
      h.terminals.push(this)
    }
    loadAddon(): void {
      // not under test
    }
    open(el: HTMLElement): void {
      this.element = document.createElement('div')
      el.appendChild(this.element)
    }
    write(_data: string, done?: () => void): void {
      this.writes++
      done?.()
    }
    reset(): void {
      // not under test
    }
    refresh(): void {
      // not under test
    }
    focus(): void {
      // not under test
    }
    resize(cols: number, rows: number): void {
      this.cols = cols
      this.rows = rows
    }
    onData(): { dispose(): void } {
      return { dispose: () => {} }
    }
    onResize(): { dispose(): void } {
      return { dispose: () => {} }
    }
    onTitleChange(): { dispose(): void } {
      return { dispose: () => {} }
    }
    dispose(): void {
      this.element?.remove()
    }
  }
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: () => ({ cols: 80, rows: 24 }),
  measureXtermCells: () => ({ cols: 80, rows: 24 })
}))
vi.mock('../../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => true,
  releaseGpuRenderer: () => {}
}))
vi.mock('../../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
vi.mock('../../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

const hop = (deliver: () => void): void => void setImmediate(deliver)
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** Long enough for the 16 ms coalesce and every hop after it. */
async function settle(): Promise<void> {
  await sleep(40)
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

const ROUNDS = 10
const CHUNK = 'x'.repeat(1022) + '\r\n'
let stop: () => void = () => {}

async function run(hidden: number) {
  vi.resetModules()
  h.handlers.clear()
  h.listeners.clear()
  h.renderer.clear()
  h.procs.length = 0
  h.terminals.length = 0
  document.body.innerHTML = ''
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-perf-hidden-ud-'))
  const cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-perf-hidden-cwd-'))
  vi.stubEnv('HARNU_PTY_HIDE', '1')
  vi.stubEnv('HARNU_PTY_HOST', '1')
  vi.stubEnv('HARNU_PTY_PORT', '1')

  /* ---- main and the host ---- */
  const pty = await import('../../src/main/pty')
  const client = await import('../../src/main/pty-host/client')
  const linkModule = await import('../../src/main/pty-link')
  const { runPtyHost } = await import('../../src/main/pty-host/entry')
  const protocol = await import('../../src/main/pty-host/protocol')
  const channels: MessageChannel[] = []
  const toRenderer = (channel: string, event: unknown, payload: unknown): void =>
    hop(() => {
      for (const cb of h.renderer.get(channel) ?? []) cb(event, payload)
    })
  const window = {
    isDestroyed: () => false,
    webContents: {
      send: (channel: string, payload: unknown) => toRenderer(channel, {}, payload),
      postMessage: (channel: string, payload: unknown, ports: unknown[]) =>
        toRenderer(channel, { ports }, payload)
    }
  }
  const hostEndOf = (port: MessagePort): unknown => ({
    postMessage: (message: unknown) => port.postMessage(message),
    onMessage: (listener: (message: unknown) => void) => void port.on('message', listener),
    onClose: (listener: () => void) => void port.on('close', listener),
    close: () => port.close()
  })
  /** A node port as the DOM one the preload is written for. */
  const windowEndOf = (port: MessagePort): unknown => ({
    postMessage: (message: unknown) => port.postMessage(message),
    set onmessage(listener: (event: { data: unknown }) => void) {
      port.on('message', (data) => listener({ data }))
    },
    start: () => {},
    close: () => port.close()
  })
  /** Held in a box: the host says it is ready before the link exists. */
  const app: { link?: import('../../src/main/pty-link').PtyLink } = {}
  client.startPtyHost({
    fork: (): HostProcess => {
      const pair = protocol.createPortPair(hop)
      return {
        postMessage: (message, transfer) => pair.main.postMessage(message, transfer as never),
        onMessage: (listener) => {
          pair.main.onMessage(listener)
          runPtyHost(pair.host, { loopDelayMs: () => 0 })
        },
        onExit: () => {},
        kill: () => {}
      }
    },
    ready: () => app.link?.hostReady()
  })
  pty.registerPtyHandlers(() => window as never)
  const link = (app.link = linkModule.registerPtyLink({
    ipcMain: { on: (channel, listener) => void h.listeners.set(channel, listener) },
    MessageChannelMain: class {
      port1: unknown
      port2: unknown
      constructor() {
        const channel = new MessageChannel()
        channels.push(channel)
        this.port1 = hostEndOf(channel.port1)
        this.port2 = windowEndOf(channel.port2)
      }
    },
    getWindow: () => window as never,
    host: { ...client.hostLink, onLink: client.onLink },
    isHostReady: client.isPtyHostReady,
    clearRendererPauses: pty.clearRendererPauses
  }))
  stop = () => {
    pty.stopHibernationSweep()
    client.stopPtyHost()
    for (const channel of channels) {
      channel.port1.close()
      channel.port2.close()
    }
  }

  /* ---- the preload, then the live PTYs, one delivered and `hidden` behind it ---- */
  await import('../../src/preload/index')
  await settle()
  link.documentLoaded()
  await settle()
  const live: { sessionKey: string; ptyId: string; cols: number; rows: number }[] = []
  for (let i = 0; i <= hidden; i++) {
    const sessionKey = `s${i}`
    const ptyId = (await h.handlers.get('pty:create')!(
      {},
      { kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24, sessionKey }
    )) as string
    live.push({ sessionKey, ptyId, cols: 80, rows: 24 })
  }
  await settle()

  /* ---- the renderer: it adopts them all and shows the first ---- */
  const api = (globalThis as unknown as { window: { api: Record<string, unknown> } }).window.api
  const subscribed = new Set<string>()
  const onPtyData = api.onPtyData as (id: string, cb: unknown) => () => void
  api.onPtyData = (id: string, cb: unknown) => {
    subscribed.add(id)
    return onPtyData(id, cb)
  }
  api.ptyListLive = async () => live
  api.hooksStatus = async () => ({ injectPerSession: false })
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {
      // no resizes here
    }
    disconnect(): void {
      // no resizes here
    }
  }
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSessionsStore } = await import('../../src/renderer/src/stores/sessions')
  const host = await import('../../src/renderer/src/lib/session-host')
  useSessionsStore().folders.push({
    path: cwd,
    alias: 'acme',
    expanded: false,
    sessions: live.map(({ sessionKey }) => ({
      sessionId: sessionKey,
      projectPath: cwd,
      summary: sessionKey,
      firstPrompt: sessionKey,
      fullPath: path.join(cwd, `${sessionKey}.jsonl`),
      resumable: true,
      modified: new Date().toISOString()
    }))
  } as never)
  host.installSessionHost()
  const el = document.createElement('div')
  document.body.appendChild(el)
  host.registerHost('A', el, { focusRegionId: 'main', primary: true })
  await host.ensureReadopted()
  await host.showInHost('A', 's0')
  await settle()
  await settle()

  /* ---- everything streams ---- */
  const shown = h.terminals.find((term) => term.element && el.contains(term.element))!
  const copy = async (ptyId: string): Promise<number> =>
    ((await h.handlers.get('pty:replay')!({}, ptyId)) as { data: string }).data.length
  const pulses = (): Map<string, number> =>
    new Map(pty.livePtyDescriptors().map((d) => [d.ptyId, d.lastActivityAt]))
  const hiddenIds = live.slice(1).map((entry) => entry.ptyId)
  const copiedBefore = await Promise.all(hiddenIds.map(copy))
  const pulsedBefore = pulses()
  for (const term of h.terminals) term.writes = 0
  for (let round = 0; round < ROUNDS; round++) {
    for (const proc of h.procs) proc.emitData(CHUNK)
    await settle()
  }
  const copiedAfter = await Promise.all(hiddenIds.map(copy))
  const pulsedAfter = pulses()

  return {
    terminals: h.terminals.length,
    subscribed: hiddenIds.filter((id) => subscribed.has(id)).length,
    copyAdvanced: hiddenIds.filter((_, i) => copiedAfter[i]! - copiedBefore[i]! >= CHUNK.length)
      .length,
    pulseAdvanced: hiddenIds.filter((id) => pulsedAfter.get(id)! > pulsedBefore.get(id)!).length,
    shownWrites: shown.writes,
    hiddenWrites: h.terminals.filter((term) => term !== shown).reduce((n, t) => n + t.writes, 0)
  }
}

afterEach(() => {
  stop()
  stop = () => {}
  vi.unstubAllEnvs()
})

describe('hidden terminals and the renderer', () => {
  it('hidden ptys cause no renderer writes', async () => {
    for (const hidden of [1, 10, 30]) {
      const result = await run(hidden)
      console.log(`[perf] hidden-output N=${hidden}`, JSON.stringify(result))
      expect(result).toMatchObject({
        terminals: hidden + 1,
        subscribed: hidden,
        copyAdvanced: hidden,
        pulseAdvanced: hidden,
        hiddenWrites: 0
      })
      expect(result.shownWrites).toBeGreaterThan(0)
      stop()
      stop = () => {}
    }
  }, 120_000)
})
