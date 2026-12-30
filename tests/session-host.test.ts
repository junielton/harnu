// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

/**
 * Tabs shell S-2 — one set of live session terminals, shown by any number of hosts
 * (`lib/session-host.ts`). xterm, the font metrics, the WebGL renderer and the PTY bridge are
 * faked: what is under test is which terminal lives in which host, which PTY each one talks
 * to, and that moving one between hosts never restarts it.
 */

const fakes = vi.hoisted(() => {
  type Cb<T> = (v: T) => void
  class FakeTerminal {
    static all: FakeTerminal[] = []
    element: HTMLElement | undefined
    cols = 80
    rows = 24
    options: Record<string, unknown>
    written: string[] = []
    disposed = false
    refresh = vi.fn()
    focus = vi.fn()
    buffer = { active: { length: 0, baseY: 0, getLine: () => undefined } }
    private dataCbs: Cb<string>[] = []
    private resizeCbs: Cb<{ cols: number; rows: number }>[] = []
    constructor(opts: Record<string, unknown>) {
      this.options = { ...opts }
      FakeTerminal.all.push(this)
    }
    loadAddon(): void {
      // addons are not under test
    }
    open(el: HTMLElement): void {
      this.element = document.createElement('div')
      this.element.className = 'xterm'
      el.appendChild(this.element)
    }
    write(data: string, cb?: () => void): void {
      this.written.push(data)
      cb?.()
    }
    resize(cols: number, rows: number): void {
      if (cols === this.cols && rows === this.rows) return
      this.cols = cols
      this.rows = rows
      for (const cb of this.resizeCbs) cb({ cols, rows })
    }
    onData(cb: Cb<string>): { dispose: () => void } {
      this.dataCbs.push(cb)
      return { dispose: () => {} }
    }
    onResize(cb: Cb<{ cols: number; rows: number }>): { dispose: () => void } {
      this.resizeCbs.push(cb)
      return { dispose: () => {} }
    }
    onTitleChange(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    /** What the operator types into this terminal. */
    type(data: string): void {
      for (const cb of this.dataCbs) cb(data)
    }
    dispose(): void {
      this.disposed = true
      this.element?.remove()
    }
  }
  const dims = (host: HTMLElement): { cols: number; rows: number } => ({
    cols: Number(host.dataset.cols ?? 80),
    rows: Number(host.dataset.rows ?? 24)
  })
  /**
   * The GPU renderer, faked. Releasing it is what makes xterm fall back to its DOM renderer and
   * draw every row at once, so each release records whether the terminal was still on the page.
   */
  const gpu = {
    releasedOnPage: [] as boolean[],
    acquire: vi.fn(
      (_term: unknown, _state: unknown, _deps?: unknown, _onContextLost?: () => void) => true
    ),
    release: vi.fn((state: { term: { element?: HTMLElement } }) => {
      gpu.releasedOnPage.push(state.term.element?.isConnected === true)
    })
  }
  return { FakeTerminal, dims, gpu }
})

vi.mock('@xterm/xterm', () => ({ Terminal: fakes.FakeTerminal }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('../src/renderer/src/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: async () => {},
  measureCells: (host: HTMLElement) => fakes.dims(host),
  measureXtermCells: (host: HTMLElement) => fakes.dims(host)
}))
vi.mock('../src/renderer/src/lib/terminal-gpu-renderer', () => ({
  acquireGpuRenderer: fakes.gpu.acquire,
  releaseGpuRenderer: fakes.gpu.release
}))
vi.mock('../src/renderer/src/lib/terminal-file-links', () => ({
  registerFileLinkProvider: () => () => {}
}))
vi.mock('../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

/** A ResizeObserver jsdom does not have, fired by hand. */
class FakeResizeObserver {
  static all = new Set<FakeResizeObserver>()
  targets = new Set<Element>()
  constructor(private cb: () => void) {
    FakeResizeObserver.all.add(this)
  }
  observe(el: Element): void {
    this.targets.add(el)
  }
  disconnect(): void {
    this.targets.clear()
    FakeResizeObserver.all.delete(this)
  }
  static fire(el: Element): void {
    for (const ro of [...FakeResizeObserver.all]) if (ro.targets.has(el)) ro.cb()
  }
}

type Listener<T> = (v: T) => void

/** The slice of `window.api` the session host uses, recording what it is asked. */
function fakeApi() {
  let n = 0
  const dataSubs = new Map<string, Set<(data: string, seq: number) => void>>()
  const exitSubs = new Map<string, Set<Listener<{ exitCode: number; reason?: string }>>>()
  let hibernated: Listener<{ sessionKey: string }> | null = null
  const sub = <T>(map: Map<string, Set<T>>, id: string, cb: T): (() => void) => {
    if (!map.has(id)) map.set(id, new Set())
    map.get(id)!.add(cb)
    return () => map.get(id)?.delete(cb)
  }
  const api = {
    ptyCreate: vi.fn(async () => `pty-${++n}`),
    onPtyData: (id: string, cb: (data: string, seq: number) => void) => sub(dataSubs, id, cb),
    onPtyExit: (id: string, cb: Listener<{ exitCode: number; reason?: string }>) =>
      sub(exitSubs, id, cb),
    onPtyHibernated: (cb: Listener<{ sessionKey: string }>) => {
      hibernated = cb
      return () => {}
    },
    ptyWrite: vi.fn(),
    ptyResize: vi.fn(),
    ptyTouchFocus: vi.fn(),
    ptySetOnScreen: vi.fn(),
    ptyPauseFlow: vi.fn(),
    ptyResumeFlow: vi.fn(),
    ptyDestroy: vi.fn(),
    ptyRekey: vi.fn(),
    ptyListLive: vi.fn(async () => [] as unknown[]),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    paneScreenSnapshot: vi.fn(),
    paneScreenDetach: vi.fn(),
    shellOpenExternal: vi.fn(),
    explorerResolve: vi.fn(),
    // A folder that goes away asks for the list again; no answer keeps the rows the test made.
    foldersLoad: vi.fn(() => new Promise<never>(() => {})),
    userProjectsList: vi.fn(() => new Promise<never>(() => {})),
    orchestratorListArmed: vi.fn(() => new Promise<never>(() => {}))
  }
  return {
    api,
    /** Main sends output for a PTY. */
    emit(ptyId: string, data: string): void {
      for (const cb of dataSubs.get(ptyId) ?? []) cb(data, 0)
    },
    /** A PTY ended on its own. */
    exit(ptyId: string, evt: { exitCode?: number; endsItsRow?: boolean } = {}): void {
      for (const cb of exitSubs.get(ptyId) ?? []) cb({ exitCode: 0, ...evt })
    },
    /** Main parked a session. */
    park(sessionKey: string): void {
      hibernated?.({ sessionKey })
    }
  }
}

function hostEl(cols: number, rows: number): HTMLDivElement {
  const el = document.createElement('div')
  el.dataset.cols = String(cols)
  el.dataset.rows = String(rows)
  document.body.appendChild(el)
  return el
}

const settle = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The migrate handlers the host registered, to move a row as the store does. */
let migrateHandlers = new Set<(from: string, to: string) => void>()

async function load() {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const host = await import('../src/renderer/src/lib/session-host')
  const sessions = useSessionsStore()
  const at = (id: string) => ({
    sessionId: id,
    projectPath: '/work/acme',
    summary: id,
    firstPrompt: id,
    fullPath: `/home/u/.claude/projects/-work-acme/${id}.jsonl`,
    resumable: true,
    modified: new Date().toISOString()
  })
  sessions.folders.push({
    path: '/work/acme',
    alias: 'acme',
    expanded: false,
    sessions: ['s1', 's2', 's3'].map(at)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  migrateHandlers = new Set()
  const register = sessions.registerMigrateHandler
  sessions.registerMigrateHandler = (fn) => {
    migrateHandlers.add(fn)
    return register(fn)
  }
  host.installSessionHost()
  return { host, sessions }
}

let env: ReturnType<typeof fakeApi>

beforeEach(() => {
  vi.resetModules()
  fakes.FakeTerminal.all = []
  fakes.gpu.releasedOnPage = []
  fakes.gpu.acquire.mockClear()
  fakes.gpu.release.mockClear()
  FakeResizeObserver.all.clear()
  document.body.innerHTML = ''
  env = fakeApi()
  ;(window as unknown as { api: unknown }).api = env.api
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

/** The fake terminal of the n-th PTY created (`pty-n`). */
function termOf(ptyId: string): InstanceType<typeof fakes.FakeTerminal> {
  const n = Number(ptyId.replace('pty-', ''))
  return fakes.FakeTerminal.all[n - 1]
}

describe('session host (AC-5)', () => {
  it('two hosts share the live terminals', async () => {
    const { host } = await load()
    const elA = hostEl(100, 30)
    const elB = hostEl(60, 20)
    host.registerHost('A', elA, { focusRegionId: 'main', primary: true })
    host.registerHost('B', elB, { focusRegionId: 'side' })

    await host.showInHost('A', 's1')
    await host.showInHost('B', 's2')

    // Two sessions on screen at once, each in its own host, each with its own PTY.
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
    const t1 = termOf('pty-1')
    const t2 = termOf('pty-2')
    expect(t1.element?.parentNode).toBe(elA)
    expect(t2.element?.parentNode).toBe(elB)
    expect(host.sessionInHost('A')).toBe('s1')
    expect(host.sessionInHost('B')).toBe('s2')

    // Both keep printing, each only its own output.
    env.emit('pty-1', 'hello from one')
    env.emit('pty-2', 'hello from two')
    expect(t1.written).toContain('hello from one')
    expect(t1.written).not.toContain('hello from two')
    expect(t2.written).toContain('hello from two')

    // Both take typing, each into its own PTY.
    t1.type('a')
    t2.type('b')
    expect(env.api.ptyWrite).toHaveBeenCalledWith('pty-1', 'a')
    expect(env.api.ptyWrite).toHaveBeenCalledWith('pty-2', 'b')

    // Each fits its own host, and a resize of one host refits only its terminal.
    expect([t1.cols, t1.rows]).toEqual([100, 30])
    expect([t2.cols, t2.rows]).toEqual([60, 20])
    elB.dataset.cols = '72'
    FakeResizeObserver.fire(elB)
    await settle(200)
    expect([t2.cols, t2.rows]).toEqual([72, 20])
    expect(env.api.ptyResize).toHaveBeenCalledWith('pty-2', 72, 20)
    expect([t1.cols, t1.rows]).toEqual([100, 30])

    // Moving s1 to the other host restarts nothing, loses no output and repaints it.
    t1.refresh.mockClear()
    env.emit('pty-1', 'before the move')
    await host.showInHost('B', 's1')
    env.emit('pty-1', 'after the move')
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
    expect(t1.disposed).toBe(false)
    expect(t1.element?.parentNode).toBe(elB)
    expect(host.sessionInHost('B')).toBe('s1')
    expect(host.sessionInHost('A')).toBeNull()
    expect(t1.written).toEqual(
      expect.arrayContaining(['hello from one', 'before the move', 'after the move'])
    )
    expect([t1.cols, t1.rows]).toEqual([72, 20])
    await settle(50)
    expect(t1.refresh).toHaveBeenCalled()
    // The session it replaced keeps running, out of the DOM.
    expect(t2.element?.parentNode).toBeNull()
    env.emit('pty-2', 'still running')
    expect(t2.written).toContain('still running')

    // When B shows s2 again, s1 goes back to A, which still wants it.
    await host.showInHost('B', 's2')
    expect(t2.element?.parentNode).toBe(elB)
    expect(t1.element?.parentNode).toBe(elA)
    expect(host.sessionInHost('A')).toBe('s1')
    expect([t1.cols, t1.rows]).toEqual([100, 30])
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
  })

  it('a session two hosts ask for at once gets one process, in the host that asked last', async () => {
    const { host } = await load()
    const elA = hostEl(100, 30)
    const elB = hostEl(60, 20)
    host.registerHost('A', elA, { focusRegionId: 'main', primary: true })
    host.registerHost('B', elB, { focusRegionId: 'side' })

    await Promise.all([host.showInHost('A', 's1'), host.showInHost('B', 's1')])

    expect(env.api.ptyCreate).toHaveBeenCalledTimes(1)
    expect(termOf('pty-1').element?.parentNode).toBe(elB)
    expect(host.sessionInHost('B')).toBe('s1')
    expect(host.sessionInHost('A')).toBeNull()
    // Every host holds at most one terminal.
    expect(elA.querySelectorAll('.xterm')).toHaveLength(0)
    expect(elB.querySelectorAll('.xterm')).toHaveLength(1)
  })

  it('a host that goes away during a create leaves the terminal running and detached', async () => {
    const { host } = await load()
    const elA = hostEl(100, 30)
    const elB = hostEl(60, 20)
    host.registerHost('A', elA, { focusRegionId: 'main', primary: true })
    host.registerHost('B', elB, { focusRegionId: 'side' })

    const pending = host.showInHost('B', 's3')
    host.unregisterHost('B')
    await pending

    const t3 = termOf('pty-1')
    expect(t3.element?.parentNode ?? null).toBeNull()
    expect(t3.disposed).toBe(false)
    expect(host.livePtyIdFor('s3')).toBe('pty-1')
    expect(elA.querySelectorAll('.xterm')).toHaveLength(0)
  })

  it('a host remounted under the same id during a create gets the terminal in its new element', async () => {
    const { host } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const oldEl = hostEl(60, 20)
    host.registerHost('B', oldEl, { focusRegionId: 'side' })

    // The side stack unmounts and mounts again (a quick folder switch) while s3 is starting.
    const first = host.showInHost('B', 's3')
    host.unregisterHost('B')
    oldEl.remove()
    const newEl = hostEl(60, 20)
    host.registerHost('B', newEl, { focusRegionId: 'side' })
    const again = host.showInHost('B', 's3')
    await Promise.all([first, again])

    expect(env.api.ptyCreate).toHaveBeenCalledTimes(1)
    const t3 = termOf('pty-1')
    expect(t3.element?.parentNode).toBe(newEl)
    expect(oldEl.querySelectorAll('.xterm')).toHaveLength(0)
    // It refits to the new element and watches it for resizes.
    newEl.dataset.cols = '72'
    FakeResizeObserver.fire(newEl)
    await settle(200)
    expect([t3.cols, t3.rows]).toEqual([72, 20])
  })
})

describe('a session opened to the side (AC-6)', () => {
  /** Mount a side `claude` pane for `sessionId`, the way `HelperStack` does. */
  async function mountSidePane(sessionId: string) {
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const HelperPane = (await import('../src/renderer/src/components/HelperPane.vue')).default
    const pane = { id: 'h-side', type: 'claude' as const, cwd: '/work/acme', ratio: 0, sessionId }
    const wrapper = mount(HelperPane, {
      props: { pane, worktreePath: '/work/acme' },
      global: { plugins: [i18n] },
      attachTo: document.body
    })
    await settle(20)
    return wrapper
  }

  it('side session has its session key', async () => {
    const { host, sessions } = await load()
    const { livePtyIdOf } = await import('../src/renderer/src/lib/live-pty-resolver')
    const main = hostEl(100, 30)
    host.registerHost('main', main, { focusRegionId: 'main', primary: true })
    await host.showInHost('main', 's1')

    const wrapper = await mountSidePane('s2')

    // It is spawned as the session itself: resumed, under its own session key.
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
    const spec = env.api.ptyCreate.mock.calls[1][0] as Record<string, unknown>
    expect(spec).toMatchObject({ kind: 'claude-resume', claudeSessionId: 's2', sessionKey: 's2' })
    const side = termOf('pty-2')
    expect(wrapper.element.contains(side.element!)).toBe(true)

    // Messaged like any other: the delivery path finds its PTY by session key.
    expect(host.livePtyIdFor('s2')).toBe('pty-2')
    expect(livePtyIdOf('s2')).toBe('pty-2')

    // Never resumed twice: asking for it in the main pane reuses the same process.
    await host.showInHost('main', 's2')
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
    await host.showInHost('main', 's1')
    expect(wrapper.element.contains(side.element!)).toBe(true)

    // Parked like any other: main parks it, its terminal goes, the row says so.
    env.park('s2')
    expect(env.api.ptyDestroy).toHaveBeenCalledWith('pty-2')
    expect(host.livePtyIdFor('s2')).toBeNull()
    expect(sessions.findSessionById('s2')?.hibernated).toBe(true)
    wrapper.unmount()
  })

  it('a side session is re-adopted after a reload, not resumed again', async () => {
    env.api.ptyListLive.mockResolvedValue([
      { sessionKey: 's2', ptyId: 'pty-7', cols: 60, rows: 20 }
    ])
    env.api.ptyReplay.mockResolvedValue({ data: 'earlier output', seq: 3 })
    const { host } = await load()

    const wrapper = await mountSidePane('s2')

    expect(env.api.ptyCreate).not.toHaveBeenCalled()
    expect(env.api.ptyReplay).toHaveBeenCalledWith('pty-7')
    expect(host.livePtyIdFor('s2')).toBe('pty-7')
    const adopted = fakes.FakeTerminal.all.find((t) => t.written.includes('earlier output'))
    expect(adopted && wrapper.element.contains(adopted.element!)).toBe(true)
    wrapper.unmount()
  })
})

describe('the sessions on screen reach main (AC-7)', () => {
  it('tells main what every host shows, before a create can trigger a park', async () => {
    const { host } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    host.registerHost('B', hostEl(60, 20), { focusRegionId: 'side' })

    await host.showInHost('A', 's1')
    await host.showInHost('B', 's2')
    const sent = env.api.ptySetOnScreen.mock.calls.map((c) => c[0] as string[])
    expect(sent.at(-1)).toEqual(['s1', 's2'])

    // The set naming s2 went out before s2's create (the create's cap check reads it).
    const firstWithS2 = sent.findIndex((keys) => keys.includes('s2'))
    const createS2 = env.api.ptyCreate.mock.calls.findIndex(
      (c) => (c[0] as { sessionKey?: string }).sessionKey === 's2'
    )
    expect(env.api.ptySetOnScreen.mock.invocationCallOrder[firstWithS2]).toBeLessThan(
      env.api.ptyCreate.mock.invocationCallOrder[createS2]
    )

    // A host that moves on or goes away takes its session off screen.
    await host.showInHost('B', 's3')
    expect(env.api.ptySetOnScreen.mock.calls.at(-1)?.[0]).toEqual(['s1', 's3'])
    host.unregisterHost('B')
    expect(env.api.ptySetOnScreen.mock.calls.at(-1)?.[0]).toEqual(['s1'])
  })
})

describe('leaving a terminal (BUG-337)', () => {
  it('takes it off the page before dropping WebGL, however it leaves', async () => {
    const { host } = await load()
    const elA = hostEl(100, 30)
    host.registerHost('A', elA, { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')

    await host.showInHost('A', 's2') // another session takes the host
    await host.showInHost('A', null) // the host shows nothing
    await host.showInHost('A', 's1')
    host.unregisterHost('A') // the host goes away (a Folder View replaces it)
    host.registerHost('A', elA, { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true }) // remount

    expect(fakes.gpu.releasedOnPage).toEqual([false, false, false, false])
  })
})

describe('coming back to a terminal (BUG-337)', () => {
  /** s1 shown in host A (100x30), with a second host B (60x20) to move it to. */
  async function shown() {
    const { host } = await load()
    const elA = hostEl(100, 30)
    const elB = hostEl(60, 20)
    host.registerHost('A', elA, { focusRegionId: 'main', primary: true })
    host.registerHost('B', elB, { focusRegionId: 'side' })
    await host.showInHost('A', 's1')
    return { host, elA, elB, t: termOf('pty-1') }
  }

  it('takes WebGL again, on the page, and fits the host it lands in', async () => {
    const { host, elA, t } = await shown()
    await host.showInHost('A', null)
    elA.dataset.cols = '72'
    fakes.gpu.acquire.mockClear()
    let onPage: boolean | undefined
    fakes.gpu.acquire.mockImplementationOnce(() => {
      onPage = t.element?.isConnected
      return true
    })

    await host.showInHost('A', 's1')

    expect(fakes.gpu.acquire).toHaveBeenCalledTimes(1)
    expect(onPage).toBe(true)
    expect([t.cols, t.rows]).toEqual([72, 30])
    expect(env.api.ptyResize).toHaveBeenLastCalledWith('pty-1', 72, 30)
  })

  it('refits the grid when WebGL is lost while it is on the page', async () => {
    const { host, elA, t } = await shown()
    await host.showInHost('A', null)
    await host.showInHost('A', 's1')
    const onContextLost = fakes.gpu.acquire.mock.calls.at(-1)?.[3]
    elA.dataset.cols = '90' // the DOM renderer's cells are a different size

    onContextLost?.()

    expect([t.cols, t.rows]).toEqual([90, 30])
    expect(env.api.ptyResize).toHaveBeenLastCalledWith('pty-1', 90, 30)
  })

  it('makes the DOM renderer measure again before fitting, when WebGL is refused', async () => {
    const { host, t } = await shown()
    // Built off the page, xterm's DOM renderer holds a whole cell of letter spacing until an
    // option is set again on the page. A move between hosts fits the grid in the same task.
    const themeSetOnPage = vi.fn<(onPage: boolean) => void>()
    Object.defineProperty(t.options, 'theme', {
      configurable: true,
      get: () => undefined,
      set: () => themeSetOnPage(t.element?.isConnected === true)
    })
    env.api.ptyResize.mockClear()
    fakes.gpu.acquire.mockReturnValueOnce(false)

    await host.showInHost('B', 's1')

    expect(themeSetOnPage).toHaveBeenCalledWith(true)
    expect(themeSetOnPage.mock.invocationCallOrder[0]).toBeLessThan(
      env.api.ptyResize.mock.invocationCallOrder[0]
    )
  })
})

describe('a row that goes away while it starts (T545 F5)', () => {
  /** Main answers a launch only when the test says so. */
  function holdLaunches(): Array<{ done: (ptyId: string) => void; fail: (e: Error) => void }> {
    const held: ReturnType<typeof holdLaunches> = []
    env.api.ptyCreate.mockImplementation(
      () => new Promise<string>((done, fail) => held.push({ done, fail }))
    )
    return held
  }
  async function starting(provider?: string) {
    const { host, sessions } = await load()
    const el = hostEl(100, 30)
    host.registerHost('A', el, { focusRegionId: 'main', primary: true })
    const id = sessions.createNewSession(
      '/work/acme',
      undefined,
      undefined,
      provider ? { provider } : undefined
    )!
    const held = holdLaunches()
    const shown = host.showInHost('A', id)
    await vi.waitFor(() => expect(held).toHaveLength(1))
    return { host, sessions, el, id, held, shown }
  }
  const nothingLeft = (host: Awaited<ReturnType<typeof load>>['host'], el: HTMLElement): void => {
    expect(host.sessionInHost('A')).toBeNull()
    expect(el.querySelectorAll('.xterm')).toHaveLength(0)
    expect(fakes.FakeTerminal.all.every((t) => t.disposed)).toBe(true)
  }

  for (const provider of [undefined, 'copilot', 'antigravity', 'codex']) {
    it(`${provider ?? 'claude'}: closed or dismissed, its process is stopped as soon as it is there`, async () => {
      const { host, sessions, el, id, held, shown } = await starting(provider)
      sessions.closeSession(id)
      held[0].done('pty-9')
      await shown
      expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-9']])
      expect(host.livePtyIdFor(id)).toBeNull()
      nothingLeft(host, el)
    })
  }

  it('its folder removed: the same', async () => {
    const { host, sessions, el, id, held, shown } = await starting('codex')
    sessions.onFolderRemoved({ path: '/work/acme' })
    held[0].done('pty-9')
    await shown
    expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-9']])
    expect(host.livePtyIdFor(id)).toBeNull()
    nothingLeft(host, el)
  })

  /** The next model load answers with these folders, as after a change on disk. */
  function onDisk(folders: Array<{ path: string; sessions?: string[] }>): void {
    env.api.foldersLoad.mockResolvedValue(
      folders.map(({ path, sessions = [] }) => ({
        path,
        alias: path.split('/').at(-1),
        sessions: sessions.map((id) => ({
          sessionId: id,
          projectPath: path,
          summary: id,
          firstPrompt: id,
          fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
          created: '2026-12-29T10:00:00.000Z',
          modified: '2026-12-29T10:00:00.000Z'
        }))
      })) as never
    )
    env.api.userProjectsList.mockResolvedValue({ projects: [], hiddenPaths: [] } as never)
    env.api.orchestratorListArmed.mockResolvedValue([] as never)
  }

  // A worktree removed outside Harnu: no event names it, the next list just lacks it.
  for (const provider of [undefined, 'copilot', 'antigravity', 'codex']) {
    it(`${provider ?? 'claude'}: its folder is gone at a reload: the same`, async () => {
      const { host, sessions, el, id, held, shown } = await starting(provider)
      onDisk([{ path: '/work/other' }])
      await sessions.reloadModel()
      expect(sessions.findSessionById(id)).toBeFalsy()
      held[0].done('pty-9')
      await shown
      expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-9']])
      expect(host.livePtyIdFor(id)).toBeNull()
      nothingLeft(host, el)
    })
  }

  it('a reload that still has its folder leaves it alone', async () => {
    const { host, sessions, id, held, shown } = await starting('codex')
    onDisk([{ path: '/work/acme' }])
    await sessions.reloadModel()
    held[0].done('pty-9')
    await shown
    expect(host.livePtyIdFor(id)).toBe('pty-9')
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('a row that a reload moves to another folder keeps its terminal', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const held = holdLaunches()
    const shown = host.showInHost('A', 's1')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    onDisk([{ path: '/work/acme-wt', sessions: ['s1'] }])
    await sessions.reloadModel()
    expect(sessions.folders.map((f) => f.path)).toEqual(['/work/acme-wt'])
    held[0].done('pty-9')
    await shown
    expect(host.livePtyIdFor('s1')).toBe('pty-9')
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('a row that becomes its real one in a reload keeps its terminal under that id', async () => {
    const { host, sessions, id, held, shown } = await starting('codex')
    const { bindIdentity } = await import('../src/renderer/src/lib/identity-claims')
    bindIdentity(id, 'thr-1')
    onDisk([{ path: '/work/acme', sessions: ['thr-1'] }])
    await sessions.reloadModel()
    expect(sessions.findSessionById(id)).toBeFalsy()
    held[0].done('pty-9')
    await shown
    expect(host.livePtyIdFor('thr-1')).toBe('pty-9')
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('a session that runs is left as it was when a reload lacks its folder', async () => {
    const { sessions, id, held, shown } = await starting('codex')
    held[0].done('pty-9')
    await shown
    onDisk([{ path: '/work/other' }])
    await sessions.reloadModel()
    expect(sessions.findSessionById(id)).toBeFalsy()
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('a folder that is removed leaves a session that runs as it was', async () => {
    const { sessions, id, held, shown } = await starting('codex')
    held[0].done('pty-9')
    await shown
    sessions.onFolderRemoved({ path: '/work/acme' })
    expect(sessions.findSessionById(id)).toBeFalsy()
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('closed before anything was launched: nothing is launched', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const id = sessions.createNewSession('/work/acme')!
    const shown = host.showInHost('A', id)
    sessions.closeSession(id)
    await shown
    expect(env.api.ptyCreate).not.toHaveBeenCalled()
  })

  it('a launch that fails after the row went away says nothing', async () => {
    const { sessions, id, held, shown } = await starting('codex')
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    sessions.closeSession(id)
    held[0].fail(new Error('no server'))
    await shown
    expect(useUiStore().toasts).toEqual([])
  })

  it('a background start is stopped too', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const held = holdLaunches()
    const res = sessions.dispatchCardSession('/work/acme', 'do it', undefined, {
      select: false,
      provider: 'codex'
    })
    const id = res.ok ? res.sessionId : ''
    sessions.enqueueAgentBoot(id)
    await vi.waitFor(() => expect(held).toHaveLength(1))
    sessions.closeSession(id)
    held[0].done('pty-9')
    await vi.waitFor(() => expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-9']]))
    expect(host.livePtyIdFor(id)).toBeNull()
  })

  it('archived and opened again while it starts: one process, the new one, after the old is gone', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const held = holdLaunches()
    const first = host.showInHost('A', 's1')
    await vi.waitFor(() => expect(held).toHaveLength(1))
    ;(window.api as unknown as Record<string, unknown>).archiveSet = vi.fn(async () => {})
    sessions.archiveSession('s1')
    const again = host.showInHost('A', 's1')
    await settle(5)
    expect(held).toHaveLength(1)
    held[0].done('pty-old')
    await vi.waitFor(() => expect(held).toHaveLength(2))
    expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-old']])
    held[1].done('pty-new')
    await Promise.all([first, again])
    expect(host.livePtyIdFor('s1')).toBe('pty-new')
    expect(host.sessionInHost('A')).toBe('s1')
    expect(env.api.ptyDestroy).toHaveBeenCalledTimes(1)
  })

  it('restarted while it starts: one process, the new one', async () => {
    const { host, sessions, id, held, shown } = await starting('codex')
    sessions.reloadSession(id)
    held[0].done('pty-old')
    await vi.waitFor(() => expect(held).toHaveLength(2))
    held[1].done('pty-new')
    await shown
    await vi.waitFor(() => expect(host.livePtyIdFor(id)).toBe('pty-new'))
    expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-old']])
  })

  it('a row that takes its real id while it starts keeps its terminal under that id', async () => {
    const { host, sessions, id, held, shown } = await starting()
    const row = sessions.findSessionById(id)!
    const migrate = [...migrateHandlers]
    row.sessionId = 'real-1'
    for (const fn of migrate) fn(id, 'real-1')
    held[0].done('pty-9')
    await shown
    expect(host.livePtyIdFor('real-1')).toBe('pty-9')
    expect(host.livePtyIdFor(id)).toBeNull()
    expect(host.sessionInHost('A')).toBe('real-1')
    expect(env.api.ptyRekey).toHaveBeenCalledWith(id, 'real-1')
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })
})

describe('a session that ends after its row took another id (T545 F5)', () => {
  /** A session opened as `s1`, whose row is `real-1` by now, as after `/new` in Codex. */
  async function moved() {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(80, 24), { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')
    const row = sessions.findSessionById('s1')!
    row.sessionId = 'real-1'
    for (const fn of [...migrateHandlers]) fn('s1', 'real-1')
    // The conversation it left has a row of its own.
    sessions.folders[0].sessions.push({ ...row, sessionId: 's1', taskState: undefined })
    sessions.applyTaskState('real-1', 'working')
    return (id: string) => sessions.findSessionById(id)!.taskState
  }

  it('of a client without hooks: the row it has now ends, not the one it left', async () => {
    const stateOf = await moved()
    env.exit('pty-1', { endsItsRow: true })
    expect([stateOf('real-1'), stateOf('s1')]).toEqual(['completed', undefined])
  })

  it('of a client with hooks: its hooks say so, and the row it has now is left to them', async () => {
    const stateOf = await moved()
    env.exit('pty-1')
    expect(stateOf('real-1')).toBe('working')
  })
})

// `/resume` in one terminal of a conversation another one had: both rows become that one.
describe('two terminals whose rows become the same conversation (T545 F5)', () => {
  const move = (from: string, to: string): void => {
    for (const fn of [...migrateHandlers]) fn(from, to)
  }
  /** `s1` (pty-1) in host A and `s2` (pty-2) in host B. */
  async function two() {
    const { host, sessions } = await load()
    const a = hostEl(80, 24)
    const b = hostEl(80, 24)
    host.registerHost('A', a, { focusRegionId: 'main', primary: true })
    host.registerHost('B', b, { focusRegionId: 'side' })
    await host.showInHost('A', 's1')
    await host.showInHost('B', 's2')
    const terminalsIn = (el: HTMLElement): string[] =>
      [...el.querySelectorAll('.xterm')].map(
        (x) => `pty-${fakes.FakeTerminal.all.findIndex((t) => t.element === x) + 1}`
      )
    return { host, sessions, terminalsIn, a, b }
  }

  it.each([
    ['the running one was there first', ['s2', 's1']],
    ['the ended one was there first', ['s1', 's2']]
  ])('one ended: the running one is kept, when %s', async (_, order) => {
    const { host, sessions, terminalsIn, a, b } = await two()
    env.exit('pty-1')
    for (const row of order) move(row, 'both')
    // Host B asked last, so it has the terminal; the ended one is gone from the page.
    expect(terminalsIn(b)).toEqual(['pty-2'])
    expect(terminalsIn(a)).toEqual([])
    expect(termOf('pty-1').disposed).toBe(true)
    expect(termOf('pty-2').disposed).toBe(false)
    expect(sessions.isSessionLive('both')).toBe(true)
    // Nothing in main moves the ended one's key over the running one's.
    expect(env.api.ptyRekey.mock.calls).toContainEqual(['s2', 'both'])
    if (order[0] === 's2') expect(env.api.ptyRekey.mock.calls).toHaveLength(1)
    // What is typed goes to the running one, and closing the row ends it.
    expect(host.sessionInHost('B')).toBe('both')
    sessions.closeSession('both')
    expect(env.api.ptyDestroy.mock.calls.flat()).toContain('pty-2')
  })

  it('the host that showed the ended one shows the running one', async () => {
    const { host, sessions, terminalsIn, a } = await two()
    await host.showInHost('B', null)
    env.exit('pty-1')
    move('s2', 'both')
    move('s1', 'both')
    expect(terminalsIn(a)).toEqual(['pty-2'])
    expect(sessions.isSessionLive('both')).toBe(true)
  })

  it('both ended: one of them stays, and the other is let go', async () => {
    const { host, terminalsIn, a, b } = await two()
    env.exit('pty-1')
    env.exit('pty-2')
    move('s1', 'both')
    move('s2', 'both')
    expect(termOf('pty-1').disposed).toBe(true)
    expect(termOf('pty-2').disposed).toBe(false)
    expect(terminalsIn(a)).toEqual([])
    expect(terminalsIn(b)).toEqual(['pty-2'])
    expect(host.sessionInHost('B')).toBe('both')
  })

  it('the group that shows the ended one shows the moved one at once', async () => {
    const { host, terminalsIn, a } = await two()
    await host.showInHost('B', null)
    env.exit('pty-1')
    move('s1', 'both')
    move('s2', 'both')
    expect(terminalsIn(a)).toEqual(['pty-2'])
    expect(host.sessionInHost('A')).toBe('both')
  })

  it('both run: neither is ended by the move', async () => {
    const { b, terminalsIn } = await two()
    move('s1', 'both')
    move('s2', 'both')
    expect([termOf('pty-1').disposed, termOf('pty-2').disposed]).toEqual([false, false])
    expect(terminalsIn(b)).toEqual(['pty-2'])
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('in every other case the terminal moves as it did, ended or not', async () => {
    const { host, terminalsIn, a, b } = await two()
    env.exit('pty-1')
    move('s1', 'real-1')
    move('s2', 'real-2')
    expect(env.api.ptyRekey.mock.calls).toEqual([
      ['s1', 'real-1'],
      ['s2', 'real-2']
    ])
    expect([host.sessionInHost('A'), host.sessionInHost('B')]).toEqual(['real-1', 'real-2'])
    expect(terminalsIn(a)).toEqual(['pty-1'])
    expect(terminalsIn(b)).toEqual(['pty-2'])
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })
})

describe('an ended row of another client, opened again (T545 F5)', () => {
  const PROMPT = 'migrate the database'
  type Agent = { provider: string; prompt?: string; resumeNativeId?: string }
  const launches = (): Agent[] =>
    (env.api.ptyCreate.mock.calls as unknown as Array<[{ agent: Agent }]>).map(([o]) => o.agent)
  async function dispatched(provider: string) {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const res = sessions.dispatchCardSession('/work/acme', PROMPT, undefined, {
      select: false,
      provider
    })
    const id = res.ok ? res.sessionId : ''
    const row = sessions.findSessionById(id)!
    /** The launch of `open` waits; `during` runs meanwhile, then the row is restarted. */
    const restartWhileStarting = async (during: () => void, end: 'opens' | 'fails') => {
      let settleFirst = (): void => {}
      env.api.ptyCreate.mockImplementationOnce(
        () =>
          new Promise<string>((done, fail) => {
            settleFirst = () => (end === 'opens' ? done('pty-old') : fail(new Error('no terminal')))
          })
      )
      const shown = host.showInHost('A', id)
      await vi.waitFor(() => expect(launches()).toHaveLength(1))
      during()
      sessions.reloadSession(id)
      settleFirst()
      await shown
      await vi.waitFor(() => expect(launches()).toHaveLength(2))
    }
    return { host, row, open: () => host.showInHost('A', id), restartWhileStarting }
  }

  // No client was probed in this file: what the row knows is all there is.
  it('resumes the session its client named, and the first prompt runs once', async () => {
    const { host, row, open } = await dispatched('codex')
    await open()
    expect(launches()).toMatchObject([{ provider: 'codex', prompt: PROMPT }])
    Object.assign(row, { boundNativeId: 'thr-1', idFromClient: true })
    env.exit('pty-1')
    await host.showInHost('A', null)
    await open()
    expect(launches()[1]).toEqual({ provider: 'codex', resumeNativeId: 'thr-1' })
  })

  it('with no id to resume, starts afresh without the prompt', async () => {
    const { host, open } = await dispatched('antigravity')
    await open()
    env.exit('pty-1')
    await host.showInHost('A', null)
    await open()
    expect(launches()[1]).toEqual({ provider: 'antigravity' })
  })

  // Codex names the session before its terminal is there.
  it('a launch bound to its session whose terminal never opened: the next one resumes it, with the prompt', async () => {
    const { host, row, open } = await dispatched('codex')
    env.api.ptyCreate.mockImplementationOnce(async () => {
      Object.assign(row, { boundNativeId: 'thr-1', idFromClient: true })
      throw new Error('no terminal')
    })
    await open()
    await host.showInHost('A', null)
    await open()
    expect(launches()[1]).toEqual({ provider: 'codex', resumeNativeId: 'thr-1', prompt: PROMPT })
    env.exit('pty-1')
    await host.showInHost('A', null)
    await open()
    expect(launches()[2]).toEqual({ provider: 'codex', resumeNativeId: 'thr-1' })
  })

  it('restarted while it starts, and its terminal did open: the prompt is sent once', async () => {
    const { row, restartWhileStarting } = await dispatched('codex')
    await restartWhileStarting(
      () => Object.assign(row, { boundNativeId: 'thr-1', idFromClient: true }),
      'opens'
    )
    expect(launches()).toEqual([
      { provider: 'codex', prompt: PROMPT },
      { provider: 'codex', resumeNativeId: 'thr-1' }
    ])
  })

  it('the same with no id yet: the prompt is sent once', async () => {
    const { restartWhileStarting } = await dispatched('antigravity')
    await restartWhileStarting(() => {}, 'opens')
    expect(launches()).toEqual([
      { provider: 'antigravity', prompt: PROMPT },
      { provider: 'antigravity' }
    ])
  })

  it('restarted while it starts, and no terminal opened: the new one has the prompt', async () => {
    const { row, restartWhileStarting } = await dispatched('codex')
    await restartWhileStarting(
      () => Object.assign(row, { boundNativeId: 'thr-1', idFromClient: true }),
      'fails'
    )
    expect(launches()[1]).toEqual({ provider: 'codex', resumeNativeId: 'thr-1', prompt: PROMPT })
  })

  it('a launch that failed sent nothing, so the prompt goes with the next one', async () => {
    env.api.ptyCreate.mockRejectedValueOnce(new Error('no server'))
    const { host, open } = await dispatched('codex')
    await open()
    await host.showInHost('A', null)
    await open()
    expect(launches()[1]).toMatchObject({ provider: 'codex', prompt: PROMPT })
  })
})
