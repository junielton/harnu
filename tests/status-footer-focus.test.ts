// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import StatusFooter from '../src/renderer/src/components/StatusFooter.vue'
import { useSessionsStore, type Session } from '../src/renderer/src/stores/sessions'
import { useTabsStore } from '../src/renderer/src/stores/tabs'
import { useUsageStore } from '../src/renderer/src/stores/usage'
import {
  createLayout,
  focusTab,
  openTab,
  openTabInNewGroup,
  type TabLayout
} from '../src/renderer/src/lib/tab-layout'
import { closeTabOf, focusGroupOf, focusTabOf } from '../src/renderer/src/lib/tab-sync'
import type { SessionTelemetry } from '../src/main/statusline-parse'

/**
 * Tabs shell S-9, AC-32 (spec "The focused session", "Footer"): the left side of the footer follows the focused
 * session, the session tab focused last in the folder on screen, also while a file or a browser has the focus. Its
 * right side is icons with tooltips in the spec's order, the Activity bell in the corner. The Topbar loses the bell
 * and the badges; the orchestrator badge sits beside the model in the footer.
 */

const FOLDER = '/w/org-a/portal'
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'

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

const session = (sessionId: string, summary: string): Session =>
  ({
    sessionId,
    projectPath: FOLDER,
    summary,
    firstPrompt: '',
    created: new Date(Date.now() - 3_600_000).toISOString(),
    modified: new Date().toISOString(),
    status: 'idle',
    resumable: true,
    taskState: 'idle'
  }) as Session

function tele(sessionId: string, modelName: string): SessionTelemetry {
  return {
    sessionId,
    cwd: FOLDER,
    modelId: modelName,
    modelName,
    costUsd: 1,
    linesAdded: 0,
    linesRemoved: 0,
    durationMs: null,
    contextPercent: 20,
    contextWindowSize: 200_000,
    exceeds200k: false,
    effortLevel: 'high',
    thinkingEnabled: false,
    outputStyle: null,
    pr: null,
    rateLimits: { fiveHour: null, sevenDay: null },
    updatedAtMs: Date.now() - 1_000
  }
}

let wrapper: VueWrapper | null = null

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

/** The tab of `kind` (and `target`) in the layout. */
function tabId(layout: TabLayout, kind: string, target?: string): string {
  const tab = Object.values(layout.tabs).find(
    (t) => t.kind === kind && (target === undefined || t.target === target)
  )
  if (!tab) throw new Error(`no ${kind} tab`)
  return tab.id
}

describe('the footer and the focused session', () => {
  it('footer follows the focused session', async () => {
    const sessions = useSessionsStore()
    sessions.folders.push({
      path: FOLDER,
      alias: 'portal',
      expanded: true,
      sessions: [session(S1, 'First session'), session(S2, 'Second session')]
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
    const usage = useUsageStore()
    usage.telemetryBySession = new Map([
      [S1, tele(S1, 'Opus 5.5')],
      [S2, tele(S2, 'Sonnet 5.5')]
    ])

    // Group g-1 shows session 1; the group on its right holds session 2, a file and a browser.
    let layout = openTab(createLayout(), { kind: 'session', target: S1, openedBy: 'operator' })
    layout = openTabInNewGroup(
      layout,
      { kind: 'session', target: S2, openedBy: 'operator' },
      'g-1',
      {
        focus: true
      }
    )
    layout = openTab(layout, { kind: 'file', target: `${FOLDER}/spec.md`, openedBy: 'operator' })
    layout = openTab(layout, { kind: 'browser', openedBy: 'operator' })
    const tabs = useTabsStore()
    tabs.layouts[FOLDER] = layout

    wrapper = mount(StatusFooter, { global: { plugins: [i18n] }, attachTo: document.body })
    const model = (): string | undefined =>
      wrapper!.find('[aria-label^="Model "]').attributes('aria-label')

    // The operator focuses session 2: the footer reads it.
    focusTabOf(FOLDER, tabId(layout, 'session', S2))
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
    expect(model()).toBe('Model Sonnet 5.5')

    // A file of the same group takes the focus: session 2 is still the session tab focused last, although the group
    // on the left shows session 1.
    focusTabOf(FOLDER, tabId(layout, 'file'))
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
    expect(model()).toBe('Model Sonnet 5.5')

    // A browser takes the focus: still session 2.
    focusTabOf(FOLDER, tabId(layout, 'browser'))
    await flushPromises()
    expect(model()).toBe('Model Sonnet 5.5')

    // Session 1 is focused: the footer follows it.
    focusTabOf(FOLDER, tabId(layout, 'session', S1))
    await flushPromises()
    expect(sessions.selectedId).toBe(S1)
    expect(model()).toBe('Model Opus 5.5')

    // The orchestrator badge sits beside the model, only for an orchestrator session.
    sessions.orchestratorSessionIds = new Set([S1])
    await flushPromises()
    const left = wrapper.get('[data-footer-left]')
    const badge = left.find('[data-footer-badge="orchestrator"]')
    expect(badge.exists()).toBe(true)
    expect(badge.attributes('title')).toBeTruthy()
    const order = [...left.element.querySelectorAll('[aria-label^="Model "], [data-footer-badge]')]
    expect(order[0]!.getAttribute('aria-label')).toBe('Model Opus 5.5')
    expect(order[1]!.getAttribute('data-footer-badge')).toBe('orchestrator')
    focusTabOf(FOLDER, tabId(layout, 'session', S2))
    await flushPromises()
    expect(wrapper.find('[data-footer-badge="orchestrator"]').exists()).toBe(false)

    // Making the group that shows session 1 the active one (its strip, a menu, F6) is not focusing session 1.
    focusGroupOf(FOLDER, 'g-1')
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
    expect(model()).toBe('Model Sonnet 5.5')
    // A tab of that group closes while session 1 stays in front of it: the footer stays on session 2.
    tabs.update(FOLDER, (l) =>
      openTab(l, { kind: 'file', target: `${FOLDER}/notes.md`, openedBy: 'operator' })
    )
    tabs.update(FOLDER, (l) => focusTab(l, tabId(l, 'session', S1)))
    const notes = Object.values(tabs.layoutOf(FOLDER).tabs).find(
      (t) => t.target === `${FOLDER}/notes.md`
    )!
    closeTabOf(FOLDER, notes.id)
    await flushPromises()
    expect(sessions.selectedId).toBe(S2)
    expect(model()).toBe('Model Sonnet 5.5')
    // A click or a key inside session 1's terminal focuses it.
    focusGroupOf(FOLDER, 'g-1', true)
    await flushPromises()
    expect(sessions.selectedId).toBe(S1)
    expect(model()).toBe('Model Opus 5.5')
    focusTabOf(FOLDER, tabId(layout, 'session', S2))
    await flushPromises()

    // The right side: icons with tooltips in the spec's order, the Activity bell in the corner.
    const items = wrapper.findAll('[data-footer-item]')
    expect(items.map((i) => i.attributes('data-footer-item'))).toEqual([
      'fleet',
      'claude-status',
      'memory',
      'scheduler',
      'cleanup',
      'github',
      'usage',
      'activity'
    ])
    for (const item of items) {
      const button = item.element.tagName === 'BUTTON' ? item : item.get('button')
      const title = button.attributes('title') ?? ''
      if (item.attributes('data-footer-item') === 'usage') {
        // Usage has no tooltip: hovering it opens its popover instead (design.md §6 Footer).
        expect(button.attributes('data-tooltip')).toBe('off')
      } else {
        expect(title, item.attributes('data-footer-item')).not.toBe('')
      }
      expect(button.attributes('aria-label'), item.attributes('data-footer-item')).toBeTruthy()
      // An icon, never a number or a word, except the Automations pill (Automations P4 S-5,
      // design.md "Automations footer pill"), which writes its state as words.
      if (item.attributes('data-footer-item') === 'scheduler') {
        expect(button.attributes('data-dsqa')).toBe('automations-footer-pill')
        expect(button.text()).toBe('Automations')
      } else {
        expect(button.text(), item.attributes('data-footer-item')).toBe('')
      }
    }
    const footer = wrapper.get('footer').element
    const last = [...footer.querySelectorAll('[data-footer-item]')].at(-1)!
    expect(last.getAttribute('data-footer-item')).toBe('activity')

    // The Topbar lost the bell and the badges (tabs shell S-10 removed the Topbar itself: nothing else draws them).
    const topbarPath = join(__dirname, '../src/renderer/src/components/Topbar.vue')
    const topbar = existsSync(topbarPath) ? readFileSync(topbarPath, 'utf8') : ''
    expect(topbar).not.toContain('ActivityBell')
    expect(topbar).not.toContain('orchestratorBadge')
    expect(topbar).not.toContain('providerBadge')
  })
})
