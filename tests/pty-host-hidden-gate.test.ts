/**
 * Hidden terminals get no output (spec 2026-12-09 typing path, S-5b, AC-23).
 *
 * The real `pty.ts`, host client, supervisor, host core, link manager and preload state machine,
 * joined the way the app joins them. Only electron's `ipcMain`, the window and `node-pty` are
 * faked. `HARNU_PTY_HIDE=1` throughout, except where the switch itself is the subject.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { MessageChannel, type MessagePort } from 'node:worker_threads'
import { realTmpdir } from './helpers/tmp'
import type { HostProcess } from '../src/main/pty-host/supervisor'
import type { PreloadPort } from '../src/preload/pty-link'

interface FakeProc {
  written: string[]
  paused: boolean
  emitData(data: string): void
  emitExit(exitCode: number): void
}

const h = vi.hoisted(() => ({
  userDataDir: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => void>(),
  procs: [] as unknown[],
  /** Called each time a screen model has parsed a chunk. */
  parsed: (): void => {}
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
    let data: (d: string) => void = () => {}
    let exit: (evt: { exitCode: number }) => void = () => {}
    const proc = {
      pid: 5000 + h.procs.length,
      written: [] as string[],
      paused: false,
      onData: (cb: (d: string) => void): void => void (data = cb),
      onExit: (cb: (evt: { exitCode: number }) => void): void => void (exit = cb),
      write: (d: string): void => void proc.written.push(d),
      resize: (): void => {},
      kill: (): void => {},
      pause: (): void => void (proc.paused = true),
      resume: (): void => void (proc.paused = false),
      emitData: (d: string): void => data(d),
      emitExit: (exitCode: number): void => exit({ exitCode })
    }
    h.procs.push(proc)
    return proc
  }
}))

// The models' own `parsed` message, passed through: the host has written that chunk's replies by
// the time it has handled it.
vi.mock('../src/main/pty-host/screen-model', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/pty-host/screen-model')>()
  const serveScreenModels: typeof actual.serveScreenModels = (post) =>
    actual.serveScreenModels((message) => {
      post(message)
      if (message.type === 'parsed') h.parsed()
    })
  return { ...actual, serveScreenModels }
})

const ESC = '\x1b'
const hop = (deliver: () => void): void => void setImmediate(deliver)
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
/** Long enough for the 16 ms coalesce and every hop after it. */
async function settle(): Promise<void> {
  await sleep(40)
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

type Route = 'port' | 'port off' | 'inline' | 'dropped link'

interface Heard {
  /** `pty:data` main relayed over IPC, and `data` posted on the port: what reaches the window. */
  id: string
  data: string
  route: 'ipc' | 'port'
}

/**
 * `hide` is `HARNU_PTY_HIDE` as the run sets it; `null` leaves it unset. `namesItself` gives the preload a
 * document, and so a delivery set, even with hiding off: the only way to reach main's own gate.
 */
async function makeApp(route: Route, hide: string | null = '1', namesItself = false) {
  vi.resetModules()
  h.handlers.clear()
  h.listeners.clear()
  h.procs.length = 0
  h.userDataDir = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-hidden-ud-'))
  const cwd = await fs.mkdtemp(path.join(realTmpdir(), 'harnu-hidden-cwd-'))
  vi.stubEnv('HARNU_PTY_HIDE', hide ?? undefined)
  vi.stubEnv('HARNU_PTY_HOST', route === 'inline' ? '0' : '1')
  vi.stubEnv('HARNU_PTY_PORT', route === 'port off' ? '0' : '1')

  const pty = await import('../src/main/pty')
  const client = await import('../src/main/pty-host/client')
  const linkModule = await import('../src/main/pty-link')
  const { createPreloadLink } = await import('../src/preload/pty-link')
  const { runPtyHost } = await import('../src/main/pty-host/entry')
  const protocol = await import('../src/main/pty-host/protocol')

  /** What reached the window, whatever the preload then did with it. */
  const arrived: Heard[] = []
  /** What the preload handed the page. */
  const page: { id: string; data: string; seq: number }[] = []
  /** What the host said to main, and the door to say something to the host as main would. */
  const fromHost: Record<string, unknown>[] = []
  let toHost: (message: Record<string, unknown>) => void = () => {}
  const channels: MessageChannel[] = []
  /** The reveal answers the preload handed the page. */
  const revealed: Record<string, unknown>[] = []
  /** What reached the page about a PTY's end, in order. */
  const ends: { kind: 'screen' | 'exit'; id: string; payload: Record<string, unknown> }[] = []
  /** The host process dies under main. */
  let loseHost: () => void = () => {}

  const preload = createPreloadLink({
    send: (channel, ...args) => hop(() => h.listeners.get(channel)?.({}, ...args)),
    deliverData: (payload) => void page.push(payload),
    deliverExit: (payload) =>
      void ends.push({ kind: 'exit', id: payload.id, payload: payload as never }),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
    log: () => {},
    deliverRevealed: (payload) => {
      revealed.push(payload as never)
      if (payload.request === 0) {
        ends.push({ kind: 'screen', id: payload.id, payload: payload as never })
      }
    },
    // As `preload/index.ts`: a document names itself, and so sends sets, only with hiding on.
    ...(namesItself || protocol.ptyHideEnabled() ? { doc: 'doc-one' } : {})
  })

  const hostEndOf = (port: MessagePort): unknown => ({
    postMessage: (message: unknown) => port.postMessage(message),
    onMessage: (listener: (message: unknown) => void) => void port.on('message', listener),
    onClose: (listener: () => void) => void port.on('close', listener),
    close: () => port.close()
  })
  const windowEndOf = (port: MessagePort): PreloadPort => ({
    postMessage: (message) => port.postMessage(message),
    onMessage: (listener) =>
      void port.on('message', (message: { type: string; id: string; data: string }) => {
        if (message.type === 'data') {
          arrived.push({ id: message.id, data: message.data, route: 'port' })
        }
        listener(message as never)
      }),
    close: () => port.close()
  })

  const toPreload: Record<string, (payload: never, ports?: PreloadPort[]) => void> = {
    'pty:data': (payload) => preload.onIpcData(payload),
    'pty:exit': (payload) => preload.onIpcExit(payload),
    'pty:revealed': (payload) => preload.onIpcRevealed(payload),
    'pty:port': (info, ports) => preload.onPort(info, ports![0]!),
    'pty:linkActive': (payload) => preload.onLinkActive(payload),
    'pty:linkDown': (payload) => preload.onLinkDown(payload)
  }
  const webContents = {
    send: (channel: string, payload: unknown): void => {
      if (channel === 'pty:data') {
        const { id, data } = payload as { id: string; data: string }
        arrived.push({ id, data, route: 'ipc' })
      }
      hop(() => toPreload[channel]?.(payload as never))
    },
    postMessage: (channel: string, payload: unknown, transfer: unknown[]): void =>
      hop(() => toPreload[channel]?.(payload as never, transfer as PreloadPort[]))
  }
  const window = { webContents, isDestroyed: () => false }

  /** Held in a box: the host says it is ready before the link exists. */
  const app: { link?: import('../src/main/pty-link').PtyLink } = {}
  if (route !== 'inline') {
    client.startPtyHost({
      fork: (): HostProcess => {
        const pair = protocol.createPortPair(hop)
        toHost = (message) => pair.main.postMessage(protocol.versioned(message) as never)
        return {
          postMessage: (message, transfer) => pair.main.postMessage(message, transfer as never),
          onMessage: (listener) => {
            pair.main.onMessage((message) => {
              fromHost.push(message as never)
              listener(message)
            })
            runPtyHost(pair.host, { loopDelayMs: () => 0 })
          },
          onExit: (listener) => void (loseHost = () => listener(1)),
          kill: () => {}
        }
      },
      ready: () => app.link?.hostReady()
    })
  }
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
    host: {
      ...client.hostLink,
      // A `linkActive` that never reaches main: main drops the link at the deadline.
      onLink: (listener) =>
        client.onLink((event) => {
          if (route === 'dropped link' && event.type === 'active') return
          listener(event)
        })
    },
    isHostReady: client.isPtyHostReady,
    clearRendererPauses: pty.clearRendererPauses
  }))
  await settle()
  if (route === 'dropped link') vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  link.documentLoaded()
  if (route === 'dropped link') {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(linkModule.CUTOVER_DEADLINE_MS)
    vi.useRealTimers()
  }
  await settle()

  let opened = 0
  return {
    pty,
    client,
    link,
    preload,
    arrived,
    page,
    fromHost,
    revealed,
    ends,
    loseHost: () => loseHost(),
    toHost: (message: Record<string, unknown>) => toHost(message),
    async open(): Promise<{ id: string; proc: FakeProc }> {
      const id = (await h.handlers.get('pty:create')!(
        {},
        // A session key, so the pulse the hibernation sweep reads can be read here.
        { kind: 'shell', cmd: '/bin/sh', cwd, cols: 80, rows: 24, sessionKey: `s-${++opened}` }
      )) as string
      await settle()
      return { id, proc: h.procs[h.procs.length - 1] as FakeProc }
    },
    /** A PTY main creates on its own: an agent's terminal. */
    async background(): Promise<{ id: string; proc: FakeProc }> {
      const id = await pty.createTerminalPty({
        terminalId: `term-${++opened}`,
        folder: cwd,
        ownerSessionId: null
      })
      await settle()
      return { id, proc: h.procs[h.procs.length - 1] as FakeProc }
    },
    /** The page text of one PTY, as the preload delivered it. */
    text: (id: string): string =>
      page
        .filter((chunk) => chunk.id === id)
        .map((chunk) => chunk.data)
        .join(''),
    /** Main's output copy. */
    copy: async (id: string): Promise<string> =>
      ((await h.handlers.get('pty:replay')!({}, id)) as { data: string }).data,
    pulse: (id: string): number =>
      pty.livePtyDescriptors().find((entry) => entry.ptyId === id)!.lastActivityAt,
    close(): void {
      pty.stopHibernationSweep()
      client.stopPtyHost()
      for (const channel of channels) {
        channel.port1.close()
        channel.port2.close()
      }
    }
  }
}

let app: Awaited<ReturnType<typeof makeApp>> | undefined

afterEach(() => {
  app?.close()
  app = undefined
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

it('hiding is on unless switched off', async () => {
  // Unset: a PTY the window lists as hidden gets nothing.
  app = await makeApp('port', null)
  const hidden = await app.open()
  app.preload.setDelivery([hidden.id])
  await settle()
  app.arrived.length = 0
  hidden.proc.emitData('while hidden\r\n')
  await settle()
  expect(app.arrived).toEqual([])
  expect(await app.copy(hidden.id)).toContain('while hidden')
  app.close()

  // `0`: main takes no hidden set, even from a window that sends one, so every PTY is delivered.
  app = await makeApp('port', '0', true)
  const listed = await app.open()
  const agent = await app.background()
  app.preload.setDelivery([listed.id, agent.id])
  await settle()
  app.arrived.length = 0
  listed.proc.emitData('one\r\n')
  agent.proc.emitData('two\r\n')
  await settle()
  expect(app.arrived.map((chunk) => chunk.data).sort()).toEqual(['one\r\n', 'two\r\n'])

  // What the preload reads, and so whether the window sends a set and asks for reveals at all.
  const { ptyHideEnabled } = await import('../src/main/pty-host/protocol')
  expect(ptyHideEnabled({})).toBe(true)
  expect(ptyHideEnabled({ HARNU_PTY_HIDE: '0' })).toBe(false)
})

describe('a hidden pty sends nothing on either route and keeps its pulse', () => {
  it.each<[Route, 'port' | 'ipc']>([
    ['port', 'port'],
    ['port off', 'ipc'],
    ['inline', 'ipc'],
    ['dropped link', 'ipc']
  ])('%s', async (route, carries) => {
    app = await makeApp(route)
    const hidden = await app.open()
    const shown = await app.open()

    // Delivered before the set: the route in use is the one named.
    hidden.proc.emitData('before the hide\r\n')
    await settle()
    expect(app.text(hidden.id)).toBe('before the hide\r\n')
    expect(app.arrived.map((chunk) => chunk.route)).toEqual([carries])

    app.preload.setDelivery([hidden.id])
    await settle()
    const pulse = app.pulse(hidden.id)
    app.arrived.length = 0
    hidden.proc.emitData('while hidden one\r\n')
    shown.proc.emitData('shown one\r\n')
    await settle()
    hidden.proc.emitData('while hidden two\r\n')
    shown.proc.emitData('shown two\r\n')
    await settle()

    // Nothing of the hidden PTY reaches the window; the other one is unaffected.
    expect(app.arrived.filter((chunk) => chunk.id === hidden.id)).toEqual([])
    expect(app.text(hidden.id)).toBe('before the hide\r\n')
    expect(app.text(shown.id)).toBe('shown one\r\nshown two\r\n')

    // Main's copy has every byte, and the pulse kept beating.
    const everything = 'before the hide\r\nwhile hidden one\r\nwhile hidden two\r\n'
    expect(await app.copy(hidden.id)).toBe(everything)
    expect(app.pulse(hidden.id)).toBeGreaterThan(pulse)

    // So do the host's reveal buffer and, through a snapshot, its model (inline: the same core).
    if (route !== 'inline') {
      app.toHost({ type: 'reveal', id: hidden.id, request: 9001, fromSeq: 'none' })
      await settle()
      expect(app.fromHost.find((m) => m.type === 'revealed' && m.request === 9001)).toMatchObject({
        kind: 'suffix',
        data: everything,
        endSeq: everything.length
      })
    }
  })

  it('a query from a hidden pty gets its recorded reply once', async () => {
    app = await makeApp('port')
    const hidden = await app.open()
    app.preload.setDelivery([hidden.id])
    await settle()
    hidden.proc.emitData(`ab${ESC}[6n`)
    await settle()
    expect(app.arrived).toEqual([])
    expect(hidden.proc.written).toEqual([`${ESC}[1;3R`])
  })
})

describe('a reveal is answered on the route it was asked on', () => {
  it.each<Route>(['port', 'port off', 'inline', 'dropped link'])('%s', async (route) => {
    app = await makeApp(route)
    const hidden = await app.open()
    app.preload.setDelivery([hidden.id])
    await settle()
    hidden.proc.emitData('missed\r\n')
    await settle()

    const request = app.preload.reveal(hidden.id, 'none')
    await settle()
    expect(app.revealed).toEqual([
      expect.objectContaining({ id: hidden.id, request, kind: 'suffix', data: 'missed\r\n' })
    ])
    hidden.proc.emitData('after\r\n')
    await settle()
    expect(app.text(hidden.id)).toBe('after\r\n')
  })
})

describe('a pty main creates starts hidden once a set was sent (AC-26)', () => {
  it.each<Route>(['port', 'port off', 'inline'])('%s', async (route) => {
    app = await makeApp(route)
    const early = await app.background()
    early.proc.emitData('early\r\n')
    await settle()
    expect(app.text(early.id)).toBe('early\r\n')

    // An empty set counts: the window now says what it is not to be sent.
    app.preload.setDelivery([])
    await settle()
    const late = await app.background()
    const mine = await app.open()
    app.arrived.length = 0
    late.proc.emitData('late\r\n')
    mine.proc.emitData('mine\r\n')
    await settle()
    expect(app.arrived.filter((chunk) => chunk.id === late.id)).toEqual([])
    expect(app.text(mine.id)).toBe('mine\r\n')
    expect(await app.copy(late.id)).toBe('late\r\n')

    // A reveal turns it on, like any hidden one.
    app.preload.reveal(late.id, 'none')
    await settle()
    expect(app.revealed).toEqual([expect.objectContaining({ id: late.id, data: 'late\r\n' })])
  })
})

describe('a hidden pty that ends sends its last screen before the exit (AC-42)', () => {
  it.each<Route>(['port', 'port off', 'inline', 'dropped link'])('%s', async (route) => {
    app = await makeApp(route)
    const hidden = await app.open()
    const shown = await app.open()
    app.preload.setDelivery([hidden.id])
    await settle()
    hidden.proc.emitData('last words\r\n')
    shown.proc.emitData('seen\r\n')
    await settle()

    hidden.proc.emitExit(0)
    shown.proc.emitExit(0)
    await settle()
    const of = (id: string) => app!.ends.filter((end) => end.id === id)
    expect(of(hidden.id).map((end) => end.kind)).toEqual(['screen', 'exit'])
    expect(of(hidden.id)[0]!.payload).toMatchObject({
      request: 0,
      kind: 'snapshot',
      data: expect.stringContaining('last words')
    })
    // The exit names what the window was given, not what the copy holds.
    expect(of(hidden.id)[1]!.payload).toMatchObject({ catchUp: true, seq: 0 })
    // A PTY never hidden gets no final answer.
    expect(of(shown.id).map((end) => end.kind)).toEqual(['exit'])
    expect(of(shown.id)[0]!.payload).not.toHaveProperty('catchUp')
  })

  it('a lost host: main sends the screen from its own copy', async () => {
    app = await makeApp('port off')
    const hidden = await app.open()
    app.preload.setDelivery([hidden.id])
    await settle()
    hidden.proc.emitData('last words\r\n')
    await settle()

    app.loseHost()
    await settle()
    expect(app.ends.map((end) => end.kind)).toEqual(['screen', 'exit'])
    expect(app.ends[0]!.payload).toMatchObject({
      request: 0,
      kind: 'snapshot',
      data: 'last words\r\n'
    })
    expect(app.ends[1]!.payload).toMatchObject({ hostRestart: true, catchUp: true })
  })
})

/**
 * Print `data` and wait until the model has parsed it. A fixed sleep cannot: the reply is behind the
 * 16 ms coalesce and the parser's own timer, and one stall of the loop lets the sleep win.
 */
async function printParsed(proc: FakeProc, data: string): Promise<void> {
  if (!data) return
  const parsed = new Promise<void>((resolve) => (h.parsed = resolve))
  proc.emitData(data)
  await parsed
}

/** A host core with one hidden or shown PTY, main's client, and the window's end of the port. */
async function hostOfOne(hidden: boolean, grid = { cols: 80, rows: 24 }) {
  vi.resetModules()
  h.procs.length = 0
  const { createPtyHostCore } = await import('../src/main/pty-host/core')
  const { createPtyHostClient } = await import('../src/main/pty-host/client')
  const { createPortPair, versioned } = await import('../src/main/pty-host/protocol')
  const pair = createPortPair()
  createPtyHostCore(pair.host)
  const client = createPtyHostClient(pair.main)
  /** Main's copy, and what of it was meant for the window. */
  const copy: { data: string; deliver: boolean }[] = []
  client.onOutput((_id, data, _seq, _fast, { deliver }) => copy.push({ data, deliver }))
  client.setDocument('doc-one')
  const pty = client.spawn('sh', [], { ptyId: 'p', ...grid })
  pty.onData(() => {})
  pty.start()
  let toHost: (message: unknown) => void = () => {}
  const window: string[] = []
  client.connectWindow(1, {
    postMessage: (message) => {
      const said = message as { type: string; data: string }
      if (said.type === 'data') window.push(said.data)
    },
    onMessage: (listener) => void (toHost = listener),
    close: () => {}
  })
  toHost(versioned({ type: 'hello', link: 1 }))
  client.cutover(1, [])
  if (hidden) toHost(versioned({ type: 'setDelivery', doc: 'doc-one', rev: 1, hidden: ['p'] }))
  return {
    client,
    pty,
    proc: h.procs[0] as FakeProc,
    copy,
    window,
    /** The window's own pause, as the preload sends it on its port. */
    pauseFromWindow: (paused: boolean): void => toHost(versioned({ type: 'flow', id: 'p', paused }))
  }
}

interface Recorded {
  grid: { cols: number; rows: number }
  theme: { colors: Record<string, string> }
  cell: { width: number; height: number }
  cases: {
    name: string
    file?: string
    output?: string
    replies: { end: number; query: string; reply: string }[]
  }[]
}

const recorded: Recorded = JSON.parse(
  readFileSync(path.resolve(__dirname, 'fixtures/terminal-query-replies.json'), 'utf8')
)
/** The one stated limit: a model has no renderer to ask for its canvas size. */
const UNANSWERED = `${ESC}[?2;1;0S`

describe('a hidden pty is still answered, once, from the host model (AC-24)', () => {
  it.each(recorded.cases.map((c) => [c.name, c] as const))('%s', async (_name, recording) => {
    const t = await hostOfOne(true, recorded.grid)
    t.client.setLooks({ colors: recorded.theme.colors, cell: recorded.cell })
    const output =
      recording.output ?? readFileSync(path.resolve(__dirname, 'fixtures', recording.file!), 'utf8')
    const answers = recording.replies.map((e) => (e.query === UNANSWERED ? '' : e.reply))
    let from = 0
    for (const [n, entry] of recording.replies.entries()) {
      const before = t.proc.written.length
      await printParsed(t.proc, output.slice(from, entry.end))
      from = entry.end
      expect([entry.query, t.proc.written.slice(before).join('')]).toEqual([
        entry.query,
        answers[n]
      ])
    }
    await printParsed(t.proc, output.slice(from))
    // Once each: an extra answer that came late lands in the next query's slice, or here.
    await sleep(30)
    expect(t.proc.written.join('')).toBe(answers.join(''))
    // Nothing of it was for the window, on either route.
    expect(t.window).toEqual([])
    expect(t.copy.filter((chunk) => chunk.deliver)).toEqual([])
    expect(t.copy.map((chunk) => chunk.data).join('')).toBe(output)
  })
})

describe('a keystroke reaches a paused pty with hiding on (AC-29)', () => {
  it.each([false, true])('hidden: %s', async (hidden) => {
    const t = await hostOfOne(hidden)
    // The host model falls behind for real: more than its mark is printed before it parses any.
    for (let i = 0; i < 80 && !t.proc.paused; i++) t.proc.emitData('x'.repeat(64 * 1024))
    expect(t.proc.paused).toBe(true)
    t.pty.pause('renderer')
    t.pauseFromWindow(true)

    t.copy.length = 0
    t.window.length = 0
    t.pty.write('k', true)
    expect(t.proc.paused).toBe(false)
    // The echo leaves at once: to main's listener always, to the window only if it is shown.
    t.proc.emitData('k')
    await new Promise((done) => setImmediate(done))
    expect(t.copy.map((chunk) => chunk.data).join('')).toContain('k')
    expect(t.copy.at(-1)).toMatchObject({ deliver: !hidden })
    expect(t.window.join('').endsWith('k')).toBe(!hidden)

    // The window closes and every pause that is still set applies again.
    await sleep(150)
    expect(t.proc.paused).toBe(true)
  })
})

describe('the probe build counts what of the copy was meant for the window (AC-44)', () => {
  it('per pty, delivered and hidden', async () => {
    vi.stubEnv('VITE_HARNU_ECHO_PROBE', '1')
    app = await makeApp('port')
    const one = await app.open()
    const counts = (): unknown =>
      (globalThis as unknown as { __harnuPtyLinkProbe: { copy: Record<string, unknown> } })
        .__harnuPtyLinkProbe.copy[one.id]
    one.proc.emitData('shown')
    await settle()
    app.preload.setDelivery([one.id])
    await settle()
    one.proc.emitData('hidden one')
    await settle()
    one.proc.emitData('hidden two')
    await settle()
    expect(counts()).toEqual({ delivered: 1, hidden: 2 })
  })
})

describe('main lists every live pty, so a new document can hide them (AC-26)', () => {
  it('a session and a terminal of no session', async () => {
    app = await makeApp('port')
    const session = await app.open()
    const agent = await app.background()
    expect(await h.handlers.get('pty:ids')?.({})).toEqual([session.id, agent.id])
  })
})
