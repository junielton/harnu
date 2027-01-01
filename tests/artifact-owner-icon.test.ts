// @vitest-environment jsdom
/**
 * Artifacts S-2: the owner icon in a pane bar (docs/specs/2026-12-30-artifacts/spec.md, AC-58, AC-59, AC-60).
 *
 * The real `TabLayout`, panes, stores and tab sync run; only xterm, the font metrics and `window.api` are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest'
import {
  bootShell,
  fakeApi,
  resetShell,
  settle,
  type ShellEnv,
  loadShell,
  SHELL_LOAD_TIMEOUT
} from './helpers/tab-shell-env'

vi.mock('@xterm/xterm', async () => ({
  Terminal: (await import('./helpers/tab-shell-env')).FakeTerminal
}))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-image', () => ({ ImageAddon: class {} }))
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
vi.mock('../src/renderer/src/lib/terminalKeymap', () => ({ installTerminalKeymap: () => {} }))

// jsdom has no layout, and the markdown pane's editor measures ranges.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList

const A = '/work/acme'
const REPORT = '/work/acme/.harnu/out/report.md'

type Api = Record<string, ReturnType<typeof vi.fn>>
let env: ShellEnv
let api: Api
let gates: () => Promise<unknown>

// The shell's first load can outlast a test's timeout (see `loadShell`).
beforeAll(async () => {
  await loadShell()
  await import('../src/renderer/src/stores/browser')
}, SHELL_LOAD_TIMEOUT)

beforeEach(async () => {
  vi.resetModules()
  gates = async () => ({ claude: { resume: true } })
  api = fakeApi({
    markdownRead: vi.fn(async (path: string) => ({
      ok: true,
      path,
      content: '# Report',
      kind: 'text'
    })),
    adaptersGates: vi.fn(() => gates()),
    canvasRead: vi.fn(async () => ({ ok: false, code: 'NOT_FOUND' })),
    walkLoad: vi.fn(async () => ({ ok: false, error: 'WALK_NOT_FOUND' })),
    browserDisconnect: vi.fn(async () => true)
  }) as Api
  resetShell(api)
  env = await bootShell({ [A]: ['s1', 's2'] })
})

afterEach(() => env.wrapper.unmount())

/** Select `id` as the operator does, and let its tab and terminal come up. */
async function select(id: string): Promise<void> {
  env.sessions.select(id)
  await settle()
}

/** A file tab, on screen. `owner` as an agent's open stamps it; `by: 'operator'` is the operator's own open. */
async function openReport(who: { by: 'agent' | 'operator'; owner?: string }): Promise<string> {
  const id = env.helpers.addMarkdownHelper(
    A,
    REPORT,
    A,
    who.by === 'agent' ? { origin: 'agent', ownerSessionId: who.owner } : undefined
  )
  await settle()
  env.sync.focusTabOf(A, id)
  await settle()
  return id
}

const icons = (): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>('[data-testid="artifact-owner"]')
]
const icon = (): HTMLElement => {
  const found = icons()
  expect(found).toHaveLength(1)
  return found[0]!
}
const box = (): HTMLElement => icon().querySelector<HTMLElement>('[data-owner-box]')!
const glyph = (): string => icon().querySelector('svg')!.getAttribute('class')!

describe('state follows the selected session', () => {
  it('draws "its session", "another session" and "unknown" apart, and follows the selection', async () => {
    await select('s1')
    await openReport({ by: 'agent', owner: 's1' })

    expect(icon().dataset.state).toBe('mine')
    expect(icon().className).toContain('text-artifact-own')
    expect(box().className).not.toContain('bg-warning')
    expect(glyph()).toContain('lucide-layers')

    await select('s2')
    expect(icon().dataset.state).toBe('other')
    expect(icon().className).toContain('text-bg')
    expect(icon().className).not.toContain('text-artifact-own')
    expect(box().className).toContain('bg-warning')
    expect(glyph()).toContain('lucide-layers')

    await select('s1')
    expect(icon().dataset.state).toBe('mine')
  })

  it('draws a muted question mark when an agent opened it and nobody is proven', async () => {
    await select('s2')
    await openReport({ by: 'agent' })

    expect(icon().dataset.state).toBe('unknown')
    expect(icon().className).toContain('text-artifact-unknown')
    expect(box().className).not.toContain('bg-warning')
    expect(glyph()).toContain('question')
    await select('s1')
    expect(icon().dataset.state).toBe('unknown')
  })

  // A host pane may restyle its buttons (the walk pane sets `button { color: inherit }`), so the state's colour
  // has to sit on an element such a rule cannot reach.
  it('keeps the state colour on a box that is not a button', async () => {
    await openReport({ by: 'agent', owner: 's1' })
    await select('s1')
    expect(box().tagName).not.toBe('BUTTON')
    expect(box().className).toContain('text-artifact-own')
    await select('s2')
    expect(box().className).toContain('text-bg')
    expect(box().className).not.toContain('text-artifact-own')
  })

  it('draws nothing on a tab the operator opened', async () => {
    await select('s1')
    await openReport({ by: 'operator' })

    expect(document.querySelector('[data-testid="markdown-pane"], header')).not.toBeNull()
    expect(icons()).toHaveLength(0)
  })

  it('sits last in the pane bar', async () => {
    await select('s1')
    await openReport({ by: 'agent', owner: 's1' })
    expect(icon().closest('header')!.lastElementChild).toBe(icon())
  })
})

describe('one icon and no name in every kind of pane', () => {
  const OWNER = { origin: 'agent', ownerSessionId: 's1' } as const
  const OPEN: Array<[string, () => string]> = [
    ['an image', () => env.helpers.addMarkdownHelper(A, `${A}/.harnu/out/chart.png`, A, OWNER)],
    [
      'a canvas',
      () => env.helpers.addCanvasHelper(A, `${A}/.harnu/out/canvas/map.harnucanvas.json`, A, OWNER)
    ],
    ['a walk', () => env.helpers.addWalkHelper(A, 'wlk-1', 'run-1', OWNER)]
  ]

  it.each(OPEN)('shows it on %s, last in the bar', async (_kind, open) => {
    await select('s2')
    const id = open()
    await settle()
    env.sync.focusTabOf(A, id)
    await settle()

    const bar = icon().closest('header')!
    expect(bar.lastElementChild).toBe(icon())
    expect(bar.textContent).not.toContain('Session s1')
    expect(icon().textContent?.trim()).toBe('')
  })
})

describe('tooltip and go to owner', () => {
  const words = (): [string, string] => [
    icon().getAttribute('title')!,
    icon().getAttribute('aria-label')!
  ]
  const both = (text: string): [string, string] => [text, text]

  it('names its own session', async () => {
    await select('s1')
    await openReport({ by: 'agent', owner: 's1' })
    expect(words()).toEqual(both('This session: Session s1'))
  })

  it('names another session with a process, and offers to go there', async () => {
    await select('s1')
    await select('s2')
    await openReport({ by: 'agent', owner: 's1' })
    expect(words()).toEqual(both('From Session s1. Click to go to it.'))
    expect(icon().tagName).toBe('BUTTON')
    expect((icon() as HTMLButtonElement).type).toBe('button')
    expect(words()[0]).not.toContain('parked')

    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
    expect(icon().dataset.state).toBe('mine')
  })

  /** What a browser does with Enter on a focused button: unless something cancelled the key, it clicks it. */
  function pressEnter(el: HTMLElement): void {
    el.focus()
    expect(document.activeElement).toBe(el)
    const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    if (el.dispatchEvent(key) && el.tagName === 'BUTTON') el.click()
  }

  it('goes to the owner on Enter', async () => {
    await select('s1')
    await select('s2')
    await openReport({ by: 'agent', owner: 's1' })
    pressEnter(icon())
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
  })

  it('says a parked owner is parked, and a click wakes its row', async () => {
    await select('s2')
    env.sessions.findSessionById('s1')!.hibernated = true
    await openReport({ by: 'agent', owner: 's1' })
    expect(words()).toEqual(both('From Session s1. Click to go to it. Owner is parked.'))
    const resumes = () =>
      api.ptyCreate!.mock.calls.filter(([a]) => a.sessionKey === 's1' && a.kind === 'claude-resume')
        .length
    expect(resumes()).toBe(0)

    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
    expect(resumes()).toBe(1)
  })

  it('says the tab of a closed owner is closed, and a click opens it again', async () => {
    await select('s2')
    await openReport({ by: 'agent', owner: 's1' })
    expect(words()).toEqual(both('From Session s1. Click to go to it. Owner tab is closed.'))
    const tabsOfS1 = () => Object.values(env.tabs.layoutOf(A).tabs).filter((t) => t.target === 's1')
    expect(tabsOfS1()).toHaveLength(0)

    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
    expect(tabsOfS1()).toHaveLength(1)
  })

  it('waits for what the provider can do before it opens a closed owner', async () => {
    let answer!: (v: unknown) => void
    gates = () => new Promise((resolve) => (answer = resolve))
    await select('s2')
    await openReport({ by: 'agent', owner: 's1' })

    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe('s2')

    answer({ claude: { resume: true } })
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
  })

  it('says the origin is unknown, and a click does nothing', async () => {
    await select('s2')
    await openReport({ by: 'agent' })
    expect(words()).toEqual(both('Origin unknown'))
    expect(icon().tagName).toBe('SPAN')
    expect(icon().getAttribute('role')).toBe('img')
    expect(icon().tabIndex).toBe(0)

    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe('s2')
  })
})

describe('merged with the browser agent icon', () => {
  const PANE = 'bp-1'

  /** An agent's browser pane on screen, as `browser_open` leaves it: owned by s1, the agent connected. */
  async function openBrowser(over: Record<string, unknown> = {}): Promise<void> {
    env.helpers.addBrowserHelper(
      A,
      {
        paneId: PANE,
        name: '',
        url: 'http://localhost:5173/',
        openedBy: 'agent',
        partition: 'agent',
        ownerSessionId: 's1'
      },
      { origin: 'agent', ownerSessionId: 's1' }
    )
    await show({ openedBy: 'agent', ownerSessionId: 's1', ...over })
  }

  /** Main's state of the pane, as the store would hold it, and the pane's tab on screen. */
  async function show(over: Record<string, unknown>): Promise<void> {
    const { useBrowserStore } = await import('../src/renderer/src/stores/browser')
    useBrowserStore().states[PANE] = {
      paneId: PANE,
      url: 'http://localhost:5173/',
      title: 'Retry dashboard',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      origin: 'local',
      openedBy: 'operator',
      partition: 'operator',
      flagged: null,
      pausedUntil: null,
      disconnected: false,
      ownerSessionId: null,
      notice: null,
      agentReads: false,
      leaseActive: false,
      networkUntil: null,
      zoom: 1,
      emulation: {},
      downloadPrompt: null,
      pagePath: null,
      allowNetwork: false,
      pageFileRemoved: false,
      discarded: null,
      tabs: [],
      activeTabId: '',
      lastFocusedAt: null,
      ...over
    } as never
    await settle()
    env.sync.focusTabOf(A, PANE)
    await settle()
  }

  const header = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="browser-pane"] header')!
  const inHeader = (testid: string): HTMLElement | null =>
    header().querySelector<HTMLElement>(`[data-testid="${testid}"]`)

  it('shows the owner once: the agent icon is this icon, with Disconnect beside it', async () => {
    await select('s1')
    await openBrowser()

    expect(header().querySelectorAll('[data-testid="artifact-owner"]')).toHaveLength(1)
    expect(inHeader('agent-icon')).toBeNull()
    expect(inHeader('agent-connection-chip')).toBeNull()
    expect(glyph()).toContain('lucide-bot')
    expect(box().className).toContain('rounded-full')
    expect(icon().getAttribute('title')).toBe('This session: Session s1 Agent connected.')
    expect(header().lastElementChild).toBe(icon())

    const off = inHeader('browser-disconnect')!
    expect(off.getAttribute('aria-label')).toBeTruthy()
    expect(off.compareDocumentPosition(icon()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    off.click()
    await settle()
    expect(api.browserDisconnect).toHaveBeenCalledWith(PANE)
  })

  it('leaves the paused pill as it was, with the plain owner icon after it', async () => {
    await select('s2')
    await openBrowser({ pausedUntil: Date.now() + 60_000 })

    const pill = inHeader('browser-chip')!
    expect(pill.dataset.chip).toBe('paused')
    expect(inHeader('browser-resume')).not.toBeNull()
    expect(pill.querySelector('[data-testid="browser-disconnect"]')).not.toBeNull()
    expect(header().querySelectorAll('[data-testid="artifact-owner"]')).toHaveLength(1)
    expect(glyph()).toContain('lucide-layers')
  })

  it('leaves the disconnected pill as it was', async () => {
    await select('s1')
    await openBrowser({ disconnected: true })

    const pill = inHeader('browser-chip')!
    expect(pill.dataset.chip).toBe('disconnected')
    expect(inHeader('browser-disconnect')).toBeNull()
    expect(header().querySelectorAll('[data-testid="artifact-owner"]')).toHaveLength(1)
    expect(glyph()).toContain('lucide-layers')
  })

  it('keeps the agent icon on a pane the operator opened', async () => {
    await select('s1')
    env.helpers.addBrowserHelper(A, {
      paneId: PANE,
      name: '',
      url: 'http://localhost:5173/',
      openedBy: 'operator',
      partition: 'operator',
      ownerSessionId: null
    })
    await settle()
    await show({ agentReads: true, leaseActive: true })

    expect(inHeader('agent-icon')).not.toBeNull()
    expect(icons()).toHaveLength(0)
  })
})
