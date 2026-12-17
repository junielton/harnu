// @vitest-environment jsdom
/**
 * S-6 (typing-path spec): a visible helper shell draws with WebGL, within the renderer's context cap,
 * and its grid is sized from the renderer it really uses. The real GPU renderer module and the real
 * cell measurement run here; only the layout jsdom lacks is given: a 800x480 pane, a 15 px measuring
 * span of 8 px glyphs, 20 px DOM rows and a 7x20 WebGL cell.
 */
/* eslint-disable @typescript-eslint/no-empty-function -- xterm / ResizeObserver stubs are intentionally no-ops */
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'

const hoisted = vi.hoisted(() => {
  interface Cell {
    width: number
    height: number
  }
  const terminals: FakeTerminal[] = []
  const addons: FakeWebglAddon[] = []
  /** The most contexts held at once, counted from the addons themselves. */
  const contexts = { live: 0, peak: 0 }

  class FakeTerminal {
    options: Record<string, unknown>
    cols = 80
    rows = 24
    element: HTMLElement | null = null
    _core: { _renderService: { dimensions: { css: { cell?: Cell } } } } = {
      _renderService: { dimensions: { css: {} } }
    }
    constructor(opts: Record<string, unknown>) {
      this.options = opts ?? {}
      terminals.push(this)
    }
    /** xterm's DOM renderer: one element per row. The WebGL renderer has none. */
    drawDom(): void {
      const rows = document.createElement('div')
      rows.className = 'xterm-rows'
      rows.appendChild(document.createElement('div'))
      this.element?.appendChild(rows)
    }
    get webgl(): boolean {
      return !!this._core._renderService.dimensions.css.cell
    }
    loadAddon(addon: { activate?: (term: unknown) => void }): void {
      addon.activate?.(this)
    }
    attachCustomKeyEventHandler(): void {}
    open(host: HTMLElement): void {
      this.element = document.createElement('div')
      this.element.className = 'xterm'
      host.appendChild(this.element)
      this.drawDom()
    }
    onData(): { dispose(): void } {
      return { dispose() {} }
    }
    onResize(): { dispose(): void } {
      return { dispose() {} }
    }
    write(): void {}
    resize(cols: number, rows: number): void {
      this.cols = cols
      this.rows = rows
    }
    focus(): void {}
    refresh(): void {}
    registerLinkProvider(): { dispose(): void } {
      return { dispose() {} }
    }
    dispose(): void {}
  }

  class FakeWebglAddon {
    term: FakeTerminal | null = null
    loss: (() => void) | null = null
    disposed = false
    constructor() {
      addons.push(this)
    }
    onContextLoss(cb: () => void): { dispose(): void } {
      this.loss = cb
      return { dispose: () => (this.loss = null) }
    }
    activate(term: FakeTerminal): void {
      this.term = term
      term.element?.querySelector('.xterm-rows')?.remove()
      term._core._renderService.dimensions.css.cell = { width: 7, height: 20 }
      contexts.peak = Math.max(contexts.peak, ++contexts.live)
    }
    dispose(): void {
      if (this.disposed || !this.term) return
      this.disposed = true
      contexts.live--
      delete this.term._core._renderService.dimensions.css.cell
      this.term.drawDom()
    }
  }

  return { terminals, addons, contexts, FakeTerminal, FakeWebglAddon }
})

vi.mock('@xterm/xterm', () => ({ Terminal: hoisted.FakeTerminal }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: hoisted.FakeWebglAddon }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('@renderer/lib/terminal-inset', () => ({ terminalInsetStyle: () => 'padding: 0px' }))

import HelperPane from '@renderer/components/HelperPane.vue'
import {
  MAX_GPU_CONTEXTS,
  liveGpuContextCount,
  resetGpuRendererForTests
} from '@renderer/lib/terminal-gpu-renderer'
import { i18n } from '@renderer/i18n'

/** The grid that fits the 800x480 pane under each renderer. */
const WEBGL_GRID = { cols: 111, rows: 24 }
const DOM_GRID = { cols: 97, rows: 24 }

let spawned = 0
const ptyCreate = vi.fn(async () => `pty-${++spawned}`)
const ptyResize = vi.fn()
const observers = new Set<() => void>()
const mounted: VueWrapper[] = []

const layoutProps = ['clientWidth', 'clientHeight'] as const
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 480
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const span = this.tagName === 'SPAN'
    return { width: span ? 80 : 800, height: span ? 15 : 20 } as DOMRect
  })
})
afterAll(() => {
  for (const name of layoutProps)
    delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
  vi.restoreAllMocks()
})

beforeEach(() => {
  ptyCreate.mockClear()
  ptyResize.mockClear()
  observers.clear()
  hoisted.terminals.length = 0
  hoisted.addons.length = 0
  hoisted.contexts.live = 0
  hoisted.contexts.peak = 0
  resetGpuRendererForTests()
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    constructor(private cb: () => void) {}
    observe(): void {
      observers.add(this.cb)
    }
    unobserve(): void {}
    disconnect(): void {
      observers.delete(this.cb)
    }
  }
  const api = {
    ptyCreate,
    ptyResize,
    ptyDestroy: vi.fn(),
    ptyWrite: vi.fn(),
    onPtyData: vi.fn(() => () => {}),
    onPtyExit: vi.fn(() => () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, p: string) {
      if (p === 'ptyHideEnabled') return false
      return p in t ? t[p] : () => () => {}
    }
  })
  setActivePinia(createPinia())
})

afterEach(async () => {
  for (const w of mounted.splice(0)) w.unmount()
  // Disposes every live helper, as closing the window does, so no test sees another's terminals.
  window.dispatchEvent(new Event('beforeunload'))
  await settle()
  document.body.innerHTML = ''
})

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await nextTick()
  }
  // A freed context is offered to a waiting pane on a later task.
  await new Promise((r) => setTimeout(r, 0))
  await flushPromises()
}

interface Shell {
  w: VueWrapper
  term: InstanceType<typeof hoisted.FakeTerminal>
  id: string
}

async function openShell(id: string, concealed = false): Promise<Shell> {
  const w = mount(HelperPane, {
    props: { pane: { id, type: 'shell', cwd: '/wt', ratio: 1 }, worktreePath: '/wt', concealed },
    attachTo: document.body,
    global: { plugins: [i18n] }
  })
  mounted.push(w)
  await settle()
  return { w, term: hoisted.terminals[hoisted.terminals.length - 1], id }
}

async function openShells(prefix: string, count: number): Promise<Shell[]> {
  const shells: Shell[] = []
  for (let i = 0; i < count; i++) shells.push(await openShell(`${prefix}-${i}`))
  return shells
}

const grid = (shell: Shell): { cols: number; rows: number } => ({
  cols: shell.term.cols,
  rows: shell.term.rows
})

/** What the PTY of the shell spawned `n`-th was told last. */
const ptySize = (n: number): unknown[] | undefined =>
  ptyResize.mock.calls
    .filter((c) => c[0] === `pty-${n}`)
    .at(-1)
    ?.slice(1)

describe('a helper shell draws on the GPU', () => {
  it('a visible helper shell uses webgl below the cap and dom past it', async () => {
    const first = spawned + 1
    const one = await openShell('cap-one')
    expect(one.term.webgl).toBe(true)
    expect(grid(one)).toEqual(WEBGL_GRID)
    const shells = [one, ...(await openShells('cap', MAX_GPU_CONTEXTS - 1))]
    for (const shell of shells) {
      expect(shell.term.webgl).toBe(true)
      expect(grid(shell)).toEqual(WEBGL_GRID)
    }
    expect(ptySize(first)).toEqual([WEBGL_GRID.cols, WEBGL_GRID.rows])

    const past = await openShell('cap-past')
    expect(past.term.webgl).toBe(false)
    expect(grid(past)).toEqual(DOM_GRID)
    expect(liveGpuContextCount()).toBe(MAX_GPU_CONTEXTS)

    // A lost context: DOM, at the DOM grid, and a resize of the pane does not take another.
    const lost = hoisted.addons[0]
    lost.loss?.()
    await settle()
    for (const resized of [...observers]) resized()
    await settle()
    expect(shells[0].term.webgl).toBe(false)
    expect(grid(shells[0])).toEqual(DOM_GRID)
    expect(ptySize(first)).toEqual([DOM_GRID.cols, DOM_GRID.rows])
  })

  it('contexts are returned when a helper shell leaves the screen', async () => {
    const one = await openShell('back-one')
    expect(one.term.webgl).toBe(true)
    await one.w.setProps({ concealed: true })
    await settle()
    expect(one.term.webgl).toBe(false)
    await one.w.setProps({ concealed: false })
    await settle()
    expect(one.term.webgl).toBe(true)
    const shells = [one, ...(await openShells('back', MAX_GPU_CONTEXTS - 1))]
    const waiting = await openShell('back-waiting')
    expect(waiting.term.webgl).toBe(false)

    // Its tab is no longer shown: the context goes to the visible shell that had none.
    await shells[0].w.setProps({ concealed: true })
    await settle()
    expect(shells[0].term.webgl).toBe(false)
    expect(waiting.term.webgl).toBe(true)
    expect(grid(waiting)).toEqual(WEBGL_GRID)

    // A folder switch unmounts the pane: its context is free for the next one on screen.
    shells[1].w.unmount()
    mounted.splice(mounted.indexOf(shells[1].w), 1)
    await settle()
    expect(liveGpuContextCount()).toBe(MAX_GPU_CONTEXTS - 1)
    const next = await openShell('back-next')
    expect(next.term.webgl).toBe(true)

    // Shown again with every context taken, it draws with DOM, then takes the one a closed shell leaves.
    await shells[0].w.setProps({ concealed: false })
    await settle()
    expect(shells[0].term.webgl).toBe(false)
    expect(grid(shells[0])).toEqual(DOM_GRID)
    await next.w.setProps({ concealed: true })
    await settle()
    expect(shells[0].term.webgl).toBe(true)
    expect(grid(shells[0])).toEqual(WEBGL_GRID)

    // A shell mounted off screen takes none.
    const unseen = await openShell('back-unseen', true)
    expect(unseen.term.webgl).toBe(false)
    expect(hoisted.contexts.peak).toBe(MAX_GPU_CONTEXTS)

    window.dispatchEvent(new Event('beforeunload'))
    expect(liveGpuContextCount()).toBe(0)
    expect(hoisted.contexts.live).toBe(0)
  })

  it('a helper shell that gives its context back does not draw its rows while off screen', async () => {
    const one = await openShell('quiet-one')
    expect(one.term.webgl).toBe(true)
    // xterm's render service knows a terminal on screen is not paused. When the GPU renderer goes,
    // xterm builds a DOM renderer and draws every row at once: off screen each cell measures 0 wide,
    // is never cached and costs a forced layout, so ten shells leaving together stalled the window.
    const service = one.term._core._renderService as { _isPaused?: boolean }
    service._isPaused = false
    const pausedWhenDomCameBack: boolean[] = []
    const drawDom = one.term.drawDom.bind(one.term)
    one.term.drawDom = (): void => {
      pausedWhenDomCameBack.push(service._isPaused === true)
      drawDom()
    }

    await one.w.setProps({ concealed: true })
    await settle()
    expect(one.term.webgl).toBe(false)
    expect(pausedWhenDomCameBack).toEqual([true])
  })

  it('the DOM renderer a shell leaves behind draws nothing until the shell is shown again', async () => {
    const one = await openShell('mute-one')
    const service = one.term._core._renderService as { _renderer?: { value?: unknown } }
    // A frame queued while the shell streamed still fires on the renderer xterm builds when the context
    // goes, and so does xterm's own selection refresh: neither looks at the pause.
    const drawn = vi.fn()
    // As in xterm, the draw is a method of the renderer's class, not a property of the instance.
    class FakeDomRenderer {
      renderRows(start: number, end: number): void {
        drawn(start, end)
      }
    }
    const drawDom = one.term.drawDom.bind(one.term)
    one.term.drawDom = (): void => {
      service._renderer = { value: new FakeDomRenderer() }
      drawDom()
    }
    const renderer = (): { renderRows(start: number, end: number): void } =>
      (service._renderer as { value: { renderRows(start: number, end: number): void } }).value

    await one.w.setProps({ concealed: true })
    await settle()
    renderer().renderRows(0, 23)
    expect(drawn).not.toHaveBeenCalled()

    // Shown again with every context taken, it draws with DOM, and draws its rows.
    const others = await openShells('mute-fill', MAX_GPU_CONTEXTS)
    expect(others.every((shell) => shell.term.webgl)).toBe(true)
    await one.w.setProps({ concealed: false })
    await settle()
    expect(one.term.webgl).toBe(false)
    renderer().renderRows(0, 23)
    expect(drawn).toHaveBeenCalledTimes(1)
  })

  it('a lost context refits the grid to the DOM renderer with no resize of the pane', async () => {
    const one = await openShell('loss-refit')
    expect(one.term.webgl).toBe(true)
    expect(grid(one)).toEqual(WEBGL_GRID)

    // No observer fires: only the refit the loss itself asks for can move the grid.
    hoisted.addons.find((addon) => addon.term === one.term)?.loss?.()
    await settle()
    expect(one.term.webgl).toBe(false)
    expect(grid(one)).toEqual(DOM_GRID)
  })

  it('a resize xterm queued while the shell was off screen is applied when it is shown again', async () => {
    const one = await openShell('paused-resize')
    // xterm queues a resize while its render service is paused and applies it when it resumes.
    const queued: string[] = []
    let pending: (() => void) | null = null
    const service = one.term._core._renderService as {
      _isPaused?: boolean
      _pausedResizeTask?: { set(task: () => void): void; flush(): void }
    }
    service._pausedResizeTask = {
      set: (task) => (pending = task),
      flush: () => {
        const task = pending
        pending = null
        task?.()
      }
    }

    await one.w.setProps({ concealed: true })
    await settle()
    expect(service._isPaused).toBe(true)
    service._pausedResizeTask.set(() => queued.push('resize'))
    expect(queued).toEqual([])

    await one.w.setProps({ concealed: false })
    await settle()
    expect(service._isPaused).toBe(false)
    expect(queued).toEqual(['resize'])
  })

  it('a shell that draws on the GPU is fitted without a DOM probe', async () => {
    const one = await openShell('no-probe')
    expect(one.term.webgl).toBe(true)
    // The grid comes from the cell the renderer draws: a probe element appended and measured would force
    // a layout per shell, which is most of the time a layout flip of many shells takes.
    const created = vi.spyOn(document, 'createElement')
    await one.w.setProps({ concealed: true })
    await settle()
    await one.w.setProps({ concealed: false })
    await settle()
    for (const resized of [...observers]) resized()
    await settle()
    const probes = created.mock.calls.filter(([tag]) => tag === 'span').length
    created.mockRestore()
    expect(one.term.webgl).toBe(true)
    expect(grid(one)).toEqual(WEBGL_GRID)
    expect(probes).toBe(0)
  })
})
