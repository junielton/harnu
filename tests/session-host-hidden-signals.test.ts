// @vitest-environment jsdom
/**
 * Which PTYs the window asks to be sent (spec 2026-12-09 typing path, S-5b, AC-26): those a shown
 * terminal writes, and those a prompt is being pasted into, through the real `lib/session-host.ts`
 * and helper pane. xterm, the metrics, the renderer and the PTY bridge are faked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

interface Answer {
  id: string
  request: number
  kind: 'suffix' | 'snapshot' | 'gone'
  data: string
  endSeq: number
  cols: number
  rows: number
}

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
    reset = vi.fn(() => void this.written.push('<reset>'))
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
  let request = 0
  const revealedSubs = new Map<string, Set<(answer: Answer) => void>>()
  const routeSubs = new Set<() => void>()
  /** The hidden list the preload would hold: a set replaces it, a reveal takes a PTY off. */
  const hidden = new Set<string>()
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
    /** Every live PTY: the sessions above, and whatever a test adds. */
    ptyIds: vi.fn(async (): Promise<string[]> =>
      ((await api.ptyListLive()) as { ptyId: string }[]).map((p) => p.ptyId)
    ),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    paneScreenSnapshot: vi.fn(),
    paneScreenDetach: vi.fn(),
    shellOpenExternal: vi.fn(),
    explorerResolve: vi.fn(),
    ptyHideEnabled: true,
    ptySetDelivery: vi.fn((ids: string[]) => {
      hidden.clear()
      for (const id of ids) hidden.add(id)
    }),
    ptyReveal: vi.fn((id: string, _fromSeq: number | 'none' | 'live') => {
      hidden.delete(id)
      return ++request
    }),
    onPtyRevealed: (id: string, cb: (answer: Answer) => void) => sub(revealedSubs, id, cb),
    onPtyRouteDropped: (cb: () => void) => {
      routeSubs.add(cb)
      return () => void routeSubs.delete(cb)
    }
  }
  return {
    api,
    hidden: (): string[] => [...hidden].sort(),
    /** The host answers a reveal. */
    answer(ptyId: string, answer: Partial<Answer> & { request: number; endSeq: number }): void {
      const full = { id: ptyId, kind: 'suffix' as const, data: '', cols: 80, rows: 24, ...answer }
      for (const cb of revealedSubs.get(ptyId) ?? []) cb(full)
    },
    /** The data port is lost. */
    dropRoute(): void {
      for (const cb of [...routeSubs]) cb()
    },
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
  vi.useRealTimers()
  delete (window as unknown as { api?: unknown }).api
})

/** The fake terminal of the n-th PTY created (`pty-n`). */
function termOf(ptyId: string): InstanceType<typeof fakes.FakeTerminal> {
  const n = Number(ptyId.replace('pty-', ''))
  return fakes.FakeTerminal.all[n - 1]
}

/** `s1` shown, printed `one`, then put behind `s2`: hidden, with its terminal alive. */
/** The request number of the n-th reveal asked, from 0. */
const requestOf = (n: number): number => env.api.ptyReveal.mock.results[n]!.value as number
/** Every text written to a PTY, in order. */
const writes = (): string[] => env.api.ptyWrite.mock.calls.map((c) => c[1] as string)

/** A helper pane, mounted as the tab pane layer mounts one. */
async function mountHelper(pane: Record<string, unknown>, concealed = false) {
  const { mount } = await import('@vue/test-utils')
  const { i18n } = await import('../src/renderer/src/i18n')
  const HelperPane = (await import('../src/renderer/src/components/HelperPane.vue')).default
  const wrapper = mount(HelperPane, {
    props: { pane: pane as never, worktreePath: '/work/acme', concealed },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  await settle(20)
  return wrapper
}

describe('which terminals are sent their output (AC-26)', () => {
  it('delivery follows the visible consumer and injection catches up first', async () => {
    const { host, sessions } = await load()
    const el = hostEl(80, 24)
    host.registerHost('A', el, { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')
    expect(env.hidden()).toEqual([])
    env.emit('pty-1', 'one', 3)

    // Detached behind another session, then shown again: one reveal from where it was.
    await host.showInHost('A', 's2')
    env.emit('pty-2', 'two', 3)
    expect(env.hidden()).toEqual(['pty-1'])
    await host.showInHost('A', 's1')
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-1', 3]])
    expect(env.hidden()).toEqual(['pty-2'])
    env.answer('pty-1', { request: requestOf(0), endSeq: 3 })

    // Covered by a view over it. Hibernation still counts it on screen.
    host.setHostCovered('A', true)
    expect(env.hidden()).toEqual(['pty-1', 'pty-2'])
    expect(env.api.ptySetOnScreen).toHaveBeenLastCalledWith(['s1'])
    host.setHostCovered('A', false)
    expect(env.hidden()).toEqual(['pty-2'])
    env.answer('pty-1', { request: requestOf(1), endSeq: 3 })

    // A screen-mode terminal is read while no one looks: it is never hidden.
    sessions.folders[0]!.sessions.push({
      ...sessions.folders[0]!.sessions[0]!,
      sessionId: 'shellterm-1',
      isShellTerminal: true
    } as never)
    await host.showInHost('A', 'shellterm-1')
    await host.showInHost('A', 's1')
    expect(env.hidden()).toEqual(['pty-1', 'pty-2'].filter((id) => id !== 'pty-1'))

    // A paste into a hidden terminal: its xterm and the paste's own watcher ask first.
    const { pasteAndSubmit } = await import('../src/renderer/src/components/prompt-inject')
    env.api.ptyReveal.mockClear()
    env.api.ptyWrite.mockClear()
    vi.useFakeTimers()
    pasteAndSubmit('pty-2', 'hello')
    expect(env.api.ptyReveal.mock.calls).toEqual([
      ['pty-2', 3],
      ['pty-2', 'live']
    ])
    expect(env.api.ptyWrite).toHaveBeenCalledTimes(1)
    expect(env.api.ptyReveal.mock.invocationCallOrder[1]).toBeLessThan(
      env.api.ptyWrite.mock.invocationCallOrder[0]!
    )
    expect(env.hidden()).toEqual([])
    const [xterm, watcher] = [
      env.api.ptyReveal.mock.results.at(-2)!.value as number,
      env.api.ptyReveal.mock.results.at(-1)!.value as number
    ]

    // Older output never counts as the echo of the paste.
    env.emit('pty-2', 'older', 8)
    env.answer('pty-2', { request: watcher, endSeq: 10 })
    env.answer('pty-2', { request: xterm, data: 'caught up', endSeq: 10 })
    // One still in flight below the answer's end does not count either.
    env.emit('pty-2', 'late older', 9)
    await vi.advanceTimersByTimeAsync(400)
    expect(writes()).toHaveLength(1)
    expect(termOf('pty-2').written).toContain('caught up')
    env.emit('pty-2', 'echo', 14)
    await vi.advanceTimersByTimeAsync(200)
    expect(writes().at(-1)).toBe('\r')

    // Submitted and retried: the terminal is hidden again.
    await vi.advanceTimersByTimeAsync(600)
    expect(env.hidden()).toEqual(['pty-2'])

    // A host that never answers loses no prompt and keeps no reservation.
    env.api.ptyReveal.mockClear()
    env.api.ptyWrite.mockClear()
    pasteAndSubmit('pty-2', 'again')
    expect(writes()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2_500)
    expect(writes().at(-1)).toBe('\r')
    await vi.advanceTimersByTimeAsync(600)
    expect(env.hidden()).toEqual(['pty-2'])
    const asked = env.api.ptyReveal.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(env.api.ptyReveal.mock.calls.length).toBe(asked)
  })

  it('keeps a PTY with a queued prompt delivered until it is submitted', async () => {
    const { host, sessions } = await load()
    sessions.requeueAgentPrompt('s1', 'do the thing')
    host.registerHost('A', hostEl(80, 24), { focusRegionId: 'main', primary: true })
    vi.useFakeTimers()
    const shown = host.showInHost('A', 's1')
    await vi.advanceTimersByTimeAsync(100)
    await shown
    const away = host.showInHost('A', 's2')
    await vi.advanceTimersByTimeAsync(100)
    await away
    // The gate arms on the watchdog's first retry.
    await vi.advanceTimersByTimeAsync(900)
    expect(writes()).toEqual([])
    expect(env.hidden()).toEqual([])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(writes().at(-1)).toBe('\r')
    expect(env.hidden()).toEqual(['pty-1'])
  })

  it('a reservation gives up on its answer after 5 s', async () => {
    const { holdDelivery } = await import('../src/renderer/src/lib/pty-delivery')
    const onOutput = vi.fn()
    vi.useFakeTimers()
    const hold = holdDelivery(env.api as never, 'pty-9', onOutput)
    hold.data(1)
    await vi.advanceTimersByTimeAsync(4_999)
    expect(onOutput).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(onOutput).toHaveBeenCalledTimes(1)
    hold.data(2)
    expect(onOutput).toHaveBeenCalledTimes(2)
    hold.release()
    expect(env.hidden()).toEqual(['pty-9'])
  })

  it('a terminal made for a PTY already hidden asks for it', async () => {
    const delivery = await import('../src/renderer/src/lib/pty-delivery')
    vi.useFakeTimers()
    // A paste that ended before any terminal of the PTY existed left it hidden.
    delivery.holdDelivery(env.api as never, 'pty-9', () => {}).release()
    env.api.ptyReveal.mockClear()
    const written: string[] = []
    const stream = delivery.createPtyStream({
      ptyId: 'pty-9',
      api: env.api as never,
      take: (data) => ({ write: () => written.push(data), drop: () => {} }),
      fit: (done) => done(),
      reset: () => {},
      size: () => {},
      write: (data, done) => {
        written.push(data)
        done()
      }
    })
    stream.setShown(true)
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-9', 'none']])
    env.answer('pty-9', { request: requestOf(0), data: 'all of it', endSeq: 9 })
    await vi.advanceTimersByTimeAsync(10)
    expect(written).toEqual(['all of it'])
    stream.dispose()
  })

  it('a keyless helper is delivered while shown and revealed when shown again', async () => {
    await load()
    const pane = { id: 'h-sh', type: 'shell', cwd: '/work/acme', ratio: 0 }
    const wrapper = await mountHelper(pane)
    const term = termOf('pty-1')
    env.emit('pty-1', 'one', 3)
    expect(term.written).toEqual(['one'])

    await wrapper.setProps({ concealed: true })
    expect(env.hidden()).toEqual(['pty-1'])
    await wrapper.setProps({ concealed: false })
    await settle(20)
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-1', 3]])
    env.answer('pty-1', { request: requestOf(0), data: 'two', endSeq: 6 })
    await settle(20)
    expect(term.written).toEqual(['one', 'two'])

    // Unmounted by a folder switch: detached, so hidden; mounted again: revealed.
    wrapper.unmount()
    expect(env.hidden()).toEqual(['pty-1'])
    const again = await mountHelper(pane)
    expect(env.api.ptyReveal.mock.calls.at(-1)).toEqual(['pty-1', 6])
    expect(env.hidden()).toEqual([])
    again.unmount()
  })

  it('a helper pane adopts an agent terminal by a reveal, not a replay', async () => {
    await load()
    const wrapper = await mountHelper(
      {
        id: 'h-at',
        type: 'shell',
        cwd: '/work/acme',
        ratio: 0,
        terminalId: 'term-1',
        ptyId: 'pty-9'
      },
      true
    )
    expect(env.api.ptyReplay).not.toHaveBeenCalled()
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-9', 'none']])
    const term = fakes.FakeTerminal.all[0]!
    env.emit('pty-9', 'late', 9)
    env.answer('pty-9', { request: requestOf(0), kind: 'snapshot', data: 'screen', endSeq: 5 })
    await settle(20)
    expect(term.written).toEqual(['<reset>', 'screen', 'late'])
    // Adopted while its tab is not shown: hidden once it has caught up.
    expect(env.hidden()).toEqual(['pty-9'])
    term.type('x')
    expect(env.api.ptyWrite).toHaveBeenCalledWith('pty-9', 'x', expect.anything())
    wrapper.unmount()
  })
})

describe('an agent terminal that ends while hidden (AC-42)', () => {
  it('keeps the final screen and asks no more reveals', async () => {
    await load()
    const wrapper = await mountHelper({
      id: 'h-at',
      type: 'shell',
      cwd: '/work/acme',
      ratio: 0,
      terminalId: 'term-1',
      ptyId: 'pty-9'
    })
    const term = fakes.FakeTerminal.all[0]!
    env.answer('pty-9', { request: requestOf(0), endSeq: 0 })
    await wrapper.setProps({ concealed: true })
    term.written.length = 0
    env.answer('pty-9', { request: 0, kind: 'snapshot', data: 'done', endSeq: 40 })
    env.exit('pty-9', { exitCode: 0 })
    await wrapper.setProps({ concealed: false })
    await settle(20)
    // Nor on any later show.
    await wrapper.setProps({ concealed: true })
    await wrapper.setProps({ concealed: false })
    await settle(20)
    expect(term.written).toEqual(['<reset>', 'done'])
    expect(env.api.ptyReveal).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })
})

describe('a new document with nothing on screen (AC-26)', () => {
  it('hides every live PTY nothing shows, until something shows it', async () => {
    env.api.ptyListLive.mockResolvedValue([
      { sessionKey: 's1', ptyId: 'pty-7', cols: 80, rows: 24 },
      // A session whose row did not come back after the reload: nothing will ever adopt it.
      { sessionKey: 'synthetic-gone', ptyId: 'pty-9', cols: 80, rows: 24 }
    ])
    const { host } = await load()
    await settle()
    expect(env.hidden()).toEqual(['pty-7', 'pty-9'])

    const el = hostEl(80, 24)
    host.registerHost('A', el, { focusRegionId: 'main', primary: true })
    await host.ensureReadopted()
    await host.showInHost('A', 's1')
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-7', 'none']])
    expect(env.hidden()).toEqual(['pty-9'])
  })
})

describe('a live terminal of no session after a reload (AC-26)', () => {
  it('is hidden too', async () => {
    // An agent's terminal: main lists it among its PTYs, not among the sessions.
    env.api.ptyIds.mockResolvedValue(['pty-3'])
    await load()
    await settle()
    expect(env.hidden()).toEqual(['pty-3'])
  })
})

describe('with hiding off, nothing sends a set or a reveal', () => {
  it('a queued prompt is submitted through the inject gate', async () => {
    env.api.ptyHideEnabled = false
    const { host, sessions } = await load()
    sessions.requeueAgentPrompt('s1', 'do the thing')
    host.registerHost('A', hostEl(80, 24), { focusRegionId: 'main', primary: true })
    vi.useFakeTimers()
    const shown = host.showInHost('A', 's1')
    await vi.advanceTimersByTimeAsync(100)
    await shown
    await vi.advanceTimersByTimeAsync(15_000)
    expect(writes().at(-1)).toBe('\r')
    expect(env.api.ptyReveal).not.toHaveBeenCalled()
    expect(env.api.ptySetDelivery).not.toHaveBeenCalled()
  })

  it('a new document with live PTYs', async () => {
    env.api.ptyHideEnabled = false
    env.api.ptyIds.mockResolvedValue(['pty-7'])
    await load()
    await settle(20)
    expect(env.api.ptySetDelivery).not.toHaveBeenCalled()
    expect(env.api.ptyReveal).not.toHaveBeenCalled()
  })
})

describe('a helper pane whose PTY ends while its reveal is unanswered (AC-25)', () => {
  it('keeps the queued output when the pane is concealed meanwhile', async () => {
    await load()
    const wrapper = await mountHelper({ id: 'h-sh', type: 'shell', cwd: '/work/acme', ratio: 0 })
    const term = termOf('pty-1')
    await wrapper.setProps({ concealed: true })
    await wrapper.setProps({ concealed: false })
    await settle(20)
    expect(env.api.ptyReveal).toHaveBeenCalledTimes(1)

    env.emit('pty-1', 'queued', 6)
    // A lost terminal process: the one exit a plain shell's pane stays for.
    env.exit('pty-1', { exitCode: 1, hostRestart: true })
    await wrapper.setProps({ concealed: true })
    // Past the 2 s the answer is waited for.
    await settle(2_200)
    expect(term.written[0]).toBe('queued')
    wrapper.unmount()
  })
})

/**
 * Gives the fake terminal a screen that can be scrolled: a reset empties it, a write appends lines and
 * follows them, as xterm does. `history` is on it, with the view `up` lines above the end.
 */
function scrolledUp(
  term: InstanceType<typeof fakes.FakeTerminal>,
  history: string[],
  up: number
): { bottomLine(): string | undefined } {
  let lines = [...history]
  const end = (): number => Math.max(0, lines.length - term.rows)
  let top = end() - up
  Object.assign(term, {
    buffer: {
      active: {
        get length() {
          return lines.length
        },
        get viewportY() {
          return top
        },
        get baseY() {
          return end()
        },
        getLine: (i: number) =>
          lines[i] === undefined ? undefined : { translateToString: () => lines[i] }
      }
    },
    reset: () => {
      lines = []
      top = 0
    },
    write: (data: string, cb?: () => void) => {
      if (data) {
        lines.push(...data.split('\r\n'))
        top = end()
      }
      cb?.()
    },
    scrollToLine: (line: number) => {
      top = line
    }
  })
  return { bottomLine: () => lines[top + term.rows - 1] }
}

const numbered = (to: number): string[] => Array.from({ length: to }, (_, i) => `line ${i + 1}`)

describe('a hidden terminal scrolled up keeps its place when it is redrawn (S-5c)', () => {
  it('in a session pane', async () => {
    const { host } = await load()
    host.registerHost('A', hostEl(80, 24), { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')
    const view = scrolledUp(termOf('pty-1'), numbered(100), 40)
    const read = view.bottomLine()

    await host.showInHost('A', 's2')
    await host.showInHost('A', 's1')
    env.answer('pty-1', {
      request: requestOf(0),
      kind: 'snapshot',
      data: numbered(130).join('\r\n'),
      endSeq: 100
    })
    await settle(20)

    expect(view.bottomLine()).toBe(read)
  })

  it('in a helper pane', async () => {
    await load()
    const wrapper = await mountHelper({ id: 'h-sh', type: 'shell', cwd: '/work/acme', ratio: 0 })
    const view = scrolledUp(termOf('pty-1'), numbered(100), 40)
    const read = view.bottomLine()

    await wrapper.setProps({ concealed: true })
    await wrapper.setProps({ concealed: false })
    await settle(20)
    env.answer('pty-1', {
      request: requestOf(0),
      kind: 'snapshot',
      data: numbered(130).join('\r\n'),
      endSeq: 100
    })
    await settle(20)

    expect(view.bottomLine()).toBe(read)
    wrapper.unmount()
  })
})
