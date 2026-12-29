// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import en from '../src/renderer/src/i18n/en.json'
import TabStrip from '../src/renderer/src/components/TabStrip.vue'
import * as paneSync from '../src/renderer/src/lib/pane-tab-sync'
import { focusTab, openTab, openTabInNewGroup, closeTab } from '../src/renderer/src/lib/tab-layout'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'
import { useHelpersStore } from '../src/renderer/src/stores/helpers'
import { buildDispatchActions } from '../src/renderer/src/stores/command-dispatch'
import { paneTabRecordApi, settlePaneTabs } from './helpers/pane-tab-record'

/**
 * Tab attention (docs/specs/2026-12-23-tab-attention, S-1): a tab an agent opens behind another gets one shine, a soft
 * fill and a dot in its glyph slot until it is seen, and a lit end of the list when it is hidden there.
 *
 * The strip is mounted alone over the real stores, as `tests/tab-strip-reveal.test.ts` does. The layout has two groups:
 * the operator works in the first, and an agent's tabs land behind the shown tab of the second, which is the strip
 * under test. jsdom has no layout, so the strip's geometry is drawn here: tabs are side by side from 0, each 100px wide
 * unless a test says otherwise, the list is `width` px wide and `scrollLeft` is clamped as a browser clamps it.
 */

const A = '/repo/a'

let width = 1000
let scroll = 0
let reducedMotion = false
let visibility: DocumentVisibilityState = 'visible'
const widths = new Map<string, number>()
const observers: Array<{ cb: () => void; target: Element }> = []

class FakeResizeObserver {
  private mine: Array<{ cb: () => void; target: Element }> = []
  constructor(private readonly cb: () => void) {}
  observe(target: Element): void {
    const entry = { cb: this.cb, target }
    this.mine.push(entry)
    observers.push(entry)
  }
  unobserve(): void {
    // Nothing is unobserved one element at a time here.
  }
  disconnect(): void {
    for (const entry of this.mine) {
      const at = observers.indexOf(entry)
      if (at >= 0) observers.splice(at, 1)
    }
    this.mine = []
  }
}

const tabEls = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-tab-id]')]
const widthOf = (el: HTMLElement): number => widths.get(el.dataset.tabId!) ?? 100
const contentWidth = (): number => tabEls().reduce((sum, el) => sum + widthOf(el), 0)
const isTab = (el: Element): boolean => el.hasAttribute('data-tab-id')
const isList = (el: Element): boolean => el.hasAttribute('data-tab-list')

function stubLayout(): void {
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    if (!isTab(this)) return 0
    const all = tabEls()
    return all.slice(0, all.indexOf(this)).reduce((sum, el) => sum + widthOf(el), 0)
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return isTab(this) && width > 0 ? widthOf(this) : 0
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return isList(this) ? width : 0
  })
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return isList(this) && width > 0 ? Math.max(width, contentWidth()) : 0
  })
  vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(function (this: Element) {
    return isList(this) ? scroll : 0
  })
  vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockImplementation(function (
    this: Element,
    v: number
  ) {
    if (isList(this)) scroll = Math.min(Math.max(0, v), Math.max(0, contentWidth() - width))
  })
}

async function settle(): Promise<void> {
  await settlePaneTabs()
  for (let i = 0; i < 4; i++) await nextTick()
}

/** The set of openings that wait for their shine (not there before this feature). */
const waiting = (): { value: ReadonlySet<string> } =>
  (paneSync as unknown as { shineWaiting?: { value: ReadonlySet<string> } }).shineWaiting ?? {
    value: new Set()
  }

const covered = ref(false)
/** The folder the mounted strip shows: one test gives the same strip another folder, whose tabs share ids. */
const shownFolder = ref(A)
let wrapper: VueWrapper | null = null
/** The operator's group and its session tab, and the group under test with the tab it shows. */
let mine = ''
let group = ''
let shownTab = ''

function sessionRow(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionId: id,
    projectPath: A,
    summary: id,
    firstPrompt: id,
    fullPath: `/home/u/.claude/projects/x/${id}.jsonl`,
    resumable: true,
    modified: new Date().toISOString(),
    ...extra
  }
}

const tabs = (): ReturnType<typeof useTabsStore> => useTabsStore()
const groupOf = (id: string): string =>
  Object.values(tabs().layoutOf(A).groups).find((g) => g.tabOrder.includes(id))!.id
const tabOfSession = (sessionId: string): string =>
  Object.values(tabs().layoutOf(A).tabs).find((t) => t.target === sessionId)!.id

/**
 * Lay out the two groups: `s-a` where the operator works, and the group under test with `before` session tabs, the one
 * it shows (`s-b`) and `after` more.
 */
async function boot({ before = 0, after = 0 } = {}): Promise<void> {
  const sessions = useSessionsStore()
  const ids = ['s-a', 's-b', 's-c', 's-run', 's-shell']
  for (let i = 0; i < before; i++) ids.push(`s-before-${i}`)
  for (let i = 0; i < after; i++) ids.push(`s-after-${i}`)
  sessions.folders.push({
    path: A,
    alias: 'a',
    expanded: true,
    pinned: true,
    sessions: ids.map((id) =>
      sessionRow(
        id,
        id === 's-run'
          ? { taskState: 'needs-input' }
          : id === 's-shell'
            ? { isShellTerminal: true }
            : {}
      )
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  paneSync.installPaneTabSync()
  await paneSync.ensurePanes(A)
  const store = tabs()
  const session = (target: string): { kind: 'session'; target: string } => ({
    kind: 'session',
    target
  })
  store.update(A, (l) => openTab(l, session('s-a')))
  mine = store.layoutOf(A).activeGroupId
  store.update(A, (l) => openTabInNewGroup(l, session('s-b'), mine))
  group = groupOf(tabOfSession('s-b'))
  shownTab = tabOfSession('s-b')
  const names = (prefix: string, n: number): string[] =>
    Array.from({ length: n }, (_, i) => `${prefix}-${i}`)
  for (const id of [...names('s-before', before), ...names('s-after', after)]) {
    store.update(A, (l) => openTab(l, session(id), { groupId: group }))
  }
  // Exactly this strip order, whatever place `openTab` gives a tab.
  store.update(A, (l) => {
    const next = JSON.parse(JSON.stringify(l)) as typeof l
    next.groups[group]!.tabOrder = [
      ...names('s-before', before),
      's-b',
      ...names('s-after', after)
    ].map(tabOfSession)
    return next
  })
  store.update(A, (l) => focusTab(l, shownTab))
  store.update(A, (l) => focusTab(l, tabOfSession('s-a')))
}

/** Mount the strip of the group under test, reading the real layout store. */
async function mountStrip(): Promise<void> {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  const Host = defineComponent({
    setup() {
      return () => {
        const layout = tabs().layoutOf(shownFolder.value)
        return h(TabStrip, {
          group: layout.groups[shownFolder.value === A ? group : layout.activeGroupId]!,
          tabs: layout.tabs,
          layout,
          folder: shownFolder.value,
          active: false,
          covered: covered.value
        })
      }
    }
  })
  wrapper = mount(Host, { attachTo: document.body, global: { plugins: [i18n] } })
  await settle()
}

async function strip(options: { before?: number; after?: number } = {}): Promise<void> {
  await boot(options)
  await mountStrip()
}

/** The group under test shows `id`, as `TabGroup` reports it to the pane sync. */
async function show(id: string): Promise<void> {
  tabs().update(A, (l) => focusTab(l, id))
  tabs().update(A, (l) => focusTab(l, tabOfSession('s-a')))
  paneSync.reportShownTab(A, group, id)
  await settle()
}

async function agentOpensFile(name = 'report.md'): Promise<string> {
  const id = buildDispatchActions().addMarkdownHelper(A, `${A}/${name}`, A)
  await settle()
  // Under a loaded machine the strip can draw later than a few ticks: wait for the tab itself.
  if (wrapper) await vi.waitFor(() => expect(tab(id)).not.toBeNull())
  return id
}

async function agentOpensEveryKind(): Promise<string[]> {
  const dispatch = buildDispatchActions()
  const file = dispatch.addMarkdownHelper(A, `${A}/report.md`, A)
  await settle()
  const canvas = dispatch.addCanvasHelper(A, `${A}/board.harnucanvas.json`, A)
  await settle()
  dispatch.addBrowserHelper(A, { paneId: 'h-page', url: 'http://localhost:3000' })
  await settle()
  dispatch.addShellHelper(A, A, {
    paneId: 'h-term',
    ptyId: 'pty-1',
    ownerSessionId: null,
    spawnedAt: Date.now()
  })
  await settle()
  paneSync.placeAgentSessionTab(A, 's-c')
  await settle()
  return [file, canvas, 'h-page', 'h-term', tabOfSession('s-c')]
}

const tab = (id: string): HTMLElement => document.querySelector(`[data-tab-id="${id}"]`)!
const glyph = (id: string): HTMLElement => tab(id).querySelector('[data-tab-glyph]')!
const dot = (id: string): Element | null => glyph(id).querySelector('[data-tab-new-dot]')
const shine = (id: string): Element | null => tab(id).querySelector('[data-tab-shine]')
const hasFill = (id: string): boolean => tab(id).classList.contains('bg-accent-soft')
const hiddenText = (id: string): string =>
  [...tab(id).querySelectorAll('.sr-only')]
    .map((e) => e.textContent?.trim())
    .filter(Boolean)
    .join(' ')
const end = (side: 'left' | 'right'): string | undefined =>
  document.querySelector<HTMLElement>(`[data-tab-end="${side}"]`)?.dataset.end

async function endShine(id: string): Promise<void> {
  shine(id)!.querySelector('[data-tab-shine-band]')!.dispatchEvent(new Event('animationend'))
  await settle()
}

/** The operator scrolls the list by hand. */
async function scrollTo(x: number): Promise<void> {
  scroll = x
  document.querySelector('[data-tab-list]')!.dispatchEvent(new Event('scroll'))
  await settle()
}

/** The browser tells whoever observes `target` that its size changed. */
async function resized(target: Element): Promise<void> {
  for (const o of [...observers]) if (o.target === target) o.cb()
  await settle()
}

async function setVisibility(v: DocumentVisibilityState): Promise<void> {
  visibility = v
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
}

async function windowEvent(name: 'focus' | 'blur'): Promise<void> {
  window.dispatchEvent(new Event(name))
  await settle()
}

beforeEach(() => {
  setActivePinia(createPinia())
  width = 1000
  scroll = 0
  reducedMotion = false
  visibility = 'visible'
  widths.clear()
  observers.length = 0
  covered.value = false
  shownFolder.value = A
  paneSync.unseenAgentTabs.value = new Set()
  const set = (paneSync as unknown as { shineWaiting?: { value: ReadonlySet<string> } })
    .shineWaiting
  if (set) set.value = new Set()
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility
  })
  window.matchMedia = ((query: string) => ({
    matches: reducedMotion && query.includes('reduce'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {}
  })) as unknown as typeof window.matchMedia
  ;(window as unknown as { api: unknown }).api = new Proxy(paneTabRecordApi().api, {
    get(t: Record<string, unknown>, p: string) {
      if (p in t) return t[p]
      return p.startsWith('on') ? () => () => {} : vi.fn(async () => null)
    }
  })
  stubLayout()
})

afterEach(async () => {
  // The folder on screen again, so the sidebar's delayed "agent opened a pane" alert drops instead of firing after
  // the test environment is gone.
  useSessionsStore().selectFolder(A)
  await settle()
  wrapper?.unmount()
  wrapper = null
  if (group) paneSync.reportShownTab(A, group, null)
  window.dispatchEvent(new Event('focus'))
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the shine', () => {
  it('shines twice on a tab an agent opened', async () => {
    await strip()
    const ids = await agentOpensEveryKind()
    // One band per tab, each its own.
    for (const id of ids) expect(tab(id).querySelectorAll('[data-tab-shine]')).toHaveLength(1)
    // It is removed when its two passes end (`animationend` fires once, after the last one).
    await endShine(ids[0]!)
    expect(shine(ids[0]!)).toBeNull()
    expect(shine(ids[1]!)).not.toBeNull()

    // Opened again while unseen: no second shine.
    await agentOpensFile()
    expect(shine(ids[0]!)).toBeNull()

    // Seen, then opened again: it shines.
    await show(ids[0]!)
    await show(shownTab)
    await agentOpensFile()
    expect(shine(ids[0]!)).not.toBeNull()

    // A tab the operator opens gets none.
    const own = useHelpersStore().addMarkdownHelper(A, `${A}/notes.md`, A)
    await settle()
    expect(waiting().value.has(own)).toBe(false)
    expect(document.querySelector(`[data-tab-id="${own}"] [data-tab-shine]`)).toBeNull()
  })
})

describe('the fill', () => {
  it('keeps the fill until the tab is seen', async () => {
    width = 250
    await strip({ after: 3 })
    const file = await agentOpensFile()
    expect(hasFill(file)).toBe(true)
    expect(shine(file)).not.toBeNull()
    // Scrolling it into view is not seeing it.
    await scrollTo(150)
    await scrollTo(0)
    expect(hasFill(file)).toBe(true)

    // It becomes the active tab: the shine in progress goes, and so does the fill, before anything is "seen".
    await windowEvent('blur')
    tabs().update(A, (l) => focusTab(l, file))
    paneSync.reportShownTab(A, group, file)
    await settle()
    expect(paneSync.unseenAgentTabs.value.has(file)).toBe(true)
    expect(hasFill(file)).toBe(false)
    expect(shine(file)).toBeNull()
    // Scrolled out by hand, the active tab lights no end.
    await scrollTo(400)
    expect(end('left')).toBe('more')

    // An agent opening what is already the active tab never waits for a shine.
    await agentOpensFile()
    expect(waiting().value.has(file)).toBe(false)

    await windowEvent('focus')
    await show(shownTab)
    expect(hasFill(file)).toBe(false)
    expect(shine(file)).toBeNull()
  })

  it('drops a shine in progress for good when its tab becomes active in a focused window', async () => {
    await strip({ after: 3 })
    const file = await agentOpensFile()
    expect(shine(file)).not.toBeNull()

    // Active but not yet reported as seen: only the strip's own rule can remove the shine.
    tabs().update(A, (l) => focusTab(l, file))
    await settle()
    expect(paneSync.unseenAgentTabs.value.has(file)).toBe(true)
    expect(tab(file).getAttribute('aria-selected')).toBe('true')
    expect(shine(file)).toBeNull()

    // Behind another tab again, still unseen: the shine was removed, not only hidden.
    tabs().update(A, (l) => focusTab(l, shownTab))
    await settle()
    expect(hasFill(file)).toBe(true)
    expect(shine(file)).toBeNull()
  })
})

describe('the dot', () => {
  it('draws the dot in the place of the icon', async () => {
    await strip()
    const ids = await agentOpensEveryKind()
    for (const id of ids.slice(0, 4)) {
      expect(dot(id), id).not.toBeNull()
      expect(glyph(id).querySelector('svg'), id).toBeNull()
      expect(glyph(id).getAttribute('title')).toBe(en.tabs.pane.agentNew)
      expect(glyph(id).getAttribute('aria-hidden')).toBe('true')
      expect(hiddenText(id)).toBe(en.tabs.pane.agentNew)
      // No dot after the name.
      expect(tab(id).querySelector('[data-tab-mark]')).toBeNull()
      expect(tab(id).querySelectorAll('.bg-accent.rounded-full')).toHaveLength(1)
    }
    await show(ids[0]!)
    expect(dot(ids[0]!)).toBeNull()
    expect(glyph(ids[0]!).querySelector('svg')).not.toBeNull()
    expect(glyph(ids[0]!).getAttribute('title')).toBeNull()
    expect(hiddenText(ids[0]!)).toBe('')
  })

  it("keeps a session's own state", async () => {
    const unmanaged = 'codex'
    await boot()
    vi.spyOn(useSessionsStore(), 'unmanagedClientOf').mockImplementation((id) =>
      id === 's-shell' ? unmanaged : undefined
    )
    tabs().update(A, (l) => openTab(l, { kind: 'session', target: 's-c' }, { groupId: group }))
    tabs().update(A, (l) => openTab(l, { kind: 'session', target: 's-run' }, { groupId: group }))
    tabs().update(A, (l) => openTab(l, { kind: 'session', target: 's-shell' }, { groupId: group }))
    tabs().update(A, (l) => focusTab(l, shownTab))
    tabs().update(A, (l) => focusTab(l, tabOfSession('s-a')))
    await mountStrip()
    const idle = tabOfSession('s-c')
    const needs = tabOfSession('s-run')
    const ring = tabOfSession('s-shell')
    const tooltips = [idle, needs, ring].map((id) => tab(id).getAttribute('title'))
    for (const s of ['s-c', 's-run', 's-shell']) paneSync.placeAgentSessionTab(A, s)
    await settle()

    // The plain idle dot turns accent.
    expect(dot(idle)).not.toBeNull()
    expect(glyph(idle).querySelector('.bg-text-4')).toBeNull()
    // Any other glyph keeps its shape and colour.
    expect(dot(needs)).toBeNull()
    expect(glyph(needs).querySelector('.bg-warning')).not.toBeNull()
    expect(dot(ring)).toBeNull()
    expect(glyph(ring).querySelector('.border-dashed')).not.toBeNull()

    for (const [i, id] of [idle, needs, ring].entries()) {
      expect(hiddenText(id)).toBe(en.tabs.pane.agentNew)
      expect(hasFill(id)).toBe(true)
      expect(tab(id).getAttribute('title')).toBe(tooltips[i])
      expect(glyph(id).getAttribute('title')).toBeNull()
    }
  })
})

describe('the ends of the list', () => {
  it('says what each end of the list hides', async () => {
    const path = '../src/renderer/src/lib/tab-attention'
    const { tabAttention } = await import(/* @vite-ignore */ path)
    const list = (scrollLeft: number) => ({ scrollLeft, clientWidth: 300, scrollWidth: 1000 })
    const box = (id: string, left: number, w = 100) => ({ id, left, width: w })

    // Nothing to scroll to.
    let r = tabAttention({ scrollLeft: 0, clientWidth: 300, scrollWidth: 300 }, [box('x', 0)])
    expect([r.left, r.right]).toEqual(['none', 'none'])
    // 1px of tolerance.
    r = tabAttention(list(1), [])
    expect([r.left, r.right]).toEqual(['none', 'more'])
    r = tabAttention(list(699), [])
    expect([r.left, r.right]).toEqual(['more', 'none'])
    // More tabs past both ends, none of them new.
    r = tabAttention(list(300), [box('x', 350)])
    expect([r.left, r.right]).toEqual(['more', 'more'])
    expect([...r.inView]).toEqual(['x'])
    // Half of the width inside is in view; less is hidden, on the side of its centre.
    r = tabAttention(list(300), [box('l', 250), box('r', 550)])
    expect([...r.inView].sort()).toEqual(['l', 'r'])
    expect([r.left, r.right]).toEqual(['more', 'more'])
    r = tabAttention(list(300), [box('l', 249), box('r', 551)])
    expect([...r.inView]).toEqual([])
    expect([r.left, r.right]).toEqual(['new', 'new'])
    // One side only.
    r = tabAttention(list(300), [box('far', 800)])
    expect([r.left, r.right]).toEqual(['more', 'new'])
  })

  it('shines when a hidden tab comes in view', async () => {
    width = 250
    await strip({ before: 4, after: 2 })
    // The strip brought its active tab into view: the next tab is just past the right edge.
    expect(scroll).toBe(250)
    const file = await agentOpensFile()
    expect(end('right')).toBe('new')
    expect(shine(file)).toBeNull()

    await scrollTo(350)
    expect(end('right')).toBe('more')
    expect(shine(file)).not.toBeNull()

    // Scrolled out again: the end lights and the shine in progress runs to its end.
    await scrollTo(0)
    expect(end('right')).toBe('new')
    expect(shine(file)).not.toBeNull()
    await endShine(file)
    await scrollTo(350)
    expect(end('right')).toBe('more')
    expect(shine(file)).toBeNull()

    // Brought into view by a tab that changed width, without a scroll.
    await scrollTo(250)
    const other = await agentOpensFile('other.md')
    expect(shine(other)).toBeNull()
    expect(end('right')).toBe('new')
    widths.set(shownTab, 10)
    await resized(tab(shownTab))
    expect(shine(other)).not.toBeNull()

    // Closing the tab puts the end out.
    widths.clear()
    await scrollTo(0)
    expect(end('right')).toBe('new')
    useHelpersStore().removeHelper(A, file)
    useHelpersStore().removeHelper(A, other)
    await settle()
    expect(end('right')).toBe('more')
  })

  it('does not shine on a write', async () => {
    width = 250
    await strip({ after: 3 })
    const file = await agentOpensFile()
    await endShine(file)
    await show(file)
    await show(shownTab)
    expect(hasFill(file)).toBe(false)

    paneSync.markAgentWrite(file)
    await settle()
    expect(hasFill(file)).toBe(true)
    expect(dot(file)).not.toBeNull()
    expect(shine(file)).toBeNull()
    await scrollTo(300)
    expect(end('left')).toBe('new')
    await scrollTo(0)
    expect(shine(file)).toBeNull()
  })
})

describe('the tabs on screen', () => {
  it('never moves the tabs on screen', async () => {
    width = 250
    await strip({ after: 8 })
    // Right of the visible part: the operator scrolled back, past the active tab's neighbours.
    await show(tabOfSession('s-after-5'))
    await scrollTo(0)
    await agentOpensFile('right.md')
    expect(scroll).toBe(0)

    // Left of the visible part: the active tab is out of view, the new one lands right after it.
    await show(shownTab)
    await scrollTo(500)
    await agentOpensFile('left.md')
    expect(scroll).toBe(600)

    // Also when the tab before the first one in view still shows a few pixels.
    await scrollTo(360)
    await agentOpensFile('few.md')
    expect(scroll).toBe(460)

    // With room to spare nothing is scrolled.
    width = 5000
    await scrollTo(0)
    await agentOpensFile('room.md')
    expect(scroll).toBe(0)
  })

  it('keeps the shine of a tab that lands just before the first one in view', async () => {
    width = 250
    await strip({ after: 8 })
    // The first tab in view starts at the list's left edge, so the new tab is drawn where that one was, and only the
    // scroll that keeps the tabs still takes it out of view.
    await scrollTo(100)
    const file = await agentOpensFile()
    expect(scroll).toBe(200)
    expect(shine(file)).toBeNull()
    expect(waiting().value.has(file)).toBe(true)
    expect(end('left')).toBe('new')

    await scrollTo(100)
    expect(shine(file)).not.toBeNull()
  })
})

describe('the design values', () => {
  /** The body of the first rule of `css` whose selector list is exactly `selector`. */
  function rule(css: string, selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    // A rule starts after the previous one or a comment, so a selector never matches the tail of a selector list.
    const found = css.match(new RegExp(`(?:\\}|\\*/)\\s*${escaped}\\s*\\{([^}]*)\\}`))
    expect(found, `no rule for ${selector}`).not.toBeNull()
    return found![1]!.replace(/\s+/g, ' ')
  }

  it('uses the design values', async () => {
    const css = readFileSync('src/renderer/src/styles/main.css', 'utf8')
    const band = rule(css, '.tab-shine-band')
    expect(band).toContain('animation: tab-shine-sweep 900ms linear 2 both')
    expect(band).toContain('width: 300%')
    expect(band).toMatch(
      /linear-gradient\( ?105deg, transparent 38%, color-mix\(in oklab, var\(--color-accent\) 60%, transparent\) 50%, transparent 62% ?\)/
    )
    // The keyframe the band names is defined here (a name with no keyframe draws no shine), and moves `transform` only.
    const name = band.match(/animation: ([a-z-]+) /)![1]!
    const keyframes = css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))
    expect(keyframes, `no @keyframes ${name} in main.css`).not.toBeNull()
    expect(keyframes![1]!.replace(/\s+/g, ' ').trim()).toBe(
      'from { transform: translateX(-66.6667%); } to { transform: translateX(0); }'
    )
    expect(rule(css, '.tab-shine')).toContain('pointer-events: none')
    expect(rule(css, '.tab-shine')).toContain('overflow: hidden')

    const layer = rule(css, '.tab-end')
    expect(layer).toContain('width: 56px')
    expect(layer).toContain('pointer-events: none')
    const layers = rule(css, '.tab-end::before, .tab-end::after')
    expect(layers).toContain('opacity: 0')
    expect(layers).toContain('transition: opacity var(--dur-enter) var(--ease)')
    expect(layers).not.toContain('animation')
    const neutral = rule(css, '.tab-end::before')
    expect(neutral).toContain('right: 16px')
    expect(neutral).toContain('var(--color-sidebar), transparent')
    const accent = rule(css, '.tab-end::after')
    expect(accent).toContain('color-mix(in oklab, var(--color-accent) 75%, var(--color-sidebar))')
    expect(accent).not.toContain('animation')
    // The neutral layer shows in `more` only, the accent one in `new` only.
    expect(rule(css, ".tab-end[data-end='more']::before")).toContain('opacity: 1')
    expect(rule(css, ".tab-end[data-end='new']::after")).toContain('opacity: 0.7')

    const reduced = css.match(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.tab-shine \{\s*display: none;\s*\}\s*\.tab-end::before,\s*\.tab-end::after \{\s*transition: none;\s*\}\s*\}/
    )
    expect(reduced).not.toBeNull()

    // The ends belong to the box around the list, which stops before the `+`.
    width = 250
    await strip({ after: 3 })
    const list = document.querySelector('[data-tab-list]')!
    const right = document.querySelector('[data-tab-end="right"]')!
    expect(right.parentElement).toBe(list.parentElement)
    expect(list.contains(right)).toBe(false)
    expect(right.parentElement!.querySelector('[aria-haspopup="menu"]')).toBeNull()
    expect(right.getAttribute('aria-hidden')).toBe('true')

    // Reduced motion: an opening is dropped with no band.
    reducedMotion = true
    const file = await agentOpensFile()
    expect(shine(file)).toBeNull()
    expect(waiting().value.has(file)).toBe(false)
    expect(hasFill(file)).toBe(true)
    reducedMotion = false
    await scrollTo(0)
    expect(shine(file)).toBeNull()
  })
})

describe('a strip that is not on screen', () => {
  it('waits for a strip that is not on screen', async () => {
    await strip()
    const hidden = async (
      leave: () => Promise<void>,
      back: () => Promise<void>,
      name: string
    ): Promise<void> => {
      await leave()
      const id = await agentOpensFile(name)
      expect(shine(id), name).toBeNull()
      await back()
      expect(shine(id), name).not.toBeNull()
      await endShine(id)
      // Closed again: a folder holds four file panes, and a fifth would recycle the first.
      useHelpersStore().removeHelper(A, id)
      await settle()
    }
    // A covered strip.
    await hidden(
      async () => {
        covered.value = true
        await settle()
      },
      async () => {
        covered.value = false
        await settle()
      },
      'covered.md'
    )
    // A window without the focus, and a hidden one.
    await hidden(
      () => windowEvent('blur'),
      () => windowEvent('focus'),
      'blurred.md'
    )
    await hidden(
      () => setVisibility('hidden'),
      () => setVisibility('visible'),
      'hidden.md'
    )
    // A strip with no width.
    const list = (): Element => document.querySelector('[data-tab-list]')!
    await hidden(
      async () => {
        width = 0
        await resized(list())
      },
      async () => {
        width = 1000
        await resized(list())
      },
      'narrow.md'
    )

    // A folder off screen: no strip is mounted.
    wrapper!.unmount()
    wrapper = null
    const away = await agentOpensFile('away.md')
    await mountStrip()
    expect(shine(away)).not.toBeNull()

    // A shine in progress goes when its strip leaves the screen, and never restarts.
    covered.value = true
    await settle()
    expect(shine(away)).toBeNull()
    covered.value = false
    await settle()
    expect(shine(away)).toBeNull()
    useHelpersStore().removeHelper(A, away)
    await settle()

    // Active, seen or closed first: it never shines.
    covered.value = true
    await settle()
    const active = await agentOpensFile('active.md')
    tabs().update(A, (l) => focusTab(l, active))
    await settle()
    // Back to the tab it showed, with the operator in their own group again. Never reported as seen.
    tabs().update(A, (l) => focusTab(l, shownTab))
    tabs().update(A, (l) => focusTab(l, tabOfSession('s-a')))
    await settle()
    const seen = await agentOpensFile('seen.md')
    await show(seen)
    await show(shownTab)
    const closed = await agentOpensFile('closed.md')
    useHelpersStore().removeHelper(A, closed)
    await settle()
    expect(waiting().value.has(closed)).toBe(false)
    covered.value = false
    await settle()
    expect(shine(active)).toBeNull()
    expect(shine(seen)).toBeNull()

    // The window comes back on a group that shows the tab: it is seen first, so it does not shine.
    await windowEvent('blur')
    const shown = await agentOpensFile('shown.md')
    paneSync.reportShownTab(A, group, shown)
    await windowEvent('focus')
    expect(paneSync.unseenAgentTabs.value.has(shown)).toBe(false)
    expect(waiting().value.has(shown)).toBe(false)
  })

  it('has no shine, fill or end for a tab that opens in a new group of its own', async () => {
    const sessions = useSessionsStore()
    sessions.folders.push({
      path: A,
      alias: 'a',
      expanded: true,
      pinned: true,
      sessions: [sessionRow('s-a')]
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
    paneSync.installPaneTabSync()
    await paneSync.ensurePanes(A)
    tabs().update(A, (l) => openTab(l, { kind: 'session', target: 's-a' }))
    const file = await agentOpensFile()
    group = groupOf(file)
    await mountStrip()
    expect(dot(file)).not.toBeNull()
    expect(hasFill(file)).toBe(false)
    expect(shine(file)).toBeNull()
    expect(waiting().value.has(file)).toBe(false)
  })
})

describe('a session tab’s mark', () => {
  const B = '/repo/b'

  it('stays with its own folder', async () => {
    await strip()
    paneSync.placeAgentSessionTab(A, 's-c')
    await settle()
    const id = tabOfSession('s-c')
    expect(hasFill(id)).toBe(true)

    // Another folder whose layout mints the same tab ids, shown by the same mounted strip.
    useSessionsStore().folders.push({
      path: B,
      alias: 'b',
      expanded: true,
      pinned: true,
      sessions: ['s-x', 's-y', 's-z'].map((s) => ({ ...sessionRow(s), projectPath: B }))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
    await paneSync.ensurePanes(B)
    for (const target of ['s-x', 's-y', 's-z']) {
      tabs().update(B, (l) => openTab(l, { kind: 'session', target }))
    }
    expect(tabs().layoutOf(B).tabs[id]?.kind).toBe('session')
    shownFolder.value = B
    await settle()
    expect(hasFill(id)).toBe(false)
    expect(dot(id)).toBeNull()
    expect(paneSync.unseenAgentTabList([B, A]).map((t) => [t.folder, t.tabId])).toEqual([[A, id]])

    shownFolder.value = A
    await settle()
    expect(hasFill(id)).toBe(true)
  })

  it('goes when the tab is closed, so the next tab with that id starts clean', async () => {
    await strip()
    paneSync.placeAgentSessionTab(A, 's-c')
    await settle()
    const id = tabOfSession('s-c')
    tabs().update(A, (l) => closeTab(l, id))
    await settle()
    expect(paneSync.unseenAgentTabList([A])).toEqual([])
    expect(waiting().value.size).toBe(0)

    tabs().update(A, (l) => openTab(l, { kind: 'session', target: 's-run' }, { groupId: group }))
    tabs().update(A, (l) => focusTab(l, shownTab))
    tabs().update(A, (l) => focusTab(l, tabOfSession('s-a')))
    await settle()
    expect(tabOfSession('s-run')).toBe(id)
    expect(hasFill(id)).toBe(false)
  })
})
