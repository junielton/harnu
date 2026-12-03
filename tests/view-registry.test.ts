import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setActivePinia, createPinia } from 'pinia'
import { useUiStore } from '../src/renderer/src/stores/ui'

/**
 * T297 U2 (T299) — the `activeView` + registry refactor that replaces the six
 * hand-kept takeover refs. These tests cover the acceptance criteria that
 * T298's pre-existing tripwires (deliberately left untouched — see
 * `tests/folder-selection.test.ts`) don't already pin.
 */

const REPO = join(import.meta.dirname, '..')
const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8')

/** Prose ABOUT a rule (a comment) is not a violation of it. */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
    .join('\n')
}

// ── AC-3 — App.vue holds no per-takeover v-else-if chain ───────────────────

describe('AC-3: App.vue renders every takeover through one TakeoverHost, not a v-else-if chain', () => {
  it('the six takeover components are no longer imported or rendered in App.vue', () => {
    const app = codeOnly(read('src/renderer/src/App.vue'))
    // Neither the import nor the template tag survives — TakeoverHost.vue owns
    // them now. A future PR reintroducing e.g. `<RoadmapBoard v-else-if=…`
    // fails this the moment it re-adds either.
    for (const component of [
      'RoadmapBoard',
      'PrStackCanvas',
      'CleanupView',
      'UsageDashboard',
      'SystemMonitor',
      'ReviewPane'
    ]) {
      expect(app, `App.vue still imports ${component}`).not.toContain(
        `from './components/${component}.vue'`
      )
      expect(app, `App.vue still renders <${component}`).not.toMatch(
        new RegExp(`<${component}[\\s/>]`)
      )
    }
    expect(app).toContain('<TakeoverHost')
  })

  it('TakeoverHost wires the full-area views; the folder views are tabs drawn by TabPaneLayer (tabs shell S-8)', () => {
    const host = codeOnly(read('src/renderer/src/components/TakeoverHost.vue'))
    for (const component of ['CleanupView', 'UsageDashboard', 'SystemMonitor']) {
      expect(host, `TakeoverHost is missing ${component}`).toContain(component)
    }
    expect(host).toContain('activeView')
    const layer = codeOnly(read('src/renderer/src/components/TabPaneLayer.vue'))
    for (const component of ['RoadmapBoard', 'PrStackCanvas', 'ReviewPane']) {
      expect(host, `TakeoverHost still wires ${component}`).not.toContain(component)
      expect(layer, `TabPaneLayer is missing ${component}`).toContain(component)
    }
  })
})

// ── AC-1/AC-2 — one state, one close path ───────────────────────────────────

describe('AC-1/AC-2: activeView is the one takeover ref, closeAllTakeovers is one assignment', () => {
  it('stores/ui.ts declares no ref for the six old flags — only `activeView`', () => {
    const store = codeOnly(read('src/renderer/src/stores/ui.ts'))
    for (const oldRef of [
      'const roadmap = ref',
      'const prStack = ref',
      'const review = ref',
      'const usageDashboardOpen = ref',
      'const systemMonitorOpen = ref',
      'const cleanupOpen = ref'
    ]) {
      expect(store, `stores/ui.ts still declares ${oldRef}`).not.toContain(oldRef)
    }
    expect(store).toContain('const activeView = ref')
  })

  it("closeAllTakeovers is a single assignment plus the leaving entry's onClose — no per-view list", () => {
    const store = codeOnly(read('src/renderer/src/stores/ui.ts'))
    const fn = store.slice(store.indexOf('function closeAllTakeovers'))
    const body = fn.slice(0, fn.indexOf('\n  }'))
    expect(body).toContain('activeView.value = null')
    // None of the six old per-view resets survive inside it.
    for (const stale of [
      'roadmap.value =',
      'prStack.value =',
      'review.value =',
      'usageDashboardOpen.value =',
      'systemMonitorOpen.value =',
      'cleanupOpen.value ='
    ]) {
      expect(body, `closeAllTakeovers still contains ${stale}`).not.toContain(stale)
    }
  })
})

// ── AC-5 — the companion disposal hook fires on the close edge only (tabs shell S-8: per folder) ──

describe('AC-5: the review companion disposal hook fires on the close edge only, for its folder', () => {
  // The real tab driver (`lib/view-tabs.ts`) over the real tabs store, so a re-point or a close that fires the hook
  // shows here. `window.api` is a stand-in: no saved layout, no helpers.
  beforeEach(() => {
    // `pane-tab-sync` remembers the folders it loaded; each test starts from a fresh module and a fresh Pinia.
    vi.resetModules()
    setActivePinia(createPinia())
    const api: Record<string, unknown> = {
      tabLayoutsGet: vi.fn(async () => null),
      tabLayoutsSet: vi.fn(),
      helpersGet: vi.fn(async () => null)
    }
    ;(globalThis as unknown as { window: unknown }).window = {
      api: new Proxy(api, {
        get: (t, k: string) =>
          k in t ? t[k] : k.startsWith('on') ? () => () => {} : (t[k] = vi.fn(async () => null))
      })
    }
  })
  afterEach(() => {
    delete (globalThis as unknown as { window?: unknown }).window
  })

  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

  async function realTabs() {
    const { installViewTabs } = await import('../src/renderer/src/lib/view-tabs')
    installViewTabs()
    const onClosed = vi.fn()
    useUiStore().registerReviewClosedHandler(onClosed)
    return onClosed
  }

  it('open review -> open another view: never fires (the Review is a tab and stays)', async () => {
    const ui = useUiStore()
    const onClosed = await realTabs()

    ui.openReview('/repos/alpha', 'card-a')
    await settle()
    ui.openRoadmap('/repos/alpha', 'alpha')
    await settle()
    expect(onClosed).not.toHaveBeenCalled()
  })

  it("a Review re-pointed in one folder fires for that folder only; another folder's Review never fires", async () => {
    const ui = useUiStore()
    const onClosed = await realTabs()

    ui.openReview('/repos/alpha', 'card-a')
    await settle()
    ui.openReview('/repos/beta', 'card-b')
    await settle()
    expect(onClosed).not.toHaveBeenCalled()
    // The same target again is not a re-point.
    ui.openReview('/repos/alpha', 'card-a')
    await settle()
    expect(onClosed).not.toHaveBeenCalled()
    // Another card in alpha ends alpha's companion (it read the other diff), and only alpha's.
    ui.openReview('/repos/alpha', 'card-c')
    await settle()
    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(onClosed).toHaveBeenCalledWith('/repos/alpha')
  })

  it('open review -> close it: fires exactly once, for that folder', async () => {
    const ui = useUiStore()
    const onClosed = await realTabs()

    ui.openReview('/repos/alpha', 'card-a')
    await settle()
    ui.closeReview('/repos/alpha')

    expect(onClosed).toHaveBeenCalledTimes(1)
    expect(onClosed).toHaveBeenCalledWith('/repos/alpha')
  })

  it('opening or closing a non-review view never fires it', async () => {
    const ui = useUiStore()
    const onClosed = await realTabs()

    ui.openReview('/repos/alpha', 'card-a')
    ui.openRoadmap('/repos/alpha', 'alpha')
    ui.openPrStack('/repos/alpha', 'alpha')
    await settle()
    ui.closeRoadmap('/repos/alpha')
    ui.closePrStack('/repos/alpha')
    ui.openCleanup()
    ui.closeAllTakeovers()

    expect(onClosed).not.toHaveBeenCalled()
  })
})

// ── AC-7 — menu entries and notification navigation stay open-only ─────────

describe('AC-7: FolderMenu, SessionMenu, RepoGroupHeader and openNavigableView never toggle', () => {
  const TOGGLE_CALLS = [
    'ui.toggleRoadmap',
    'ui.togglePrStack',
    'ui.toggleReview',
    'ui.toggleCleanup',
    'ui.toggleUsageDashboard',
    'ui.toggleSystemMonitor'
  ]

  it.each([
    'src/renderer/src/components/FolderMenu.vue',
    'src/renderer/src/components/SessionMenu.vue',
    'src/renderer/src/components/RepoGroupHeader.vue'
  ])('%s calls no ui.toggle* for a main-pane view', (rel) => {
    const code = codeOnly(read(rel))
    for (const toggle of TOGGLE_CALLS) {
      expect(code, `${rel} calls ${toggle}`).not.toContain(toggle)
    }
  })

  it('openNavigableView (notification navigation) only ever opens, never toggles', () => {
    const store = codeOnly(read('src/renderer/src/stores/ui.ts'))
    const fn = store.slice(store.indexOf('function openNavigableView'))
    const body = fn.slice(
      0,
      fn.indexOf('\nfunction ') === -1 ? fn.length : fn.indexOf('\nfunction ')
    )
    for (const toggle of TOGGLE_CALLS) {
      expect(body, `openNavigableView calls ${toggle}`).not.toContain(toggle)
    }
  })
})
