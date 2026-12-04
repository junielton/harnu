// @vitest-environment jsdom
/**
 * A terminal tab keeps the inset a session has. Before S-6 a side terminal sat under its own
 * header and a session in the main pane carried `padding: 14px 24px 0`; once side panes became
 * tabs the header went away and the terminal's prompt touched the divider on its left. The inset
 * lives on the element the grid is measured from, so the column count leaves room for it.
 */
/* eslint-disable @typescript-eslint/no-empty-function -- xterm / ResizeObserver stubs are intentionally no-ops */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'

const hoisted = vi.hoisted(() => {
  const measured: HTMLElement[] = []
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
    focus(): void {}
    refresh(): void {}
    registerLinkProvider(): { dispose(): void } {
      return { dispose() {} }
    }
    dispose(): void {}
  }
  return { measured, FakeTerminal }
})

vi.mock('@xterm/xterm', () => ({ Terminal: hoisted.FakeTerminal }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@renderer/lib/terminalMetrics', () => ({
  ensureTerminalFontLoaded: () => Promise.resolve(),
  measureCells: (el: HTMLElement) => {
    hoisted.measured.push(el)
    return { cols: 80, rows: 24 }
  },
  measureXtermCells: (el: HTMLElement) => {
    hoisted.measured.push(el)
    return { cols: 80, rows: 24 }
  }
}))

import Harness from './fixtures/HelperHarness.vue'
import { i18n } from '@renderer/i18n'
import { TERMINAL_INSET } from '@renderer/lib/terminal-inset'

beforeEach(() => {
  hoisted.measured.length = 0
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  const api = {
    ptyCreate: vi.fn(async () => 'pty-1'),
    ptyDestroy: vi.fn(),
    ptyWrite: vi.fn(),
    ptyResize: vi.fn(),
    onPtyData: vi.fn(() => () => {}),
    onPtyExit: vi.fn(() => () => {}),
    helpersGet: vi.fn(async () => null),
    helpersSet: vi.fn(async () => {})
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get(t: Record<string, unknown>, p: string) {
      return p in t ? t[p] : () => () => {}
    }
  })
  setActivePinia(createPinia())
})

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await nextTick()
  }
}

describe('a terminal tab keeps the inset of a session', () => {
  it('the session inset is the one the main pane always had', () => {
    expect(TERMINAL_INSET).toEqual({ top: 14, x: 24 })
  })

  it('a shell tab pads its grid like a session, on the element the grid is measured from', async () => {
    const wrapper = mount(Harness, {
      props: { panes: [{ id: 'h-1', type: 'shell', cwd: '/wt', ratio: 1 }], worktreePath: '/wt' },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    expect(hoisted.measured.length).toBeGreaterThan(0)
    const host = hoisted.measured[0]
    expect(host.style.paddingTop).toBe('14px')
    expect(host.style.paddingLeft).toBe('24px')
    expect(host.style.paddingRight).toBe('24px')
    expect(host.style.paddingBottom).toBe('0px')
    wrapper.unmount()
  })

  it('the review companion keeps room for its header and gets the same sides', async () => {
    const wrapper = mount(Harness, {
      props: {
        panes: [{ id: 'h-2', type: 'review-companion', cwd: '/wt', ratio: 1 }],
        worktreePath: '/wt'
      },
      attachTo: document.body,
      global: { plugins: [i18n] }
    })
    await settle()
    const host = wrapper.find('[aria-label]').element as HTMLElement
    expect(host.style.paddingTop).toBe('24px')
    expect(host.style.paddingLeft).toBe('24px')
    expect(host.style.paddingRight).toBe('24px')
    wrapper.unmount()
  })
})
