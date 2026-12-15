// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import StatusFooter from '../src/renderer/src/components/StatusFooter.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'

/**
 * Tabs shell S-9 ("Orchestrator and provider badges": the footer, beside the model, only when they apply). A badge
 * applies to the session, not to its telemetry: a focused orchestrator session that has sent no telemetry yet keeps
 * its badge, as it did in the Topbar.
 */

const FOLDER = '/w/org-a/portal'
const S1 = '11111111-1111-4111-8111-111111111111'

function stubApi(): void {
  const none = (): (() => void) => () => {}
  // Lists resolve to an array, as the real API does: the footer's image refresh maps over it.
  const api: Record<string, unknown> = {
    imageCacheList: vi.fn(async () => []),
    // The footer boots the scheduler store, which reads this.
    automationsList: vi.fn(async () => ({ items: [] }))
  }
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, key: string) => {
      if (key in target) return target[key]
      return key.startsWith('on') ? none : vi.fn(async () => null)
    }
  })
}

let wrapper: VueWrapper | null = null

function seed(): ReturnType<typeof useSessionsStore> {
  const sessions = useSessionsStore()
  sessions.folders.push({
    path: FOLDER,
    alias: 'portal',
    expanded: true,
    sessions: [
      {
        sessionId: S1,
        projectPath: FOLDER,
        summary: 'Plan the release',
        firstPrompt: '',
        created: new Date().toISOString(),
        modified: new Date().toISOString(),
        status: 'idle'
      } as Session
    ]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any)
  return sessions
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  localStorage.clear()
  setActivePinia(createPinia())
  stubApi()
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  document.body.innerHTML = ''
})

describe('the footer badges', () => {
  it('an orchestrator session with no telemetry keeps its badge', async () => {
    const sessions = seed()
    sessions.select(S1)
    sessions.orchestratorSessionIds = new Set([S1])
    wrapper = mount(StatusFooter, { global: { plugins: [i18n] }, attachTo: document.body })
    await flushPromises()

    const left = wrapper.get('[data-footer-left]')
    expect(left.find('[aria-label^="Model "]').exists()).toBe(false)
    const badge = left.find('[data-footer-badge="orchestrator"]')
    expect(badge.exists()).toBe(true)
    expect(badge.attributes('title')).toBeTruthy()
    // After the session's name, which stands where the model would be.
    expect(left.text().indexOf('Plan the release')).toBeLessThan(left.text().indexOf(badge.text()))
  })

  it('lists the session images once the debounce fires, with no error', async () => {
    const sessions = seed()
    sessions.select(S1)
    wrapper = mount(StatusFooter, { global: { plugins: [i18n] }, attachTo: document.body })
    const errors: unknown[] = []
    const onError = (reason: unknown): void => void errors.push(reason)
    process.on('unhandledRejection', onError)
    try {
      // The footer's image list refreshes 80ms after the session changes.
      await new Promise((resolve) => setTimeout(resolve, 150))
      await flushPromises()
    } finally {
      process.off('unhandledRejection', onError)
    }
    expect(errors).toEqual([])
  })
})
