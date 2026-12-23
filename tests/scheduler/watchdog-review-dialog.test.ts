// @vitest-environment jsdom
/**
 * The old watchdogs review: singular copy for one watchdog, and a dialog that cannot answer the
 * offer when its rows failed to load.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import type { CardView } from '../../src/main/your-move/core'
import WatchdogReviewDialog from '../../src/renderer/src/components/WatchdogReviewDialog.vue'
import YourMoveSession from '../../src/renderer/src/components/YourMoveSession.vue'
import { groupBySession, shownSessions } from '../../src/renderer/src/lib/your-move-view'

const q = (sel: string): HTMLElement | null => document.body.querySelector<HTMLElement>(sel)
const mounted: VueWrapper[] = []

function installApi(api: Record<string, unknown>): void {
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => () => {})
  })
}

const row = (id: string): Record<string, unknown> => ({
  id,
  name: `Watchdog ${id}`,
  folder: '/org/proj/www',
  everyMinutes: 30,
  enabled: true,
  runsLast7Days: 1,
  openMission: false
})

async function mountDialog(): Promise<VueWrapper> {
  const w = mount(WatchdogReviewDialog, {
    props: { open: true },
    global: { plugins: [i18n] },
    attachTo: document.body
  })
  mounted.push(w)
  return w
}

const offerCard = (n: number): CardView => ({
  id: 'card-wd',
  sessionId: '',
  folder: '/org/proj/www',
  kind: 'go_no_go',
  ask: `${n} old delivery watchdogs are no longer needed`,
  askKey: { key: 'automations.update.row', params: { n: String(n) } },
  source: 'watchdogs',
  lane: 'live',
  openedAt: 1_000,
  updatedAt: 1_000,
  answerable: false,
  optionDeliverable: []
})

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
  document.body.innerHTML = ''
})

describe('watchdog review copy', () => {
  it('reads in the singular for one watchdog and the plural for more', () => {
    // The ask is drawn on the panel's row; the card under it holds the why line and the buttons.
    const rowOf = (n: number): VueWrapper => {
      const w = mount(YourMoveSession, {
        props: {
          session: shownSessions(groupBySession([offerCard(n)]), [], false)[0],
          open: false,
          openCards: new Set<string>(),
          page: 25,
          tabKey: null,
          heights: new Map<string, number>(),
          receipts: new Map<string, string>()
        },
        global: { plugins: [i18n] }
      })
      mounted.push(w)
      return w
    }
    const one = rowOf(1)
    expect(one.text()).toContain('1 old delivery watchdog is no longer needed')
    expect(one.text()).not.toContain('watchdogs are')
    expect(rowOf(2).text()).toContain('2 old delivery watchdogs are no longer needed')
  })

  it('the dialog intro says "This one" for one row and "These 2" for two', async () => {
    installApi({ schedulerWatchdogRows: vi.fn(async () => [row('a')]) })
    await mountDialog()
    await vi.waitFor(() => expect(q('[data-test="watchdog-row-check"]')).not.toBeNull())
    expect(document.body.textContent).toContain('This one ran Claude')
    expect(document.body.textContent).not.toContain('These 1')
    mounted.pop()?.unmount()
    document.body.innerHTML = ''
    installApi({ schedulerWatchdogRows: vi.fn(async () => [row('a'), row('b')]) })
    await mountDialog()
    await vi.waitFor(() => expect(q('[data-test="watchdog-row-check"]')).not.toBeNull())
    expect(document.body.textContent).toContain('These 2 ran Claude')
  })
})

describe('watchdog review when the rows fail to load', () => {
  it('shows the error and disables Keep them and Remove, leaving only Close', async () => {
    installApi({
      schedulerWatchdogRows: vi.fn(async () => {
        throw new Error('ipc down')
      }),
      schedulerWatchdogsKeep: vi.fn(async () => undefined)
    })
    await mountDialog()
    await vi.waitFor(() => expect(q('[data-test="watchdog-review-failed"]')).not.toBeNull())
    expect(q('[data-test="watchdog-review-keep"]')?.hasAttribute('disabled')).toBe(true)
    expect(q('[data-test="watchdog-review-remove"]')?.hasAttribute('disabled')).toBe(true)
    expect(q('[role="dialog"] header button')?.hasAttribute('disabled')).toBe(false)
  })
})
