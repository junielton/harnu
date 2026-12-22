// @vitest-environment jsdom
/**
 * The window's side of a reveal (spec 2026-12-09 typing path, S-5b, AC-25): a terminal that was
 * hidden asks for what it missed and writes it before any live output, through the real
 * `lib/session-host.ts`. xterm, the metrics, the renderer and the PTY bridge are faked.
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
async function hiddenS1() {
  const { host } = await load()
  const el = hostEl(80, 24)
  host.registerHost('A', el, { focusRegionId: 'main', primary: true })
  await host.showInHost('A', 's1')
  const term = termOf('pty-1')
  env.emit('pty-1', 'one', 3)
  await host.showInHost('A', 's2')
  expect(env.api.ptySetDelivery).toHaveBeenLastCalledWith(['pty-1'])
  term.written.length = 0
  env.api.ptyResize.mockClear()
  return { host, el, term }
}

/** The resizes main heard for `pty-1`. */
const resizes = (): unknown[][] => env.api.ptyResize.mock.calls.filter((c) => c[0] === 'pty-1')
const lastRequest = (): number => env.api.ptyReveal.mock.results.at(-1)!.value as number

/** Resize the host element and let the pane's debounce run. */
async function resizeHost(el: HTMLElement, cols: number): Promise<void> {
  el.dataset.cols = String(cols)
  FakeResizeObserver.fire(el)
  await vi.advanceTimersByTimeAsync(200)
}

describe('showing a hidden terminal (AC-25)', () => {
  it('a reveal survives a route change and never writes over a gap', async () => {
    const { host, term } = await hiddenS1()
    vi.useFakeTimers()
    await host.showInHost('A', 's1')
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-1', 3]])
    const first = lastRequest()

    // Output that arrives before the answer waits for it.
    env.emit('pty-1', 'three', 11)
    env.emit('pty-1', 'four', 15)
    expect(term.written).toEqual([])
    env.dropRoute()
    await vi.advanceTimersByTimeAsync(2_000)
    const second = lastRequest()
    expect(second).not.toBe(first)
    expect(env.api.ptyReveal.mock.calls.at(-1)).toEqual(['pty-1', 3])

    // The answer to the request given up is ignored.
    env.answer('pty-1', { request: first, data: 'STALE', endSeq: 6 })
    env.emit('pty-1', 'five', 19)
    expect(term.written).toEqual([])

    // The answer covers all that was queued before the retry; what ends above it follows, once.
    env.answer('pty-1', { request: second, data: 'twothreefour', endSeq: 15 })
    await vi.advanceTimersByTimeAsync(50)
    expect(term.written).toEqual(['twothreefour', 'five'])
    env.emit('pty-1', 'five', 19)
    env.emit('pty-1', 'six', 22)
    expect(term.written).toEqual(['twothreefour', 'five', 'six'])
    const asked = env.api.ptyReveal.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(env.api.ptyReveal.mock.calls.length).toBe(asked)
  })

  it('a pane resize during a reveal fits once after it', async () => {
    const { host, el, term } = await hiddenS1()
    vi.useFakeTimers()
    await host.showInHost('A', 's1')
    await resizeHost(el, 100)
    expect(resizes()).toEqual([])
    expect(term.cols).toBe(80)

    // A snapshot: the terminal is reset and sized to the host's grid, which sends nothing.
    env.answer('pty-1', {
      request: lastRequest(),
      kind: 'snapshot',
      data: 'screen',
      endSeq: 40,
      cols: 90
    })
    await vi.advanceTimersByTimeAsync(50)
    expect(term.written).toEqual(['<reset>', 'screen'])
    expect(term.cols).toBe(100)
    expect(resizes().length).toBeGreaterThan(0)
    for (const call of resizes()) expect(call).toEqual(['pty-1', 100, 24])
  })

  it('a silent host does not freeze the pane', async () => {
    const { host, el, term } = await hiddenS1()
    vi.useFakeTimers()
    await host.showInHost('A', 's1')
    const first = lastRequest()
    await resizeHost(el, 100)
    expect(term.cols).toBe(80)

    // Unanswered for 2 s: the fit runs, and the request that follows is sent after it.
    env.api.ptyReveal.mockClear()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(term.cols).toBe(100)
    expect(env.api.ptyReveal).toHaveBeenCalledTimes(1)
    expect(env.api.ptyResize.mock.invocationCallOrder[0]!).toBeLessThan(
      env.api.ptyReveal.mock.invocationCallOrder[0]!
    )
    expect(lastRequest()).not.toBe(first)

    // A lost link lifts the freeze at once.
    await resizeHost(el, 110)
    expect(term.cols).toBe(100)
    env.dropRoute()
    expect(term.cols).toBe(110)

    // Hidden again, the request is given up.
    await host.showInHost('A', 's2')
    env.api.ptyReveal.mockClear()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(env.api.ptyReveal.mock.calls.filter((c) => c[0] === 'pty-1')).toEqual([])
  })

  it('writes the answer in pieces of at most 64 KiB, one per task', async () => {
    const { host, term } = await hiddenS1()
    vi.useFakeTimers()
    await host.showInHost('A', 's1')
    const data = 'é€😀x'.repeat(30_000)
    env.answer('pty-1', { request: lastRequest(), data, endSeq: 400_000 })
    env.emit('pty-1', 'live', 400_004)
    expect(term.written.length).toBeLessThanOrEqual(1)
    let previous = term.written.length
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersToNextTimerAsync()
      const pieces = term.written.filter((w) => w !== 'live').length
      expect(pieces - previous).toBeLessThanOrEqual(1)
      previous = pieces
    }
    const written = term.written.slice(0, -1)
    expect(written.length).toBeGreaterThan(3)
    for (const piece of written) expect(Buffer.byteLength(piece)).toBeLessThanOrEqual(65_536)
    expect(written.join('')).toBe(data)
    expect(term.written.at(-1)).toBe('live')
  })
})

describe('adoption after a reload (AC-26)', () => {
  it('adoption after a reload is a reveal without gap and blocks no other pane', async () => {
    env.api.ptyListLive.mockResolvedValue([
      { sessionKey: 's1', ptyId: 'pty-7', cols: 80, rows: 24 },
      { sessionKey: 's2', ptyId: 'pty-8', cols: 80, rows: 24 }
    ])
    const { host } = await load()
    const el = hostEl(80, 24)
    host.registerHost('A', el, { focusRegionId: 'main', primary: true })
    // As the pane does it: adopt what is alive, then show.
    await host.ensureReadopted()
    await host.showInHost('A', 's2')

    // Both are asked at once, and nothing waits for either answer.
    expect(env.api.ptyCreate).not.toHaveBeenCalled()
    expect(env.api.ptyReplay).not.toHaveBeenCalled()
    expect(env.api.ptyReveal.mock.calls).toEqual([
      ['pty-7', 'none'],
      ['pty-8', 'none']
    ])
    const [first, second] = fakes.FakeTerminal.all
    expect(el.contains(second!.element!)).toBe(true)
    // Adopting keeps both delivered.
    expect(env.hidden()).toEqual([])

    env.emit('pty-8', 'early', 5)
    env.emit('pty-8', 'after', 15)
    env.answer('pty-8', {
      request: env.api.ptyReveal.mock.results[1]!.value as number,
      kind: 'snapshot',
      data: 'screen',
      endSeq: 10
    })
    await settle(20)
    expect(second!.written).toEqual(['<reset>', 'screen', 'after'])
    expect(first!.written).toEqual([])

    // The one behind it is hidden once it has its screen.
    env.answer('pty-7', {
      request: env.api.ptyReveal.mock.results[0]!.value as number,
      data: 'old',
      endSeq: 3
    })
    await settle(20)
    expect(first!.written).toEqual(['old'])
    expect(env.hidden()).toEqual(['pty-7'])
  })
})

describe('a hidden terminal that exits (AC-42)', () => {
  /** Main's final answer: the whole screen, unasked. */
  const finalScreen = (ptyId: string, data: string, endSeq: number): void =>
    env.answer(ptyId, { request: 0, kind: 'snapshot', data, endSeq })
  const ENDED = expect.stringContaining('[session ended]')

  it('a hidden terminal that exits keeps its last screen', async () => {
    const { host, term } = await hiddenS1()
    finalScreen('pty-1', 'last screen', 20)
    env.exit('pty-1', { exitCode: 0 })
    await settle(20)
    expect(term.written).toEqual(['<reset>', 'last screen', ENDED])

    // Shown afterwards: it holds them, and nothing is asked of a PTY that is gone.
    await host.showInHost('A', 's1')
    await settle(20)
    expect(env.api.ptyReveal).not.toHaveBeenCalled()
    expect(term.written).toEqual(['<reset>', 'last screen', ENDED])
  })

  it('covers an exit between a reveal request and its answer', async () => {
    const { host, term } = await hiddenS1()
    await host.showInHost('A', 's1')
    const asked = lastRequest()
    env.emit('pty-1', 'queued', 9)
    finalScreen('pty-1', 'last screen', 20)
    env.exit('pty-1', { exitCode: 0 })
    env.answer('pty-1', { request: asked, data: 'STALE', endSeq: 9 })
    await settle(20)
    expect(term.written).toEqual(['<reset>', 'last screen', ENDED])
  })

  it('writes the screen after an answer being written, and the exit line after both', async () => {
    const { host, term } = await hiddenS1()
    await host.showInHost('A', 's1')
    const long = 'x'.repeat(100_000)
    env.answer('pty-1', { request: lastRequest(), data: long, endSeq: 100_003 })
    finalScreen('pty-1', 'last screen', 200_000)
    env.exit('pty-1', { exitCode: 0 })
    await settle(50)
    const [screen, ended] = term.written.slice(-2)
    expect(screen).toBe('last screen')
    expect(ended).toEqual(ENDED)
    expect(term.written.slice(0, -3).join('')).toBe(long)
  })

  it('ignores a final screen that comes after the exit line, or that it already shows', async () => {
    const late = await hiddenS1()
    env.exit('pty-1', { exitCode: 0 })
    finalScreen('pty-1', 'too late', 20)
    await late.host.showInHost('A', 's1')
    await settle(20)
    expect(late.term.written).toEqual([ENDED])
    expect(env.api.ptyReveal).not.toHaveBeenCalled()

    // Shown and caught up: the screen is already there.
    const term = termOf('pty-2')
    await late.host.showInHost('A', 's2')
    await settle(20)
    env.answer('pty-2', { request: lastRequest(), endSeq: 0 })
    env.emit('pty-2', 'live', 4)
    term.written.length = 0
    finalScreen('pty-2', 'same again', 4)
    env.exit('pty-2', { exitCode: 0 })
    await settle(20)
    expect(term.written).toEqual([ENDED])
  })
})

describe('the probe build the smoke script reads (AC-44)', () => {
  it('marks each reveal when it is asked and when its answer is written', async () => {
    vi.stubEnv('VITE_HARNU_ECHO_PROBE', '1')
    performance.clearMarks()
    const marks = (step: string): number =>
      performance.getEntriesByName(`harnu-reveal:pty-1:${step}`).length
    const { host, term } = await hiddenS1()
    await host.showInHost('A', 's1')
    expect([marks('request'), marks('applied')]).toEqual([1, 0])
    env.answer('pty-1', { request: lastRequest(), data: 'screen', endSeq: 9 })
    await settle(20)
    expect([marks('request'), marks('applied')]).toEqual([1, 1])

    // And what the terminal of a session shows, which a canvas renderer gives no page text for.
    const lines = ['top', 'last line']
    term.buffer.active.length = lines.length
    term.buffer.active.getLine = ((y: number) => ({
      translateToString: () => lines[y]
    })) as never
    const screen = (window as unknown as { __harnuScreen(id: string): string | null }).__harnuScreen
    expect(screen('s1')).toBe('top\nlast line')
    expect(screen('s9')).toBeNull()
    vi.unstubAllEnvs()
  })
})

describe('the seam between an answer and the chunks queued behind it (AC-25)', () => {
  it('a chunk that ends exactly at endSeq is not written again', async () => {
    const { host, term } = await hiddenS1()
    vi.useFakeTimers()
    await host.showInHost('A', 's1')
    // All arrive before the answer; 'four' ends exactly where the answer ends.
    env.emit('pty-1', 'three', 11)
    env.emit('pty-1', 'four', 15)
    env.emit('pty-1', 'five', 19)
    env.answer('pty-1', { request: lastRequest(), data: 'twothreefour', endSeq: 15 })
    await vi.advanceTimersByTimeAsync(50)
    expect(term.written).toEqual(['twothreefour', 'five'])
  })
})

describe('an exit while a reveal is unanswered (AC-25, AC-42)', () => {
  const ENDED = expect.stringContaining('[session ended]')

  /** `s1` shown again, its request out, then what `before` does, then the exit. */
  async function exitsUnanswered(before: (el: HTMLElement) => unknown = () => {}) {
    const { host, el, term } = await hiddenS1()
    vi.useFakeTimers()
    await host.showInHost('A', 's1')
    const asked = lastRequest()
    await before(el)
    env.exit('pty-1', { exitCode: 0 })
    return { term, asked }
  }

  it('runs the fit the reveal was holding', async () => {
    const { term } = await exitsUnanswered(async (el) => {
      await resizeHost(el, 100)
      expect(resizes()).toEqual([])
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(term.cols).toBe(100)
  })

  it('keeps the queued output when no answer comes', async () => {
    const { term } = await exitsUnanswered(() => {
      env.emit('pty-1', 'three', 11)
      env.emit('pty-1', 'four', 15)
    })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(term.written).toEqual(['three', 'four', ENDED])
    expect(env.api.ptyReveal).toHaveBeenCalledTimes(1)
  })

  it('keeps it when the host holds no screen any more', async () => {
    const { term, asked } = await exitsUnanswered(() => env.emit('pty-1', 'three', 11))
    env.answer('pty-1', { request: asked, kind: 'gone', endSeq: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(term.written).toEqual(['three', ENDED])
  })

  it('follows the answer that comes after the exit', async () => {
    const { term, asked } = await exitsUnanswered(() => {
      env.emit('pty-1', 'three', 11)
      env.emit('pty-1', 'four', 15)
    })
    env.answer('pty-1', { request: asked, data: 'twothree', endSeq: 11 })
    await vi.advanceTimersByTimeAsync(50)
    expect(term.written).toEqual(['twothree', 'four', ENDED])
  })
})

describe('a park while a terminal is re-adopted (AC-25)', () => {
  it('asks for no reveal again', async () => {
    env.api.ptyListLive.mockResolvedValue([
      { sessionKey: 's1', ptyId: 'pty-7', cols: 80, rows: 24 }
    ])
    const { host } = await load()
    host.registerHost('A', hostEl(80, 24), { focusRegionId: 'main', primary: true })
    vi.useFakeTimers()
    await host.ensureReadopted()
    await host.showInHost('A', 's1')
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-7', 'none']])

    env.exit('pty-7', { exitCode: 0, reason: 'park' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(env.api.ptyReveal.mock.calls).toEqual([['pty-7', 'none']])
    expect(fakes.FakeTerminal.all[0]!.written).toEqual([])
  })
})

describe('a boot that ran while its terminal was hidden (boot light)', () => {
  it('the boot ends when the reveal writes what was missed', async () => {
    const { host } = await load()
    host.registerHost('A', hostEl(80, 24), { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')
    await host.showInHost('A', 's2')
    expect(host.sessionBoot('s1')!.done).toBe(false)

    vi.useFakeTimers()
    await host.showInHost('A', 's1')
    // Nothing missed yet: the light stays.
    env.answer('pty-1', { request: lastRequest(), endSeq: 0 })
    await vi.advanceTimersByTimeAsync(50)
    expect(host.sessionBoot('s1')!.done).toBe(false)

    await host.showInHost('A', 's2')
    await host.showInHost('A', 's1')
    env.answer('pty-1', { request: lastRequest(), data: 'welcome', endSeq: 7 })
    await vi.advanceTimersByTimeAsync(50)
    expect(termOf('pty-1').written).toContain('welcome')
    expect(host.sessionBoot('s1')!.done).toBe(true)
  })
})
