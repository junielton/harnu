// @vitest-environment jsdom
/**
 * What the renderer sees of a PTY whose events cannot wait for it (spec 2026-12-09 typing path,
 * S-3b): output and exit that arrive before `pty:create` has answered, and the exits of a lost
 * PTY host, which every observer has to see once. The preload is the real one, over a faked
 * electron bridge.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { Terminal } from '@xterm/xterm'
import type { Api } from '../src/preload'
// Compiled while the file is collected, which has no time limit: the first test's budget is then
// for what it tests, not for compiling the renderer under load.
import '../src/renderer/src/stores/sessions'
import '../src/renderer/src/stores/helpers'
import '../src/renderer/src/lib/session-host'
import './fixtures/HelperHarness.vue'

const bridge = vi.hoisted(() => {
  const listeners = new Map<string, Set<(event: unknown, payload: unknown) => void>>()
  return {
    listeners,
    invoke: vi.fn(),
    send: vi.fn(),
    /** Main sends to the window. */
    emit(channel: string, payload: unknown): void {
      for (const cb of listeners.get(channel) ?? []) cb({}, payload)
    }
  }
})

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: () => {} },
  ipcRenderer: {
    on: (channel: string, cb: (event: unknown, payload: unknown) => void): void => {
      if (!bridge.listeners.has(channel)) bridge.listeners.set(channel, new Set())
      bridge.listeners.get(channel)!.add(cb)
    },
    off: (channel: string, cb: (event: unknown, payload: unknown) => void): void => {
      bridge.listeners.get(channel)?.delete(cb)
    },
    invoke: bridge.invoke,
    send: bridge.send
  },
  webUtils: {},
  webFrame: { getZoomFactor: () => 1, setZoomFactor: () => {} }
}))
vi.mock('@electron-toolkit/preload', () => ({ electronAPI: {} }))

// xterm is the real one, so a test reads what a pane shows; only what needs a canvas is faked.
const screens = vi.hoisted(() => ({ terminals: [] as unknown[] }))
vi.mock('@xterm/xterm', async (importOriginal) => {
  const real = await importOriginal<typeof import('@xterm/xterm')>()
  class Tracked extends real.Terminal {
    constructor(options?: ConstructorParameters<typeof real.Terminal>[0]) {
      super(options)
      screens.terminals.push(this)
    }
  }
  return { Terminal: Tracked }
})
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    activate(): void {
      // Nothing to do under jsdom.
    }
    dispose(): void {
      // Nothing to do under jsdom.
    }
  }
}))
vi.mock('@xterm/addon-image', () => ({
  ImageAddon: class {
    activate(): void {
      // Nothing to do under jsdom.
    }
    dispose(): void {
      // Nothing to do under jsdom.
    }
  }
}))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: () => ({ cols: 80, rows: 24 }),
  measureXtermCells: () => ({ cols: 80, rows: 24 })
}))
vi.mock('../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: () => {},
  releaseGpuRenderer: () => {}
}))
vi.mock('../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))

async function preload(): Promise<Api> {
  vi.resetModules()
  bridge.listeners.clear()
  bridge.invoke.mockReset()
  await import('../src/preload/index')
  return (window as unknown as { api: Api }).api
}

const microtasks = (): Promise<void> => new Promise((resolve) => queueMicrotask(resolve))
const task = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const data = (id: string, text: string, seq = 1): void =>
  bridge.emit('pty:data', { id, data: text, seq })
const exit = (id: string, extra: Record<string, unknown> = {}): void =>
  bridge.emit('pty:exit', { id, exitCode: 0, reason: 'natural', ...extra })
const restartExit = (id: string): void => exit(id, { exitCode: -1, hostRestart: true })

/** A `pty:create` in flight, answered by hand. */
function creating(api: Api): { answer(id: string): Promise<string>; fail(): Promise<void> } {
  let resolve!: (id: string) => void
  let reject!: (error: Error) => void
  bridge.invoke.mockImplementationOnce(
    () =>
      new Promise<string>((res, rej) => {
        resolve = res
        reject = rej
      })
  )
  const created = api.ptyCreate({ kind: 'shell', cols: 80, rows: 24 })
  created.catch(() => {})
  return {
    answer: async (id) => {
      resolve(id)
      return created
    },
    fail: async () => {
      reject(new Error('spawn failed'))
      await created.catch(() => {})
    }
  }
}

/** What one observer of `id` sees: its data, then `exit:<code>`. */
function observe(api: Api, id: string): { seen: string[]; off(): void } {
  const seen: string[] = []
  const offData = api.onPtyData(id, (text) => seen.push(text))
  const offExit = api.onPtyExit(id, (evt) =>
    seen.push(evt.hostRestart ? 'restarted' : `exit:${evt.exitCode}`)
  )
  return {
    seen,
    off: () => {
      offData()
      offExit()
    }
  }
}

describe('a pty:create in flight', () => {
  it('output and exit that reach the preload before the create answers reach the pane', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    data('p1', 'b', 2)
    exit('p1', { exitCode: 3 })
    await create.answer('p1')

    const pane = observe(api, 'p1')
    expect(pane.seen).toEqual([])
    await microtasks()
    expect(pane.seen).toEqual(['a', 'b', 'exit:3'])
    // A second observer of the same new PTY gets them once too.
    const second = observe(api, 'p1')
    await microtasks()
    expect(second.seen).toEqual(['a', 'b', 'exit:3'])
    expect(pane.seen).toEqual(['a', 'b', 'exit:3'])
  })

  it('serves an observer that subscribed before the pane, and the pane after it', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    const observer = observe(api, 'p1')
    await microtasks()
    expect(observer.seen).toEqual(['a'])
    data('p1', 'b', 2)
    expect(observer.seen).toEqual(['a', 'b'])

    await create.answer('p1')
    const pane = observe(api, 'p1')
    await microtasks()
    expect(pane.seen).toEqual(['a', 'b'])
    data('p1', 'c', 3)
    expect([observer.seen, pane.seen]).toEqual([
      ['a', 'b', 'c'],
      ['a', 'b', 'c']
    ])
  })

  it('keeps an id that had a listener before its first event, for the pane after it', async () => {
    const api = await preload()
    const create = creating(api)
    const observer = observe(api, 'p1')
    data('p1', 'a')
    await create.answer('p1')
    const pane = observe(api, 'p1')
    await microtasks()
    expect([observer.seen, pane.seen]).toEqual([['a'], ['a']])
  })

  it('keeps nothing for a later subscriber once the create has answered and a task passed', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    await create.answer('p1')
    await task()
    const late = observe(api, 'p1')
    await microtasks()
    expect(late.seen).toEqual([])
    // Nor does a later create start keeping what an old PTY prints.
    const next = creating(api)
    data('p1', 'b', 2)
    const later = observe(api, 'p1')
    await microtasks()
    expect(later.seen).toEqual([])
    await next.answer('p2')
  })

  it('drops what belongs to no create once none is in flight', async () => {
    const api = await preload()
    const first = creating(api)
    const second = creating(api)
    data('other', 'x')
    await first.answer('p1')
    await task()
    // Another create is still out: `other` could be its PTY.
    const early = observe(api, 'other')
    await microtasks()
    expect(early.seen).toEqual(['x'])
    early.off()
    await second.fail()
    await task()
    const late = observe(api, 'other')
    await microtasks()
    expect(late.seen).toEqual([])
  })

  it('keeps at most 1 MiB of output per id, dropping the oldest', async () => {
    const api = await preload()
    const create = creating(api)
    const chunk = (letter: string): string => letter.repeat(400 * 1024)
    for (const [i, letter] of ['a', 'b', 'c'].entries()) data('p1', chunk(letter), i + 1)
    await create.answer('p1')
    const pane = observe(api, 'p1')
    await microtasks()
    expect(pane.seen.map((s) => s[0])).toEqual(['b', 'c'])
  })

  it('drops what it kept when the PTY is destroyed', async () => {
    const api = await preload()
    const create = creating(api)
    data('p1', 'a')
    exit('p1')
    await create.answer('p1')
    api.ptyDestroy('p1')
    const late = observe(api, 'p1')
    await microtasks()
    expect(late.seen).toEqual([])
  })
})

describe('the exits of a lost PTY host', () => {
  it('reach every observer once, whatever subscribed first, however many PTYs ended', async () => {
    const api = await preload()
    const ids = Array.from({ length: 200 }, (_, i) => `p${i}`)
    const observer = observe(api, 'p0')
    for (const id of ids) restartExit(id)
    expect(observer.seen).toEqual(['restarted'])

    const panes = ids.map((id) => observe(api, id))
    await microtasks()
    expect(observer.seen).toEqual(['restarted'])
    expect(panes.map((p) => p.seen.join())).toEqual(ids.map(() => 'restarted'))
  })

  it('is not delivered to a subscriber that left before its turn', async () => {
    const api = await preload()
    restartExit('p1')
    const gone = observe(api, 'p1')
    gone.off()
    await microtasks()
    expect(gone.seen).toEqual([])
    const late = observe(api, 'p1')
    api.ptyDestroy('p1')
    await microtasks()
    expect(late.seen).toEqual([])
    const after = observe(api, 'p1')
    await microtasks()
    expect(after.seen).toEqual([])
  })

  it('gives an ordinary exit to a subscriber that comes later, as it does a restart', async () => {
    // S-4a (AC-36): a pane that mounts after any exit still hears it, once per subscription.
    const api = await preload()
    exit('p1')
    const late = observe(api, 'p1')
    await microtasks()
    expect(late.seen).toEqual(['exit:0'])
  })
})

const LINE = 'The terminal process restarted. This session ended.'
const WT = '/work/acme'

/** Moves the panes' own clock, so no test here waits on the machine's. */
const passTime = async (ms: number): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms))

/** Everything on a terminal, scrollback included, as one string. */
function screenOf(term: Terminal): string {
  const buffer = term.buffer.active
  return Array.from({ length: buffer.length }, (_, i) =>
    buffer.getLine(i)!.translateToString(true)
  ).join('\n')
}

const terminals = (): Terminal[] => screens.terminals as Terminal[]

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await nextTick()
  }
  await passTime(30)
}

/** What `pty:reveal` asks, as the preload sends it. */
interface RevealAsk {
  request: number
  id: string
  doc: string
}

/** The app's renderer over the real preload: main's answers come from `answers`. */
async function app(answers: Record<string, (...args: never[]) => unknown> = {}) {
  await preload()
  // With hiding on, a terminal gets its past from a reveal. Main answers it: here with the replay
  // of a PTY it holds, and with nothing new for one that is just starting.
  bridge.send.mockReset()
  bridge.send.mockImplementation((channel: string, ask: RevealAsk) => {
    if (channel !== 'pty:reveal') return
    void (async () => {
      const replay = (await answers['pty:replay']?.()) as { data: string; seq: number } | undefined
      bridge.emit('pty:revealed', {
        doc: ask.doc,
        id: ask.id,
        request: ask.request,
        kind: 'suffix',
        data: replay?.data ?? '',
        endSeq: replay?.seq ?? 0,
        cols: 0,
        rows: 0
      })
    })()
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  let created = 0
  bridge.invoke.mockImplementation((channel: string, ...args: never[]) => {
    if (answers[channel]) return Promise.resolve(answers[channel]!(...args))
    if (channel === 'pty:create') return Promise.resolve(`pty-${++created}`)
    if (channel === 'pty:list') return Promise.resolve([])
    if (channel === 'pty:ids') return Promise.resolve([])
    if (channel === 'pty:replay') return Promise.resolve({ data: '', seq: 0 })
    if (channel === 'hooks:status') return Promise.resolve({ injectPerSession: false })
    if (channel === 'terminal:close') return Promise.resolve(true)
    return Promise.resolve(null)
  })
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
  const { useUiStore } = await import('../src/renderer/src/stores/ui')
  const host = await import('../src/renderer/src/lib/session-host')
  const sessions = useSessionsStore()
  const at = (id: string, extra: object = {}): object => ({
    sessionId: id,
    projectPath: WT,
    summary: id,
    firstPrompt: id,
    fullPath: `/home/u/.claude/projects/-work-acme/${id}.jsonl`,
    resumable: true,
    modified: new Date().toISOString(),
    ...extra
  })
  sessions.folders.push({
    path: WT,
    alias: 'acme',
    expanded: false,
    sessions: [at('s1'), at('s2'), at('s3'), at('real-3')]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  const migrate = vi.spyOn(sessions, 'registerMigrateHandler')
  host.installSessionHost()
  const el = document.createElement('div')
  document.body.appendChild(el)
  host.registerHost('A', el, { focusRegionId: 'main', primary: true })
  return {
    host,
    sessions,
    helpers: useHelpersStore(),
    ui: useUiStore(),
    migrate: (from: string, to: string): void => migrate.mock.calls[0]![0](from, to),
    stateOf: (id: string): string | undefined =>
      sessions.allSessions.find((s) => s.sessionId === id)?.taskState,
    async mountPanes(): Promise<() => void> {
      const { i18n } = await import('../src/renderer/src/i18n')
      const { default: Harness } = await import('./fixtures/HelperHarness.vue')
      const wrapper = mount(Harness, {
        props: { panes: useHelpersStore().byWorktree.get(WT)!.panes, worktreePath: WT },
        attachTo: document.body,
        global: { plugins: [i18n] }
      })
      await settle()
      return () => wrapper.unmount()
    }
  }
}

// Hiding changes where a terminal's past comes from (a reveal, not the replay), so both are run.
describe.each([
  ['on', undefined],
  ['off', '0']
])('the panes after a host restart, hiding %s', (_name, hide) => {
  beforeEach(() => {
    vi.stubEnv('HARNU_PTY_HIDE', hide)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** What `terminal:status` answers for a terminal that was lost with its host. */
  const lost = (): object => ({
    known: true,
    state: 'exited',
    exit: { code: null, at: Date.now(), reason: 'natural', hostRestart: true },
    snapshot: 'last words'
  })
  const agentPane = { paneId: 'h-agent', ptyId: 'pty-agent', ownerSessionId: null }

  beforeEach(() => {
    screens.terminals.length = 0
    // jsdom has none, and xterm asks it for the device pixel ratio.
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {}
      }) as unknown as MediaQueryList
    document.body.innerHTML = ''
    ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe(): void {
        // Nothing to do under jsdom.
      }
      disconnect(): void {
        // Nothing to do under jsdom.
      }
    }
  })

  it('a host restart keeps session, shell and agent panes with their line', async () => {
    let status: object = { known: true, state: 'running' }
    const a = await app({ 'terminal:status': () => status })
    await a.host.showInHost('A', 's1')
    a.helpers.addShellHelper(WT, WT)
    a.helpers.addShellHelper(WT, WT, {
      terminal: { ...agentPane, spawnedAt: Date.now() - 60_000 }
    })
    const unmount = await a.mountPanes()
    expect(terminals()).toHaveLength(3)
    // Past the window in which an exit means a spawn that failed.
    await passTime(2100)

    status = lost()
    for (const id of ['pty-1', 'pty-2', 'pty-agent']) restartExit(id)
    await settle()

    for (const term of terminals()) {
      expect(screenOf(term)).toContain(LINE)
      expect(screenOf(term)).not.toMatch(/session ended\]|process exited/)
    }
    expect(a.helpers.byWorktree.get(WT)!.panes).toHaveLength(2)
    expect(a.stateOf('s1')).toBe('failed')
    expect(a.ui.toasts).toEqual([])
    unmount()
  })

  it('paints the line in an agent pane mounted after the restart', async () => {
    const a = await app({ 'terminal:status': lost })
    a.helpers.addShellHelper(WT, WT, {
      terminal: { ...agentPane, spawnedAt: Date.now() - 60_000 }
    })
    restartExit('pty-agent')
    await settle()
    expect(a.helpers.byWorktree.get(WT)!.panes).toHaveLength(1)

    const unmount = await a.mountPanes()
    const shown = screenOf(terminals()[0]!)
    expect(shown.indexOf('last words')).toBeGreaterThanOrEqual(0)
    expect(shown.indexOf(LINE)).toBeGreaterThan(shown.indexOf('last words'))
    unmount()
  })

  it('writes the line after the scrollback of a session adopted across the restart', async () => {
    const a = await app({
      'pty:list': () => [{ sessionKey: 's2', ptyId: 'pty-live', cols: 80, rows: 24 }],
      'pty:replay': async () => {
        await passTime(20)
        return { data: 'scrollback', seq: 10 }
      }
    })
    restartExit('pty-live')
    await a.host.ensureReadopted()
    await settle()
    const shown = screenOf(terminals()[0]!)
    expect(shown.indexOf('scrollback')).toBeGreaterThanOrEqual(0)
    expect(shown.indexOf(LINE)).toBeGreaterThan(shown.indexOf('scrollback'))
    expect(a.stateOf('s2')).toBe('failed')
  })

  it('marks the session a migrated one became', async () => {
    const a = await app()
    await a.host.showInHost('A', 's3')
    a.migrate('s3', 'real-3')
    restartExit('pty-1')
    await settle()
    expect(a.stateOf('real-3')).toBe('failed')
    expect(screenOf(terminals()[0]!)).toContain(LINE)
  })
})

describe('a create refused because the host is down', () => {
  beforeEach(() => {
    screens.terminals.length = 0
    window.matchMedia = () =>
      ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {}
      }) as unknown as MediaQueryList
    document.body.innerHTML = ''
    ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe(): void {
        // Nothing to do under jsdom.
      }
      disconnect(): void {
        // Nothing to do under jsdom.
      }
    }
  })

  const refused = (): never => {
    throw new Error("Error invoking remote method 'pty:create': PtyHostDownError: pty.hostDown")
  }

  it('says so in the app language, for a session and for a helper pane', async () => {
    const { i18n } = await import('../src/renderer/src/i18n')
    const said = (i18n.global as unknown as { t(key: string): string }).t('pty.hostDown')
    expect(said).not.toContain('pty.hostDown')
    const a = await app({ 'pty:create': refused })
    await a.host.showInHost('A', 's1')
    a.helpers.addShellHelper(WT, WT)
    const unmount = await a.mountPanes()
    expect(a.ui.toasts.map((t) => t.description)).toEqual([said, said])
    unmount()
  })
})

describe('the notices of the host', () => {
  async function watching(state: object = { notices: [], recovered: 0 }) {
    const a = await app({ 'pty:hostState': () => state })
    bridge.send.mockClear()
    const off = a.sessions.watchPtyHostNotices()
    await settle()
    const sends = (channel: string): unknown[] =>
      bridge.send.mock.calls.filter(([c]) => c === channel).map(([, payload]) => payload)
    return {
      ...a,
      off,
      titles: (): string[] => a.ui.toasts.map((t) => t.title),
      shown: (): unknown[] => sends('pty:hostNoticeShown'),
      notified: (): unknown[] => sends('notify:show'),
      event: (payload: object): void => bridge.emit('pty:hostEvent', payload)
    }
  }

  const DOWN =
    'The terminal process keeps crashing. Try opening a terminal again in a minute, or restart Harnu.'
  const SILENT =
    'The terminal process stopped answering. Your terminals keep running; restart Harnu if they stay frozen.'

  it('words each one once, however it arrives, and says it was shown', async () => {
    const restarted = { seq: 1, type: 'restarted', count: 3 }
    const a = await watching({ notices: [restarted], recovered: 0 })
    a.event(restarted)
    const title = 'The terminal process restarted. 3 sessions ended.'
    expect(a.titles()).toEqual([title])
    expect(a.shown()).toEqual([1])
    expect(a.notified()).toEqual([{ title }])
    a.event({ seq: 2, type: 'restarted', count: 1 })
    expect(a.titles().at(-1)).toBe('The terminal process restarted. 1 session ended.')
  })

  it('takes down and silent notices back when the host recovers', async () => {
    const a = await watching()
    a.event({ seq: 1, type: 'restarted', count: 2 })
    a.event({ seq: 2, type: 'silent', count: 0 })
    a.event({ seq: 3, type: 'down', count: 0 })
    expect(a.titles()).toEqual([expect.stringContaining('restarted'), SILENT, DOWN])
    a.event({ type: 'recovered', seq: 3 })
    expect(a.titles()).toEqual([expect.stringContaining('restarted')])
  })

  it('paints no down or silent notice that a recovery already overtook', async () => {
    let answer!: (state: object) => void
    const late = new Promise<object>((resolve) => (answer = resolve))
    const a = await app({ 'pty:hostState': () => late })
    a.sessions.watchPtyHostNotices()
    bridge.emit('pty:hostEvent', { type: 'recovered', seq: 4 })
    answer({
      notices: [
        { seq: 3, type: 'down', count: 0 },
        { seq: 2, type: 'restarted', count: 1 }
      ],
      recovered: 0
    })
    await settle()
    expect(a.ui.toasts.map((t) => t.title)).toEqual([expect.stringContaining('restarted')])
  })
})

afterEach(() => vi.useRealTimers())
beforeEach(() => {
  delete (window as unknown as { api?: unknown }).api
})
