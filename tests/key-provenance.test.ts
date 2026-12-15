// @vitest-environment jsdom
/* eslint-disable @typescript-eslint/no-empty-function -- addon / ResizeObserver stubs are intentionally no-ops */
/**
 * Which writes to a PTY are the operator's keys (spec 2026-12-09 typing path, S-2, AC-4).
 *
 * A real `@xterm/xterm` Terminal in jsdom, driven by DOM events on its own textarea and by output
 * that makes it answer queries, inside the three places that wire a keyboard to a PTY: a session
 * host, a helper shell and an adopted agent pane. Only the PTY bridge, the font metrics, the WebGL
 * renderer and the addons are faked. What is asserted is the `operator` flag of every `ptyWrite`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const h = vi.hoisted(() => ({ terminals: [] as unknown[] }))

vi.mock('@xterm/xterm', async (importOriginal) => {
  const real = await importOriginal<typeof import('@xterm/xterm')>()
  class Tracked extends real.Terminal {
    constructor(options?: ConstructorParameters<typeof real.Terminal>[0]) {
      super(options)
      h.terminals.push(this)
    }
  }
  return { Terminal: Tracked }
})
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    activate(): void {}
    dispose(): void {}
  }
}))
vi.mock('@xterm/addon-image', () => ({
  ImageAddon: class {
    activate(): void {}
    dispose(): void {}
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

import type { Terminal } from '@xterm/xterm'
import { mount, flushPromises } from '@vue/test-utils'
import { nextTick } from 'vue'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The preload's PTY calls, recording every write and feeding output back. */
function fakeApi() {
  const subs = new Map<string, Set<(data: string, seq: number) => void>>()
  const ptyWrite = vi.fn<(id: string, data: string, operator?: boolean) => void>()
  const api: Record<string, unknown> = {
    ptyCreate: vi.fn(async () => 'pty-1'),
    ptyWrite,
    onPtyData: (id: string, cb: (data: string, seq: number) => void) => {
      if (!subs.has(id)) subs.set(id, new Set())
      subs.get(id)!.add(cb)
      return () => subs.get(id)?.delete(cb)
    },
    onPtyExit: () => () => {},
    ptyListLive: vi.fn(async () => []),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    helpersGet: vi.fn(async () => null),
    helpersSet: vi.fn(async () => {})
  }
  return {
    api: new Proxy(api, { get: (t, p: string) => (p in t ? t[p] : () => () => {}) }),
    ptyWrite,
    /** The program prints `data`. */
    print(ptyId: string, data: string): void {
      for (const cb of subs.get(ptyId) ?? []) cb(data, 0)
    }
  }
}

let env: ReturnType<typeof fakeApi>

beforeEach(() => {
  vi.resetModules()
  h.terminals.length = 0
  document.body.innerHTML = ''
  env = fakeApi()
  ;(window as unknown as { api: unknown }).api = env.api
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {}
  })) as unknown as typeof window.matchMedia
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { readText: async () => 'from the chord', writeText: async () => {} }
  })
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

/** The one terminal the host under test built. */
function terminal(): Terminal {
  expect(h.terminals).toHaveLength(1)
  return h.terminals[0] as Terminal
}

function keydown(term: Terminal, init: KeyboardEventInit): void {
  term.textarea!.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  )
  term.textarea!.dispatchEvent(
    new KeyboardEvent('keyup', { bubbles: true, cancelable: true, ...init })
  )
}

function paste(term: Terminal, text: string): void {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text } })
  term.textarea!.dispatchEvent(event)
}

/** Run `act`, and return what reached the PTY because of it. */
async function writesOf(act: () => void): Promise<Array<{ data: string; operator: boolean }>> {
  env.ptyWrite.mockClear()
  act()
  await sleep(30)
  return env.ptyWrite.mock.calls.map(([, data, operator]) => ({
    data,
    operator: operator === true
  }))
}

/** Every case of AC-4, against one host's terminal and its PTY. */
async function checkProvenance(ptyId: string): Promise<void> {
  const term = terminal()
  const typed = () => keydown(term, { key: 'a', code: 'KeyA', keyCode: 65 })
  const operator = (data: string) => [{ data, operator: true }]
  const automatic = (data: string) => [{ data, operator: false }]

  expect(await writesOf(typed), 'a typed key').toEqual(operator('a'))

  expect(
    await writesOf(() => {
      const textarea = term.textarea!
      textarea.value = ''
      textarea.dispatchEvent(new CompositionEvent('compositionstart'))
      textarea.value = 'に'
      textarea.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'に' }))
      textarea.dispatchEvent(new CompositionEvent('compositionend', { data: 'に' }))
    }),
    'an IME composition'
  ).toEqual(operator('に'))

  expect(await writesOf(() => paste(term, 'pasted')), 'a paste').toEqual(automatic('pasted'))
  expect(await writesOf(typed), 'a key after a paste').toEqual(operator('a'))

  env.print(ptyId, '\x1b[?2004h')
  await sleep(30)
  expect(await writesOf(() => paste(term, 'pasted')), 'a bracketed paste').toEqual(
    automatic('\x1b[200~pasted\x1b[201~')
  )
  expect(
    await writesOf(() =>
      keydown(term, { key: 'V', code: 'KeyV', keyCode: 86, ctrlKey: true, shiftKey: true })
    ),
    'the keymap paste chord'
  ).toEqual(automatic('\x1b[200~from the chord\x1b[201~'))

  expect(
    await writesOf(() =>
      keydown(term, { key: 'Enter', code: 'Enter', keyCode: 13, shiftKey: true })
    ),
    'the keymap Shift+Enter'
  ).toEqual(operator('\x0a'))

  // The PTY host answers queries: the pane's xterm writes nothing for one (typing path, S-5a).
  expect(await writesOf(() => env.print(ptyId, '\x1b[?2004$p')), 'a DECRQM query').toEqual([])
  expect(await writesOf(() => env.print(ptyId, '\x1b[6n')), 'a cursor position query').toEqual([])
  // This xterm does not speak the kitty keyboard protocol, so stand in for one that does.
  term.parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => {
    term.input('\x1b[?1u', false)
    return true
  })
  expect(await writesOf(() => env.print(ptyId, '\x1b[?u')), 'a kitty flags reply').toEqual(
    automatic('\x1b[?1u')
  )
}

async function mountHelper(pane: Record<string, unknown>): Promise<() => void> {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const { i18n } = await import('../src/renderer/src/i18n')
  const { default: Harness } = await import('./fixtures/HelperHarness.vue')
  const wrapper = mount(Harness, {
    props: { panes: [pane as never], worktreePath: '/wt' },
    attachTo: document.body,
    global: { plugins: [i18n] }
  })
  for (let i = 0; i < 6; i++) {
    await flushPromises()
    await nextTick()
  }
  await sleep(30)
  return () => wrapper.unmount()
}

describe('key provenance, in a real xterm', () => {
  it('only typed keys and compositions carry the operator flag', async () => {
    // A session host.
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
    const host = await import('../src/renderer/src/lib/session-host')
    useSessionsStore().folders.push({
      path: '/work/acme',
      alias: 'acme',
      expanded: false,
      sessions: [
        {
          sessionId: 's1',
          projectPath: '/work/acme',
          summary: 's1',
          firstPrompt: 's1',
          fullPath: '/home/u/.claude/projects/-work-acme/s1.jsonl',
          resumable: true,
          modified: new Date().toISOString()
        }
      ]
    } as never)
    host.installSessionHost()
    const el = document.createElement('div')
    document.body.appendChild(el)
    host.registerHost('A', el, { focusRegionId: 'main', primary: true })
    await host.showInHost('A', 's1')
    await sleep(30)
    await checkProvenance('pty-1')
  })

  it('a helper shell marks the same writes', async () => {
    await mountHelper({ id: 'h-1', type: 'shell', cwd: '/wt', ratio: 1 })
    await checkProvenance('pty-1')
  })

  it('an adopted agent pane marks the same writes', async () => {
    await mountHelper({
      id: 't-1',
      type: 'shell',
      cwd: '/wt',
      ratio: 1,
      terminalId: 't-1',
      ptyId: 'agent-pty'
    })
    await checkProvenance('agent-pty')
  })
})
