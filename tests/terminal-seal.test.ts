// @vitest-environment jsdom
/**
 * Artifacts S-2: the terminal seal (docs/specs/2026-12-30-artifacts/spec.md, AC-61, AC-63, AC-85).
 *
 * The real `TabLayout`, `TerminalPane`, stores, tab sync and main's `tab-layouts.json` store run; only xterm, the
 * font metrics and the rest of `window.api` are faked.
 */
import { afterEach, describe, expect, it, vi, beforeAll } from 'vitest'
import {
  bootShell,
  fakeApi,
  FakeTerminal,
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
const B = '/work/api-gateway'

/** A tab as S-1 saves an agent's open. */
const agentTab = (id: string, kind: string, over: Record<string, unknown> = {}) => ({
  id,
  kind,
  openedBy: 'agent',
  openedAt: 1,
  ownerSessionId: 's1',
  ...over
})

/** A folder's saved layout: one group holding `tabs`, as `tab-layouts.json` keeps it. */
function savedLayout(tabs: Array<{ id: string }>) {
  return {
    version: 1,
    root: { type: 'group', groupId: 'g-1' },
    groups: {
      'g-1': {
        id: 'g-1',
        tabOrder: tabs.map((t) => t.id),
        activeTabId: tabs[0]?.id ?? null,
        recentTabIds: []
      }
    },
    tabs: Object.fromEntries(tabs.map((t) => [t.id, t])),
    activeGroupId: 'g-1',
    importedHelpers: true
  }
}

type Api = Record<string, ReturnType<typeof vi.fn>>
let env: ShellEnv
let api: Api

/** Boot with `saved` already in main's layout file, for folders the window has not visited. */
async function boot(saved: Record<string, Array<{ id: string }>> = {}): Promise<void> {
  vi.resetModules()
  const { createTabLayoutsStore } = await import('../src/main/tab-layouts-store')
  const file = {
    version: 1,
    byFolder: Object.fromEntries(
      Object.entries(saved).map(([folder, tabs]) => [folder, savedLayout(tabs)])
    )
  }
  const store = createTabLayoutsStore({
    io: { read: () => JSON.stringify(file), write: () => {} }
  })
  api = fakeApi({
    tabLayoutsGet: vi.fn(async (folder: string) => store.get(folder)),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void store.set(folder, layout)),
    tabLayoutsOwned: vi.fn(async () => store.ownedLayouts()),
    adaptersGates: vi.fn(async () => ({ claude: { resume: true } })),
    markdownRead: vi.fn(async (path: string) => ({
      ok: true,
      path,
      content: '# x',
      kind: 'text'
    }))
  }) as Api
  resetShell(api)
  env = await bootShell({ [A]: ['s1', 's2'], [B]: [] })
}

// The shell's first load can outlast a test's timeout (see `loadShell`).
beforeAll(async () => {
  await loadShell()
  await import('../src/main/tab-layouts-store')
  await import('../src/renderer/src/stores/browser')
}, SHELL_LOAD_TIMEOUT)

afterEach(() => env.wrapper.unmount())

async function select(id: string): Promise<void> {
  env.sessions.select(id)
  await settle()
}

/** An agent opens a file in `A`, owned by `owner`, in a group beside the terminals. */
async function agentOpens(path: string, owner: string): Promise<string> {
  const id = env.helpers.addMarkdownHelper(A, path, A, {
    origin: 'agent',
    ownerSessionId: owner
  })
  await settle()
  return id
}

const terminalRoot = (session: string): HTMLElement => {
  const root = document.querySelector<HTMLElement>(`[data-terminal-session="${session}"]`)
  if (!root) throw new Error(`no terminal for ${session}`)
  return root
}
const sealOf = (session: string): HTMLElement | null =>
  terminalRoot(session).querySelector<HTMLElement>('[data-testid="terminal-seal"]')
const seal = (session = 's1'): HTMLElement => {
  const el = sealOf(session)
  expect(el).not.toBeNull()
  return el!
}
const count = (el = seal()): string =>
  el.querySelector('[data-testid="terminal-seal-count"]')?.textContent?.trim() ?? ''
/** What the seal opens: the Artifacts index (S-4; `tests/artifacts-index.test.ts` has its own behaviour). */
const popover = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid="artifacts-index"]')
const rows = (): string[] =>
  [...popover()!.querySelectorAll<HTMLElement>('[data-row-name]')].map((r) => r.textContent!.trim())
const openRow = (text: string): HTMLElement =>
  [...popover()!.querySelectorAll<HTMLElement>('[data-row-open]')].find((r) =>
    r.textContent!.includes(text)
  )!
const goToRow = (): HTMLElement | null => popover()!.querySelector<HTMLElement>('[data-goto-owner]')

async function openList(session = 's1'): Promise<void> {
  seal(session).click()
  await settle()
}

describe('count and list', () => {
  it('counts the artifact tabs the session owns in every folder, also ones not visited', async () => {
    await boot({
      [B]: [
        agentTab('w-1', 'walk', { target: 'walk-9', payload: { walkId: 'walk-9' } }),
        agentTab('p-1', 'browser', { payload: { name: 'Dashboard', url: 'http://localhost:1/' } }),
        agentTab('t-9', 'terminal', { payload: { cwd: B } }),
        agentTab('f-src', 'file', { target: `${B}/src/retry.ts` }),
        agentTab('f-mem', 'file', { target: `${B}/.harnu/memory/hot.md` }),
        agentTab('f-other', 'file', { target: `${B}/.harnu/out/other.md`, ownerSessionId: 's2' }),
        { id: 'f-op', kind: 'file', target: `${B}/.harnu/out/mine.md`, openedBy: 'operator' }
      ]
    })
    await select('s1')
    expect(count()).toBe('2')
    expect(env.tabs.layouts[B]).toBeUndefined()

    await agentOpens(`${A}/.harnu/out/report.md`, 's1')
    expect(count()).toBe('3')
    expect(seal().getAttribute('title')).toBe('3 artifacts open in this session')
    expect(seal().getAttribute('aria-label')).toBe('3 artifacts open in this session')
  })

  it("names a page row as its tab does, with the page's own title", async () => {
    await boot({
      [B]: [agentTab('p-1', 'browser', { payload: { name: '', url: 'http://localhost:1/notes' } })]
    })
    await select('s1')
    // The title a loaded page reported: the strip names the tab with it.
    const { useBrowserStore } = await import('../src/renderer/src/stores/browser')
    useBrowserStore().states['p-1'] = {
      url: 'http://localhost:1/notes',
      title: 'Notes preview'
    } as never
    await openList()
    expect(rows()).toEqual(['Notes preview'])
  })

  it('is absent when the session owns none', async () => {
    await boot()
    await select('s1')
    expect(sealOf('s1')).toBeNull()

    await agentOpens(`${A}/src/retry.ts`, 's1')
    expect(sealOf('s1')).toBeNull()
  })

  it('lists them on click and shows the chosen one, in this folder and in another', async () => {
    await boot({
      [B]: [
        agentTab('f-b', 'file', { target: `${B}/.harnu/out/summary.md` }),
        agentTab('c-b', 'canvas', { target: `${B}/.harnu/out/canvas/map.harnucanvas.json` })
      ]
    })
    await select('s1')
    const here = await agentOpens(`${A}/.harnu/out/report.md`, 's1')
    await openList()
    const head = popover()!.querySelector('[data-artifact-head]')!
    expect(head.querySelector('[data-head-name]')!.textContent).toBe('Open')
    expect(head.querySelector('[data-head-count]')!.textContent).toBe('3')
    // Newest first; the two saved with the same time go by name.
    expect(rows()).toEqual(['report.md', 'map.harnucanvas.json', 'summary.md'])
    expect(document.activeElement).toBe(popover()!.querySelector('[data-artifacts-search]'))

    openRow('report.md').click()
    await settle()
    expect(popover()).toBeNull()
    expect(env.sessions.selectedId).toBe('s1')
    const layout = env.tabs.layoutOf(A)
    expect(Object.values(layout.groups).some((g) => g.activeTabId === here)).toBe(true)

    await openList()
    openRow('summary.md').click()
    await settle(30)
    expect(env.sync.folderOnScreen(env.sessions)).toBe(B)
    expect(Object.values(env.tabs.layoutOf(B).groups).some((g) => g.activeTabId === 'f-b')).toBe(
      true
    )
  })

  const activeIn = (folder: string): Array<string | null> =>
    Object.values(env.tabs.layoutOf(folder).groups).map((g) => g.activeTabId)
  const choose = async (text: string): Promise<void> => {
    await openList()
    openRow(text).click()
    await settle(30)
  }

  it('brings a tab that was behind to the front of its group, in this folder and in another', async () => {
    await boot({
      [B]: [
        agentTab('f-front', 'file', { target: `${B}/.harnu/out/summary.md` }),
        agentTab('f-behind', 'file', { target: `${B}/.harnu/out/notes.md` })
      ]
    })
    await select('s1')
    const first = await agentOpens(`${A}/.harnu/out/first.md`, 's1')
    const second = await agentOpens(`${A}/.harnu/out/second.md`, 's1')
    env.sync.focusTabOf(A, second)
    await settle()
    expect(activeIn(A)).not.toContain(first)

    await choose('first.md')
    expect(activeIn(A)).toContain(first)

    await choose('notes.md')
    expect(env.sync.folderOnScreen(env.sessions)).toBe(B)
    expect(activeIn(B)).toContain('f-behind')
  })

  it("follows the session's new id into folders not visited", async () => {
    await boot({
      [B]: [agentTab('f-b', 'file', { target: `${B}/.harnu/out/summary.md` })]
    })
    const rows = ['s1', 's2'].map((id) => ({
      sessionId: id,
      projectPath: A,
      summary: `Session ${id}`,
      firstPrompt: id,
      fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
      resumable: true,
      modified: new Date().toISOString()
    }))
    let claims: (list: unknown[]) => void = () => {}
    Object.assign(api, {
      foldersLoad: vi.fn(async () => [
        { path: A, alias: 'acme', gitBranch: '', sessions: rows },
        { path: B, alias: 'api-gateway', gitBranch: '', sessions: [] }
      ]),
      userProjectsList: vi.fn(async () => ({ projects: [], hiddenPaths: [] })),
      orchestratorListArmed: vi.fn(async () => []),
      approvalsList: vi.fn(async () => []),
      companionIdentityClaims: vi.fn(async () => ({ claims: [] })),
      identityBindings: vi.fn(async () => []),
      onCompanionIdentity: vi.fn((cb: (payload: unknown) => void) => {
        claims = (list) => cb({ claims: list })
        return () => {}
      })
    })
    await env.sessions.init()
    await select('s1')
    expect(count()).toBe('1')
    expect(env.tabs.layouts[B]).toBeUndefined()

    // The provider says the session `s1` now goes by `s2`.
    claims([{ key: 's1', sid: 's2', cause: 'resume', act: true }])
    await settle(30)
    await select('s2')
    expect(count(seal('s2'))).toBe('1')
    expect(env.tabs.layouts[B]).toBeUndefined()
  })

  it('closes on Escape and on a press outside', async () => {
    await boot()
    await select('s1')
    await agentOpens(`${A}/.harnu/out/report.md`, 's1')
    await openList()
    popover()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle()
    expect(popover()).toBeNull()

    await openList()
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await settle()
    expect(popover()).toBeNull()
  })
})

describe('never resizes the grid or blocks a selection', () => {
  const grid = () => ({
    xterm: FakeTerminal.all.map((t) => `${t.cols}x${t.rows}`),
    resizes: api.ptyResize?.mock.calls.length ?? 0
  })

  it('floats over the terminal and changes no row or column when it comes and goes', async () => {
    await boot()
    await select('s1')
    const before = grid()
    const host = terminalRoot('s1').querySelector('.xterm')!.parentElement!

    const id = await agentOpens(`${A}/.harnu/out/report.md`, 's1')
    expect(seal().classList.contains('absolute')).toBe(true)
    expect(seal().parentElement).not.toBe(host)
    expect(host.contains(seal())).toBe(false)
    expect(grid()).toEqual(before)

    env.helpers.removeHelper(A, id)
    await settle()
    expect(sealOf('s1')).toBeNull()
    expect(grid()).toEqual(before)
  })

  it('lets the pointer through while text is being selected', async () => {
    await boot()
    await select('s1')
    await agentOpens(`${A}/.harnu/out/report.md`, 's1')
    const host = terminalRoot('s1').querySelector<HTMLElement>('.xterm')!
    const press = (type: string, x: number, on: EventTarget = window): void => {
      on.dispatchEvent(
        new MouseEvent(type, { bubbles: true, clientX: x, clientY: 0, button: 0, buttons: 1 })
      )
    }
    const through = (): boolean => seal().classList.contains('pointer-events-none')

    press('mousedown', 10, host)
    press('mousemove', 11)
    await settle()
    expect(through()).toBe(false)

    press('mousemove', 60)
    await settle()
    expect(through()).toBe(true)
    expect(seal().classList.contains('opacity-15')).toBe(true)

    press('mouseup', 60)
    await settle()
    expect(through()).toBe(false)
    press('mousemove', 120)
    await settle()
    expect(through()).toBe(false)
  })
})

describe('state changes move nothing', () => {
  const SIZE = /^(h|w|size|p|px|py|pl|pr|pt|pb|m|mx|my|ml|mr|mt|mb|gap)-/
  /** The classes that decide a box's size, of an element and everything in it but the popover. */
  const boxes = (el: Element): string[] =>
    [el, ...el.querySelectorAll('*')]
      .filter((n) => !n.closest('svg'))
      .map((n) => [...n.classList].filter((c) => SIZE.test(c)).join(' '))
      .filter(Boolean)
  const cell = (el = seal()): HTMLElement =>
    el.querySelector<HTMLElement>('[data-testid="terminal-seal-cell"]')!

  it('keeps the seal size, names the owner and offers "Go to" first', async () => {
    await boot()
    await select('s1')
    await select('s2')
    await agentOpens(`${A}/.harnu/out/mine.md`, 's2')
    const calm = boxes(seal('s2'))
    expect(cell(seal('s2')).dataset.foreign).toBe('false')

    const theirs = await agentOpens(`${A}/.harnu/out/theirs.md`, 's1')
    // It opened behind the tab its group shows: nothing of theirs is on screen yet.
    expect(cell(seal('s2')).dataset.foreign).toBe('false')
    env.sync.focusTabOf(A, theirs)
    await settle()
    const warned = seal('s2')
    expect(cell(warned).dataset.foreign).toBe('true')
    expect(cell(warned).querySelector('.bg-warning')).not.toBeNull()
    expect(boxes(warned)).toEqual(calm)
    expect(count(warned)).toBe('1')
    const words = "Viewing Session s1's artifact. 1 artifact open in this session"
    expect(warned.getAttribute('title')).toBe(words)
    expect(warned.getAttribute('aria-label')).toBe(words)

    await openList('s2')
    const goTo = goToRow()!
    expect(goTo.textContent!.trim()).toBe('Go to Session s1')
    goTo.click()
    await settle()
    expect(env.sessions.selectedId).toBe('s1')
    expect(popover()).toBeNull()
    expect(cell(seal('s1')).dataset.foreign).toBe('false')
  })

  it('leaves a terminal that is not selected looking as usual', async () => {
    await boot()
    await select('s1')
    await select('s2')
    // s2's terminal in a group of its own, so both terminals are on screen.
    const tab = Object.values(env.tabs.layoutOf(A).tabs).find((t) => t.target === 's2')!
    const group = Object.values(env.tabs.layoutOf(A).groups).find((g) =>
      g.tabOrder.includes(tab.id)
    )!
    env.tabs.update(A, (l) => env.layoutLib.splitGroup(l, group.id, 'row', { tabId: tab.id }))
    await select('s2')
    await settle()
    await agentOpens(`${A}/.harnu/out/a.md`, 's1')
    await agentOpens(`${A}/.harnu/out/b.md`, 's2')
    const report = Object.values(env.tabs.layoutOf(A).tabs).find((t) => t.target?.endsWith('a.md'))!
    // The artifact in a third group, so it covers neither terminal.
    const holder = Object.values(env.tabs.layoutOf(A).groups).find((g) =>
      g.tabOrder.includes(report.id)
    )!
    env.tabs.update(A, (l) =>
      env.layoutLib.splitGroup(l, holder.id, 'column', { tabId: report.id })
    )
    await settle()

    expect(env.sessions.selectedId).toBe('s2')
    expect(cell(seal('s2')).dataset.foreign).toBe('true')
    expect(cell(seal('s1')).dataset.foreign).toBe('false')
    expect(seal('s1').getAttribute('title')).toBe('1 artifact open in this session')
    await openList('s1')
    expect(goToRow()).toBeNull()
  })

  it('shows the square alone, with no zero, when the session owns nothing', async () => {
    await boot()
    await select('s1')
    await select('s2')
    expect(sealOf('s2')).toBeNull()
    await agentOpens(`${A}/src/retry.ts`, 's1')

    const alone = seal('s2')
    expect(cell(alone).dataset.foreign).toBe('true')
    expect(alone.querySelector('[data-testid="terminal-seal-count"]')).toBeNull()
    expect(alone.getAttribute('title')).toBe(
      "Viewing Session s1's artifact. No artifacts open in this session"
    )
    await openList('s2')
    expect(popover()!.textContent).toContain('Nothing from this session yet.')
  })

  it('names the artifact that came on screen last', async () => {
    await boot()
    await select('s1')
    await select('s2')
    env.sessions.findSessionById('s1')!.summary = 'First owner'
    await agentOpens(`${A}/src/one.ts`, 's1')
    expect(seal('s2').getAttribute('title')).toContain("Viewing First owner's artifact.")
  })

  it('moves no box in the pane bar as the owner icon changes state', async () => {
    await boot()
    await select('s1')
    const id = await agentOpens(`${A}/.harnu/out/report.md`, 's1')
    env.sync.focusTabOf(A, id)
    await settle()
    const icon = (): HTMLElement =>
      document.querySelector<HTMLElement>('[data-testid="artifact-owner"]')!
    const header = (): HTMLElement => icon().closest('header')!
    const mine = boxes(header())
    expect(icon().dataset.state).toBe('mine')

    await select('s2')
    expect(icon().dataset.state).toBe('other')
    expect(boxes(header())).toEqual(mine)
  })
})

describe('an owner its provider cannot resume', () => {
  /** A parked session of a provider that cannot resume, beside this folder's own. */
  async function withStuckOwner(): Promise<string> {
    await boot()
    env.sessions.folders
      .find((f) => f.path === A)!
      .sessions.push({
        sessionId: 'fake:s9',
        projectPath: A,
        summary: 'Stuck session',
        firstPrompt: 'x',
        fullPath: '/home/u/.claude/projects/x/s9.jsonl',
        resumable: true,
        hibernated: true,
        modified: new Date().toISOString()
      } as never)
    await select('s1')
    const id = await agentOpens(`${A}/.harnu/out/theirs.md`, 'fake:s9')
    env.sync.focusTabOf(A, id)
    await settle(80)
    return id
  }

  it('has no words that promise a click, on the icon or in the index', async () => {
    await withStuckOwner()
    const icon = document.querySelector<HTMLElement>('[data-testid="artifact-owner"]')!
    const words = 'From Stuck session. Owner is parked. It cannot be resumed.'
    expect(icon.getAttribute('title')).toBe(words)
    expect(icon.getAttribute('aria-label')).toBe(words)

    await openList()
    const row = goToRow()!
    expect(row.textContent!.trim()).toBe('From Stuck session')
    expect(row.getAttribute('title')).toBe('From Stuck session. It cannot be resumed.')
    expect(row.getAttribute('aria-label')).toBe('From Stuck session. It cannot be resumed.')
  })
})
