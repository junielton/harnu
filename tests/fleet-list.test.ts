// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick } from 'vue'
import {
  classifyFleetListState,
  fleetIconState,
  fleetPanelView,
  orderFleetList,
  type FleetEntry,
  type FleetListState
} from '../src/renderer/src/lib/fleet-list'
import { useLayoutStore } from '../src/renderer/src/stores/layout'

/**
 * Tabs shell S-3 (spec "The Fleet", AC-11): the Fleet list, its fixed state order, the order button
 * that turns the order around inside each state only, and the two choices the old Fleet rail stored.
 */

const ORDER_KEY = 'om2tab.inboxRailOrder'
const HIDDEN_KEY = 'om2tab.inboxRailHiddenStates'

const at = (minutesAgo: number): number => Date.UTC(2026, 11, 2, 12, 0) - minutesAgo * 60_000
const entry = (sessionId: string, state: FleetListState, created: number | null): FleetEntry => ({
  sessionId,
  state,
  created
})

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
})

describe('the Fleet list', () => {
  it('order turns inside each state', async () => {
    const entries = [
      entry('w-old', 'working', at(30)),
      entry('done-new', 'done', at(1)),
      entry('w-none', 'working', null),
      entry('n-old', 'needs-input', at(50)),
      entry('w-new', 'working', at(2)),
      entry('n-new', 'needs-input', at(5)),
      entry('done-old', 'done', at(90))
    ]
    const ids = (list: FleetEntry[]): string[] => list.map((e) => e.sessionId)

    expect(ids(orderFleetList(entries, 'newest-first'))).toEqual([
      'n-new',
      'n-old',
      'w-new',
      'w-old',
      'w-none',
      'done-new',
      'done-old'
    ])
    // Inside each state only: needs input still leads and done still closes; a missing creation
    // time still sorts last.
    expect(ids(orderFleetList(entries, 'oldest-first'))).toEqual([
      'n-old',
      'n-new',
      'w-old',
      'w-new',
      'w-none',
      'done-old',
      'done-new'
    ])
    // The input is never reordered in place.
    expect(entries[0].sessionId).toBe('w-old')

    // The choice made in the old rail still applies: the same key, the same values.
    localStorage.setItem(ORDER_KEY, 'oldest-first')
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(['working']))
    setActivePinia(createPinia())
    const layout = useLayoutStore()
    expect(layout.fleetOrder).toBe('oldest-first')
    expect(layout.fleetHiddenStates.has('working')).toBe(true)

    layout.toggleFleetOrder()
    await nextTick()
    expect(localStorage.getItem(ORDER_KEY)).toBe('newest-first')
    layout.toggleFleetState('done')
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]').sort()).toEqual(['done', 'working'])
    layout.showAllFleetStates()
    expect(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? 'null')).toEqual([])
  })

  it('a dead session is not urgent', () => {
    // A transcript tail that asked a question, from a process that is gone: not waiting on anyone.
    expect(
      classifyFleetListState({ transcriptState: 'needs-input', isLive: false, activity: 'idle' })
    ).toBeNull()
    expect(
      classifyFleetListState({ transcriptState: 'needs-input', isLive: true, activity: 'idle' })
    ).toBe('needs-input')
    expect(classifyFleetListState({ taskState: 'failed', activity: 'idle' })).toBe('errored')
    expect(classifyFleetListState({ taskState: 'completed', activity: 'idle' })).toBe('done')
    expect(classifyFleetListState({ taskState: 'working', activity: 'stuck' })).toBe('stuck')
    expect(classifyFleetListState({ taskState: 'working', activity: 'working' })).toBe('working')
    expect(classifyFleetListState({ activity: 'idle' })).toBeNull()
  })

  it('icon follows the first state and ignores the filter', () => {
    expect(fleetIconState([])).toBeNull()
    expect(fleetIconState([entry('a', 'done', 1)])).toBe('done')
    expect(fleetIconState([entry('a', 'done', 1), entry('b', 'working', 2)])).toBe('working')
    expect(fleetIconState([entry('b', 'working', 2), entry('c', 'stuck', 3)])).toBe('stuck')
    expect(
      fleetIconState([
        entry('c', 'stuck', 3),
        entry('d', 'errored', 4),
        entry('e', 'needs-input', 5)
      ])
    ).toBe('needs-input')
  })

  it('does not fold by default', () => {
    const ordered = orderFleetList(
      Array.from({ length: 10 }, (_, i) => entry(`w${i}`, 'working', at(i))),
      'newest-first'
    )

    const view = fleetPanelView(ordered, { hidden: new Set(), showAll: false })

    expect(view.rows).toHaveLength(10)
    expect(view.foldable).toBe(false)
    expect(view.folded).toEqual({})
  })

  it('folds after the number the operator set', () => {
    const ordered = orderFleetList(
      [
        entry('n1', 'needs-input', at(1)),
        ...[1, 2, 3, 4, 5, 6].map((i) => entry(`w${i}`, 'working', at(i))),
        entry('d1', 'done', at(9))
      ],
      'newest-first'
    )
    const none = new Set<FleetListState>()

    const folded = fleetPanelView(ordered, { hidden: none, showAll: false, foldAfter: 4 })
    expect(folded.cards.map((e) => e.sessionId)).toEqual(['n1'])
    expect(folded.rows.map((e) => e.sessionId)).toEqual(['w1', 'w2', 'w3', 'w4'])
    expect(folded.folded).toEqual({ working: 2, done: 1 })
    expect(folded.foldable).toBe(true)
    expect(folded.hiddenUrgent).toBe(0)

    const all = fleetPanelView(ordered, { hidden: none, showAll: true, foldAfter: 4 })
    expect(all.rows).toHaveLength(7)
    expect(all.foldable).toBe(true)

    const hidden = fleetPanelView(ordered, {
      hidden: new Set(['needs-input']),
      showAll: false,
      foldAfter: 4
    })
    expect(hidden.cards).toEqual([])
    expect(hidden.hiddenUrgent).toBe(1)

    const few = fleetPanelView(ordered.slice(0, 3), {
      hidden: none,
      showAll: false,
      foldAfter: 4
    })
    expect(few.foldable).toBe(false)
    expect(few.folded).toEqual({})
  })

  it('the fold count steps from All to 20 and survives a reload', async () => {
    const layout = useLayoutStore()
    expect(layout.fleetFoldAfter).toBeNull()

    // Below All there is nothing.
    layout.stepFleetFoldAfter(-1)
    expect(layout.fleetFoldAfter).toBeNull()

    layout.stepFleetFoldAfter(1)
    layout.stepFleetFoldAfter(1)
    expect(layout.fleetFoldAfter).toBe(2)
    await nextTick()
    setActivePinia(createPinia())
    const reloaded = useLayoutStore()
    expect(reloaded.fleetFoldAfter).toBe(2)

    for (let i = 0; i < 30; i++) reloaded.stepFleetFoldAfter(1)
    expect(reloaded.fleetFoldAfter).toBe(20)

    // Stepping below 1 goes back to All, and All survives a reload too.
    for (let i = 0; i < 20; i++) reloaded.stepFleetFoldAfter(-1)
    expect(reloaded.fleetFoldAfter).toBeNull()
    await nextTick()
    setActivePinia(createPinia())
    expect(useLayoutStore().fleetFoldAfter).toBeNull()
  })

  it('an unknown stored fold count means All', () => {
    for (const raw of ['0', '21', '4.5', '-3', '"4"', 'four', '{}']) {
      localStorage.setItem('om2tab.fleetFoldAfter', raw)
      setActivePinia(createPinia())
      expect(useLayoutStore().fleetFoldAfter, raw).toBeNull()
    }
  })

  it('stored choices are validated', () => {
    localStorage.setItem(ORDER_KEY, 'sideways')
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(['idle', 'working', 42]))
    setActivePinia(createPinia())
    const layout = useLayoutStore()
    expect(layout.fleetOrder).toBe('newest-first')
    expect([...layout.fleetHiddenStates]).toEqual(['working'])
  })
})
