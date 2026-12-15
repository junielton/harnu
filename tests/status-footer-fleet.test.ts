// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import StatusFooter from '../src/renderer/src/components/StatusFooter.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useLayoutStore } from '../src/renderer/src/stores/layout'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { TaskState } from '../src/preload'

/**
 * Tabs shell S-3 (spec "The Fleet", AC-9): the footer has one Fleet icon with no number, in the colour
 * of the first state of the fixed order that has a session; its tooltip says the counts in words.
 */

const MINUTE = 60_000
const FOLDER = '/w/org-a/portal'

function stubApi(): void {
  const none = (): (() => void) => () => {}
  // The footer boots the scheduler store, which reads this.
  const api: Record<string, unknown> = { automationsList: vi.fn(async () => ({ items: [] })) }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

const session = (sessionId: string, taskState: TaskState, minutesQuiet = 0): Session =>
  ({
    sessionId,
    projectPath: FOLDER,
    summary: `Session ${sessionId}`,
    firstPrompt: '',
    created: new Date(Date.now() - 60 * MINUTE).toISOString(),
    modified: new Date(Date.now() - minutesQuiet * MINUTE).toISOString(),
    status: 'idle',
    resumable: true,
    taskState
  }) as Session

let folder: { sessions: Session[] } | null = null
function add(s: Session): void {
  if (!folder) {
    useSessionsStore().folders.push({
      path: FOLDER,
      alias: 'portal',
      expanded: true,
      sessions: []
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
    folder = useSessionsStore().folders[0] as unknown as { sessions: Session[] }
  }
  folder.sessions.push(s)
}

let wrapper: VueWrapper | null = null

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  folder = null
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('the Fleet icon', () => {
  it('icon colour and words', async () => {
    wrapper = mount(StatusFooter, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()
    const icon = (): ReturnType<VueWrapper['get']> => wrapper!.get('[data-fleet-icon]')
    const colour = (): string | undefined =>
      ['text-warning', 'text-red', 'text-green', 'text-text-3'].find((c) => icon().classes(c))

    // Nothing in the fleet: neutral, and the tooltip says so.
    expect(colour()).toBe('text-text-3')
    expect(icon().attributes('title')).toBe('Fleet: nothing running')

    add(session('w1', 'working'))
    add(session('w2', 'working'))
    await flushPromises()
    expect(colour()).toBe('text-green')

    add(session('d1', 'completed'))
    await flushPromises()
    expect(colour()).toBe('text-green')

    add(session('t1', 'working', 10))
    await flushPromises()
    expect(colour()).toBe('text-red')

    add(session('e1', 'failed'))
    await flushPromises()
    expect(colour()).toBe('text-red')

    add(session('n1', 'needs-input'))
    await flushPromises()
    expect(colour()).toBe('text-warning')
    expect(icon().attributes('title')).toBe(
      'Fleet: 1 needs you, 1 failed, 1 stuck, 2 working, 1 done'
    )
    expect(icon().attributes('aria-label')).toBe(icon().attributes('title'))
    // No number on the icon.
    expect(icon().text()).toBe('')

    // The filter never changes the icon or its words.
    useLayoutStore().toggleFleetState('needs-input')
    useLayoutStore().toggleFleetState('working')
    await flushPromises()
    expect(colour()).toBe('text-warning')
    expect(icon().attributes('title')).toContain('1 needs you')

    // A click opens the panel above the footer; another click closes it.
    const ui = useUiStore()
    expect(icon().attributes('aria-expanded')).toBe('false')
    await icon().trigger('click')
    expect(ui.fleetPanelOpen).toBe(true)
    expect(icon().attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('[data-fleet-panel]').exists()).toBe(true)
    await icon().trigger('click')
    expect(ui.fleetPanelOpen).toBe(false)
    expect(wrapper.find('[data-fleet-panel]').exists()).toBe(false)

    // The footer's session count is gone: the icon replaces it.
    expect(wrapper.html()).not.toContain('sessions working or awaiting you')
  })

  it('a footer popover does not close the panel', async () => {
    wrapper = mount(StatusFooter, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()
    const ui = useUiStore()
    ui.openFleetPanel()
    ui.openPopover('claudeStatus')
    await flushPromises()
    expect(ui.fleetPanelOpen).toBe(true)
    ui.closePopover('claudeStatus')
    expect(ui.fleetPanelOpen).toBe(true)
  })
})
