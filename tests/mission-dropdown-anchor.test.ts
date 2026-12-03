// @vitest-environment jsdom
/**
 * Tabs shell S-10: the Mission dropdown hangs from the focused session's tab, which moves (another session is picked,
 * the sidebar or a divider moves its group) and can be drawn after the dropdown opened (a door that picks a session
 * and opens the dropdown in the same tick). It follows the tab; and a tab nobody sees (its group covered by a
 * maximized one, or by a full-area view) is no anchor.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../src/renderer/src/i18n'
import MissionDropdown from '../src/renderer/src/components/MissionDropdown.vue'
import { useUiStore } from '../src/renderer/src/stores/ui'
import { useSessionsStore } from '../src/renderer/src/stores/sessions'

const wrappers: VueWrapper[] = []
const observers: Array<() => void> = []
class FakeResizeObserver {
  constructor(private readonly cb: () => void) {}
  observe(): void {
    observers.push(this.cb)
  }
  unobserve(): void {
    // Nothing is observed per element here.
  }
  disconnect(): void {
    const at = observers.indexOf(this.cb)
    if (at >= 0) observers.splice(at, 1)
  }
}

const rect = (left: number, bottom = 30): DOMRect =>
  ({ left, right: left + 120, top: bottom - 30, bottom, width: 120, height: 30 }) as DOMRect

/** A strip holding one session's tab, drawn at `left`. */
function tabEl(sessionId: string, left: number): HTMLElement {
  const strip = document.createElement('div')
  strip.setAttribute('data-dsqa-part', 'tab-strip')
  const tab = document.createElement('div')
  tab.setAttribute('data-tab', '')
  tab.setAttribute('data-session-id', sessionId)
  tab.getBoundingClientRect = () => rect(left)
  strip.appendChild(tab)
  return strip
}

function mountDropdown(): void {
  wrappers.push(mount(MissionDropdown, { global: { plugins: [i18n] }, attachTo: document.body }))
}
const dialog = (): HTMLElement =>
  document.body.querySelector<HTMLElement>('[data-test="mission-dropdown"]')!
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) await nextTick()
}

beforeEach(() => {
  setActivePinia(createPinia())
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1600 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  observers.length = 0
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([
    { x: 0, y: 0, width: 10, height: 10 }
  ] as unknown as DOMRectList)
  useUiStore().setPopoverAnchor('missionProgress', true)
})
afterEach(() => {
  useUiStore().closePopover('missionProgress')
  for (const w of wrappers.splice(0)) w.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the Mission dropdown follows its tab', () => {
  it('when the session is picked and the dropdown opened in the same tick, before the tab is drawn', async () => {
    const sessions = useSessionsStore()
    sessions.selectedId = 'a'
    // A stand-in for the strip: it draws the focused session's tab when it renders.
    const Strip = defineComponent({
      setup: () => () =>
        h('div', { 'data-dsqa-part': 'tab-strip' }, [
          h('div', {
            'data-tab': '',
            'data-session-id': sessions.selectedId,
            key: sessions.selectedId,
            onVnodeMounted: (v: { el: HTMLElement }) => {
              v.el.getBoundingClientRect = () => rect(sessions.selectedId === 'b' ? 700 : 100)
            }
          })
        ])
    })
    wrappers.push(mount(Strip, { attachTo: document.body }))
    mountDropdown()
    await settle()
    sessions.selectedId = 'b'
    useUiStore().openPopover('missionProgress')
    await settle()
    expect(dialog().style.left).toBe('700px')
  })

  it('when another session is picked while it is open', async () => {
    const sessions = useSessionsStore()
    sessions.selectedId = 'a'
    document.body.append(tabEl('a', 100), tabEl('b', 500))
    mountDropdown()
    useUiStore().openPopover('missionProgress')
    await settle()
    expect(dialog().style.left).toBe('100px')
    sessions.selectedId = 'b'
    await settle()
    expect(dialog().style.left).toBe('500px')
  })

  it('when its strip moves or changes size (the sidebar, a divider)', async () => {
    useSessionsStore().selectedId = 'a'
    const strip = tabEl('a', 100)
    document.body.append(strip)
    mountDropdown()
    useUiStore().openPopover('missionProgress')
    await settle()
    expect(dialog().style.left).toBe('100px')
    strip.querySelector<HTMLElement>('[data-tab]')!.getBoundingClientRect = () => rect(340)
    for (const cb of [...observers]) cb()
    await settle()
    expect(dialog().style.left).toBe('340px')
  })
})

describe('a tab nobody sees', () => {
  it('is no anchor: the dropdown sits under the window top instead', async () => {
    useSessionsStore().selectedId = 'a'
    const covered = document.createElement('div')
    covered.setAttribute('inert', '')
    covered.append(tabEl('a', 500))
    document.body.append(covered)
    mountDropdown()
    useUiStore().openPopover('missionProgress')
    await settle()
    expect(dialog().style.left).toBe('8px')
    expect(dialog().style.top).toBe('36px')
  })
})
