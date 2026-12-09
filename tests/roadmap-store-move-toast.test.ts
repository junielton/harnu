// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useRoadmapStore } from '../src/renderer/src/stores/roadmap'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { RoadmapCard } from '../src/preload'

const FOLDER = '/home/u/repo'
const REPO = 'repo-key'

function card(id: string, column: RoadmapCard['column'], title = `Title ${id}`): RoadmapCard {
  return { id, slug: id.toLowerCase(), title, status: column, column } as RoadmapCard
}

/**
 * T874: a card's column change shows one card-move toast with the mini-board art, from the
 * operator's drag (optimistic) and from the watcher (an agent's `move_card`, a dispatch).
 */
describe('card-move toast from the roadmap store', () => {
  let changed: (p: { repoKey: string; card: RoadmapCard }) => void

  beforeEach(async () => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    vi.stubGlobal(
      'window',
      Object.assign(globalThis.window, {
        api: {
          roadmapLoad: vi.fn(async () => ({
            repoKey: REPO,
            cards: [card('T702', 'ready'), card('T705', 'ready'), card('T711', 'ready')]
          })),
          roadmapSetStatus: vi.fn(async () => ({ ok: true })),
          roadmapCloseCard: vi.fn(async () => ({ ok: true, epic: false })),
          onRoadmapCardAdded: vi.fn(),
          onRoadmapCardChanged: vi.fn((cb) => (changed = cb)),
          onRoadmapCardRemoved: vi.fn()
        }
      })
    )
    await useRoadmapStore().open(FOLDER)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('a drag shows one toast naming the card and its destination, with the art', async () => {
    const store = useRoadmapStore()
    await store.setStatus('t702', 'in-progress')
    // The watcher's echo of the same write carries no column change.
    changed({ repoKey: REPO, card: card('T702', 'in-progress') })
    const ui = useUiStore()
    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0]).toMatchObject({
      kind: 'info',
      title: 'T702 moved to In Progress',
      description: 'Title T702',
      art: 'card-move',
      artBackward: false
    })
  })

  it("an agent's move_card (a watcher change) shows the same toast", () => {
    changed({ repoKey: REPO, card: card('T702', 'review') })
    const ui = useUiStore()
    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0].title).toBe('T702 moved to Review')
  })

  it('a move to an earlier column says "moved back" and mirrors the art', () => {
    changed({ repoKey: REPO, card: card('T702', 'backlog') })
    expect(useUiStore().toasts[0]).toMatchObject({
      title: 'T702 moved back to Backlog',
      artBackward: true
    })
  })

  it('three cards moving within a second show one toast (AC-5)', () => {
    changed({ repoKey: REPO, card: card('T702', 'in-progress') })
    vi.advanceTimersByTime(300)
    changed({ repoKey: REPO, card: card('T705', 'in-progress') })
    vi.advanceTimersByTime(300)
    changed({ repoKey: REPO, card: card('T711', 'in-progress') })
    const ui = useUiStore()
    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0]).toMatchObject({
      title: '3 cards moved to In Progress',
      description: 'T702, T705, T711'
    })
  })

  it('a move after the window opens a new toast', () => {
    changed({ repoKey: REPO, card: card('T702', 'review') })
    vi.advanceTimersByTime(1500)
    changed({ repoKey: REPO, card: card('T705', 'review') })
    expect(useUiStore().toasts).toHaveLength(2)
  })

  it('a batch keeps its toast on screen at least 2 s after the last update', () => {
    changed({ repoKey: REPO, card: card('T702', 'review') })
    vi.advanceTimersByTime(900)
    changed({ repoKey: REPO, card: card('T705', 'review') })
    vi.advanceTimersByTime(5900)
    expect(useUiStore().toasts).toHaveLength(1)
    vi.advanceTimersByTime(200)
    expect(useUiStore().toasts).toHaveLength(0)
  })

  it("a batch keeps its first move's art direction: the board never flips mid-animation", () => {
    changed({ repoKey: REPO, card: card('T702', 'backlog') })
    expect(useUiStore().toasts[0].artBackward).toBe(true)
    vi.advanceTimersByTime(300)
    changed({ repoKey: REPO, card: card('T705', 'review') })
    expect(useUiStore().toasts).toHaveLength(1)
    expect(useUiStore().toasts[0]).toMatchObject({ title: '2 cards moved', artBackward: true })
  })

  it('closeCard with announce: false shows no move toast (the Review pane says it itself)', async () => {
    changed({ repoKey: REPO, card: card('T702', 'review') })
    vi.advanceTimersByTime(1500)
    useUiStore().toasts.splice(0)
    await useRoadmapStore().closeCard('t702', { announce: false })
    expect(useUiStore().toasts).toHaveLength(0)
  })

  it('a move after its batch toast was dismissed counts only the new move', () => {
    changed({ repoKey: REPO, card: card('T702', 'review') })
    const ui = useUiStore()
    ui.dismissToast(ui.toasts[0].id)
    vi.advanceTimersByTime(300)
    changed({ repoKey: REPO, card: card('T705', 'review') })
    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0].title).toBe('T705 moved to Review')
  })

  it('a drag that fires the WIP warning stays quiet (announce: false)', async () => {
    await useRoadmapStore().setStatus('t702', 'in-progress', { announce: false })
    expect(useUiStore().toasts).toHaveLength(0)
  })

  // BUG-328: the toast tells the operator about moves they did NOT make.
  describe("BUG-328: the operator's own moves stay silent, and the toast never stacks", () => {
    it('a drag (setStatus) pushes no card-move toast, not even for a column change', async () => {
      await useRoadmapStore().setStatus('t702', 'in-progress')
      expect(useUiStore().toasts).toHaveLength(0)
    })

    it('a drag back and forth pushes no toast at all', async () => {
      const store = useRoadmapStore()
      await store.setStatus('t702', 'in-progress')
      await store.setStatus('t702', 'ready')
      await store.setStatus('t702', 'backlog')
      expect(useUiStore().toasts).toHaveLength(0)
    })

    it('Close pushes no card-move toast', async () => {
      changed({ repoKey: REPO, card: card('T702', 'review') })
      vi.advanceTimersByTime(1500)
      useUiStore().toasts.splice(0)
      await useRoadmapStore().closeCard('t702')
      expect(useUiStore().toasts).toHaveLength(0)
    })

    it('a watcher change still shows the toast with its art (an agent move_card)', () => {
      changed({ repoKey: REPO, card: card('T702', 'review') })
      expect(useUiStore().toasts[0]).toMatchObject({ art: 'card-move' })
    })

    it('two agent moves 3 s apart update one toast: the title grows, nothing stacks', () => {
      changed({ repoKey: REPO, card: card('T702', 'review') })
      vi.advanceTimersByTime(3000)
      changed({ repoKey: REPO, card: card('T705', 'review') })
      const ui = useUiStore()
      expect(ui.toasts).toHaveLength(1)
      expect(ui.toasts[0]).toMatchObject({
        title: '2 cards moved to Review',
        description: 'T702, T705'
      })
    })

    it('a move after the previous toast timed out opens a fresh toast', () => {
      changed({ repoKey: REPO, card: card('T702', 'review') })
      vi.advanceTimersByTime(20000)
      expect(useUiStore().toasts).toHaveLength(0)
      changed({ repoKey: REPO, card: card('T705', 'review') })
      expect(useUiStore().toasts).toHaveLength(1)
      expect(useUiStore().toasts[0].title).toBe('T705 moved to Review')
    })
  })

  it('a failed write shows no move toast', async () => {
    ;(window.api.roadmapSetStatus as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      code: 'io'
    })
    await useRoadmapStore().setStatus('t702', 'review')
    expect(useUiStore().toasts).toHaveLength(0)
  })

  it('a change that keeps the column (a body edit) shows nothing', () => {
    changed({ repoKey: REPO, card: card('T702', 'ready', 'Renamed') })
    expect(useUiStore().toasts).toHaveLength(0)
  })

  it('Close (Review to Done) announces the move to Done', async () => {
    changed({ repoKey: REPO, card: card('T702', 'review') })
    vi.advanceTimersByTime(1500)
    useUiStore().toasts.splice(0)
    await useRoadmapStore().closeCard('t702')
    expect(useUiStore().toasts[0].title).toBe('T702 moved to Done')
  })
})
