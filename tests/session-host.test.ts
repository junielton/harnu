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
  const exitSubs = new Map<
    string,
    Set<Listener<{ exitCode: number; reason?: string; hostRestart?: boolean }>>
  >()
  let hibernated: Listener<{ sessionKey: string; ptyId?: string }> | null = null
  const sub = <T>(map: Map<string, Set<T>>, id: string, cb: T): (() => void) => {
    if (!map.has(id)) map.set(id, new Set())
    map.get(id)!.add(cb)
    return () => map.get(id)?.delete(cb)
  }
  const api = {
    ptyCreate: vi.fn(async () => `pty-${++n}`),
    onPtyData: (id: string, cb: (data: string, seq: number) => void) => sub(dataSubs, id, cb),
    onPtyExit: (
      id: string,
      cb: Listener<{ exitCode: number; reason?: string; hostRestart?: boolean }>
    ) => sub(exitSubs, id, cb),
    onPtyHibernated: (cb: Listener<{ sessionKey: string; ptyId?: string }>) => {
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
    explorerResolve: vi.fn()
  }
  return {
    api,
    /** Main sends output for a PTY. */
    emit(ptyId: string, data: string, seq = 0): void {
      for (const cb of dataSubs.get(ptyId) ?? []) cb(data, seq)
    },
    /** Main says a PTY ended. */
    exit(ptyId: string, evt: { exitCode: number; reason?: string; hostRestart?: boolean }): void {
      for (const cb of exitSubs.get(ptyId) ?? []) cb(evt)
    },
    /** Main parked a session. */
    park(sessionKey: string): void {
      hibernated?.({ sessionKey })
    },
    /** Main parked the terminal `ptyId` of a session. */
    parkPty(sessionKey: string, ptyId: string): void {
      hibernated?.({ sessionKey, ptyId })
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
    const { host, sessions } = await load()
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
    expect(env.api.ptyWrite).toHaveBeenCalledWith('pty-1', 'a', true)
    expect(env.api.ptyWrite).toHaveBeenCalledWith('pty-2', 'b', true)
    // A write of the app's own (a dropped file's path) is no keystroke: it carries no flag.
    sessions.injectPathIntoSession('s1', '/work/acme/a.txt')
    expect(env.api.ptyWrite).toHaveBeenLastCalledWith('pty-1', '/work/acme/a.txt ')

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

describe('an exit while a re-adopted terminal waits for its replay', () => {
  it('an exit during a pending replay prints after the queued output', async () => {
    const { host } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    let answer: (replay: { data: string; seq: number }) => void = () => {}
    env.api.ptyListLive.mockResolvedValueOnce([
      { sessionKey: 's1', ptyId: 'pty-live', cols: 80, rows: 24 }
    ])
    env.api.ptyReplay.mockImplementationOnce(
      () => new Promise<{ data: string; seq: number }>((resolve) => (answer = resolve))
    )
    const readopted = host.ensureReadopted()
    await vi.waitFor(() => expect(env.api.ptyReplay).toHaveBeenCalled())

    // Output and the exit both arrive while the replay is in flight.
    env.emit('pty-live', 'queued output\r\n', 20)
    env.exit('pty-live', { exitCode: 0, reason: 'natural' })
    answer({ data: 'scrollback\r\n', seq: 10 })
    await readopted

    const written = fakes.FakeTerminal.all[0]!.written
    expect(written.slice(0, 2)).toEqual(['scrollback\r\n', 'queued output\r\n'])
    expect(written.at(-1)).toContain('[session ended]')
    expect(written.filter((chunk) => chunk.includes('[session ended]'))).toHaveLength(1)
  })

  it('a late chunk below the replay offset is dropped, one above it is written', async () => {
    const { host } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    env.api.ptyListLive.mockResolvedValueOnce([
      { sessionKey: 's1', ptyId: 'pty-live', cols: 80, rows: 24 }
    ])
    env.api.ptyReplay.mockResolvedValueOnce({ data: 'scrollback\r\n', seq: 10 })
    await host.ensureReadopted()

    // The data port is not ordered with the replay's reply: a chunk the replay already holds can still
    // arrive after the queue drained, and must not be painted twice.
    env.emit('pty-live', 'inside the replay\r\n', 10)
    env.emit('pty-live', 'older still\r\n', 4)
    env.emit('pty-live', 'after the replay\r\n', 30)
    const written = fakes.FakeTerminal.all[0]!.written
    expect(written).toContain('after the replay\r\n')
    expect(written).not.toContain('inside the replay\r\n')
    expect(written).not.toContain('older still\r\n')
  })

  it('a late park of an older terminal leaves the one woken since', async () => {
    const { host } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')
    const t = termOf('pty-1')
    env.parkPty('s1', 'pty-old')
    expect(t.disposed).toBe(false)
    env.parkPty('s1', 'pty-1')
    expect(t.disposed).toBe(true)
  })
})
