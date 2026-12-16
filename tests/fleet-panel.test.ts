// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import FleetPanel from '../src/renderer/src/components/FleetPanel.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { TaskState } from '../src/preload'

/**
 * Tabs shell S-3 (spec "The Fleet", AC-10, AC-12, AC-13): the floating Fleet panel, as revised by BUG-2
 * (spec `2026-12-04-needs-you-owns-input` S-2, AC-5 to AC-7): no Allow or Deny, a link to Needs you. jsdom has no box
 * model; the geometry is captured in the running app. Neutral vocabulary only.
 */

const MINUTE = 60_000
const FOLDER = '/w/org-a/api-gateway'

function stubApi(): void {
  const none = (): (() => void) => () => {}
  ;(window as unknown as { api: unknown }).api = new Proxy({} as Record<string, unknown>, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

let n = 0
function session(
  sessionId: string,
  taskState: TaskState | undefined,
  over: Partial<Session> = {}
): Session {
  n++
  return {
    sessionId,
    projectPath: FOLDER,
    summary: `Session ${sessionId}`,
    firstPrompt: '',
    created: new Date(Date.now() - n * MINUTE).toISOString(),
    modified: new Date().toISOString(),
    status: 'idle',
    resumable: true,
    taskState,
    ...over
  } as Session
}

function seed(list: Session[]): void {
  useSessionsStore().folders.push({
    path: FOLDER,
    alias: 'api-gateway',
    expanded: true,
    sessions: list
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
}

let wrapper: VueWrapper | null = null
async function mountPanel(): Promise<VueWrapper> {
  useUiStore().openFleetPanel()
  wrapper = mount(FleetPanel, { global: { plugins: [i18n] }, attachTo: document.body })
  await flushPromises()
  return wrapper
}

const ids = (w: VueWrapper, attr: string): string[] =>
  w.findAll(`[${attr}]`).map((e) => e.attributes(attr) ?? '')

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  n = 0
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('the Fleet panel', () => {
  it('needs-input cards have no answer buttons', async () => {
    // BUG-2: Needs you owns approvals. The card still shows the session context, but never Allow or Deny.
    seed([
      session('s1', 'needs-input'),
      session('q1', 'needs-input', { whatsHappening: 'Which port?' })
    ])
    const w = await mountPanel()

    const card = w.get('[data-fleet-card="s1"]')
    expect(card.text()).toContain('Waiting for your answer')
    expect(card.text()).toContain('api-gateway')
    expect(w.get('[data-fleet-card="q1"]').text()).toContain('Which port?')
    for (const id of ['s1', 'q1']) {
      const buttons = w.findAll(`[data-fleet-card="${id}"] button`).map((b) => b.text())
      expect(buttons.some((b) => /^(Allow|Deny)$/.test(b.trim()))).toBe(false)
      expect(w.find(`[data-fleet-card="${id}"] [data-fleet-needs-you]`).exists()).toBe(true)
    }
  })

  it('open in needs you reveals the row', async () => {
    seed([session('s1', 'needs-input'), session('w1', 'working')])
    const layout = useLayoutStore()
    const ui = useUiStore()
    layout.setSidebarCollapsed(true)
    const activate = vi.spyOn(useSessionsStore(), 'activateSession')
    const w = await mountPanel()

    await w.get('[data-fleet-card="s1"] [data-fleet-needs-you]').trigger('click')
    // The ⌘⇧A path: the sidebar expands and Needs you opens; the row is asked for; the panel closes.
    expect(layout.sidebarCollapsed).toBe(false)
    expect(layout.needsYouOpen).toBe(true)
    expect(layout.needsYouReveal?.sessionId).toBe('s1')
    expect(ui.fleetPanelOpen).toBe(false)
    expect(activate).not.toHaveBeenCalled()

    // A click on the card's body still opens the session.
    ui.openFleetPanel()
    await w.get('[data-fleet-card="s1"] [data-fleet-open]').trigger('click')
    expect(activate).toHaveBeenCalledWith('s1')
    expect(ui.fleetPanelOpen).toBe(false)

    // So does a click on a row.
    ui.openFleetPanel()
    await w.get('[data-fleet-row="w1"]').trigger('click')
    expect(activate).toHaveBeenCalledWith('w1')
    expect(ui.fleetPanelOpen).toBe(false)
  })

  it('urgent are cards, the rest fold after four', async () => {
    seed([
      ...[1, 2, 3, 4, 5, 6].map((i) => session(`w${i}`, 'working')),
      session('d1', 'completed'),
      session('e1', 'failed'),
      session('t1', 'working', { modified: new Date(Date.now() - 10 * MINUTE).toISOString() }),
      session('i1', undefined)
    ])
    for (let i = 0; i < 4; i++) useLayoutStore().stepFleetFoldAfter(1)
    const w = await mountPanel()

    // Errored before stuck, both cards; idle is left out.
    expect(ids(w, 'data-fleet-card')).toEqual(['e1', 't1'])
    expect(ids(w, 'data-fleet-row')).toEqual(['w1', 'w2', 'w3', 'w4'])
    expect(w.find('[data-fleet-row="i1"]').exists()).toBe(false)
    const more = w.get('[data-fleet-more]')
    expect(more.text()).toBe('2 more working · 1 done')
    expect(more.attributes('aria-expanded')).toBe('false')

    await more.trigger('click')
    expect(ids(w, 'data-fleet-row')).toEqual(['w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'd1'])
    expect(w.get('[data-fleet-more]').text()).toBe('Show less')

    // The order button turns the order around inside each state only.
    await w.get('[data-fleet-order]').trigger('click')
    expect(useLayoutStore().fleetOrder).toBe('oldest-first')
    expect(ids(w, 'data-fleet-card')).toEqual(['e1', 't1'])
    expect(ids(w, 'data-fleet-row')).toEqual(['w6', 'w5', 'w4', 'w3', 'w2', 'w1', 'd1'])
  })

  it('lists every row by default; the stepper brings the fold back and All removes it', async () => {
    seed(Array.from({ length: 10 }, (_, i) => session(`w${i}`, 'working')))
    const w = await mountPanel()
    expect(ids(w, 'data-fleet-row')).toHaveLength(10)
    expect(w.find('[data-fleet-more]').exists()).toBe(false)

    await w.get('[data-fleet-filter-button]').trigger('click')
    const value = (): string => w.get('[data-fleet-fold] [data-stepper-value]').text()
    const less = w.get('[data-fleet-fold] [data-stepper-decrease]')
    const more = w.get('[data-fleet-fold] [data-stepper-increase]')
    expect(value()).toBe('All')
    expect(less.attributes('disabled')).toBeDefined()

    for (let i = 0; i < 4; i++) await more.trigger('click')
    expect(value()).toBe('4')
    expect(ids(w, 'data-fleet-row')).toHaveLength(4)
    expect(w.get('[data-fleet-more]').text()).toBe('6 more working')

    for (let i = 0; i < 4; i++) await less.trigger('click')
    expect(value()).toBe('All')
    expect(ids(w, 'data-fleet-row')).toHaveLength(10)
    expect(w.find('[data-fleet-more]').exists()).toBe(false)
  })

  it('a new fold count folds again a list the operator had unfolded', async () => {
    seed(Array.from({ length: 6 }, (_, i) => session(`w${i}`, 'working')))
    const layout = useLayoutStore()
    layout.stepFleetFoldAfter(1)
    const w = await mountPanel()
    await w.get('[data-fleet-more]').trigger('click')
    expect(ids(w, 'data-fleet-row')).toHaveLength(6)

    layout.stepFleetFoldAfter(1)
    await flushPromises()
    expect(ids(w, 'data-fleet-row')).toHaveLength(2)
  })

  it('filter hides states from the list only', async () => {
    seed([session('s1', 'needs-input'), session('w1', 'working'), session('w2', 'working')])
    const layout = useLayoutStore()
    const w = await mountPanel()
    expect(w.find('[data-fleet-hidden]').exists()).toBe(false)

    await w.get('[data-fleet-filter-button]').trigger('click')
    const filter = w.get('[data-fleet-filter]')
    const count = (state: string): string =>
      filter.get(`[data-fleet-filter-row="${state}"] [data-fleet-count]`).text()
    expect(count('needs-input')).toBe('1')
    expect(count('working')).toBe('2')

    // Hide Needs input: the card goes, the notice says how many, the counts stay.
    await filter.get('[data-fleet-filter-row="needs-input"] [role="switch"]').trigger('click')
    expect(layout.fleetHiddenStates.has('needs-input')).toBe(true)
    expect(w.find('[data-fleet-card="s1"]').exists()).toBe(false)
    expect(w.get('[data-fleet-hidden]').text()).toContain('1 hidden by the filter')
    expect(count('needs-input')).toBe('1')
    expect(w.get('[data-fleet-filter-button]').attributes('data-active')).toBe('true')

    // Show all on the notice clears the filter.
    await w.get('[data-fleet-hidden]').trigger('click')
    expect(layout.fleetHiddenStates.size).toBe(0)
    expect(w.find('[data-fleet-card="s1"]').exists()).toBe(true)

    // Every listed state hidden: the panel says so, with Show all, instead of an empty list.
    layout.toggleFleetState('needs-input')
    layout.toggleFleetState('working')
    await flushPromises()
    expect(ids(w, 'data-fleet-row')).toEqual([])
    const allHidden = w.get('[data-fleet-all-hidden]')
    await allHidden.trigger('click')
    expect(layout.fleetHiddenStates.size).toBe(0)
  })

  it('closes with its x and with Esc while it has the focus', async () => {
    seed([session('w1', 'working')])
    const ui = useUiStore()
    const w = await mountPanel()
    await w.get('[data-fleet-close]').trigger('click')
    expect(ui.fleetPanelOpen).toBe(false)

    ui.openFleetPanel()
    // A click elsewhere does not close it.
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(ui.fleetPanelOpen).toBe(true)
    // Esc inside the panel closes the filter first, then the panel.
    await w.get('[data-fleet-filter-button]').trigger('click')
    await w.get('[data-fleet-panel]').trigger('keydown', { key: 'Escape' })
    expect(w.find('[data-fleet-filter]').exists()).toBe(false)
    expect(ui.fleetPanelOpen).toBe(true)
    await w.get('[data-fleet-panel]').trigger('keydown', { key: 'Escape' })
    expect(ui.fleetPanelOpen).toBe(false)
  })

  it('archived and idle sessions are left out; the sidebar text filter is ignored', async () => {
    seed([
      session('s1', 'needs-input'),
      session('a1', 'failed'),
      session('w1', 'working'),
      session('i1', undefined),
      session('x1', 'working', { isSidechain: true })
    ])
    const sessions = useSessionsStore()
    sessions.archivedIds = new Set(['a1'])
    sessions.setFilterQuery('nothing matches this')
    await flushPromises()
    expect(sessions.fleetEntries.map((e) => e.sessionId).sort()).toEqual(['s1', 'w1'])
  })
})

describe('the Fleet filter popover', () => {
  it('hangs from the panel bottom, so a panel that grows does not move it', async () => {
    seed([session('w1', 'working')])
    const w = await mountPanel()
    const size = (el: Element, height: number): void => {
      Object.defineProperty(el, 'offsetHeight', { configurable: true, value: height })
    }
    size(w.get('[data-fleet-panel]').element, 320)
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.hasAttribute('data-fleet-filter') ? 220 : 0
    })

    await w.get('[data-fleet-filter-button]').trigger('click')
    await flushPromises()
    const popover = w.get('[data-fleet-filter]').element as HTMLElement
    // 320 (panel) - 34 (under the header) - 220 (popover).
    expect(popover.style.bottom).toBe('66px')
    expect(popover.style.top).toBe('')
    spy.mockRestore()
  })

  it('stays on screen over a panel shorter than the popover', async () => {
    seed([session('w1', 'working')])
    const w = await mountPanel()
    await w.get('[data-fleet-filter-button]').trigger('click')
    await flushPromises()
    expect((w.get('[data-fleet-filter]').element as HTMLElement).style.bottom).toBe('0px')
  })
})

describe('the Fleet panel height', () => {
  // The window can be as short as 500px and the list no longer folds, so a fixed 640px would push
  // the header, and the filter with it, above the window.
  it('never grows past the top of a short window', async () => {
    seed([session('w1', 'working')])
    const w = await mountPanel()
    const panel = w.get('[data-dsqa-part="fleet-panel"]').element as HTMLElement
    expect(panel.style.maxHeight).toBe('min(640px, calc(100vh - 40px))')
  })

  it('holds its height only while the pointer is over it', async () => {
    seed([session('s1', 'needs-input')])
    const w = await mountPanel()
    const panel = w.get('[data-dsqa-part="fleet-panel"]')
    // The panel and its popover together: a pointer on the popover still counts as over the panel.
    const hover = w.get('[data-fleet-panel]')
    Object.defineProperty(panel.element, 'offsetHeight', { configurable: true, value: 420 })

    // At rest nothing pins the height: the panel fits its content.
    expect((panel.element as HTMLElement).style.minHeight).toBe('')

    // Under the pointer the height it has is kept, so a row leaving does not move the control there.
    await hover.trigger('pointerenter')
    expect((panel.element as HTMLElement).style.minHeight).toBe('420px')

    // The pointer leaves: the panel fits its content again (2026-12-04 tester notes).
    await hover.trigger('pointerleave')
    expect((panel.element as HTMLElement).style.minHeight).toBe('')
  })
})
