// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { nextTick, watch } from 'vue'
import { useRoadmapStore } from '../src/renderer/src/stores/roadmap'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { RoadmapCard } from '../src/preload'

/**
 * Canvas links, S-3's leftover R2-2: a press on the chip of a card written a moment before. The main
 * process has already found the card on disk; the board's own list hears of it a little later.
 */

const FOLDER = '/work/example-web'
const REPO = 'repo-key'

const card = (id: string): RoadmapCard =>
  ({
    id,
    slug: id.toLowerCase(),
    title: `Title ${id}`,
    status: 'backlog',
    column: 'backlog'
  }) as RoadmapCard

let added: (p: { repoKey: string; card: RoadmapCard }) => void
/** What the board does: it takes the request on every change of it. */
let taken: (string | null)[]

beforeEach(async () => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  Object.assign(window, {
    api: {
      roadmapLoad: vi.fn(async () => ({ repoKey: REPO, cards: [card('T1')] })),
      onRoadmapCardAdded: vi.fn((cb) => (added = cb)),
      onRoadmapCardChanged: vi.fn(),
      onRoadmapCardRemoved: vi.fn()
    }
  })
  vi.spyOn(useUiStore(), 'openRoadmap').mockImplementation(() => {})
  said = []
  const ui = useUiStore()
  const push = ui.pushToast
  vi.spyOn(ui, 'pushToast').mockImplementation((toast) => {
    if (toast.kind === 'warning') said.push(toast.title)
    return push(toast)
  })
  const roadmap = useRoadmapStore()
  await roadmap.open(FOLDER)
  taken = []
  watch(
    () => roadmap.cardRequest,
    (request) => {
      if (request) taken.push(roadmap.takeCardRequest(FOLDER))
    }
  )
})

afterEach(() => {
  vi.useRealTimers()
})

/** Every warning said, also those whose toast has gone again. */
let said: string[]
const warnings = (): string[] => said

describe('a card asked for before the board has it', () => {
  it('opens as soon as the board hears of it, and nothing says it is gone', async () => {
    useRoadmapStore().openCard(FOLDER, 't304', 'T304', { justFound: true })
    await nextTick()
    await vi.advanceTimersByTimeAsync(1500)
    expect(taken.filter(Boolean)).toEqual([])
    expect(warnings()).toEqual([])
    added({ repoKey: REPO, card: card('T304') })
    await nextTick()
    await nextTick()
    expect(taken.filter(Boolean)).toEqual(['t304'])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(warnings()).toEqual([])
    expect(useRoadmapStore().cardRequest).toBeNull()
  })

  it('is said to be gone only when it has not come in two seconds, once', async () => {
    useRoadmapStore().openCard(FOLDER, 't404', 'T404', { justFound: true })
    await nextTick()
    await vi.advanceTimersByTimeAsync(1900)
    expect(warnings()).toEqual([])
    await vi.advanceTimersByTimeAsync(200)
    await nextTick()
    expect(warnings()).toEqual(['T404 is not on the board any more.'])
    expect(useRoadmapStore().cardRequest).toBeNull()
    added({ repoKey: REPO, card: card('T404') })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(taken.filter(Boolean)).toEqual([])
    expect(warnings()).toHaveLength(1)
  })

  it('a newer request replaces one that still waits', async () => {
    const roadmap = useRoadmapStore()
    roadmap.openCard(FOLDER, 't304', 'T304', { justFound: true })
    await nextTick()
    roadmap.openCard(FOLDER, 't1', 'T1')
    await nextTick()
    expect(taken.filter(Boolean)).toEqual(['t1'])
    added({ repoKey: REPO, card: card('T304') })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(taken.filter(Boolean)).toEqual(['t1'])
    expect(warnings()).toEqual([])
  })
})
