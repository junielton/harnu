// @vitest-environment jsdom
/**
 * Tabs shell S-6: every pane tab of the folder is mounted, but only the tab its group shows is
 * visible. A hidden tab's host has no size (`display: none`), so measuring it gives a 2x1 grid. A
 * terminal tab that mounts or re-attaches hidden must keep a sane size and never tell its PTY 2x1:
 * a shell restored behind another tab, or an agent's terminal (it opens unfocused), would otherwise
 * run at two columns until the operator shows it.
 */
/* eslint-disable @typescript-eslint/no-empty-function -- xterm / ResizeObserver stubs are intentionally no-ops */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'

const hoisted = vi.hoisted(() => {
  const focused: unknown[] = []
  class FakeTerminal {
    options: Record<string, unknown>
    cols = 80
    rows = 24
    element: HTMLElement | null = null
    constructor(opts: Record<string, unknown>) {
      this.options = opts ?? {}
    }
    loadAddon(): void {}
    attachCustomKeyEventHandler(): void {}
    open(host: HTMLElement): void {
      this.element = document.createElement('div')
      host.appendChild(this.element)
    }
    onData(): { dispose(): void } {
      return { dispose() {} }
    }
    onResize(): { dispose(): void } {
      return { dispose() {} }
    }
    write(): void {}
    resize(c: number, r: number): void {
      this.cols = c
      this.rows = r
    }
    focus(): void {
      focused.push(this)
    }
    refresh(): void {}
    registerLinkProvider(): { dispose(): void } {
      return { dispose() {} }
    }
    dispose(): void {}
  }
  /** jsdom has no layout: a host under `display: none` measures as the 2x1 floor, as in the app. */
  const measure = (el: HTMLElement): { cols: number; rows: number } => {
    for (let n: HTMLElement | null = el; n; n = n.parentElement) {
      if (n.style.display === 'none') return { cols: 2, rows: 1 }
    }
    return { cols: 100, rows: 40 }
  }
  return { FakeTerminal, measure, focused }
})

vi.mock('@xterm/xterm', () => ({ Terminal: hoisted.FakeTerminal }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
vi.mock('@renderer/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: () => Promise.resolve(),
  measureCells: (el: HTMLElement) => hoisted.measure(el),
  measureXtermCells: (el: HTMLElement) => hoisted.measure(el)
}))
vi.mock('@renderer/lib/adopt-pty', () => ({ adoptTerminal: async () => () => {} }))

import Harness from './fixtures/HiddenTabHarness.vue'
import { i18n } from '@renderer/i18n'

const ptyCreate = vi.fn(async (_args: { cols: number; rows: number }) => 'pty-1')
const ptyResize = vi.fn()

beforeEach(() => {
  hoisted.focused.length = 0
  ptyCreate.mockClear()
  ptyResize.mockClear()
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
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
      return p in t ? t[p] : () => () => {}
    }
  })
  setActivePinia(createPinia())
})

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await flushPromises()
    await nextTick()
  }
}

const tiny = (c: unknown[]): boolean => (c[1] as number) < 10 || (c[2] as number) < 5

describe('a terminal tab mounted hidden keeps a sane size', () => {
  it('an operator shell restored behind another tab does not start its PTY at 2x1', async () => {
    const w = mount(Harness, {
      props: {
        pane: { id: 'h-hidden-shell', type: 'shell', cwd: '/wt', ratio: 1 },
        worktreePath: '/wt',
        shown: false
      },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    expect(ptyCreate).toHaveBeenCalledTimes(1)
    const args = ptyCreate.mock.calls[0][0]
    expect(args.cols).toBeGreaterThanOrEqual(10)
    expect(args.rows).toBeGreaterThanOrEqual(5)
    expect(ptyResize.mock.calls.filter(tiny)).toEqual([])
    w.unmount()
  })

  it("an agent's terminal adopted while hidden never shrinks main's PTY to 2x1", async () => {
    const w = mount(Harness, {
      props: {
        pane: {
          id: 'h-agent',
          type: 'shell',
          cwd: '/wt',
          ratio: 1,
          origin: 'agent',
          terminalId: 'term-1',
          ptyId: 'pty-agent',
          ownerSessionId: 'synthetic-aaa',
          spawnedAt: 0
        } as never,
        worktreePath: '/wt',
        shown: false
      },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    expect(ptyCreate).not.toHaveBeenCalled()
    expect(ptyResize.mock.calls.filter(tiny)).toEqual([])
    w.unmount()
  })

  it('a hidden tab re-attached after a folder switch keeps its grid', async () => {
    const pane = { id: 'h-reattach', type: 'shell', cwd: '/wt', ratio: 1 } as const
    const first = mount(Harness, {
      props: { pane: { ...pane }, worktreePath: '/wt', shown: true },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    first.unmount() // folder switch: the pane layer unmounts, the live terminal is detached
    ptyResize.mockClear()
    const again = mount(Harness, {
      props: { pane: { ...pane }, worktreePath: '/wt', shown: false },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    expect(ptyResize.mock.calls.filter(tiny)).toEqual([])
    again.unmount()
  })
})

/**
 * An agent's pane never takes the focus (spec, until S-7: it opens unfocused). A terminal an agent opens in an empty
 * group is the tab that group shows, so it mounts visible: it still must not take the keyboard from the operator.
 */
describe("an agent's terminal never takes the keyboard", () => {
  it('a shown agent terminal does not focus itself when it mounts', async () => {
    const w = mount(Harness, {
      props: {
        pane: {
          id: 'h-agent-shown',
          type: 'shell',
          cwd: '/wt',
          ratio: 1,
          origin: 'agent',
          terminalId: 'term-2',
          ptyId: 'pty-agent-2',
          ownerSessionId: 'synthetic-bbb',
          spawnedAt: 0
        } as never,
        worktreePath: '/wt',
        shown: true
      },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    expect(hoisted.focused).toEqual([])
    w.unmount()
  })

  it('an operator shell still focuses itself when it opens', async () => {
    const w = mount(Harness, {
      props: {
        pane: { id: 'h-op-shown', type: 'shell', cwd: '/wt', ratio: 1 },
        worktreePath: '/wt',
        shown: true
      },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    expect(hoisted.focused.length).toBeGreaterThan(0)
    w.unmount()
  })
})
