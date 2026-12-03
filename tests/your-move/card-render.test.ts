// @vitest-environment jsdom
/**
 * BUG-261 (renderer half): a Return here row must not cost a scan of every folder and session to
 * name its session, and the queue's 1 s clock must not re-render a row whose content did not change.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { i18n } from '@renderer/i18n'
import type { CardView } from '../../src/main/your-move/core'
import YourMoveSession from '../../src/renderer/src/components/YourMoveSession.vue'
import { useSessionsStore } from '../../src/renderer/src/stores/sessions'
import { useYourMoveStore } from '../../src/renderer/src/stores/your-move'

const FOLDERS = 40
const PER_FOLDER = 20
const CARDS = 20

const card = (sessionId: string): CardView => ({
  id: `card-${sessionId}`,
  sessionId,
  folder: '/org/proj/www',
  kind: 'decide',
  ask: 'Pick A or B',
  source: 'judge',
  lane: 'live',
  openedAt: 1_000,
  updatedAt: 1_000,
  answerable: false,
  optionDeliverable: []
})

/** Seed folders whose `sessions` list counts every read: a scan reads it once per folder visited. */
function seed(): { reads: () => number } {
  let reads = 0
  const sessions = useSessionsStore()
  sessions.folders = Array.from({ length: FOLDERS }, (_, f) => {
    const list = Array.from({ length: PER_FOLDER }, (_, s) => ({
      sessionId: `sess-${f}-${s}`,
      summary: `Session ${f}/${s}`
    }))
    return {
      path: `/work/f${f}`,
      alias: `folder-${f}`,
      get sessions() {
        reads++
        return list
      }
    }
  }) as unknown as typeof sessions.folders
  return { reads: () => reads }
}

const mounted: VueWrapper[] = []
const mountCard = (c: CardView, onRender?: () => void): VueWrapper => {
  const w = mount(YourMoveSession, {
    props: {
      session: { sessionId: c.sessionId, cards: [{ card: c, gone: false }], left: 1, waiting: 0 },
      open: false,
      openCards: new Set<string>(),
      page: 25,
      tabKey: null,
      heights: new Map<string, number>(),
      receipts: new Map<string, string>()
    },
    global: {
      plugins: [i18n],
      mixins: [
        {
          // A real render, not a dirty notice: a computed that settles on the same value (an age
          // inside its minute) notifies, but the row is not rendered again.
          beforeUpdate(this: { $options: { __name?: string } }) {
            if (this.$options.__name === 'YourMoveSession') onRender?.()
          }
        }
      ]
    }
  })
  mounted.push(w)
  return w
}

beforeEach(() => {
  setActivePinia(createPinia())
})
afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount()
})

describe('Return here row rendering', () => {
  it('names the folder and the session without scanning every folder per card (AC-8)', () => {
    const { reads } = seed()
    const wrappers = Array.from({ length: CARDS }, (_, i) =>
      mountCard(card(`sess-${FOLDERS - 1 - (i % FOLDERS)}-${i % PER_FOLDER}`))
    )
    // The labels are right...
    const first = wrappers[0].text()
    expect(first).toContain(`folder-${FOLDERS - 1}`)
    expect(first).toContain(`Session ${FOLDERS - 1}/0`)
    // ...and cost a few passes over the folders in total, not a pass per card.
    expect(reads()).toBeLessThanOrEqual(4 * FOLDERS)
  })

  it('the 1 s clock does not re-render the row inside a minute (AC-8)', async () => {
    seed()
    let renders = 0
    const yourMove = useYourMoveStore()
    // Mid-minute on both clocks: five ticks change neither the age nor the row's minute tooltip.
    yourMove.now = Math.floor(yourMove.now / 60_000) * 60_000 + 20_000
    const w = mountCard(
      { ...card('sess-3-3'), openedAt: yourMove.now - 3 * 60_000 },
      () => renders++
    )
    await nextTick()
    for (let i = 0; i < 5; i++) {
      yourMove.now += 1_000
      await nextTick()
    }
    expect(w.get('[data-ym-age]').text()).toBe('3m')
    expect(renders).toBe(0)
  })

  it('a minute boundary re-renders the age, and the row at most once (AC-8)', async () => {
    seed()
    let renders = 0
    const yourMove = useYourMoveStore()
    yourMove.now = Math.floor(yourMove.now / 60_000) * 60_000 + 59_500
    // Opened 59.5 s ago: the age reads 0m, and one tick later it crosses into 1m.
    const w = mountCard({ ...card('sess-3-3'), openedAt: yourMove.now - 59_500 }, () => renders++)
    await nextTick()
    expect(w.get('[data-ym-age]').text()).toBe('0m')
    yourMove.now += 1_000
    await nextTick()
    yourMove.now += 1_000
    await nextTick()
    expect(w.get('[data-ym-age]').text()).toBe('1m')
    // The row's tooltip names the minute, so the row itself re-renders once, not per second.
    expect(renders).toBeLessThanOrEqual(1)
  })
})
