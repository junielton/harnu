// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { BOOT_EXIT_FALLBACK_MS } from '../src/renderer/src/lib/boot-light'

/**
 * Tabs shell S-2 — one set of live session terminals, shown by any number of hosts
 * (`lib/session-host.ts`). xterm, the font metrics, the WebGL renderer and the PTY bridge are
 * faked: what is under test is which terminal lives in which host, which PTY each one talks
 * to, and that moving one between hosts never restarts it.
 */
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import { codexClientInfoForTests } from './helpers/client-infos'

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
    private renderCbs = new Set<() => void>()
    onRender(cb: () => void): { dispose: () => void } {
      this.renderCbs.add(cb)
      return { dispose: () => this.renderCbs.delete(cb) }
    }
    get renderListeners(): number {
      return this.renderCbs.size
    }
    /** xterm draws: its screen is as tall as its rows, `rowHeight` each. */
    draw(rowHeight: number): void {
      let screen = this.element!.querySelector<HTMLElement>('.xterm-screen')
      if (!screen) {
        screen = this.element!.appendChild(document.createElement('div'))
        screen.className = 'xterm-screen'
      }
      screen.style.height = `${rowHeight * this.rows}px`
      for (const cb of [...this.renderCbs]) cb()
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
    tabLayoutsGet: vi.fn(async () => null),
    tabLayoutsSet: vi.fn(async () => {}),
    onTabLayoutsRemoved: () => () => {},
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
    ptyCancelCreate: vi.fn(),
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
    emit(ptyId: string, data: string, seq = 0): void {
      for (const cb of dataSubs.get(ptyId) ?? []) cb(data, seq)
    },
    /** Main says a PTY ended; by default, on its own. */
    exit(
      ptyId: string,
      evt: {
        exitCode?: number
        reason?: string
        hostRestart?: boolean
      } = {}
    ): void {
      for (const cb of exitSubs.get(ptyId) ?? []) cb({ exitCode: 0, ...evt })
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

/** A disk session of the folder under test. */
const at = (id: string) => ({
  sessionId: id,
  projectPath: '/work/acme',
  summary: id,
  firstPrompt: id,
  fullPath: `/home/u/.claude/projects/-work-acme/${id}.jsonl`,
  resumable: true,
  modified: new Date().toISOString()
})

/** The migrate handlers the host registered, to move a row as the store does. */
let migrateHandlers = new Set<(from: string, to: string) => void>()

async function load() {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const host = await import('../src/renderer/src/lib/session-host')
  const sessions = useSessionsStore()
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

describe('who a session belongs to (T545 stp-11)', () => {
  // A walk, a comment or a message opens it again without a click. Nothing in the window says who started it.
  it('a row that names nobody is never said to be an agent’s, also when it is woken', async () => {
    const { host, sessions } = await load()
    const main = hostEl(100, 30)
    host.registerHost('main', main, { focusRegionId: 'main', primary: true })
    await host.showInHost('main', 's1')
    sessions.enqueueSessionWake('s2')
    await settle(50)
    const spawns = env.api.ptyCreate.mock.calls as unknown as Array<[Record<string, unknown>]>
    expect(spawns.map(([o]) => [o.sessionKey, o.wakeGesture, o.spawnedBy])).toEqual([
      ['s1', 'select', 'operator'],
      ['s2', 'peer-message', 'operator']
    ])
  })
})

describe('the ticket of a start main asked for (T545 stp-11)', () => {
  const codex = (agentStart?: string) => ({
    provider: 'codex',
    ...(agentStart ? { agentStart } : {})
  })
  const spawns = (): unknown[][] =>
    (env.api.ptyCreate.mock.calls as unknown as Array<[Record<string, unknown>]>).map(([o]) => [
      o.sessionKey,
      o.agentStart
    ])
  /** `selected`: the operator looks at a session of theirs when the agent asks. */
  async function asked(selected: boolean, ids: string[], main = (): void => {}) {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    if (selected) {
      sessions.select('s1')
      await host.showInHost('A', 's1')
      env.api.ptyCreate.mockClear()
    }
    main()
    for (const id of ids) {
      const row = { folderPath: '/work/acme', syntheticId: id, correlationId: `c-${id}` }
      sessions.insertAgentSession(row as never, 'go', undefined, codex(`ticket-${id}`))
    }
    return { host, sessions }
  }

  it('goes with the queued start of its own row, and with nothing after it', async () => {
    const { host, sessions } = await asked(true, ['a', 'b'])
    await vi.waitFor(() => expect(spawns()).toHaveLength(2))
    expect(spawns()).toEqual([
      ['a', 'ticket-a'],
      ['b', 'ticket-b']
    ])
    sessions.reloadSession('a')
    await host.showInHost('A', 'a')
    expect(spawns()[2]).toEqual(['a', undefined])
    // No part of the row holds it.
    expect(JSON.stringify(sessions.allSessions)).not.toContain('ticket-')
  })

  it('a click that comes first starts the row without it', async () => {
    let first = (_ptyId: string): void => {}
    const { host } = await asked(true, ['first', 'a'], () =>
      env.api.ptyCreate.mockImplementationOnce(() => new Promise<string>((done) => (first = done)))
    )
    await vi.waitFor(() => expect(spawns()).toEqual([['first', 'ticket-first']]))
    await host.showInHost('A', 'a')
    first('pty-first')
    await settle(20)
    expect(spawns().slice(1)).toEqual([['a', undefined]])
  })

  it('a click that fails takes it from the queued start as well', async () => {
    let first = (_ptyId: string): void => {}
    const { host } = await asked(true, ['first', 'a'], () =>
      env.api.ptyCreate.mockImplementationOnce(() => new Promise<string>((done) => (first = done)))
    )
    await vi.waitFor(() => expect(spawns()).toHaveLength(1))
    env.api.ptyCreate.mockRejectedValueOnce(new Error('not trusted'))
    await host.showInHost('A', 'a')
    await host.showInHost('A', 's1')
    first('pty-first')
    await vi.waitFor(() => expect(spawns().filter(([id]) => id === 'a')).toHaveLength(2))
    expect(spawns().filter(([id]) => id === 'a')).toEqual([
      ['a', undefined],
      ['a', undefined]
    ])
  })

  it('a row put on screen as it was made has it, whichever of the two starts it', async () => {
    const queued = await asked(false, ['a'])
    expect(queued.sessions.selectedId).toBe('a')
    await settle(20)
    expect(spawns()).toEqual([['a', 'ticket-a']])
  })

  it('so has one the screen starts while the queue is busy with a card', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    env.api.ptyCreate.mockImplementationOnce(() => new Promise<string>(() => {}))
    const card = sessions.dispatchCardSession('/work/acme', 'go', undefined, {
      ...codex(),
      select: false
    })
    if (!card.ok) throw new Error(card.reason)
    sessions.enqueueAgentBoot(card.sessionId, 'ticket-card')
    await vi.waitFor(() => expect(spawns()).toEqual([[card.sessionId, 'ticket-card']]))
    expect(sessions.selectedId).toBeNull()
    const row = { folderPath: '/work/acme', syntheticId: 'a', correlationId: 'c-a' }
    sessions.insertAgentSession(row as never, 'go', undefined, codex('ticket-a'))
    expect(sessions.selectedId).toBe('a')
    await host.showInHost('A', 'a')
    expect(spawns()[1]).toEqual(['a', 'ticket-a'])
  })

  it('a start that failed has used it: a click and Retry have none', async () => {
    const refuses = (): void =>
      void env.api.ptyCreate.mockRejectedValueOnce(new Error('not trusted'))
    const { host, sessions } = await asked(true, ['a'], refuses)
    await vi.waitFor(() => expect(spawns()).toEqual([['a', 'ticket-a']]))
    refuses()
    await settle(20)
    await host.showInHost('A', 'a')
    sessions.retrySyntheticBoot('a')
    await vi.waitFor(() => expect(spawns()).toHaveLength(3))
    expect(spawns().slice(1)).toEqual([
      ['a', undefined],
      ['a', undefined]
    ])
  })

  it('Retry drops one that was never used', async () => {
    const { sessions } = await load()
    sessions.enqueueAgentBoot('a', 'ticket-a')
    sessions.enqueueAgentBoot('a')
    expect(sessions.takeAgentStart('a', 'queue')).toBeUndefined()
    sessions.enqueueAgentBoot('a', 'ticket-a')
    sessions.closeSession('a')
    expect(sessions.takeAgentStart('a', 'queue')).toBeUndefined()
  })

  it('a card of a manifest has it, one the operator dispatches does not', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    sessions.select('s1')
    const { buildDispatchActions } = await import('../src/renderer/src/stores/command-dispatch')
    const sent = buildDispatchActions().dispatchCardSession!(
      '/work/acme',
      'go',
      undefined,
      codex('ticket-card')
    ) as Promise<{ sessionId: string }>
    const { sessionId } = await sent
    expect(spawns()).toEqual([[sessionId, 'ticket-card']])
    const clicked = sessions.dispatchCardSession('/work/acme', 'go', undefined, codex())
    if (!clicked.ok) throw new Error(clicked.reason)
    await host.showInHost('A', clicked.sessionId)
    expect(spawns()[1]).toEqual([clicked.sessionId, undefined])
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

/** A host on the page, and the main pane of the app. */
async function mainHost() {
  const loaded = await load()
  loaded.host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
  return loaded
}

/**
 * The same store fed by its own watcher (`init()`), so a temporary id turns real the way it does in
 * the app: main binds the identity, then the transcript lands.
 */
async function loadWatched() {
  const cb: Record<string, ((v: unknown) => void) | undefined> = {}
  const on =
    (name: string) =>
    (fn: (v: unknown) => void): (() => void) => {
      cb[name] = fn
      return () => {}
    }
  const onDisk = ['s1', 's2', 's3']
  const events = [
    'onProjectAdded',
    'onProjectRemoved',
    'onSessionAdded',
    'onSessionRemoved',
    'onSessionUpdated',
    'onHook',
    'onScreenState',
    'onSessionRegistry',
    'onApprovalPending',
    'onApprovalResolved',
    'onNotifyActivate',
    'onIndexUpdated',
    'onWatcherDegraded',
    'onSubagentUpdated',
    'onSubagentRemoved',
    'onFleetChanged',
    'onCompanionIdentity',
    'onIdentityBound',
    'onIdentityReleased'
  ]
  Object.assign(env.api, {
    ...Object.fromEntries(events.map((name) => [name, on(name)])),
    foldersLoad: async () => [
      { path: '/work/acme', alias: 'acme', gitBranch: '', sessions: onDisk.map(at) }
    ],
    userProjectsList: async () => ({ projects: [], hiddenPaths: [] }),
    orchestratorListArmed: async () => [],
    approvalsList: async () => [],
    fleetReportShellSessions: () => {},
    companionIdentityClaims: async () => ({ claims: [] }),
    companionIdentityOutcome: () => {},
    identityBindings: async () => [],
    notifySessionMaterialized: () => {}
  })
  const { host, sessions } = await load()
  await sessions.init()
  const { encodePathToSlug } = await import('../src/renderer/src/lib/folder-slug')

  /** The temporary id `from` becomes `to`. */
  async function becomeReal(from: string, to: string): Promise<void> {
    cb.onIdentityBound!({ harnuSessionId: from, nativeId: to, address: to })
    onDisk.push(to)
    cb.onSessionAdded!({ slug: encodePathToSlug('/work/acme'), sessionId: to })
    await settle(20)
  }
  return { host, sessions, becomeReal }
}

describe('the boot record (boot light)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a boot starts before the process does', async () => {
    const { host } = await mainHost()
    let atSpawn: unknown
    env.api.ptyCreate.mockImplementationOnce(async () => {
      atSpawn = host.sessionBoot('s1')
      return 'pty-1'
    })

    const pending = host.showInHost('A', 's1')

    // There in the same tick as the request, with no process yet.
    expect(host.sessionBoot('s1')).toMatchObject({ done: false })
    expect(env.api.ptyCreate).not.toHaveBeenCalled()
    await pending
    expect(atSpawn).toMatchObject({ done: false })

    // Each boot has its own id.
    await host.showInHost('A', 's2')
    expect(host.sessionBoot('s2')!.id).not.toBe(host.sessionBoot('s1')!.id)
  })

  it('a boot ends at the first byte', async () => {
    const { host } = await mainHost()
    vi.useFakeTimers()
    const pending = host.showInHost('A', 's1')
    await vi.advanceTimersByTimeAsync(0)
    await pending
    const booting = host.sessionBoot('s1')!

    await vi.advanceTimersByTimeAsync(60_000)
    expect(host.sessionBoot('s1')!.done).toBe(false)

    env.emit('pty-1', 'h')
    const ended = host.sessionBoot('s1')!
    expect(ended).toEqual({ ...booting, done: true })
    // A new object: the map is shallow, so a change in place would be seen by nobody.
    expect(booting.done).toBe(false)

    env.emit('pty-1', 'ello')
    expect(host.sessionBoot('s1')).toBe(ended)
  })

  it('a boot carries the height of the rows the terminal draws', async () => {
    const { host } = await mainHost()
    let atSpawn: number | undefined
    env.api.ptyCreate.mockImplementationOnce(async () => {
      atSpawn = host.sessionBoot('s1')!.rowHeight
      return 'pty-1'
    })

    const pending = host.showInHost('A', 's1')
    // An estimate from the font size, before there is a terminal to ask.
    const booting = host.sessionBoot('s1')!
    expect(booting.rowHeight).toBe(17)
    await pending
    expect(atSpawn).toBe(17)
    const term = fakes.FakeTerminal.all[fakes.FakeTerminal.all.length - 1]

    term.draw(18)
    const corrected = host.sessionBoot('s1')!
    expect(corrected).toEqual({ id: booting.id, done: false, rowHeight: 18 })
    // The same height again is not a change.
    term.draw(18)
    expect(host.sessionBoot('s1')).toBe(corrected)
    // A zoom during the boot.
    term.draw(21)
    expect(host.sessionBoot('s1')!.rowHeight).toBe(21)

    // Once the boot is over nothing follows the terminal, and the fading lines do not move.
    env.emit('pty-1', 'h')
    term.draw(30)
    expect(host.sessionBoot('s1')).toEqual({ id: booting.id, done: true, rowHeight: 21 })
    expect(term.renderListeners).toBe(0)
  })

  it('a boot that fails or exits also ends', async () => {
    const { host, sessions } = await mainHost()

    await host.showInHost('A', 's1')
    env.exit('pty-1', { exitCode: 1 })
    expect(host.sessionBoot('s1')!.done).toBe(true)

    env.api.ptyCreate.mockRejectedValueOnce(new Error('spawn refused by the OS'))
    await host.showInHost('A', 's2')
    expect(host.sessionBoot('s2')!.done).toBe(true)

    // A refusal that arrives while the font loads: no process, and no boot left behind.
    const pending = host.showInHost('A', 's3')
    sessions.findSessionById('s3')!.resumable = false
    await pending
    expect(host.sessionBoot('s3')!.done).toBe(true)
  })

  it('BUG-43: a client that does not run here says so in the operator’s language', async () => {
    const { host, sessions } = await mainHost()
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    const { useClientsStore } = await import('../src/renderer/src/stores/clients')
    const { i18n } = await import('../src/renderer/src/i18n')
    useClientsStore().infos = [{ ...codexClientInfoForTests(), unsupportedHere: 'Windows' }]
    sessions.folders[0].sessions.push({ ...at('c-past'), provider: 'codex' } as never)
    const before = i18n.global.locale.value
    i18n.global.locale.value = 'pt-BR'
    try {
      env.api.ptyCreate.mockRejectedValueOnce(new Error('AgentLaunchError: in English'))
      await host.showInHost('A', 'c-past')
    } finally {
      i18n.global.locale.value = before
    }
    const said = ptBR.clients.unsupportedHere
      .replace('{client}', 'Codex CLI')
      .replace('{system}', 'Windows')
    expect(said).not.toBe('Codex CLI does not run on Windows yet.')
    expect(useUiStore().toasts.map((t) => t.description)).toEqual([said])
  })

  it('nothing boots when there is nothing to wait for', async () => {
    env.api.ptyListLive.mockResolvedValue([
      { sessionKey: 's2', ptyId: 'pty-7', cols: 60, rows: 20 }
    ])
    const { host, sessions } = await mainHost()
    sessions.folders[0].sessions.push(
      { ...at('t1'), isShellTerminal: true } as never,
      { ...at('c1'), resumable: false } as never
    )

    // A process that kept running through a reload.
    await host.ensureReadopted()
    await host.showInHost('A', 's2')
    expect(host.sessionBoot('s2')).toBeUndefined()

    // A CLI boot that is still waiting, which nobody else's output may end.
    await host.showInHost('A', 's1')
    const booting = host.sessionBoot('s1')!
    expect(booting.done).toBe(false)
    env.emit('pty-7', 'replayed and live')
    expect(host.sessionBoot('s2')).toBeUndefined()

    // A folder terminal.
    await host.showInHost('A', 't1')
    env.emit('pty-2', '$ ')
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
    expect(host.sessionBoot('t1')).toBeUndefined()
    expect(host.sessionBoot('s1')).toBe(booting)

    // A cloud session with nothing here to resume.
    await host.showInHost('A', 'c1')
    expect(host.sessionBoot('c1')).toBeUndefined()
    expect(host.sessionBoot('s1')).toBe(booting)

    // A session whose terminal is live keeps the record it had, booting or done.
    await host.showInHost('A', 's1')
    expect(host.sessionBoot('s1')).toBe(booting)
    env.emit('pty-1', 'hello')
    const ended = host.sessionBoot('s1')
    await host.showInHost('A', null)
    await host.showInHost('A', 's1')
    expect(host.sessionBoot('s1')).toBe(ended)
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
  })

  it('a record leaves with its terminal, or with a closed session that never got one', async () => {
    const { host, sessions } = await mainHost()

    await host.showInHost('A', 's1')
    env.park('s1')
    expect(host.sessionBoot('s1')).toBeUndefined()

    env.api.ptyCreate.mockRejectedValueOnce(new Error('no claude on PATH'))
    await host.showInHost('A', 's2')
    expect(host.sessionBoot('s2')).toBeDefined()
    sessions.closeSession('s2')
    expect(host.sessionBoot('s2')).toBeUndefined()
  })

  it('a boot survives the change of session id', async () => {
    const { host, sessions, becomeReal } = await loadWatched()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const temp = sessions.createNewSession('/work/acme')!
    await host.showInHost('A', temp)
    const booting = host.sessionBoot(temp)!

    await becomeReal(temp, 'r1')

    expect(host.livePtyIdFor('r1')).toBe('pty-1')
    expect(host.sessionBoot(temp)).toBeUndefined()
    expect(host.sessionBoot('r1')).toEqual(booting)
    env.emit('pty-1', 'hello')
    expect(host.sessionBoot('r1')).toEqual({ ...booting, done: true })
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(1)
  })
})

describe('the boot light in a tab group (boot light)', () => {
  const FOLDER = '/work/acme'
  const PAST_FALLBACK_MS = BOOT_EXIT_FALLBACK_MS + 100

  /**
   * Two groups side by side: g-1 shows session 1 and holds a file behind it, g-2 shows session 2. Each is mounted as
   * `TabLayout` mounts it, session host included.
   */
  async function mountGroups() {
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const layouts = await import('../src/renderer/src/lib/tab-layout')
    const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
    const TabGroup = (await import('../src/renderer/src/components/TabGroup.vue')).default
    const env_ = await loadWatched()
    const tabs = useTabsStore()

    await tabs.load(FOLDER)
    let layout = layouts.createLayout()
    layout = layouts.openTab(layout, { kind: 'session', target: 's1' })
    layout = layouts.openTab(layout, { kind: 'file', target: `${FOLDER}/notes.md` })
    const beside = Object.keys(layout.groups)[0]
    layout = layouts.openTabInNewGroup(layout, { kind: 'session', target: 's2' }, beside)
    const [first, second] = Object.keys(layout.groups)
    const tabOf = (kind: string, target: string): string =>
      Object.values(layout.tabs).find((t) => t.kind === kind && t.target === target)!.id
    layout = layouts.focusTab(layout, tabOf('session', 's1'))
    tabs.update(FOLDER, () => layout)

    const group = (groupId: string) =>
      mount(TabGroup, {
        props: { folder: FOLDER, groupId, covered: false, maximized: false },
        global: { plugins: [i18n] },
        attachTo: document.body
      })
    const left = group(first)
    await settle(20)
    const right = group(second)
    await settle(20)
    const show = (tabId: string): void => tabs.update(FOLDER, (l) => layouts.focusTab(l, tabId))
    return { ...env_, tabs, left, right, show, tabOf }
  }

  const lightOf = (group: { element: Element }): Element | null =>
    group.element.querySelector('[data-boot-light]')

  it('only the group that shows a booting session lights up', async () => {
    const { nextTick } = await import('vue')
    const { left, right, show, tabOf } = await mountGroups()

    // The layer is beside the island, not inside its clip.
    for (const group of [left, right]) {
      expect(lightOf(group)).not.toBeNull()
      expect(group.element.querySelector('[data-island] [data-boot-light]')).toBeNull()
    }

    // s1 prints: its group's light goes, and the other one stays.
    env.emit('pty-1', 'ready')
    // jsdom runs no transition, so what removes the layer here is its fallback.
    await settle(PAST_FALLBACK_MS)
    expect(lightOf(left)).toBeNull()
    expect(lightOf(right)).not.toBeNull()

    // A group that shows another tab draws none, and none while it is covered.
    show(tabOf('file', `${FOLDER}/notes.md`))
    await nextTick()
    expect(lightOf(left)).toBeNull()
    await right.setProps({ covered: true })
    expect(lightOf(right)).toBeNull()
    await right.setProps({ covered: false })
    expect(lightOf(right)).not.toBeNull()

    // What the operator types while the light leaves reaches the process, and the focus stays in the terminal.
    const term = termOf('pty-2')
    term.element!.tabIndex = 0
    term.element!.focus()
    env.emit('pty-2', 'hello')
    await nextTick()
    expect(lightOf(right)!.hasAttribute('data-leaving')).toBe(true)
    term.type('y')
    expect(env.api.ptyWrite).toHaveBeenCalledWith('pty-2', 'y', true)
    expect(document.activeElement).toBe(term.element)
    await settle(PAST_FALLBACK_MS)
    expect(lightOf(right)).toBeNull()
    expect(document.activeElement).toBe(term.element)

    left.unmount()
    right.unmount()
  })

  it('a change of session id in the middle of a boot keeps the same light', async () => {
    const { left, tabs, sessions, becomeReal } = await mountGroups()
    const layouts = await import('../src/renderer/src/lib/tab-layout')
    const { retargetSessionTab } = await import('../src/renderer/src/lib/pane-tabs')
    // The tab follows the new id from a migrate handler of its own (`lib/pane-tab-sync.ts`).
    sessions.registerMigrateHandler((from, to) =>
      tabs.update(FOLDER, (l) => retargetSessionTab(l, from, to))
    )

    const temp = sessions.createNewSession('/work/acme')!
    tabs.update(FOLDER, (l) => layouts.openTab(l, { kind: 'session', target: temp }))
    await settle(20)
    const before = lightOf(left)
    expect(before).not.toBeNull()

    await becomeReal(temp, 'r1')
    expect(lightOf(left)).toBe(before)
    left.unmount()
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

/** A `ptyCreate` that answers when the test says, as one that waits for a client's self-check. */
function heldCreate(): { answer: (ptyId: string) => void; refuse: (reason: string) => void } {
  let answer: (ptyId: string) => void = () => {}
  let refuse: (reason: string) => void = () => {}
  env.api.ptyCreate.mockImplementationOnce(
    () =>
      new Promise<string>((resolve, reject) => {
        answer = resolve
        refuse = (reason) => reject(new Error(reason))
      })
  )
  return { answer: (id) => answer(id), refuse: (reason) => refuse(reason) }
}

describe('a session closed while its launch is still being prepared', () => {
  async function opening(): Promise<{
    host: Awaited<ReturnType<typeof load>>['host']
    sessions: Awaited<ReturnType<typeof load>>['sessions']
    held: ReturnType<typeof heldCreate>
    shown: Promise<void>
  }> {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const held = heldCreate()
    const shown = host.showInHost('A', 's1')
    await vi.waitFor(() => expect(env.api.ptyCreate).toHaveBeenCalled())
    return { host, sessions, held, shown }
  }

  it.each(['closeSession', 'archiveSession'] as const)(
    '%s: tells main to start nothing, and kills what it answers with',
    async (how) => {
      const { host, sessions, held, shown } = await opening()

      sessions[how]('s1')
      expect(env.api.ptyCancelCreate).toHaveBeenCalledWith('s1')
      held.answer('pty-late')
      await shown

      expect(env.api.ptyDestroy).toHaveBeenCalledWith('pty-late')
      expect(host.livePtyIdFor('s1')).toBeNull()
      expect(fakes.FakeTerminal.all[0].disposed).toBe(true)
    }
  )

  it('closed before main was asked, nothing is asked', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })

    const shown = host.showInHost('A', 's1')
    sessions.closeSession('s1')
    await shown
    await settle()

    expect(env.api.ptyCreate).not.toHaveBeenCalled()
    expect(fakes.FakeTerminal.all[0].disposed).toBe(true)
  })

  it('the refusal of a closed launch is not reported as a failed spawn', async () => {
    const { sessions, held, shown } = await opening()
    const { useUiStore } = await import('../src/renderer/src/stores/ui')

    sessions.closeSession('s1')
    held.refuse('The session was closed before it started')
    await shown

    expect(useUiStore().toasts).toEqual([])
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('archived, restored and shown again: the first is killed, then one new process', async () => {
    const { host, sessions, held, shown } = await opening()

    sessions.archiveSession('s1')
    sessions.unarchiveSession('s1')
    const again = host.showInHost('A', 's1')
    await settle()
    // The second launch waits for the first to answer, so main never dedupes onto the doomed one.
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(1)
    env.api.ptyCreate.mockImplementationOnce(async () => 'pty-2')
    held.answer('pty-first')
    await Promise.all([shown, again])

    expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-first']])
    expect(env.api.ptyCreate).toHaveBeenCalledTimes(2)
    expect(host.livePtyIdFor('s1')).toBe('pty-2')
  })

  it.each([
    ['claude', 's1'],
    ['copilot', 'copilot:0f8fad5b-d9cb-469f-a165-70867728950e']
  ])('a %s row launches, restarts and closes as before', async (provider, id) => {
    const { host, sessions } = await load()
    if (provider === 'copilot') {
      sessions.folders[0].sessions.push({
        ...sessions.folders[0].sessions[0],
        sessionId: id,
        provider: 'copilot'
      })
    }
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })

    await host.showInHost('A', id)
    expect(host.livePtyIdFor(id)).toBe('pty-1')
    sessions.reloadSession(id)
    await vi.waitFor(() => expect(host.livePtyIdFor(id)).toBe('pty-2'))
    sessions.closeSession(id)

    expect(env.api.ptyDestroy.mock.calls).toEqual([['pty-1'], ['pty-2']])
    expect(env.api.ptyCancelCreate).not.toHaveBeenCalled()
    expect(host.livePtyIdFor(id)).toBeNull()
  })
})

describe('a launch that failed counts as ended (BUG-13)', () => {
  type Sessions = Awaited<ReturnType<typeof load>>['sessions']
  const STARTS: Array<[string, (s: Sessions) => string]> = [
    ['a new session', (s) => s.createNewSession('/work/acme')!],
    ['a fork', (s) => s.createForkedSession('s1')!],
    ['a resume', () => 's2']
  ]

  it.each(STARTS)('%s does not keep a deleted folder listed', async (_name, start) => {
    const { host, sessions } = await load()
    const { classifyFolder } = await import('../src/renderer/src/stores/folder-zones')
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    env.api.ptyCreate.mockRejectedValue(new Error('no such folder'))
    const id = start(sessions)
    await host.showInHost('A', id)
    await vi.waitFor(() => expect(env.api.ptyCreate).toHaveBeenCalled())
    await settle()

    const folder = sessions.folders[0]
    const zone = classifyFolder(
      { ...folder, diskExists: false },
      {
        nowMs: Date.now(),
        activeWindowMs: 60_000,
        hiddenPaths: new Set(),
        livePtySessionIds: new Set<string>()
      }
    )
    expect(zone).toBe('stale')
  })

  it('the next launch counts as starting again', async () => {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    env.api.ptyCreate.mockRejectedValueOnce(new Error('busy'))
    const id = sessions.createNewSession('/work/acme')!
    await host.showInHost('A', id)
    await settle()
    const row = (): { launch?: string } =>
      sessions.folders[0].sessions.find((s) => s.sessionId === id)!
    expect(row().launch).toBe('failed')

    const held = heldCreate()
    await host.showInHost('A', null)
    const again = host.showInHost('A', id)
    await vi.waitFor(() => expect(env.api.ptyCreate).toHaveBeenCalledTimes(2))
    expect(row().launch).toBe('pending')
    held.answer('pty-2')
    await again
    expect(row().launch).toBeUndefined()
  })

  it('a resume being prepared is running, and is not once its row is archived', async () => {
    const { host, sessions } = await load()
    const { isRunningSession } = await import('../src/renderer/src/stores/folder-zones')
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const held = heldCreate()
    const shown = host.showInHost('A', 's1')
    await vi.waitFor(() => expect(env.api.ptyCreate).toHaveBeenCalled())
    const row = (): never => sessions.folders[0].sessions.find((s) => s.sessionId === 's1') as never
    expect(isRunningSession(row(), new Set<string>())).toBe(true)

    sessions.archiveSession('s1')
    held.refuse('closed')
    await shown
    expect(isRunningSession(row(), new Set<string>())).toBe(false)
  })
})

// T545 F7: another client's start can be refused after its row exists (a folder Codex does not trust).
describe('a card’s launch on another client, waited for (T545 F7)', () => {
  const REFUSED = 'Codex would save this folder as trusted'
  async function dispatched() {
    const { host, sessions } = await load()
    host.registerHost('A', hostEl(100, 30), { focusRegionId: 'main', primary: true })
    const res = sessions.dispatchCardSession('/work/acme', 'go', undefined, {
      select: false,
      provider: 'codex'
    })
    if (!res.ok) throw new Error(res.reason)
    return { host, sessions, id: res.sessionId, refusal: sessions.cardLaunchRefusal(res.sessionId) }
  }

  it('refused: answers why, and its dead row goes away with its tab', async () => {
    const { host, sessions, id, refusal } = await dispatched()
    const tabClosed = vi.fn()
    sessions.registerPutAwayHandler(tabClosed)
    // The way an error of main reaches the window: the card's notice says main's own words only.
    env.api.ptyCreate.mockRejectedValue(
      new Error(`Error invoking remote method 'pty:create': Error: ${REFUSED}`)
    )
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    await host.showInHost('A', id)
    expect(await refusal).toBe(REFUSED)
    expect(tabClosed).toHaveBeenCalledWith(id)
    // Whoever dispatched the card tells the operator, once.
    expect(useUiStore().toasts).toEqual([])
    expect(sessions.findSessionById(id)).toBeNull()
  })

  it('started: answers null, and the row stays', async () => {
    const { host, sessions, id, refusal } = await dispatched()
    await host.showInHost('A', id)
    expect(await refusal).toBeNull()
    expect(sessions.findSessionById(id)).toBeTruthy()
  })

  it('closed before it started: not a start', async () => {
    const { host, sessions, id, refusal } = await dispatched()
    const held = heldCreate()
    const shown = host.showInHost('A', id)
    await vi.waitFor(() => expect(env.api.ptyCreate).toHaveBeenCalled())
    sessions.closeSession(id)
    held.answer('pty-9')
    await shown
    expect(await refusal).toMatch(/closed/)
  })

  it('no answer in time counts as started: the row says how it goes on', async () => {
    const { sessions } = await load()
    vi.useFakeTimers()
    try {
      const res = sessions.dispatchCardSession('/work/acme', 'go', undefined, { provider: 'codex' })
      if (!res.ok) throw new Error(res.reason)
      const refusal = sessions.cardLaunchRefusal(res.sessionId)
      // Under the 45 s main waits for the answer to its command.
      await vi.advanceTimersByTimeAsync(40_000)
      expect(await refusal).toBeNull()
      expect(sessions.findSessionById(res.sessionId)).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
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

  // BUG-13: a folder stays listed while something runs or starts in it, so its row is still there.
  it('its folder removed: the folder stays, and so does the start', async () => {
    const { host, sessions, id, held, shown } = await starting('codex')
    sessions.onFolderRemoved({ path: '/work/acme' })
    held[0].done('pty-9')
    await shown
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
    expect(sessions.findSessionById(id)).toBeTruthy()
    expect(host.livePtyIdFor(id)).toBe('pty-9')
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

  // A worktree removed outside Harnu: no event names it, the next list just lacks it. BUG-13: it stays
  // listed while something starts in it, so the start goes on.
  for (const provider of [undefined, 'copilot', 'antigravity', 'codex']) {
    it(`${provider ?? 'claude'}: its folder is gone at a reload: it stays, and so does the start`, async () => {
      const { host, sessions, id, held, shown } = await starting(provider)
      onDisk([{ path: '/work/other' }])
      await sessions.reloadModel()
      expect(sessions.findSessionById(id)).toBeTruthy()
      held[0].done('pty-9')
      await shown
      expect(env.api.ptyDestroy).not.toHaveBeenCalled()
      expect(host.livePtyIdFor(id)).toBe('pty-9')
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
    // BUG-13: the folder it started in is kept for now, without the row.
    expect(sessions.folders.map((f) => [f.path, f.sessions.map((s) => s.sessionId)])).toEqual([
      ['/work/acme-wt', ['s1']],
      ['/work/acme', []]
    ])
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
    const { host, sessions, id, held, shown } = await starting('codex')
    held[0].done('pty-9')
    await shown
    onDisk([{ path: '/work/other' }])
    await sessions.reloadModel()
    expect(sessions.findSessionById(id)).toBeTruthy()
    expect(host.livePtyIdFor(id)).toBe('pty-9')
    expect(env.api.ptyDestroy).not.toHaveBeenCalled()
  })

  it('a folder that is removed leaves a session that runs as it was', async () => {
    const { host, sessions, id, held, shown } = await starting('codex')
    held[0].done('pty-9')
    await shown
    sessions.onFolderRemoved({ path: '/work/acme' })
    expect(sessions.findSessionById(id)).toBeTruthy()
    expect(host.livePtyIdFor(id)).toBe('pty-9')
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

  it('the row it has now ends, not the one it left', async () => {
    const stateOf = await moved()
    env.exit('pty-1')
    expect([stateOf('real-1'), stateOf('s1')]).toEqual(['completed', undefined])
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
