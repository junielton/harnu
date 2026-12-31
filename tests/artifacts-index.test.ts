// @vitest-environment jsdom
/**
 * Artifacts S-4: the Artifacts index (docs/specs/2026-12-30-artifacts/spec.md).
 *
 * The real `TabLayout`, `TerminalPane`, seal, popover, stores and tab sync run; `window.api` stands for main, and
 * xterm, the font metrics and the system calls are faked. Main's own half is in `artifacts-open.test.ts` and
 * `artifacts-remove.test.ts`; row geometry is measured in the running app.
 */
import { afterEach, describe, expect, it, vi, beforeAll } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { mkRealTmp } from './helpers/tmp'
import {
  bootShell,
  fakeApi,
  resetShell,
  settle,
  type ShellEnv,
  loadShell,
  SHELL_LOAD_TIMEOUT
} from './helpers/tab-shell-env'
import { installJsdomSvgShim } from './helpers/jsdom-svg'
import { createArtifactStore } from '../src/main/artifacts/store'
import { artifactFile } from '../src/main/artifacts/open'
import type { ArtifactListItem } from '../src/shared/artifacts'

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
vi.mock('electron', () => ({
  ipcMain: { handle: () => {}, on: () => {} },
  app: { getPath: () => '/nowhere', isPackaged: false }
}))

// jsdom has no layout, and the markdown pane's editor measures ranges.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList
installJsdomSvgShim()

/* ---- The dot's colours ------------------------------------------------------------------------------------- */

const themesCss = readFileSync(
  join(__dirname, '../src/renderer/src/styles/themes.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '')

/** The declarations of every block opened by `selector {`, later ones winning. */
function declarations(selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  for (const [, body] of themesCss.matchAll(new RegExp(`^${escaped}\\s*\\{([^}]*)\\}`, 'gm'))) {
    for (const [, name, value] of body!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
      out[name!] = value!.replace(/\s+/g, ' ').trim()
    }
  }
  return out
}

const base = { ...declarations('@theme'), ...declarations(':root') }
const THEMES = [
  'default',
  ...[...themesCss.matchAll(/^:root\[data-theme='([^']+)'\]/gm)].map((m) => m[1]!)
]

type Triple = [number, number, number]

const linear = (channel: number): number => {
  const c = channel / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
const encode = (c: number): number => {
  const x = Math.min(1, Math.max(0, c))
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
}
function toOklab(color: Triple): Triple {
  const [r, g, b] = color.map(linear) as Triple
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  ]
}
function fromOklab([L, a, b]: Triple): Triple {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  ]
}

/** A theme's colour for a token: a hex, a `var()`, or the `color-mix(in oklab, a, b N%)` the sheet uses. */
function colour(theme: string, value: string): Triple {
  const hex = value.match(/^#([0-9a-f]{6})$/i)?.[1]
  if (hex) return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Triple
  const own = theme === 'default' ? {} : declarations(`:root[data-theme='${theme}']`)
  const ref = value.match(/^var\((--[\w-]+)\)$/)?.[1]
  if (ref) return colour(theme, own[ref] ?? base[ref]!)
  const mix = value.match(/^color-mix\(in oklab, (var\([^)]+\)), (var\([^)]+\)) (\d+)%\)$/)
  if (!mix) throw new Error(`cannot read the colour: ${value}`)
  const [a, b] = [mix[1]!, mix[2]!].map((v) => toOklab(colour(theme, v)))
  const p = Number(mix[3]) / 100
  return fromOklab(a!.map((v, i) => v * (1 - p) + b![i]! * p) as Triple)
}

function contrast(a: Triple, b: Triple): number {
  const luminance = (c: Triple): number => {
    const [r, g, b] = c.map(linear) as Triple
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

// The shell's first load can outlast a test's timeout (see `loadShell`).
beforeAll(async () => {
  await loadShell()
}, SHELL_LOAD_TIMEOUT)

describe('dot contrast in every theme', () => {
  it('reads all 13 themes', () => expect(THEMES).toHaveLength(13))

  // The popover is `--color-surface-2`; a hovered or highlighted row is `--color-surface`.
  it.each(
    THEMES.flatMap((theme) =>
      ['--color-artifact-new', '--color-artifact-open'].map((token) => [theme, token])
    )
  )('%s %s reaches 3:1 on a row at rest and hovered', (theme, token) => {
    const dot = colour(theme!, `var(${token})`)
    for (const row of ['--color-surface-2', '--color-surface']) {
      expect(contrast(dot, colour(theme!, `var(${row})`)), row).toBeGreaterThanOrEqual(3)
    }
  })
})

/* ---- The popover ------------------------------------------------------------------------------------------- */

const A = '/work/acme'
const HOUR = 3_600_000

type Api = Record<string, ReturnType<typeof vi.fn>>
let env: ShellEnv
let api: Api
/** What main holds; a test changes it and says so with `emit`. */
let records: ArtifactListItem[]
let changed: (change: { id: string; reason: string; record: unknown }) => void
let made = 0

function record(title: string, over: Partial<ArtifactListItem> = {}): ArtifactListItem {
  const id = `art-${String(++made).padStart(8, '0')}`
  const at = new Date(Date.now() - made * HOUR).toISOString()
  return {
    id,
    kind: 'doc',
    title,
    via: 'open_file',
    source: { worktree: A, path: `.harnu/out/${title}` },
    snapshot: `files/${title}`,
    worktree: { path: A, branch: 'main', removed: false },
    sessionId: 's1',
    sessionName: 'Session s1',
    createdAt: at,
    updatedAt: at,
    rev: 1,
    seenAt: at,
    bytes: 1,
    sourceMtime: null,
    partial: false,
    ...over
  }
}

const emit = async (reason: string, id: string): Promise<void> => {
  changed({ id, reason, record: records.find((r) => r.id === id) ?? null })
  await settle()
}

const clipboard = vi.fn(async (_text: string) => {})

async function boot(first: ArtifactListItem[] = []): Promise<void> {
  vi.resetModules()
  records = first
  const saved = new Map<string, unknown>()
  api = fakeApi({
    artifactsList: vi.fn(async () => ({
      artifacts: records.map((r) => ({ ...r })),
      counts: { session: 0, project: records.length }
    })),
    artifactsSeen: vi.fn(async ({ id }: { id: string }) => {
      const found = records.find((r) => r.id === id)
      if (found && !found.seenAt) {
        found.seenAt = new Date().toISOString()
        changed({ id, reason: 'seen', record: found })
      }
      return { ok: true }
    }),
    artifactsOpen: vi.fn(async () => ({ ok: false, error: 'NOT_UNDER_TEST' })),
    artifactsFile: vi.fn(async ({ id }: { id: string }) => ({
      ok: true,
      path: `${A}/.harnu/out/${records.find((r) => r.id === id)!.title}`
    })),
    artifactsRemove: vi.fn(async ({ id }: { id: string }) => {
      records = records.filter((r) => r.id !== id)
      changed({ id, reason: 'removed', record: null })
      return { ok: true }
    }),
    onArtifactsChanged: vi.fn((cb: typeof changed) => {
      changed = cb
      return () => {}
    }),
    showItemInFolder: vi.fn(async () => {}),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    adaptersGates: vi.fn(async () => ({ claude: { resume: true } })),
    markdownRead: vi.fn(async (path: string) => ({
      ok: true,
      path,
      content: '# x',
      kind: 'text'
    }))
  }) as Api
  resetShell(api)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: clipboard },
    configurable: true
  })
  clipboard.mockClear()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  env = await bootShell({ [A]: ['s1', 's2'] })
  env.sessions.select('s1')
  await settle()
}

const $ = <T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(selector)
  if (!el) throw new Error(`nothing matches ${selector}`)
  return el
}
const $$ = (selector: string, root: ParentNode = document): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(selector)
]

const terminalRoot = (session = 's1'): HTMLElement => $(`[data-terminal-session="${session}"]`)
const sealOf = (session = 's1'): HTMLElement | null =>
  terminalRoot(session).querySelector('[data-testid="terminal-seal"]')
const seal = (session = 's1'): HTMLElement =>
  $('[data-testid="terminal-seal"]', terminalRoot(session))
const panel = (): HTMLElement | null => document.querySelector('[data-testid="artifacts-index"]')
const search = (): HTMLInputElement => $<HTMLInputElement>('[data-artifacts-search]')
const rows = (): HTMLElement[] => $$('[data-artifact-row]', panel()!)
const names = (): string[] => rows().map((r) => $('[data-row-name]', r).textContent!.trim())
const row = (name: string): HTMLElement =>
  rows().find((r) => $('[data-row-name]', r).textContent!.trim() === name)!
const openButton = (name: string): HTMLButtonElement =>
  $<HTMLButtonElement>('[data-row-open]', row(name))
const more = (name: string): HTMLButtonElement | null => row(name).querySelector('[data-row-more]')
const dot = (name: string): HTMLElement => $('[data-dot]', row(name))
const menu = (): HTMLElement | null => document.querySelector('[data-artifact-menu]')
const items = (): string[] => $$('[role="menuitem"]', menu()!).map((i) => i.textContent!.trim())
const item = (text: string): HTMLElement =>
  $$('[role="menuitem"]', menu()!).find((i) => i.textContent!.trim() === text)!
const scope = (value: 'session' | 'project'): HTMLElement => $(`[data-scope="${value}"]`, panel()!)
const kind = (value: string): HTMLElement => $(`[data-kind="${value}"]`, panel()!)
const empty = (): string =>
  [...$('[data-artifacts-empty]', panel()!).children]
    .map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
    .join(' ')

async function click(el: HTMLElement): Promise<void> {
  el.click()
  await settle()
}
async function openIndex(session = 's1'): Promise<void> {
  await click(seal(session))
}
async function type(text: string): Promise<void> {
  search().value = text
  search().dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}
async function key(
  name: string,
  on: Element = document.activeElement!,
  init: KeyboardEventInit = {}
): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', {
    ...init,
    key: name,
    bubbles: true,
    cancelable: true
  })
  on.dispatchEvent(event)
  await settle()
  return event
}
/** A tab counts as on screen only once a frame was painted with it (two animation frames). */
const painted = (): Promise<void> => settle(80)
/** Wait for a result that takes several turns to arrive, within the test's own limit. */
const soon = (check: () => void): Promise<void> => vi.waitFor(check, { timeout: 4_000 })
/** An agent opens an artifact, owned by `owner`, in a group beside the terminals. */
async function agentOpens(rec: ArtifactListItem, owner = rec.sessionId!): Promise<string> {
  const id = env.helpers.addMarkdownHelper(A, `${A}/${rec.source!.path}`, A, {
    origin: 'agent',
    ownerSessionId: owner,
    artifactId: rec.id
  })
  await painted()
  return id
}

afterEach(() => {
  env?.wrapper.unmount()
  env = undefined as never
  vi.restoreAllMocks()
})

describe('seal presence follows the project', () => {
  it('is absent when neither the project nor the session has an artifact', async () => {
    await boot()
    expect(sealOf()).toBeNull()
  })

  it('stays, without a number, while the project has one and this session has no tab', async () => {
    await boot([record('notes.md', { sessionId: 's2' })])
    expect(seal().querySelector('[data-testid="terminal-seal-count"]')).toBeNull()
    expect(seal().getAttribute('title')).toBe('No artifact open. Show the index')
    expect(seal().getAttribute('aria-label')).toBe('No artifact open. Show the index')

    records = []
    await emit('removed', 'art-gone')
    expect(sealOf()).toBeNull()
  })

  it('counts the session’s tabs when the project has nothing recorded', async () => {
    await boot()
    env.helpers.addMarkdownHelper(A, `${A}/.harnu/out/loose.md`, A, {
      origin: 'agent',
      ownerSessionId: 's1'
    })
    await settle()
    expect($('[data-testid="terminal-seal-count"]', seal()).textContent!.trim()).toBe('1')
  })
})

describe('updates on the changed event', () => {
  it('shows the seal and a new row when a verb records, and never polls', async () => {
    await boot()
    expect(sealOf()).toBeNull()
    const first = record('plan.md', { seenAt: null })
    records = [first]
    await emit('recorded', first.id)
    expect(sealOf()).not.toBeNull()

    await openIndex()
    expect(names()).toEqual(['plan.md'])
    const second = record('report.md', { seenAt: null, updatedAt: new Date().toISOString() })
    records = [...records, second]
    await emit('recorded', second.id)
    expect(names()).toEqual(['report.md', 'plan.md'])

    const asked = api.artifactsList!.mock.calls.length
    await new Promise((r) => setTimeout(r, 1200))
    expect(api.artifactsList!.mock.calls.length).toBe(asked)
  })
})

describe('dot lifecycle', () => {
  const state = (name: string): string => dot(name).dataset.state!

  it('is new until the tab is on screen, then open, then none once closed', async () => {
    const report = record('report.md', { seenAt: null })
    const other = record('zz-other.md')
    await boot([report, other])
    const first = await agentOpens(other)
    const behind = await agentOpens(report)
    env.sync.focusTabOf(A, first)
    await painted()
    await openIndex()
    expect(state('report.md')).toBe('new')
    expect(dot('report.md').classList.contains('bg-artifact-new')).toBe(true)
    expect(openButton('report.md').getAttribute('aria-label')).toMatch(/New, open$/)
    expect(state('zz-other.md')).toBe('open')
    expect(dot('zz-other.md').classList.contains('bg-artifact-open')).toBe(true)
    expect(openButton('zz-other.md').getAttribute('aria-label')).toMatch(/, Open$/)

    env.sync.focusTabOf(A, behind)
    await painted()
    expect(api.artifactsSeen).toHaveBeenCalledWith({ folder: A, id: report.id })
    expect(state('report.md')).toBe('open')

    env.helpers.removeHelper(A, behind)
    await settle()
    expect(state('report.md')).toBe('none')
    expect(dot('report.md').className).not.toMatch(/bg-artifact/)
    expect(openButton('report.md').getAttribute('aria-label')).toMatch(/Closed$/)
  })

  it('reserves the same cell in every row, whatever its state', async () => {
    const unseen = record('a.md', { seenAt: null })
    const closed = record('b.md')
    await boot([unseen, closed])
    await openIndex()
    const box = (name: string): string =>
      [...dot(name).classList].filter((c) => !c.startsWith('bg-')).join(' ')
    expect(box('a.md')).toBe(box('b.md'))
    // Out of the flow, in the room the button reserves: a dot pushes nothing.
    expect(box('a.md').split(' ')).toContain('absolute')
    expect([...openButton('a.md').classList]).toContain('pl-3')
    expect(openButton('a.md').firstElementChild).toBe(dot('a.md'))
    expect(openButton('b.md').firstElementChild).toBe(dot('b.md'))
    expect(openButton('a.md').getAttribute('aria-label')).toMatch(/, New$/)
  })

  it('brings the accent back on a re-publish, unless the artifact is on screen', async () => {
    const shown = record('shown.md', { seenAt: null })
    const away = record('away.md')
    await boot([shown, away])
    await agentOpens(shown)
    await openIndex()
    await soon(() => expect(state('shown.md')).toBe('open'))

    records.find((r) => r.id === shown.id)!.seenAt = null
    await emit('recorded', shown.id)
    // It is on screen, so it is seen a second time.
    await soon(() => expect(api.artifactsSeen).toHaveBeenCalledTimes(2))

    records.find((r) => r.id === away.id)!.seenAt = null
    await emit('recorded', away.id)
    await soon(() => {
      expect(state('away.md')).toBe('new')
      expect(state('shown.md')).toBe('open')
    })
  })

  it('marks a tab with no record as new until it is on screen', async () => {
    const other = record('zz-other.md')
    await boot([other])
    const first = await agentOpens(other)
    env.helpers.addMarkdownHelper(A, `${A}/.harnu/out/loose.md`, A, {
      origin: 'agent',
      ownerSessionId: 's1'
    })
    await painted()
    env.sync.focusTabOf(A, first)
    await painted()
    await openIndex()
    expect(state('loose.md')).toBe('new')
  })

  it('marks what is on screen as seen when the window gets the focus back', async () => {
    const report = record('report.md', { seenAt: null })
    await boot([report])
    window.dispatchEvent(new Event('blur'))
    await agentOpens(report)
    expect(api.artifactsSeen).not.toHaveBeenCalled()

    window.dispatchEvent(new Event('focus'))
    await painted()

    expect(api.artifactsSeen).toHaveBeenCalledWith({ folder: A, id: report.id })
  })

  it('counts as seen when opened from the index', async () => {
    const report = record('report.md', { seenAt: null })
    await boot([report])
    await openIndex()
    await click(openButton('report.md'))
    expect(api.artifactsSeen).toHaveBeenCalledWith({ folder: A, id: report.id })
    expect(api.artifactsOpen).toHaveBeenCalledWith({ id: report.id, folder: A })
    expect(panel()).toBeNull()
  })
})

describe('search and stable height', () => {
  const three = (): ArtifactListItem[] => [
    record('webhooks-plan.md'),
    record('Queue map', {
      kind: 'canvas',
      source: { worktree: A, path: '.harnu/out/canvas/flow.harnucanvas.json' }
    }),
    record('invoice-report.md', { sessionId: 's2', sessionName: 'Session s2' })
  ]

  it('matches name and file name, ignoring case, inside the scope and the kind', async () => {
    await boot(three())
    await openIndex()
    await type('PLAN')
    expect(names()).toEqual(['webhooks-plan.md'])
    await type('harnucanvas')
    expect(names()).toEqual(['Queue map'])
    await click(kind('doc'))
    expect(rows()).toEqual([])
    await click(kind('canvas'))
    expect(names()).toEqual(['Queue map'])
  })

  it('offers the same search in Project when the session has no match', async () => {
    await boot(three())
    await openIndex()
    await type('invoice')
    expect(empty()).toBe('No artifact matches “invoice”. Search the project (1)')
    await click($('[data-artifacts-empty] button', panel()!))
    expect(scope('project').getAttribute('aria-pressed')).toBe('true')
    expect(search().value).toBe('invoice')
    expect(names()).toEqual(['invoice-report.md'])

    await type('nothing-like-it')
    expect(empty()).toBe('No artifact matches “nothing-like-it”. Clear')
    await click($('[data-artifacts-empty] button', panel()!))
    expect(search().value).toBe('')
    expect(names()).toHaveLength(3)
  })

  it('keeps its height while typing or filtering, until the scope changes or it reopens', async () => {
    await boot(three())
    await openIndex()
    const tall = (): void => {
      Object.defineProperty(panel()!, 'offsetHeight', { value: 300, configurable: true })
    }
    tall()
    expect(panel()!.style.height).toBe('')
    await type('plan')
    expect(panel()!.style.height).toBe('300px')
    await click(kind('page'))
    await type('')
    expect(panel()!.style.height).toBe('300px')
    await click(scope('project'))
    expect(panel()!.style.height).toBe('')

    tall()
    await click(kind('doc'))
    expect(panel()!.style.height).toBe('300px')
    await openIndex()
    expect(panel()).toBeNull()
    await openIndex()
    expect(panel()!.style.height).toBe('')
  })
})

describe('keyboard and focus', () => {
  const two = (): ArtifactListItem[] => [record('first.md'), record('second.md')]
  const active = (): string | null =>
    document
      .getElementById(search().getAttribute('aria-activedescendant')!)
      ?.closest('[data-artifact-row]')
      ?.querySelector('[data-row-name]')?.textContent ?? null

  it('arrows move, Enter opens and typing goes to the search', async () => {
    await boot(two())
    await openIndex()
    expect(document.activeElement).toBe(search())
    expect(active()).toBe('first.md')
    await key('ArrowUp')
    expect(active()).toBe('first.md')
    await key('ArrowDown')
    await key('ArrowDown')
    expect(active()).toBe('second.md')

    openButton('first.md').focus()
    await settle()
    expect(active()).toBe('first.md')
    await key('a')
    expect(document.activeElement).toBe(search())

    await key('ArrowDown')
    await key('Enter')
    expect(api.artifactsOpen).toHaveBeenCalledWith({ id: records[1]!.id, folder: A })
    expect(panel()).toBeNull()
  })

  it('reaches the row’s menu button with → and returns with ←', async () => {
    await boot(two())
    await openIndex()
    openButton('second.md').focus()
    await key('ArrowRight')
    expect(document.activeElement).toBe(more('second.md'))
    await key('ArrowLeft')
    expect(document.activeElement).toBe(openButton('second.md'))

    search().focus()
    await key('ArrowRight')
    expect(document.activeElement).toBe(more('second.md'))
  })

  it('closes an open menu first, then itself, and gives the terminal the focus', async () => {
    await boot(two())
    await openIndex()
    await click(more('first.md')!)
    expect(document.activeElement).toBe(menu()!.querySelector('[role="menuitem"]'))
    await key('ArrowUp')
    expect(document.activeElement!.textContent!.trim()).toBe('Remove')
    await key('ArrowDown')
    expect(document.activeElement!.textContent!.trim()).toBe('Show in files')
    await key('Escape')
    expect(menu()).toBeNull()
    expect(panel()).not.toBeNull()
    expect(document.activeElement).toBe(openButton('first.md'))

    // The terminal class this run's `TerminalPane` was given by the mock.
    const { Terminal } = (await import('@xterm/xterm')) as unknown as {
      Terminal: typeof import('./helpers/tab-shell-env').FakeTerminal
    }
    for (const t of Terminal.all) t.focus.mockClear()
    expect(Terminal.all.length).toBeGreaterThan(0)
    await key('Escape')
    expect(panel()).toBeNull()
    expect(Terminal.all.some((t) => t.focus.mock.calls.length > 0)).toBe(true)
  })

  it('takes the focus into the menu as a browser would, which ignores a hidden element', async () => {
    const focus = HTMLElement.prototype.focus
    const hidden = (start: HTMLElement): boolean => {
      for (let el: HTMLElement | null = start; el; el = el.parentElement) {
        if (el.style.visibility === 'hidden') return true
      }
      return false
    }
    const spy = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
      this: HTMLElement,
      options?: FocusOptions
    ) {
      if (!hidden(this)) focus.call(this, options)
    })
    try {
      await boot(two())
      await openIndex()
      await click(more('first.md')!)
      expect(document.activeElement).toBe(menu()!.querySelector('[role="menuitem"]'))
    } finally {
      spy.mockRestore()
    }
  })

  it('closes only the menu on Esc when the focus stayed on the row', async () => {
    await boot(two())
    await openIndex()
    await click(more('first.md')!)
    await key('Escape', more('first.md')!)
    expect(menu()).toBeNull()
    expect(panel()).not.toBeNull()
  })

  /** A press as a browser takes it: unless prevented, the focus goes to what can hold it, else to the page. */
  async function press(target: Element): Promise<void> {
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    if (target.dispatchEvent(down)) {
      const holder = target.closest<HTMLElement>('button, input, [tabindex]')
      if (holder) holder.focus()
      else (document.activeElement as HTMLElement | null)?.blur()
    }
    await settle()
  }

  it('keeps the focus inside on a press on nothing, in the popover and in its menu', async () => {
    await boot(two())
    await openIndex()
    for (const spot of [panel()!, $('[data-artifact-head]', panel()!)]) {
      await press(spot)
      expect(panel()!.contains(document.activeElement)).toBe(true)
    }

    for (const spot of ['', '[role="separator"]']) {
      await click(more('first.md')!)
      const held = document.activeElement
      expect(menu()!.contains(held)).toBe(true)

      await press(spot ? $(spot, menu()!) : menu()!)

      expect(document.activeElement).toBe(held)
      // The keys still reach the menu: Esc closes it, and only it.
      await key('Escape', document.activeElement!)
      expect(menu()).toBeNull()
      expect(panel()).not.toBeNull()
    }
  })

  it('keeps Tab inside while it is open, so Esc still closes it', async () => {
    await boot(two())
    await openIndex()
    const stops = (): HTMLElement[] => $$('button, input', panel()!)
    // Between the two ends the browser moves the focus itself.
    search().focus()
    expect((await key('Tab')).defaultPrevented).toBe(false)

    stops().at(-1)!.focus()
    expect((await key('Tab')).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(stops()[0])
    const back = await key('Tab', document.activeElement!, { shiftKey: true })
    expect(back.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(stops().at(-1))

    // A press on an empty part of the popover leaves the focus on the popover, not on the page.
    expect(panel()!.getAttribute('tabindex')).toBe('-1')
    panel()!.focus()
    await key('Tab', panel()!, { shiftKey: true })
    expect(document.activeElement).toBe(stops().at(-1))
    await key('Escape')
    expect(panel()).toBeNull()
  })

  it('takes no key while the focus is in the terminal', async () => {
    await boot(two())
    await openIndex()
    const inTerminal = $('.xterm', terminalRoot())
    for (const name of ['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'a', 'ArrowRight']) {
      expect((await key(name, inTerminal)).defaultPrevented, name).toBe(false)
    }
    expect(panel()).not.toBeNull()
    expect(api.artifactsOpen).not.toHaveBeenCalled()
  })

  it('opens on Session every time', async () => {
    await boot(two())
    await openIndex()
    await click(scope('project'))
    await openIndex()
    await openIndex()
    expect(scope('session').getAttribute('aria-pressed')).toBe('true')
    expect(scope('project').getAttribute('aria-pressed')).toBe('false')
  })

  it('closes on a press outside', async () => {
    await boot(two())
    await openIndex()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await settle()
    expect(panel()).toBeNull()
  })
})

describe('a removed worktree, which raises no event', () => {
  const gone = (rec: ArtifactListItem): ArtifactListItem => ({
    ...rec,
    worktree: { ...rec.worktree, removed: true }
  })
  const kept = (name: string): HTMLElement | null => row(name).querySelector('[data-row-kept]')

  it('marks the row, with its tooltip, the next time the index opens', async () => {
    const rec = record('report.md')
    await boot([rec])
    await openIndex()
    expect(kept('report.md')).toBeNull()
    await openIndex()
    expect(panel()).toBeNull()

    records = [gone(rec)]
    await openIndex()

    const words = 'Worktree removed. Opens the kept copy'
    expect(kept('report.md')!.getAttribute('title')).toBe(words)
    expect(kept('report.md')!.getAttribute('aria-label')).toBe(words)
  })

  it('shows the known rows while it reads, and keeps the highlight and the search', async () => {
    const first = record('first.md')
    const second = record('second.md')
    await boot([first, second])
    let answer!: () => void
    api.artifactsList!.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () =>
            resolve({
              artifacts: [gone(first), gone(second)],
              counts: { session: 0, project: 2 }
            })
        })
    )
    await openIndex()
    expect(names()).toEqual(['first.md', 'second.md'])
    await type('.md')
    await key('ArrowDown')
    const highlighted = search().getAttribute('aria-activedescendant')

    answer()
    await settle()

    expect(kept('second.md')).not.toBeNull()
    expect(names()).toEqual(['first.md', 'second.md'])
    expect(search().value).toBe('.md')
    expect(search().getAttribute('aria-activedescendant')).toBe(highlighted)
    expect(document.activeElement).toBe(search())
  })
})

describe('what the lists hold', () => {
  it('never counts or lists a file opened only to be read', async () => {
    await boot([record('report.md')])
    // The operator's own opens: a source file, and a file of a kind that would count if an agent showed it.
    env.helpers.addMarkdownHelper(A, `${A}/src/app.ts`, A)
    env.helpers.addMarkdownHelper(A, `${A}/.harnu/out/loose.md`, A)
    await painted()
    const terminal = Object.values(env.tabs.layoutOf(A).tabs).find((t) => t.target === 's1')!
    env.sync.focusTabOf(A, terminal.id)
    await settle()

    expect(seal().querySelector('[data-testid="terminal-seal-count"]')).toBeNull()
    await openIndex()
    await click(scope('project'))
    expect(names()).toEqual(['report.md'])
  })

  it('lists what has no known session under Origin unknown', async () => {
    await boot([record('lost.md', { sessionId: null, sessionName: null })])
    await openIndex()
    await click(scope('project'))
    expect($('[data-head-name]', panel()!).textContent!.trim()).toBe('Origin unknown')
  })

  it('regroups the project by day on the by-day button, and back', async () => {
    await boot([record('theirs.md', { sessionId: 's2', sessionName: 'Session s2' })])
    await openIndex()
    await click(scope('project'))
    const heads = (): string[] => $$('[data-head-name]', panel()!).map((h) => h.textContent!.trim())
    const bySession = heads()
    expect(rows()[0]!.querySelector('[data-row-who]')).toBeNull()

    await click($('[data-group="day"]', panel()!))
    expect($('[data-group="day"]', panel()!).getAttribute('aria-pressed')).toBe('true')
    expect(heads()).not.toEqual(bySession)
    expect($('[data-row-who]', row('theirs.md')).textContent!.trim()).toBe('Session s2')

    await click($('[data-group="session"]', panel()!))
    expect(heads()).toEqual(bySession)
  })

  it('shows the tab of an artifact that is already open, and reopens nothing', async () => {
    const report = record('report.md')
    const other = record('zz-other.md')
    await boot([report, other])
    const wanted = await agentOpens(report)
    env.sync.focusTabOf(A, await agentOpens(other))
    await settle()
    const holds = () =>
      Object.values(env.tabs.layoutOf(A).groups).find((g) => g.tabOrder.includes(wanted))!
    expect(holds().activeTabId).not.toBe(wanted)

    await openIndex()
    await click(openButton('report.md'))

    expect(holds().activeTabId).toBe(wanted)
    expect(env.tabs.layoutOf(A).activeGroupId).toBe(holds().id)
    expect(api.artifactsOpen).not.toHaveBeenCalled()
    expect(panel()).toBeNull()
  })

  it('lists an external site as a page', async () => {
    await boot([record('report.md')])
    env.helpers.addBrowserHelper(
      A,
      { paneId: 'bp-9', name: 'Dashboard', url: 'http://localhost:1/' },
      { origin: 'agent', ownerSessionId: 's1' }
    )
    await settle()
    await openIndex()
    await click(kind('page'))
    expect(rows()).toHaveLength(1)
    expect(more(names()[0]!)).toBeNull()
    await click(kind('doc'))
    expect(names()).toEqual(['report.md'])
  })
})

describe('the list’s scrollbar', () => {
  it('is the app’s thin one, never the native bar', async () => {
    await boot([record('report.md')])
    await openIndex()
    const scroller = row('report.md').closest('.overflow-y-auto')!
    expect([...scroller.classList]).toContain('scrollable')
  })
})

describe('the owner column, by day', () => {
  it('shows the fixed labels whole and lets the name give way', async () => {
    await boot([
      record('mine.md'),
      record('lost.md', { sessionId: null, sessionName: null }),
      record('theirs.md', { sessionId: 's2', sessionName: 'Session s2' })
    ])
    await openIndex()
    await click(scope('project'))
    await click($('[data-group="day"]', panel()!))
    const who = (name: string): DOMTokenList => $('[data-row-who]', row(name)).classList
    const label = (name: string): DOMTokenList => $('[data-row-name]', row(name)).classList
    for (const name of ['mine.md', 'lost.md']) {
      expect([...who(name)], name).toContain('shrink-0')
      expect([...who(name)].join(' '), name).not.toMatch(/truncate|max-w-/)
      expect([...label(name)], name).toContain('min-w-0')
      expect([...label(name)], name).not.toContain('shrink-0')
    }
    // A session's own name is cut before the artifact's is.
    expect([...who('theirs.md')]).toContain('truncate')
  })
})

describe('go to the owner', () => {
  it('offers "Go to" between the filters and the list only for another session’s artifact', async () => {
    const theirs = record('theirs.md')
    await boot([theirs, record('mine.md', { sessionId: 's2' })])
    const tab = await agentOpens(theirs)
    env.sync.focusTabOf(A, tab)
    await settle()

    await openIndex()
    expect(panel()!.querySelector('[data-goto-owner]')).toBeNull()
    await openIndex()

    const terminal = Object.values(env.tabs.layoutOf(A).tabs).find((t) => t.target === 's1')!
    env.sync.focusTabOf(A, terminal.id)
    await settle()
    env.sessions.select('s2')
    await settle()
    await openIndex('s2')
    const goTo = $('[data-goto-owner]', panel()!)
    expect(goTo.textContent!.trim()).toBe('Go to Session s1')
    const order = [
      ...panel()!.querySelectorAll('[data-kind="all"], [data-goto-owner], [data-artifacts-list]')
    ]
    expect(order.map((el) => el.getAttribute('data-goto-owner') !== null)).toEqual([
      false,
      true,
      false
    ])
    await click(goTo)
    expect(env.sessions.selectedId).toBe('s1')
    expect(panel()).toBeNull()
  })
})

describe('row menu', () => {
  const two = (): ArtifactListItem[] => [record('first.md'), record('last.md')]

  it('takes the age’s place on hover and focus, and changes no box', async () => {
    await boot(two())
    await openIndex()
    const boxes = (): string =>
      [row('last.md'), ...row('last.md').querySelectorAll('*')]
        .filter((n) => !n.closest('svg'))
        .map((n) =>
          [...n.classList]
            .filter((c) => /^(h|w|size|p[xylrtb]?|m[xylrtb]?|gap|flex|shrink)-/.test(c))
            .join(' ')
        )
        .join('|')
    const before = boxes()
    const slot = (): HTMLElement => $('[data-row-slot]', row('last.md'))
    expect(slot().querySelector('[data-row-age]')!.textContent!.trim()).toMatch(/^\d+[mhd]$/)
    row('last.md').dispatchEvent(new MouseEvent('mouseenter'))
    more('last.md')!.focus()
    await settle()
    expect(boxes()).toBe(before)
    expect(more('last.md')!.getAttribute('aria-label')).toBe('More actions')
    expect(more('last.md')!.getAttribute('title')).toBe('More actions')
    const age = slot().querySelector('[data-row-age]')!.classList
    expect([...age]).toContain('group-hover/row:opacity-0')
    expect([...age]).toContain('group-focus-within/row:opacity-0')
    expect([...age]).toContain('opacity-0')
    expect(slot().querySelector('[data-row-age]')!.className).toContain('absolute')
    expect(more('last.md')!.parentElement!.className).toContain('absolute')
  })

  it('opens the same menu from the button and a right-click, without opening the artifact', async () => {
    await boot(two())
    await openIndex()
    const tabsBefore = Object.keys(env.tabs.layoutOf(A).tabs)
    await click(more('last.md')!)
    const fromButton = items()
    expect(fromButton).toEqual(['Show in files', 'Copy path', 'Remove'])
    expect(more('last.md')!.getAttribute('aria-expanded')).toBe('true')
    await key('Escape')

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
    openButton('last.md').dispatchEvent(event)
    await settle()
    expect(event.defaultPrevented).toBe(true)
    expect(items()).toEqual(fromButton)
    expect(api.artifactsOpen).not.toHaveBeenCalled()
    expect(Object.keys(env.tabs.layoutOf(A).tabs)).toEqual(tabsBefore)
    expect(panel()).not.toBeNull()
  })

  it('stays inside the window on the last row', async () => {
    await boot(two())
    await openIndex()
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(96)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200)
    more('last.md')!.getBoundingClientRect = () =>
      ({
        top: window.innerHeight - 30,
        bottom: window.innerHeight - 14,
        right: 500,
        left: 484
      }) as DOMRect
    await click(more('last.md')!)
    const top = parseFloat(menu()!.style.top)
    expect(top + 96).toBeLessThanOrEqual(window.innerHeight - 8)
    expect(parseFloat(menu()!.style.left)).toBe(300)
  })

  it('only closes on a press outside it, and on a window resize', async () => {
    await boot(two())
    await openIndex()
    await click(more('last.md')!)
    await click(openButton('first.md'))
    expect(menu()).toBeNull()
    expect(panel()).not.toBeNull()
    expect(api.artifactsOpen).not.toHaveBeenCalled()

    await click(more('last.md')!)
    window.dispatchEvent(new Event('resize'))
    await settle()
    expect(menu()).toBeNull()
  })

  it('is not offered for an external site, which has no record', async () => {
    await boot(two())
    env.helpers.addBrowserHelper(
      A,
      { paneId: 'bp-9', name: 'Dashboard', url: 'http://localhost:1/' },
      { origin: 'agent', ownerSessionId: 's1' }
    )
    await settle()
    await openIndex()
    const site = rows().find((r) => !r.querySelector('[data-row-more]'))!
    expect(site).toBeDefined()
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
    $('[data-row-open]', site).dispatchEvent(event)
    await settle()
    expect(menu()).toBeNull()
  })
})

describe('show in files and copy path', () => {
  it('asks main for the opened file and reveals or copies that path', async () => {
    await boot([record('report.md')])
    await openIndex()
    await click(more('report.md')!)
    await click(item('Show in files'))
    expect(api.artifactsFile).toHaveBeenCalledWith({ folder: A, id: records[0]!.id })
    expect(api.showItemInFolder).toHaveBeenCalledWith(`${A}/.harnu/out/report.md`)
    expect(menu()).toBeNull()

    await click(more('report.md')!)
    await click(item('Copy path'))
    expect(clipboard).toHaveBeenCalledWith(`${A}/.harnu/out/report.md`)
    expect(api.artifactsOpen).not.toHaveBeenCalled()
  })

  it('that file is the source while it exists, else the kept copy', async () => {
    const root = mkRealTmp('harnu-artifacts-index-')
    const repo = join(root, 'example-web')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
    const source = join(repo, '.harnu/out/notes.md')
    mkdirSync(dirname(source), { recursive: true })
    writeFileSync(source, '# Notes\n')
    const rec = (await createArtifactStore(repo).record({
      worktree: repo,
      via: 'open_file',
      sessionId: 's1',
      sessionName: 'Fix the queue',
      target: { file: source }
    }))!

    expect(await artifactFile({ folder: repo, id: rec.id })).toEqual({ ok: true, path: source })
    unlinkSync(source)
    const kept = await artifactFile({ folder: repo, id: rec.id })
    expect(kept).toEqual({ ok: true, path: join(repo, '.harnu/artifacts', rec.snapshot!) })
    expect(readFileSync((kept as { path: string }).path, 'utf8')).toBe('# Notes\n')
    rmSync(root, { recursive: true, force: true })
  })
})

describe('remove from the index', () => {
  const dirtyPane = async (paneId: string): Promise<void> => {
    const { setDraftDirty } = await import('../src/renderer/src/lib/unsaved-drafts')
    setDraftDirty({ paneId, filePath: `${A}/.harnu/out/first.md`, worktreePath: A }, true)
  }
  const remove = async (name: string): Promise<void> => {
    await click(more(name)!)
    await click(item('Remove'))
  }
  const button = (text: string): HTMLElement =>
    $$('button').find((b) => b.textContent!.trim() === text)!
  const tabIds = (): string[] => Object.keys(env.tabs.layoutOf(A).tabs)

  it('drops the row, closes its tab and moves on to the next row', async () => {
    const first = record('first.md')
    const second = record('second.md')
    await boot([first, second])
    const tab = await agentOpens(first)
    await openIndex()
    expect(menu()).toBeNull()
    await remove('first.md')
    expect(api.artifactsRemove).toHaveBeenCalledWith({ folder: A, id: first.id })
    expect(names()).toEqual(['second.md'])
    expect(tabIds()).not.toContain(tab)
    expect(document.activeElement).toBe(openButton('second.md'))
  })

  it('asks first with unsaved edits; Cancel removes nothing and leaves the tab', async () => {
    const first = record('first.md')
    await boot([first, record('second.md')])
    const tab = await agentOpens(first)
    await dirtyPane(tab)
    await openIndex()
    await remove('first.md')
    expect(api.artifactsRemove).not.toHaveBeenCalled()
    await click(button('Cancel'))
    expect(api.artifactsRemove).not.toHaveBeenCalled()
    expect(tabIds()).toContain(tab)
    expect(panel()).not.toBeNull()
    expect(names()).toContain('first.md')

    await remove('first.md')
    await click(button('Remove and discard the changes'))
    expect(api.artifactsRemove).toHaveBeenCalledTimes(1)
    expect(tabIds()).not.toContain(tab)
  })

  it('keeps the row and the tab when the trash fails, and says so', async () => {
    const first = record('first.md')
    await boot([first])
    const tab = await agentOpens(first)
    api.artifactsRemove!.mockResolvedValueOnce({ ok: false, error: 'TRASH_UNAVAILABLE' })
    await openIndex()
    await remove('first.md')
    expect(names()).toEqual(['first.md'])
    expect(tabIds()).toContain(tab)
    expect(env.ui.toasts.some((t) => t.kind === 'danger')).toBe(true)
  })

  it('closes the index when nothing is left', async () => {
    await boot([record('only.md')])
    await openIndex()
    await remove('only.md')
    expect(panel()).toBeNull()
    expect(sealOf()).toBeNull()
  })
})
