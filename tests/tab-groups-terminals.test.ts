// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Tabs shell S-5 (AC-21, delta 1): every visible group shows the terminal of the session its active tab names, no
 * terminal is in two places, and what the operator types goes to that session. The real `TabLayout` / `TabGroup` /
 * `TerminalPane` components run over the real session host and tabs store; only xterm, the font metrics and the PTY
 * bridge are faked (as in `tests/tab-close.test.ts`).
 *
 * The first case is the verifier's repro (a group collapsing under another made a tab show another session's
 * terminal). The second walks a long random sequence of open, close, split, resize, maximize, move and folder
 * switch with a fixed seed, checking the three rules after every step; a failure prints the steps that led to it.
 *
 * Tabs shell S-6 adds a third walk with side panes as tabs (terminal, browser, file) mixed in: each group shows the
 * pane its active tab names and nothing else, a pane is in one place only and is moved, never made again, and what
 * the operator types into a terminal pane goes to that pane's shell.
 *
 * Tabs shell S-8 adds a fourth with the folder views (the board, the PR stack, Review and its companion): one of each
 * per layout, each in one group, drawn there and live only while shown, showing its own folder, and a closed Review
 * leaves no companion behind.
 */

const fakes = vi.hoisted(() => {
  type Cb<T> = (v: T) => void
  class FakeTerminal {
    static all: FakeTerminal[] = []
    element: HTMLElement | undefined
    cols = 80
    rows = 24
    options: Record<string, unknown>
    disposed = false
    refresh = vi.fn()
    // As xterm does: it focuses its textarea, which fires `focusin` through the group (BUG-21).
    focus = vi.fn(() => this.element?.querySelector('textarea')?.focus())
    buffer = { active: { length: 0, baseY: 0, getLine: () => undefined } }
    private dataCbs: Cb<string>[] = []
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
      this.element.appendChild(document.createElement('textarea'))
      el.appendChild(this.element)
    }
    write(_data: string, cb?: () => void): void {
      cb?.()
    }
    resize(cols: number, rows: number): void {
      this.cols = cols
      this.rows = rows
    }
    /** The operator types into this terminal. */
    type(data: string): void {
      for (const cb of this.dataCbs) cb(data)
    }
    onData(cb: Cb<string>): { dispose: () => void } {
      this.dataCbs.push(cb)
      return { dispose: () => {} }
    }
    onResize(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    onTitleChange(): { dispose: () => void } {
      return { dispose: () => {} }
    }
    dispose(): void {
      this.disposed = true
      this.element?.remove()
    }
  }
  return { FakeTerminal }
})

vi.mock('@xterm/xterm', () => ({ Terminal: fakes.FakeTerminal }))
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

/** The folder views stand in as stubs (tabs shell S-8): their bodies are tested on their own; here, where they go. */
async function viewStub(kind: string) {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      name: `Stub-${kind}`,
      props: {
        folderPath: String,
        repoLabel: String,
        cardSlug: String,
        prNumber: Number,
        concealed: Boolean,
        hostFolder: String
      },
      setup(props) {
        return () =>
          h('div', {
            'data-view-stub': kind,
            'data-folder': props.folderPath ?? '',
            'data-card': props.cardSlug ?? '',
            'data-concealed': String(!!props.concealed)
          })
      }
    })
  }
}
vi.mock('../src/renderer/src/components/RoadmapBoard.vue', () => viewStub('roadmap'))
vi.mock('../src/renderer/src/components/PrStackCanvas.vue', () => viewStub('pr-stack'))
vi.mock('../src/renderer/src/components/ReviewPane.vue', () => viewStub('review'))

class FakeResizeObserver {
  observe(): void {
    // jsdom has no layout: nothing to observe
  }
  disconnect(): void {
    // nothing was observed
  }
}

const A = '/work/acme'
const B = '/work/portal'
const SESSIONS: Record<string, string[]> = {
  [A]: ['a1', 'a2', 'a3', 'a4'],
  [B]: ['b1', 'b2']
}

/** The slice of `window.api` the session host and the tabs store use; remembers which PTY each session got. */
function fakeApi() {
  let n = 0
  const ptyOf = new Map<string, string>()
  const saved = new Map<string, unknown>()
  const api = {
    ptyCreate: vi.fn(async (opts: { sessionKey?: string; terminal?: { terminalId: string } }) => {
      const id = `pty-${++n}`
      // A session's PTY is keyed by its session, a terminal pane's by its pane id (tabs shell S-6).
      ptyOf.set(id, opts.sessionKey ?? opts.terminal?.terminalId ?? '')
      return id
    }),
    onPtyData: () => () => {},
    onPtyExit: () => () => {},
    onPtyHibernated: () => () => {},
    ptyWrite: vi.fn(),
    ptyResize: vi.fn(),
    ptyTouchFocus: vi.fn(),
    ptySetOnScreen: vi.fn(),
    ptyPauseFlow: vi.fn(),
    ptyResumeFlow: vi.fn(),
    ptyDestroy: vi.fn(),
    ptyRekey: vi.fn(),
    ptyListLive: vi.fn(async () => [] as unknown[]),
    ptyReplay: vi.fn(async () => ({ data: '', seq: 0 })),
    hooksStatus: vi.fn(async () => ({ injectPerSession: false })),
    paneScreenSnapshot: vi.fn(),
    paneScreenDetach: vi.fn(),
    shellOpenExternal: vi.fn(),
    explorerResolve: vi.fn(),
    getPathForFile: vi.fn(),
    tabLayoutsGet: vi.fn(async (folder: string) => saved.get(folder) ?? null),
    tabLayoutsSet: vi.fn((folder: string, layout: unknown) => void saved.set(folder, layout)),
    helpersGet: vi.fn(async () => null),
    // A browser pane's native-view reports; its overlay watcher outlives the walk that opened one.
    browserBounds: vi.fn(),
    browserOverlays: vi.fn()
  }
  return { api, ptyOf }
}

// Each random walk takes 1-5 s alone (the first case also pays the components' cold import, ~2.5 s), so under the
// full suite the 5 s default cut them off. Shortening them would mean fewer steps or shorter settles, which changes
// what they check; the time limit moves instead.
vi.setConfig({ testTimeout: 30_000 })

const settle = (ms = 5): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The migrate handlers the last `boot` registered (the session host's), to rename a session as the store does. */
const migrateHandlers: Array<(fromId: string, toId: string) => void> = []

async function boot() {
  const { createPinia, setActivePinia } = await import('pinia')
  const pinia = createPinia()
  setActivePinia(pinia)
  const { mount } = await import('@vue/test-utils')
  const { defineComponent, h, computed } = await import('vue')
  const { i18n } = await import('../src/renderer/src/i18n')
  const { useSessionsStore } = await import('../src/renderer/src/stores/sessions')
  const { useTabsStore } = await import('../src/renderer/src/stores/tabs')
  const layoutLib = await import('../src/renderer/src/lib/tab-layout')
  const groupsLib = await import('../src/renderer/src/lib/tab-groups')
  const sync = await import('../src/renderer/src/lib/tab-sync')
  const TabLayout = (await import('../src/renderer/src/components/TabLayout.vue')).default
  const sessions = useSessionsStore()
  migrateHandlers.length = 0
  const register = sessions.registerMigrateHandler
  sessions.registerMigrateHandler = (fn) => {
    migrateHandlers.push(fn)
    return register(fn)
  }
  for (const [folder, ids] of Object.entries(SESSIONS)) {
    sessions.folders.push({
      path: folder,
      alias: folder.split('/').pop(),
      expanded: false,
      sessions: ids.map((id) => ({
        sessionId: id,
        projectPath: folder,
        summary: id,
        firstPrompt: id,
        fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
        resumable: true,
        modified: new Date().toISOString()
      }))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
  }
  sync.installTabSync()
  const tabs = useTabsStore()
  // The main area as App.vue draws it: the layout of the folder on screen, keyed by that folder.
  const Root = defineComponent({
    setup() {
      const folder = computed(() => sync.folderOnScreen(sessions))
      return () =>
        h(
          'div',
          { class: 'root' },
          folder.value ? [h(TabLayout, { key: folder.value, folder: folder.value })] : []
        )
    }
  })
  const wrapper = mount(Root, { attachTo: document.body, global: { plugins: [pinia, i18n] } })
  return { wrapper, sessions, tabs, layoutLib, groupsLib, sync }
}

type Env = Awaited<ReturnType<typeof boot>>

/** The three rules, checked on the DOM the operator sees. Returns what is wrong, or []. */
function violations(
  env: Env,
  ptyOf: Map<string, string>,
  writes: ReturnType<typeof vi.fn>
): string[] {
  const { sessions, tabs, groupsLib, sync } = env
  const out: string[] = []
  const folder = sync.folderOnScreen(sessions)
  if (!folder) return out
  const layout = tabs.layoutOf(folder)
  const seen = new Map<HTMLElement, string>()
  for (const el of document.querySelectorAll<HTMLElement>('[data-dsqa-part="tab-group"]')) {
    const groupId = el.dataset.groupId!
    const want = groupsLib.sessionShownBy(layout, groupId)
    // A terminal pane's xterm sits in its pane (tabs shell S-6): only the session host's count here.
    const terms = fakes.FakeTerminal.all.filter(
      (t) =>
        !t.disposed && t.element && el.contains(t.element) && !t.element.closest('[data-tab-pane]')
    )
    for (const t of terms) {
      if (seen.has(t.element!)) out.push(`a terminal is in ${seen.get(t.element!)} and ${groupId}`)
      seen.set(t.element!, groupId)
    }
    if (!want) {
      if (terms.length) out.push(`${groupId} shows nothing but holds ${terms.length} terminal(s)`)
      continue
    }
    if (terms.length !== 1) {
      out.push(`${groupId} should show ${want} but holds ${terms.length} terminal(s)`)
      continue
    }
    writes.mockClear()
    terms[0]!.type('k')
    const call = writes.mock.calls.at(-1) as [string, string] | undefined
    const got = call ? ptyOf.get(call[0]) : undefined
    if (got !== want)
      out.push(`${groupId} names ${want} but shows and types into ${got ?? 'nothing'}`)
  }
  return out
}

let api: ReturnType<typeof fakeApi>

beforeEach(() => {
  vi.resetModules()
  fakes.FakeTerminal.all = []
  document.body.innerHTML = ''
  api = fakeApi()
  ;(window as unknown as { api: unknown }).api = api.api
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver
})

afterEach(() => {
  delete (window as unknown as { api?: unknown }).api
})

const BIG = { width: 4000, height: 4000 }

describe('a session host follows its id', () => {
  it('a TerminalPane whose host id changes shows its session under the new id', async () => {
    const env = await boot()
    env.wrapper.unmount()
    const { mount } = await import('@vue/test-utils')
    const { i18n } = await import('../src/renderer/src/i18n')
    const { getActivePinia } = await import('pinia')
    const host = await import('../src/renderer/src/lib/session-host')
    const TerminalPane = (await import('../src/renderer/src/components/TerminalPane.vue')).default
    const w = mount(TerminalPane, {
      props: { hostId: 'tabs:x#g-1', sessionId: 'a1', primary: true },
      attachTo: document.body,
      global: { plugins: [getActivePinia()!, i18n] }
    })
    await settle(10)
    expect(host.sessionInHost('tabs:x#g-1')).toBe('a1')
    await w.setProps({ hostId: 'tabs:x#g-2', sessionId: 'a2' })
    await settle(10)
    expect(host.sessionInHost('tabs:x#g-2')).toBe('a2')
    expect(host.sessionInHost('tabs:x#g-1')).toBeNull()
    w.unmount()
  })
})

describe('each group shows the terminal its active tab names', () => {
  it('closing the only tab of the left group leaves each tab with its own terminal', async () => {
    const env = await boot()
    const { sessions, tabs, sync } = env
    // Task 1 and Task 2, split right, split the right group down, close Task 1.
    sessions.select('a1')
    await settle()
    sessions.select('a2')
    await settle()
    expect(sync.splitGroupOf(A, tabs.layoutOf(A).activeGroupId, 'row', BIG)).toBe('split')
    await settle()
    expect(sync.splitGroupOf(A, tabs.layoutOf(A).activeGroupId, 'column', BIG)).toBe('split')
    await settle()
    const a1 = Object.values(tabs.layoutOf(A).tabs).find((t) => t.target === 'a1')!
    sync.closeTabOf(A, a1.id)
    await settle(20)
    expect(violations(env, api.ptyOf, api.api.ptyWrite)).toEqual([])
    env.wrapper.unmount()
  })

  it('a long random walk keeps every group on its own session', async () => {
    const env = await boot()
    const { sessions, tabs, layoutLib, sync } = env
    // mulberry32: a small generator whose every bit is usable, so `rand(n)` covers every op.
    let seed = 20261203
    const rand = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const pick = <T>(xs: T[]): T => xs[rand(xs.length)]!
    const steps: string[] = []
    const folderNow = (): string => sync.folderOnScreen(sessions) ?? A

    sessions.select('a1')
    await settle()
    for (let i = 0; i < 160; i++) {
      const folder = folderNow()
      const layout = tabs.layouts[folder]
      const groupIds = layout ? Object.keys(layout.groups) : []
      const tabIds = layout ? Object.keys(layout.tabs) : []
      const op = rand(8)
      if (op === 0 || !layout) {
        const id = pick(SESSIONS[folder]!)
        steps.push(`open ${id}`)
        sessions.select(id)
      } else if (op === 1 && tabIds.length) {
        const t = pick(tabIds)
        steps.push(`close ${layout.tabs[t]!.target}`)
        sync.closeTabOf(folder, t)
      } else if (op === 2 && groupIds.length) {
        const g = pick(groupIds)
        const dir = rand(2) ? 'row' : 'column'
        steps.push(`split ${g} ${dir}`)
        sync.splitGroupOf(folder, g, dir, BIG)
      } else if (op === 3) {
        const splits: string[] = []
        const walk = (n: (typeof layout)['root']): void => {
          if (n.type === 'split') {
            splits.push(n.id)
            walk(n.first)
            walk(n.second)
          }
        }
        walk(layout.root)
        if (splits.length) {
          const s = pick(splits)
          const r = 0.2 + rand(60) / 100
          steps.push(`resize ${s} ${r}`)
          tabs.update(folder, (l) => layoutLib.resizeSplit(l, s, r))
        }
      } else if (op === 4 && groupIds.length) {
        const g = pick(groupIds)
        steps.push(`maximize ${g}`)
        tabs.toggleMaximize(folder, g)
      } else if (op === 5 && tabIds.length && groupIds.length) {
        const t = pick(tabIds)
        const g = pick(groupIds)
        steps.push(`move ${layout.tabs[t]!.target} to ${g}`)
        tabs.update(folder, (l) => layoutLib.moveTab(l, t, g))
      } else if (op === 6 && tabIds.length) {
        const t = pick(tabIds)
        steps.push(`focus ${layout.tabs[t]!.target}`)
        sync.focusTabOf(folder, t)
      } else {
        const other = folder === A ? B : A
        const id = pick(SESSIONS[other]!)
        steps.push(`switch folder: open ${id}`)
        sessions.select(id)
      }
      await settle()
      const bad = violations(env, api.ptyOf, api.api.ptyWrite)
      if (bad.length) {
        throw new Error(`after step ${i + 1}:\n  ${steps.join('\n  ')}\n=> ${bad.join('; ')}`)
      }
    }
    env.wrapper.unmount()
  })
})

/**
 * Where each pane wrapper was first seen in this visit of its folder: within a visit a pane is moved, never made
 * again (tabs shell S-6). Leaving the folder unmounts its layout, as leaving a worktree unmounted the helper stack;
 * what must survive that is the pane's terminal, checked across the whole walk in `firstTerminal`.
 */
const firstWrapper = new Map<string, HTMLElement>()
let wrapperVisit: string | null = null
/** The xterm each terminal pane started with: it is kept, never disposed, while its tab is open. */
const firstTerminal = new Map<string, InstanceType<typeof fakes.FakeTerminal>>()

/** The pane rules of S-6, checked on the DOM. Returns what is wrong, or []. */
function paneViolations(
  env: Env,
  ptyOf: Map<string, string>,
  writes: ReturnType<typeof vi.fn>
): string[] {
  const { sessions, tabs, sync } = env
  const out: string[] = []
  const folder = sync.folderOnScreen(sessions)
  if (!folder) return out
  const layout = tabs.layoutOf(folder)
  if (wrapperVisit !== folder) {
    firstWrapper.clear()
    wrapperVisit = folder
  }
  const wrappers = [...document.querySelectorAll<HTMLElement>('[data-tab-pane]')]
  const byId = new Map<string, HTMLElement[]>()
  for (const w of wrappers) byId.set(w.dataset.paneId!, [...(byId.get(w.dataset.paneId!) ?? []), w])
  for (const [id, els] of byId) {
    if (els.length > 1) out.push(`pane ${id} is drawn ${els.length} times`)
  }
  const groupEls = new Map<string, HTMLElement>()
  for (const el of document.querySelectorAll<HTMLElement>('[data-dsqa-part="tab-group"]')) {
    groupEls.set(el.dataset.groupId!, el)
  }
  for (const g of Object.values(layout.groups)) {
    const el = groupEls.get(g.id)
    if (!el) continue
    for (const id of g.tabOrder) {
      const tab = layout.tabs[id]
      if (!tab || tab.kind === 'session') continue
      const w = byId.get(id)?.[0]
      if (!w) {
        out.push(`${g.id} holds pane tab ${id} but the pane is not drawn`)
        continue
      }
      if (!el.contains(w)) out.push(`pane ${id} of ${g.id} is drawn outside its group`)
      const first = firstWrapper.get(id)
      if (first && first !== w) out.push(`pane ${id} was made again instead of moved`)
      firstWrapper.set(id, w)
    }
    const shown = wrappers.filter((w) => el.contains(w) && w.style.display !== 'none')
    const active = g.activeTabId ? layout.tabs[g.activeTabId] : undefined
    if (active && active.kind !== 'session') {
      if (shown.length !== 1 || shown[0]!.dataset.paneId !== active.id) {
        out.push(
          `${g.id} should show pane ${active.id} but shows [${shown.map((w) => w.dataset.paneId).join(', ')}]`
        )
        continue
      }
      if (active.kind === 'terminal') {
        const term = fakes.FakeTerminal.all.find(
          (t) => !t.disposed && t.element && shown[0]!.contains(t.element)
        )
        if (!term) {
          out.push(`${g.id} shows terminal pane ${active.id} with no terminal in it`)
          continue
        }
        writes.mockClear()
        term.type('k')
        const call = writes.mock.calls.at(-1) as [string, string] | undefined
        const got = call ? ptyOf.get(call[0]) : undefined
        if (got !== active.id)
          out.push(`${g.id} shows pane ${active.id} but types into ${got ?? 'nothing'}`)
      }
    } else if (shown.length) {
      out.push(
        `${g.id} shows a session but also pane(s) [${shown.map((w) => w.dataset.paneId).join(', ')}]`
      )
    }
  }
  // A terminal pane whose tab is still open keeps its shell: nothing the operator has open is lost.
  for (const t of Object.values(layout.tabs)) {
    if (t.kind !== 'terminal') continue
    const w = byId.get(t.id)?.[0]
    const term = w
      ? fakes.FakeTerminal.all.find((x) => !x.disposed && x.element && w.contains(x.element))
      : undefined
    const first = firstTerminal.get(t.id)
    if (first?.disposed) out.push(`terminal pane ${t.id} lost its shell`)
    if (first && term && term !== first) out.push(`terminal pane ${t.id} got a new terminal`)
    if (!first && term) firstTerminal.set(t.id, term)
  }
  return out
}

describe('side panes as tabs in the random walk (tabs shell S-6)', () => {
  it('a long random walk with terminal, browser and file tabs keeps every group on what its tab names', async () => {
    // Every browser call and any other bridge call a pane makes is a harmless stub here.
    const base = api.api as unknown as Record<string, unknown>
    base.markdownRead = vi.fn(async (path: string) => ({
      ok: true,
      path,
      kind: 'text',
      content: '# notes'
    }))
    ;(window as unknown as { api: unknown }).api = new Proxy(base, {
      get: (t, k: string) =>
        k in t ? t[k] : k.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    })
    firstWrapper.clear()
    firstTerminal.clear()
    wrapperVisit = null
    const env = await boot()
    const { sessions, tabs, layoutLib, sync } = env
    const { installPaneTabSync } = await import('../src/renderer/src/lib/pane-tab-sync')
    const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
    installPaneTabSync()
    const helpers = useHelpersStore()

    let seed = 20261204
    const rand = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const pick = <T>(xs: T[]): T => xs[rand(xs.length)]!
    const steps: string[] = []
    const folderNow = (): string => sync.folderOnScreen(sessions) ?? A
    const name = (folder: string, id: string): string => {
      const t = tabs.layouts[folder]?.tabs[id]
      return t ? `${t.kind}:${t.target ?? t.id}` : id
    }
    let n = 0

    sessions.select('a1')
    await settle()
    try {
      for (let i = 0; i < 200; i++) {
        const folder = folderNow()
        const layout = tabs.layouts[folder]
        const groupIds = layout ? Object.keys(layout.groups) : []
        const tabIds = layout ? Object.keys(layout.tabs) : []
        const op = rand(11)
        if (op === 0 || !layout) {
          const id = pick(SESSIONS[folder]!)
          steps.push(`open ${id}`)
          sessions.select(id)
        } else if (op === 1) {
          steps.push('open terminal pane')
          helpers.addShellHelper(folder, folder)
        } else if (op === 2) {
          const paneId = `bp-${++n}`
          steps.push(`open browser pane ${paneId}`)
          helpers.addBrowserHelper(folder, {
            paneId,
            name: paneId,
            url: 'http://localhost:5173/',
            openedBy: 'operator',
            partition: 'operator',
            ownerSessionId: null
          })
        } else if (op === 3) {
          const file = `${folder}/notes-${rand(3)}.md`
          steps.push(`open file ${file}`)
          helpers.addMarkdownHelper(folder, file, folder)
        } else if (op === 4 && tabIds.length) {
          const t = pick(tabIds)
          steps.push(`close ${name(folder, t)}`)
          sync.closeTabOf(folder, t)
        } else if (op === 5 && groupIds.length) {
          const g = pick(groupIds)
          const dir = rand(2) ? 'row' : 'column'
          steps.push(`split ${g} ${dir}`)
          sync.splitGroupOf(folder, g, dir, BIG)
        } else if (op === 6 && groupIds.length) {
          const g = pick(groupIds)
          steps.push(`maximize ${g}`)
          tabs.toggleMaximize(folder, g)
        } else if (op === 7 && tabIds.length && groupIds.length) {
          const t = pick(tabIds)
          const g = pick(groupIds)
          steps.push(`move ${name(folder, t)} to ${g}`)
          tabs.update(folder, (l) => layoutLib.moveTab(l, t, g))
        } else if (op === 8 && tabIds.length) {
          const t = pick(tabIds)
          steps.push(`focus ${name(folder, t)}`)
          sync.focusTabOf(folder, t)
        } else if (op === 9) {
          const splits: string[] = []
          const walk = (node: (typeof layout)['root']): void => {
            if (node.type === 'split') {
              splits.push(node.id)
              walk(node.first)
              walk(node.second)
            }
          }
          walk(layout.root)
          if (splits.length) {
            const s = pick(splits)
            const r = 0.2 + rand(60) / 100
            steps.push(`resize ${s} ${r}`)
            tabs.update(folder, (l) => layoutLib.resizeSplit(l, s, r))
          }
        } else {
          const other = folder === A ? B : A
          const id = pick(SESSIONS[other]!)
          steps.push(`switch folder: open ${id}`)
          sessions.select(id)
        }
        await settle(10)
        // The terminal object of every open terminal pane is the one it started with.
        for (const [f, l] of Object.entries(tabs.layouts)) {
          for (const t of Object.values(l.tabs)) {
            if (t.kind !== 'terminal') continue
            const pane = helpers.byWorktree.get(f)?.panes.find((p) => p.id === t.id)
            if (!pane) {
              throw new Error(
                `after step ${i + 1}:\n  ${steps.join('\n  ')}\n=> terminal tab ${t.id} has no pane`
              )
            }
          }
        }
        const bad = [
          ...violations(env, api.ptyOf, api.api.ptyWrite),
          ...paneViolations(env, api.ptyOf, api.api.ptyWrite)
        ]
        if (bad.length) {
          throw new Error(`after step ${i + 1}:\n  ${steps.join('\n  ')}\n=> ${bad.join('; ')}`)
        }
      }
      // The walk really drew side panes, of all three kinds.
      const kinds = new Set(
        Object.values(tabs.layouts).flatMap((l) => Object.values(l.tabs).map((t) => t.kind))
      )
      expect(steps.some((s) => s.startsWith('open browser'))).toBe(true)
      expect(steps.some((s) => s.startsWith('open file'))).toBe(true)
      expect(steps.some((s) => s.startsWith('open terminal'))).toBe(true)
      expect(kinds.size).toBeGreaterThan(1)
    } finally {
      env.wrapper.unmount()
      await settle(10)
    }
  }, 120_000)
})

/** The view rules of S-8, checked on the layouts and the DOM. Returns what is wrong, or []. */
function viewViolations(env: Env, companions: (folder: string) => number): string[] {
  const { sessions, tabs, sync } = env
  const out: string[] = []
  for (const [folder, layout] of Object.entries(tabs.layouts)) {
    const views = Object.values(layout.tabs).filter((t) =>
      ['roadmap', 'pr-stack', 'review'].includes(t.kind)
    )
    for (const kind of ['roadmap', 'pr-stack', 'review']) {
      const n = views.filter((t) => t.kind === kind).length
      if (n > 1) out.push(`${folder} has ${n} ${kind} tabs`)
    }
    for (const t of views) {
      const groups = Object.values(layout.groups).filter((g) => g.tabOrder.includes(t.id))
      if (groups.length !== 1) out.push(`${t.kind} of ${folder} is in ${groups.length} groups`)
    }
    if (!views.some((t) => t.kind === 'review') && companions(folder) > 0)
      out.push(`${folder} has no Review but ${companions(folder)} companion(s)`)
  }
  const folder = sync.folderOnScreen(sessions)
  if (!folder) return out
  const layout = tabs.layoutOf(folder)
  for (const t of Object.values(layout.tabs)) {
    if (!['roadmap', 'pr-stack', 'review'].includes(t.kind)) continue
    const stubs = document.querySelectorAll<HTMLElement>(
      `[data-pane-id="${t.id}"] [data-view-stub="${t.kind}"]`
    )
    if (stubs.length !== 1) {
      out.push(`${t.kind} of ${folder} is drawn ${stubs.length} times`)
      continue
    }
    const want = (t.payload as { folderPath?: string } | undefined)?.folderPath ?? folder
    if (stubs[0]!.dataset.folder !== want)
      out.push(`${t.kind} of ${folder} shows ${stubs[0]!.dataset.folder} instead of ${want}`)
    const group = Object.values(layout.groups).find((g) => g.tabOrder.includes(t.id))
    // On screen: the active tab of its group, and no other group maximized over it.
    const maximized = tabs.maximizedGroupOf(folder)
    const shown = !!group && group.activeTabId === t.id && (!maximized || maximized === group.id)
    const concealed = stubs[0]!.dataset.concealed === 'true'
    if (shown === concealed)
      out.push(`${t.kind} of ${folder} is ${shown ? 'shown but concealed' : 'hidden but live'}`)
  }
  return out
}

describe('the folder views as tabs in the random walk (tabs shell S-8)', () => {
  it('a long random walk with the board, the PR stack, Review and its companion keeps every view in one place', async () => {
    const base = api.api as unknown as Record<string, unknown>
    ;(window as unknown as { api: unknown }).api = new Proxy(base, {
      get: (t, k: string) =>
        k in t ? t[k] : k.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    })
    firstWrapper.clear()
    firstTerminal.clear()
    wrapperVisit = null
    const env = await boot()
    const { sessions, tabs, layoutLib, sync } = env
    const { installPaneTabSync } = await import('../src/renderer/src/lib/pane-tab-sync')
    const { installViewTabs } = await import('../src/renderer/src/lib/view-tabs')
    const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
    const { useUiStore } = await import('../src/renderer/src/stores/ui')
    installPaneTabSync()
    installViewTabs()
    const helpers = useHelpersStore()
    const ui = useUiStore()
    const companions = (folder: string): number =>
      helpers.byWorktree.get(folder)?.panes.filter((p) => p.type === 'review-companion').length ?? 0

    let seed = 20261203
    const rand = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const pick = <T>(xs: T[]): T => xs[rand(xs.length)]!
    const steps: string[] = []
    const folderNow = (): string => sync.folderOnScreen(sessions) ?? A
    const name = (folder: string, id: string): string => {
      const t = tabs.layouts[folder]?.tabs[id]
      return t ? `${t.kind}:${t.target ?? t.id}` : id
    }
    const opened = new Set<string>()

    sessions.select('a1')
    await settle()
    try {
      for (let i = 0; i < 200; i++) {
        const folder = folderNow()
        const layout = tabs.layouts[folder]
        const groupIds = layout ? Object.keys(layout.groups) : []
        const tabIds = layout ? Object.keys(layout.tabs) : []
        const hasReview = !!layout && Object.values(layout.tabs).some((t) => t.kind === 'review')
        const op = rand(13)
        if (op === 0 || !layout) {
          const id = pick(SESSIONS[folder]!)
          steps.push(`open ${id}`)
          sessions.select(id)
        } else if (op === 1) {
          steps.push(`open the board of ${folder}`)
          ui.openRoadmap(folder, folder.split('/').pop()!)
          opened.add('roadmap')
        } else if (op === 2) {
          steps.push(`open the PR stack of ${folder}`)
          ui.openPrStack(folder, folder.split('/').pop()!)
          opened.add('pr-stack')
        } else if (op === 3) {
          const card = pick([null, 'card-a', 'card-b'])
          steps.push(`open the Review of ${folder} on ${card ?? 'the branch'}`)
          ui.openReview(folder, card)
          opened.add('review')
        } else if (op === 4 && hasReview) {
          steps.push(`ask a companion in ${folder}`)
          if (!companions(folder)) helpers.addReviewCompanionHelper(folder, folder)
          opened.add('companion')
        } else if (op === 5 && hasReview) {
          steps.push(`close the Review of ${folder}`)
          ui.closeReview(folder)
        } else if (op === 6 && tabIds.length) {
          const t = pick(tabIds)
          steps.push(`close ${name(folder, t)}`)
          sync.closeTabOf(folder, t)
        } else if (op === 7 && groupIds.length) {
          const g = pick(groupIds)
          const dir = rand(2) ? 'row' : 'column'
          steps.push(`split ${g} ${dir}`)
          sync.splitGroupOf(folder, g, dir, BIG)
        } else if (op === 8 && groupIds.length) {
          const g = pick(groupIds)
          steps.push(`maximize ${g}`)
          tabs.toggleMaximize(folder, g)
        } else if (op === 9 && tabIds.length && groupIds.length) {
          const t = pick(tabIds)
          const g = pick(groupIds)
          steps.push(`move ${name(folder, t)} to ${g}`)
          tabs.update(folder, (l) => layoutLib.moveTab(l, t, g))
        } else if (op === 10 && tabIds.length) {
          const t = pick(tabIds)
          steps.push(`focus ${name(folder, t)}`)
          sync.focusTabOf(folder, t)
        } else if (op === 11) {
          steps.push('Esc')
          ui.closeAllTakeovers()
        } else {
          const other = folder === A ? B : A
          const id = pick(SESSIONS[other]!)
          steps.push(`switch folder: open ${id}`)
          sessions.select(id)
        }
        await settle(10)
        // A tab closed and opened again is a new tab that may get the old id back: forget what the closed one was.
        const live = tabs.layouts[folderNow()]?.tabs ?? {}
        for (const id of [...firstWrapper.keys()]) if (!live[id]) firstWrapper.delete(id)
        const bad = [
          ...violations(env, api.ptyOf, api.api.ptyWrite),
          ...paneViolations(env, api.ptyOf, api.api.ptyWrite),
          ...viewViolations(env, companions)
        ]
        if (bad.length) {
          throw new Error(`after step ${i + 1}:\n  ${steps.join('\n  ')}\n=> ${bad.join('; ')}`)
        }
      }
      // The walk really opened every view and a companion.
      expect([...opened].sort()).toEqual(['companion', 'pr-stack', 'review', 'roadmap'])
    } finally {
      env.wrapper.unmount()
      await settle(10)
    }
  }, 120_000)
})

describe('splitting a group with one tab', () => {
  it('the new empty group becomes the active one and the selected session stays', async () => {
    // jsdom has no layout: every group reports room for a split.
    const box = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(0, 0, 2000, 2000))
    const env = await boot()
    const { sessions, tabs } = env
    sessions.select('a1')
    await settle()
    sessions.select('a2')
    await settle()
    // Split right: a2 moves to a second group, a1 stays in the first.
    await env.wrapper.find('[data-tab-split]').trigger('click')
    await settle(20)
    const right = tabs.layoutOf(A).activeGroupId
    expect(sessions.selectedId).toBe('a2')

    // Split that one-tab group down: the new group opens empty and is the active one; a2 stays selected.
    const strip = env.wrapper.find(`[data-group-id="${right}"] [data-tab-split]`)
    await strip.trigger('click', { shiftKey: true })
    await settle(20)
    const after = tabs.layoutOf(A)
    expect(Object.keys(after.groups)).toHaveLength(3)
    const fresh = after.groups[after.activeGroupId]!
    expect(fresh.tabOrder).toEqual([])
    expect(sessions.selectedId).toBe('a2')

    // The keyboard stays in the group just made, never on the page body.
    const focused = document.activeElement as HTMLElement | null
    expect(focused).not.toBe(document.body)
    expect(focused?.closest<HTMLElement>('[data-group-id]')?.dataset.groupId).toBe(fresh.id)
    env.wrapper.unmount()
    box.mockRestore()
  })
})

describe('where the keyboard goes from a tab', () => {
  /** The terminal drawn in the group whose active tab shows `sessionId`. */
  function termShowing(sessionId: string) {
    const el = document.querySelector<HTMLElement>(
      `[data-dsqa-part="tab-group"]:has([data-tab][data-session-id="${sessionId}"][aria-selected="true"])`
    )!
    return fakes.FakeTerminal.all.find((t) => !t.disposed && t.element && el.contains(t.element))!
  }
  const tabOf = (sessionId: string): HTMLElement =>
    document.querySelector<HTMLElement>(`[data-tab][data-session-id="${sessionId}"]`)!
  const focusCalls = (): number =>
    fakes.FakeTerminal.all.reduce((n, t) => n + t.focus.mock.calls.length, 0)
  const clearFocus = (): void => fakes.FakeTerminal.all.forEach((t) => t.focus.mockClear())

  it('the arrows keep it on the strip, Enter and a click give it to the session shown', async () => {
    const env = await boot()
    const { sessions } = env
    for (const id of ['a1', 'a2', 'a3']) {
      sessions.select(id)
      await settle()
    }
    clearFocus()

    // An arrow shows the previous tab; the keyboard stays on the strip.
    tabOf('a3').focus()
    tabOf('a3').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await settle(20)
    expect(sessions.selectedId).toBe('a2')
    expect(focusCalls()).toBe(0)
    expect(document.activeElement).toBe(tabOf('a2'))

    // Enter hands it to the session the tab shows.
    tabOf('a2').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await settle(20)
    expect(termShowing('a2').focus).toHaveBeenCalled()

    // A click on another tab shows it and its session takes the keyboard; so does a click on the tab already shown.
    clearFocus()
    tabOf('a1').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    await settle(20)
    expect(sessions.selectedId).toBe('a1')
    expect(termShowing('a1').focus).toHaveBeenCalled()
    clearFocus()
    tabOf('a1').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }))
    await settle(20)
    expect(termShowing('a1').focus).toHaveBeenCalled()
    env.wrapper.unmount()
  })
})

describe('drags, edge drops and reopen in the random walk (tabs shell S-11)', () => {
  it('a long random walk of drags, edge drops, cut drags and reopens keeps every tab the same tab', async () => {
    const base = api.api as unknown as Record<string, unknown>
    base.markdownRead = vi.fn(async (path: string) => ({
      ok: true,
      path,
      kind: 'text',
      content: '# notes'
    }))
    ;(window as unknown as { api: unknown }).api = new Proxy(base, {
      get: (t, k: string) =>
        k in t ? t[k] : k.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    })
    firstWrapper.clear()
    firstTerminal.clear()
    wrapperVisit = null
    const env = await boot()
    const { sessions, tabs, sync } = env
    const { installPaneTabSync } = await import('../src/renderer/src/lib/pane-tab-sync')
    const { useHelpersStore } = await import('../src/renderer/src/stores/helpers')
    const reopen = await import('../src/renderer/src/lib/tab-reopen')
    installPaneTabSync()
    reopen.forgetClosedTabs()
    reopen.watchClosedTabs()
    const helpers = useHelpersStore()

    let seed = 20261203
    const rand = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const pick = <T>(xs: T[]): T => xs[rand(xs.length)]!
    const steps: string[] = []
    const folderNow = (): string => sync.folderOnScreen(sessions) ?? A
    const name = (folder: string, id: string): string => {
      const t = tabs.layouts[folder]?.tabs[id]
      return t ? `${t.kind}:${t.target ?? t.id}` : id
    }
    const area = { x: 0, y: 0, width: 10, height: 10 }
    const edges = ['left', 'right', 'top', 'bottom'] as const
    let reopened = 0
    let n = 0

    sessions.select('a1')
    await settle()
    try {
      for (let i = 0; i < 160; i++) {
        const folder = folderNow()
        const layout = tabs.layouts[folder]
        const groupIds = layout ? Object.keys(layout.groups) : []
        const tabIds = layout ? Object.keys(layout.tabs) : []
        const op = rand(10)
        if (op === 0 || !layout) {
          const id = pick(SESSIONS[folder]!)
          steps.push(`open ${id}`)
          sessions.select(id)
        } else if (op === 1) {
          steps.push('open terminal pane')
          helpers.addShellHelper(folder, folder)
        } else if (op === 2) {
          const file = `${folder}/notes-${rand(3)}.md`
          steps.push(`open file ${file}`)
          helpers.addMarkdownHelper(folder, file, folder)
        } else if (op === 3) {
          const paneId = `bp-${++n}`
          steps.push(`open browser pane ${paneId}`)
          helpers.addBrowserHelper(folder, {
            paneId,
            name: paneId,
            url: 'http://localhost:5173/',
            openedBy: 'operator',
            partition: 'operator',
            ownerSessionId: null
          })
        } else if ((op === 4 || op === 5) && tabIds.length && groupIds.length) {
          const t = pick(tabIds)
          const g = pick(groupIds)
          const target =
            op === 4
              ? rand(2)
                ? { kind: 'center' as const, groupId: g, area }
                : {
                    kind: 'strip' as const,
                    groupId: g,
                    index: rand(4),
                    line: { x: 0, top: 0, bottom: 1 }
                  }
              : { kind: 'edge' as const, groupId: g, edge: pick([...edges]), area }
          steps.push(`drag ${name(folder, t)} to ${target.kind} of ${g}`)
          sync.focusTabOf(folder, t)
          await settle(5)
          sync.dropTabOf(folder, t, target)
        } else if (op === 6 && tabIds.length) {
          const t = pick(tabIds)
          const before = tabs.layoutOf(folder)
          steps.push(`cut drag of ${name(folder, t)}`)
          sync.focusTabOf(folder, t)
          await settle(5)
          sync.restoreLayoutOf(folder, before)
        } else if (op === 7 && tabIds.length) {
          const t = pick(tabIds)
          steps.push(`close ${name(folder, t)}`)
          sync.closeTabOf(folder, t)
        } else if (op === 8) {
          steps.push('reopen')
          if ((await reopen.reopenClosedTab(folder)) !== 'nothing') reopened++
        } else {
          const other = folder === A ? B : A
          const id = pick(SESSIONS[other]!)
          steps.push(`switch folder: open ${id}`)
          sessions.select(id)
        }
        await settle(10)
        for (const [f, l] of Object.entries(tabs.layouts)) {
          for (const t of Object.values(l.tabs)) {
            if (t.kind !== 'terminal') continue
            const pane = helpers.byWorktree.get(f)?.panes.find((p) => p.id === t.id)
            if (!pane) {
              throw new Error(
                `after step ${i + 1}:\n  ${steps.join('\n  ')}\n=> terminal tab ${t.id} has no pane`
              )
            }
          }
        }
        const bad = [
          ...violations(env, api.ptyOf, api.api.ptyWrite),
          ...paneViolations(env, api.ptyOf, api.api.ptyWrite)
        ]
        if (bad.length) {
          throw new Error(`after step ${i + 1}:\n  ${steps.join('\n  ')}\n=> ${bad.join('; ')}`)
        }
      }
      expect(steps.some((s) => s.startsWith('drag') && s.includes('edge'))).toBe(true)
      expect(steps.some((s) => s.startsWith('cut drag'))).toBe(true)
      expect(reopened).toBeGreaterThan(0)
    } finally {
      env.wrapper.unmount()
      await settle(10)
    }
  }, 180_000)
})

/**
 * BUG-21: the folder the operator clicks into mounts on the session it showed last. That session's live terminal must
 * not take the keyboard, or its `focusin` makes it the selected session and the click is lost.
 */
describe('clicking a session in another folder', () => {
  const terminalOf = (id: string): HTMLElement => {
    const ptyId = (t: (typeof fakes.FakeTerminal.all)[number]): string | undefined => {
      api.api.ptyWrite.mockClear()
      t.type('k')
      return api.ptyOf.get(api.api.ptyWrite.mock.calls.at(-1)?.[0] as string)
    }
    return fakes.FakeTerminal.all.find((t) => !t.disposed && ptyId(t) === id)!.element!
  }
  const hasKeyboard = (id: string): boolean => terminalOf(id).contains(document.activeElement)

  /** Folder B has `b1` and `b2`, both live, and last showed `b2`; the operator is then in folder A. */
  async function setUp(split: boolean): Promise<Env> {
    const env = await boot()
    const { sessions, tabs, sync } = env
    sessions.select('b1')
    await settle(20)
    sessions.select('b2')
    await settle(20)
    if (split) {
      expect(sync.splitGroupOf(B, tabs.layoutOf(B).activeGroupId, 'row', BIG)).toBe('split')
      await settle(20)
    }
    sessions.select('a1')
    await settle(30)
    return env
  }

  for (const split of [false, true]) {
    const shape = split ? 'split groups' : 'one group'

    it(`opens that session and gives it the keyboard, with ${shape}`, async () => {
      const env = await setUp(split)
      env.sessions.select('b1')
      await settle(60)
      expect(env.sessions.selectedId).toBe('b1')
      const layout = env.tabs.layoutOf(B)
      expect(env.groupsLib.sessionShownBy(layout, layout.activeGroupId)).toBe('b1')
      expect(hasKeyboard('b1')).toBe(true)
      env.wrapper.unmount()
    })

    it(`renaming it from the sidebar menu leaves the keyboard in its tab title, with ${shape}`, async () => {
      const env = await setUp(split)
      env.sessions.select('b2')
      await settle(60)
      const { useUiStore } = await import('../src/renderer/src/stores/ui')
      const { nextTick } = await import('vue')
      // What `SessionMenu.onRename` does for a row that is not the selected one.
      env.sessions.select('b1')
      void nextTick(() => useUiStore().triggerRenameFocus())
      await settle(80)
      const title = document.querySelector('[data-tab-title][contenteditable="true"]')
      expect(title).not.toBeNull()
      expect(document.activeElement).toBe(title)
      env.wrapper.unmount()
    })
  }

  it('gives the keyboard to a session shown in the other group of the folder on screen', async () => {
    const env = await setUp(true)
    env.sessions.select('b2')
    await settle(60)
    env.sessions.select('b1')
    await settle(60)
    expect(env.sessions.selectedId).toBe('b1')
    expect(hasKeyboard('b1')).toBe(true)
    env.wrapper.unmount()
  })

  for (const event of ['mousedown', 'focusin']) {
    it(`a ${event} inside a terminal still focuses its session`, async () => {
      const env = await setUp(true)
      env.sessions.select('b1')
      await settle(60)
      terminalOf('b2').dispatchEvent(new Event(event, { bubbles: true }))
      await settle(20)
      expect(env.sessions.selectedId).toBe('b2')
      env.wrapper.unmount()
    })
  }

  it('selecting the folder still gives the keyboard to the session it shows', async () => {
    const env = await setUp(false)
    env.sessions.selectFolder(B)
    await settle(60)
    expect(env.sessions.selectedId).toBe('b2')
    expect(hasKeyboard('b2')).toBe(true)
    env.wrapper.unmount()
  })

  const groupOf = (env: Env, id: string): string => {
    const layout = env.tabs.layoutOf(B)
    return Object.values(layout.groups).find(
      (g) => env.groupsLib.sessionShownBy(layout, g.id) === id
    )!.id
  }

  it('gives it the keyboard when the active group already shows it but another session is selected', async () => {
    const env = await setUp(true)
    env.sessions.select('b2')
    await settle(60)
    // A press on the strip of b1's group: that group is the active one, and b2 stays selected.
    env.sync.focusGroupOf(B, groupOf(env, 'b1'))
    await settle(20)
    expect(env.sessions.selectedId).toBe('b2')
    env.sessions.select('b1')
    await settle(60)
    expect(env.sessions.selectedId).toBe('b1')
    expect(hasKeyboard('b1')).toBe(true)
    env.wrapper.unmount()
  })

  it('a session that gets its real id leaves the keyboard in the other group', async () => {
    const env = await setUp(true)
    const { sessions, tabs, layoutLib } = env
    const { retargetSessionTab } = await import('../src/renderer/src/lib/pane-tabs')
    sessions.select('b1')
    await settle(60)
    // The operator types in a file that sits in the other group, and b1 stays the selected session.
    const other = groupOf(env, 'b2')
    tabs.update(B, (l) =>
      layoutLib.openTab(layoutLib.focusGroup(l, other), { kind: 'file', target: `${B}/notes.md` })
    )
    await settle(30)
    const field = document.createElement('input')
    document.querySelector(`[data-dsqa-part="tab-group"][data-group-id="${other}"]`)!.append(field)
    field.focus()
    await settle(20)
    expect(sessions.selectedId).toBe('b1')

    // The rename as the store does it: the row, the selection, then the migrate handlers.
    sessions.findSessionById('b1')!.sessionId = 'real'
    sessions.selectedId = 'real'
    for (const migrate of migrateHandlers) migrate('b1', 'real')
    tabs.update(B, (l) => retargetSessionTab(l, 'b1', 'real'))
    await settle(60)
    expect(sessions.selectedId).toBe('real')
    expect(document.activeElement).toBe(field)
    env.wrapper.unmount()
  })
})
