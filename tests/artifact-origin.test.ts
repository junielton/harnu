// @vitest-environment jsdom
/**
 * Artifacts S-2 ("Show the owner"): the rules behind the owner icon, the terminal seal and the owner's mark on
 * a session tab (docs/specs/2026-12-30-artifacts/spec.md).
 */
import { afterEach, beforeEach, describe, it, expect, vi, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
// A second provider beside Claude, so the gates main hands the window come from its own capability manifest.
vi.mock('../src/main/adapter-registry', async () => {
  const { createFakeAdapter, BARE_MANIFEST } = await import('./helpers/fake-adapter')
  return {
    knownProviders: () => ['claude', 'fake'],
    adapterFor: (provider: string) =>
      createFakeAdapter(
        provider === 'fake' ? BARE_MANIFEST : { ...BARE_MANIFEST, provider, resume: true }
      )
  }
})

/* ---- AC-66: the colours against what they sit on, measured from the tokens themselves ------------- */

const THEMES_CSS = readFileSync(join(__dirname, '../src/renderer/src/styles/themes.css'), 'utf8')
const code = THEMES_CSS.replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of every block opened by `selector {`, later ones winning. */
function declarations(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const [, body] of code.matchAll(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'gm'))) {
    for (const [, name, value] of body!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      out[name!] = value!.replace(/\s+/g, ' ').trim()
    }
  }
  return out
}

const base = { ...declarations('@theme'), ...declarations(':root') }
/** The base theme (`default`, no override block) and the twelve that override it. */
const THEMES = [
  'default',
  ...[...code.matchAll(/^:root\[data-theme='([^']+)'\]\s*\{/gm)].map((m) => m[1]!)
]

type Rgb = [number, number, number]
type Colour = { rgb: Rgb; alpha: number }

const linear = (channel: number): number => {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const gamma = (v: number): number => {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055
  return Math.min(255, Math.max(0, c * 255))
}

function toOklab([R, G, B]: Rgb): Rgb {
  const [r, g, b] = [linear(R), linear(G), linear(B)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}

function fromOklab([L, A, B]: Rgb): Rgb {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [
    gamma(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    gamma(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    gamma(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ]
}

/** What a theme resolves a token to: hex, `rgba()`, one `var()`, or `color-mix(in oklab, var(a), var(b) N%)`. */
function colour(theme: string, value: string): Colour {
  const token = (name: string): Colour => {
    const own = theme === 'default' ? {} : declarations(`:root[data-theme='${theme}']`)
    const found = own[name] ?? base[name]
    if (found === undefined) throw new Error(`${theme}: no ${name}`)
    return colour(theme, found)
  }
  const ref = value.match(/^var\((--[\w-]+)\)$/)?.[1]
  if (ref) return token(ref)
  const hex = value.match(/^#([0-9a-f]{6})$/i)?.[1]
  if (hex) {
    return { rgb: [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb, alpha: 1 }
  }
  const rgba = value.match(/^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/)
  if (rgba) return { rgb: [+rgba[1]!, +rgba[2]!, +rgba[3]!], alpha: +rgba[4]! }
  const mix = value.match(
    /^color-mix\( ?in oklab, var\((--[\w-]+)\), var\((--[\w-]+)\) (\d+)% ?\)$/
  )
  if (mix) {
    const a = toOklab(token(mix[1]!).rgb)
    const b = toOklab(token(mix[2]!).rgb)
    const n = +mix[3]! / 100
    return { rgb: fromOklab(a.map((v, i) => v * (1 - n) + b[i]! * n) as Rgb), alpha: 1 }
  }
  throw new Error(`${theme}: cannot read the colour "${value}"`)
}

const solid = (theme: string, token: string): Rgb => colour(theme, `var(${token})`).rgb

const over = (top: Colour, under: Rgb): Rgb =>
  top.rgb.map((v, i) => v * top.alpha + under[i]! * (1 - top.alpha)) as Rgb

function contrast(a: Rgb, b: Rgb): number {
  const lum = ([r, g, bl]: Rgb): number =>
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(bl)
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

/** Everything a mark is drawn over: the pane bar, a tab (shown, hidden, unseen) and the seal, at rest and hovered. */
function grounds(theme: string): Record<string, Rgb> {
  return {
    'pane bar': solid(theme, '--color-surface'),
    'shown tab': solid(theme, '--color-bg'),
    'hidden tab': solid(theme, '--color-sidebar'),
    'unseen tab': over(colour(theme, 'var(--color-accent-soft)'), solid(theme, '--color-sidebar')),
    'seal, and a hovered row': solid(theme, '--color-surface-2')
  }
}

const worst = (theme: string, mark: Rgb): number =>
  Math.min(...Object.values(grounds(theme)).map((g) => contrast(mark, g)))

// The shell's first load can outlast a test's timeout (see `loadShell`).
beforeAll(async () => {
  await loadShell()
  await import('../src/main/adapter-router-ipc')
  await import('../src/main/tab-layouts-store')
  await import('../src/renderer/src/stores/command-dispatch')
}, SHELL_LOAD_TIMEOUT)

describe('contrast in every theme', () => {
  it('measures the thirteen themes of the app', () => {
    expect(THEMES).toHaveLength(13)
  })

  it.each(THEMES)('%s: "its session" reaches 3:1 on the bar, the tab and the seal', (theme) => {
    for (const [name, ground] of Object.entries(grounds(theme))) {
      expect(contrast(solid(theme, '--color-artifact-own'), ground), name).toBeGreaterThanOrEqual(3)
    }
  })

  it.each(THEMES)('%s: "another session" reaches 3:1, and so does the glyph inside it', (theme) => {
    const warning = solid(theme, '--color-warning')
    for (const [name, ground] of Object.entries(grounds(theme))) {
      expect(contrast(warning, ground), name).toBeGreaterThanOrEqual(3)
    }
    expect(contrast(solid(theme, '--color-bg'), warning)).toBeGreaterThanOrEqual(3)
  })

  it.each(THEMES)('%s: the unknown mark reaches 3:1 on the pane bar', (theme) => {
    const mark = solid(theme, '--color-artifact-unknown')
    expect(contrast(mark, solid(theme, '--color-surface'))).toBeGreaterThanOrEqual(3)
  })

  // Spec "Darker mix": the accent itself wherever it passes, else the smallest step of 5 that does.
  it.each(THEMES)('%s: mixes the accent darker only where it must, and no more', (theme) => {
    const own = theme === 'default' ? {} : declarations(`:root[data-theme='${theme}']`)
    const value = own['--color-artifact-own'] ?? base['--color-artifact-own']
    const accent = solid(theme, '--color-accent')
    if (worst(theme, accent) >= 3) {
      expect(value).toBe('var(--color-accent)')
      return
    }
    const n = Number(value!.match(/var\(--color-text\) (\d+)%/)?.[1])
    expect(n % 5).toBe(0)
    const less =
      n === 5
        ? accent
        : colour(theme, `color-mix(in oklab, var(--color-accent), var(--color-text) ${n - 5}%)`).rgb
    expect(worst(theme, less)).toBeLessThan(3)
  })
})

/* ---- The mark on the owner's tab, and a session of another provider -------------------------------- */

const A = '/work/acme'
const FAKE = 'fake:s9'

type Api = Record<string, ReturnType<typeof vi.fn>>
let env: ShellEnv
let api: Api

/** `savedTabOf` has a session tab saved in a folder not visited and no process, as after an app restart. */
async function boot(sessions: string[] = ['s1', 's2'], savedTabOf?: string): Promise<void> {
  vi.resetModules()
  const { providerGates } = await import('../src/main/adapter-router-ipc')
  const { createTabLayoutsStore } = await import('../src/main/tab-layouts-store')
  const layouts = createTabLayoutsStore({ io: { read: () => null, write: () => {} } })
  if (savedTabOf) layouts.set(ELSEWHERE, sessionTabLayout(savedTabOf))
  api = fakeApi({
    ...(savedTabOf && {
      tabLayoutsGet: vi.fn(async (folder: string) => layouts.get(folder)),
      tabLayoutsOwned: vi.fn(async () => layouts.ownedLayouts())
    }),
    adaptersGates: vi.fn(() => providerGates()),
    markdownRead: vi.fn(async (path: string) => ({ ok: true, path, content: '# x', kind: 'text' }))
  }) as Api
  resetShell(api)
  env = await bootShell({ [A]: sessions })
}

const ELSEWHERE = '/work/api-gateway'

const sessionTabLayout = (session: string) => ({
  version: 1,
  root: { type: 'group', groupId: 'g-1' },
  groups: {
    'g-1': { id: 'g-1', tabOrder: ['t-1'], activeTabId: 't-1', recentTabIds: [] }
  },
  tabs: { 't-1': { id: 't-1', kind: 'session', target: session, openedBy: 'operator' } },
  activeGroupId: 'g-1',
  importedHelpers: true
})

async function select(id: string): Promise<void> {
  env.sessions.select(id)
  await settle()
}

/** A file tab on screen, opened by an agent for `owner` (or by the operator with none). */
async function openOnScreen(name: string, owner?: string): Promise<string> {
  const id = env.helpers.addMarkdownHelper(
    A,
    `${A}/.harnu/out/${name}`,
    A,
    owner ? { origin: 'agent', ownerSessionId: owner } : undefined
  )
  await settle()
  env.sync.focusTabOf(A, id)
  await settle()
  return id
}

const tabOf = (session: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-tab][data-session-id="${session}"]`)!
const marked = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-tab][data-session-id]')]
    .filter((t) => t.querySelector('[data-tab-owner-mark]'))
    .map((t) => t.dataset.sessionId!)

describe("mark on the owner's tab", () => {
  beforeEach(() => boot())
  afterEach(() => env.wrapper.unmount())

  it("marks the owner's tab while another session is selected, in a cell every session tab keeps", async () => {
    await select('s1')
    await select('s2')
    const boxes = (tab: HTMLElement): string[] => [...tab.children].map((c) => c.className)
    const calm = boxes(tabOf('s1'))
    for (const id of ['s1', 's2']) {
      const cell = tabOf(id).querySelector<HTMLElement>('[data-tab-owner-cell]')!
      expect(cell.className).toContain('size-4')
      expect(cell.nextElementSibling!.hasAttribute('data-tab-close')).toBe(true)
    }
    expect(marked()).toEqual([])

    await openOnScreen('report.md', 's1')
    expect(marked()).toEqual(['s1'])
    const mark = tabOf('s1').querySelector<HTMLElement>('[data-tab-owner-mark]')!
    expect(mark.className).toContain('bg-warning')
    expect(mark.getAttribute('title')).toBe('Owns the artifact on screen')
    expect(mark.getAttribute('aria-label')).toBe('Owns the artifact on screen')
    expect(mark.getAttribute('role')).toBe('img')
    expect(tabOf('s1').querySelector('[data-tab-new-dot]')).toBeNull()
    // Reserved: the mark adds no box to the tab.
    expect(boxes(tabOf('s1'))).toEqual(calm)
  })

  it('goes when the owner is selected', async () => {
    await select('s1')
    await select('s2')
    await openOnScreen('report.md', 's1')
    expect(marked()).toEqual(['s1'])
    await select('s1')
    expect(marked()).toEqual([])
    await select('s2')
    expect(marked()).toEqual(['s1'])
  })

  it('goes when the artifact leaves the screen', async () => {
    await select('s1')
    await select('s2')
    await openOnScreen('report.md', 's1')
    expect(marked()).toEqual(['s1'])
    // Another tab of the same group comes forward.
    const mine = await openOnScreen('mine.md')
    const layout = env.tabs.layoutOf(A)
    const group = Object.values(layout.groups).find((g) => g.tabOrder.includes(mine))!
    expect(group.tabOrder.length).toBe(2)
    expect(marked()).toEqual([])
  })

  it('marks each owner with several artifacts on screen', async () => {
    await boot(['s1', 's2', 's3'])
    await select('s1')
    await select('s2')
    await select('s3')
    const one = await openOnScreen('one.md', 's1')
    await openOnScreen('two.md', 's2')
    const layout = env.tabs.layoutOf(A)
    const holder = Object.values(layout.groups).find((g) => g.tabOrder.includes(one))!
    env.tabs.update(A, (l) => env.layoutLib.splitGroup(l, holder.id, 'column', { tabId: one }))
    await settle()
    expect(marked().sort()).toEqual(['s1', 's2'])
  })
})

describe('a session of another provider', () => {
  beforeEach(() => boot(['s1', FAKE]))
  afterEach(() => env.wrapper.unmount())

  const icon = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-testid="artifact-owner"]')!
  const terminal = (id: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-terminal-session="${id}"]`)!
  const toasts = (): string[] => env.ui.toasts.map((t) => t.title)
  const started = (id: string): number =>
    api.ptyCreate!.mock.calls.filter(([a]) => a.sessionKey === id).length

  it('shows the owner icon, the tab mark and the seal as for Claude', async () => {
    await select(FAKE)
    await select('s1')
    await openOnScreen('report.md', FAKE)
    expect(icon().dataset.state).toBe('other')
    expect(icon().getAttribute('title')).toBe('From Session fake:s9. Click to go to it.')
    expect(marked()).toEqual([FAKE])
    expect(
      terminal('s1').querySelector('[data-testid="terminal-seal"]')!.getAttribute('title')
    ).toContain("Viewing Session fake:s9's artifact.")

    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe(FAKE)
    expect(icon().dataset.state).toBe('mine')
    expect(
      terminal(FAKE).querySelector('[data-testid="terminal-seal-count"]')!.textContent!.trim()
    ).toBe('1')
  })

  it('starts nothing for a closed owner its provider cannot resume, and says so', async () => {
    await select('s1')
    await openOnScreen('report.md', FAKE)
    expect(icon().getAttribute('title')).toContain('Owner tab is closed.')

    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
    expect(started(FAKE)).toBe(0)
    expect(toasts()).toContain('This session is closed and cannot be resumed')
    expect(Object.values(env.tabs.layoutOf(A).tabs).filter((t) => t.target === FAKE)).toHaveLength(
      0
    )
  })

  // As after an app restart: the owner still has its tab, so it reads "parked", but there is no process.
  const WAYS: Array<[string, () => Promise<void>]> = [
    ['the owner icon', async () => icon().click()],
    [
      "the seal's Go to row",
      async () => {
        terminal('s1').querySelector<HTMLElement>('[data-testid="terminal-seal"]')!.click()
        await settle()
        document.querySelector<HTMLElement>('[data-goto-owner]')!.click()
      }
    ]
  ]

  it.each(WAYS)(
    'starts nothing from %s for a parked owner its provider cannot resume, and says so',
    async (_way, go) => {
      env.wrapper.unmount()
      await boot(['s1', FAKE], FAKE)
      await select('s1')
      await openOnScreen('report.md', FAKE)
      expect(icon().getAttribute('title')).toContain('Owner is parked.')

      await go()
      await settle(30)
      expect(env.sessions.selectedId).toBe('s1')
      expect(started(FAKE)).toBe(0)
      expect(toasts()).toContain('This session is closed and cannot be resumed')
    }
  )

  it('holds a reply for that same parked owner', async () => {
    env.wrapper.unmount()
    await boot(['s1', FAKE], FAKE)
    await select('s1')
    const { buildDispatchActions } = await import('../src/renderer/src/stores/command-dispatch')
    const out = await buildDispatchActions().deliverUserTurn!({
      sessionId: FAKE,
      folder: A,
      text: 'answer',
      source: 'page-event'
    })
    expect(out).toEqual({ held: true })
    expect(started(FAKE)).toBe(0)
  })

  it('still wakes a Claude owner in that state, whose provider can resume', async () => {
    env.wrapper.unmount()
    await boot(['s1', 's2', FAKE], 's2')
    await select('s1')
    await openOnScreen('report.md', 's2')
    expect(icon().getAttribute('title')).toContain('Owner is parked.')

    icon().click()
    await settle(30)
    expect(env.sessions.selectedId).toBe('s2')
    expect(started('s2')).toBe(1)
    expect(toasts()).toEqual([])
  })

  it('opens a closed Claude owner, whose provider can resume', async () => {
    await select('s1')
    await openOnScreen('report.md', 's1')
    env.wrapper.unmount()
    await boot(['s1', FAKE])
    await select(FAKE)
    await openOnScreen('report.md', 's1')
    icon().click()
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
    expect(started('s1')).toBe(1)
  })

  it('holds a reply for a closed owner its provider cannot resume', async () => {
    await select('s1')
    const { buildDispatchActions } = await import('../src/renderer/src/stores/command-dispatch')
    const out = await buildDispatchActions().deliverUserTurn!({
      sessionId: FAKE,
      folder: A,
      text: 'answer',
      source: 'page-event'
    })
    expect(out).toEqual({ held: true })
    expect(started(FAKE)).toBe(0)
    expect(api.ptyWrite?.mock.calls.length ?? 0).toBe(0)
  })
})
