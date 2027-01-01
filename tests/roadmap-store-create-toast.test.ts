// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useRoadmapStore } from '../src/renderer/src/stores/roadmap'
import { useUiStore } from '../src/renderer/src/stores/ui'
import type { RoadmapCard } from '../src/preload'

const FOLDER = '/home/u/repo'
const REPO = 'repo-key'

function card(id: string, column: RoadmapCard['column'] = 'backlog'): RoadmapCard {
  return { id, slug: id.toLowerCase(), title: `Title ${id}`, status: column, column } as RoadmapCard
}

type Added = (p: { repoKey: string; card: RoadmapCard; seed?: boolean }) => void

/**
 * T902: a card born on the loaded board that the operator did not create raises one
 * "card created" toast. The scan, another repo's card and the operator's own create never do.
 */
describe('card-created toast from the roadmap store', () => {
  let added: Added
  let changed: Added
  const create = vi.fn()
  const restore = vi.fn()

  beforeEach(async () => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    create.mockReset()
    restore.mockReset()
    vi.stubGlobal(
      'window',
      Object.assign(globalThis.window, {
        api: {
          roadmapLoad: vi.fn(async () => ({ repoKey: REPO, cards: [card('T700')] })),
          roadmapCreateCard: create,
          roadmapRestoreCard: restore,
          onRoadmapCardAdded: vi.fn((cb) => (added = cb)),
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

  const born = (c: RoadmapCard): void => added({ repoKey: REPO, card: c })
  const labels = (i = 0): string[] => (useUiStore().toasts[i].artActions ?? []).map((a) => a.label)

  it('announces an agent create with the art, the meta line and both buttons', () => {
    born(card('T901'))
    const { toasts } = useUiStore()
    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toMatchObject({
      kind: 'info',
      art: 'card-create',
      title: 'T901 added to Backlog',
      description: 'Title T901',
      artMeta: 'T901 · Backlog'
    })
    expect(labels()).toEqual(['Open card', 'Open board'])
    expect(toasts[0].artActions?.map((a) => [a.variant, a.icon])).toEqual([
      ['soft', 'card'],
      ['ghost', 'board']
    ])
  })

  it('never announces the scan, another repo, a data-dir re-push or a plain change', () => {
    born(card('T700')) // already loaded
    added({ repoKey: 'other-repo', card: card('T901') })
    added({ repoKey: REPO, card: card('T902'), seed: true })
    changed({ repoKey: REPO, card: card('T903') })
    expect(useUiStore().toasts).toHaveLength(0)
  })

  it('never announces the operator create, even when the watcher answers first', async () => {
    let finish!: (v: unknown) => void
    create.mockReturnValue(new Promise((r) => (finish = r)))
    const roadmap = useRoadmapStore()
    const pending = roadmap.createCard({ title: 't', kind: 'bug', complexity: 'small', body: '' })
    born(card('T901')) // the watcher, before the IPC answer
    born(card('T950')) // an agent's card born meanwhile
    expect(useUiStore().toasts).toHaveLength(0)
    finish({ ok: true, slug: 't901', card: card('T901') })
    await pending
    const { toasts } = useUiStore()
    expect(toasts).toHaveLength(1)
    expect(toasts[0].title).toBe('T950 added to Backlog')
    born(card('T901')) // a late echo of the operator's card
    expect(toasts).toHaveLength(1)
  })

  it('announces what waited when the operator create fails', async () => {
    create.mockImplementation(async () => {
      born(card('T950'))
      return { ok: false, code: 'write-failed' }
    })
    await useRoadmapStore().createCard({ title: 't', kind: 'bug', complexity: 'small', body: '' })
    expect(useUiStore().toasts[0].title).toBe('T950 added to Backlog')
  })

  it('never announces the operator archive Undo', async () => {
    restore.mockImplementation(async () => {
      born(card('T901'))
      return { ok: true, card: card('T901') }
    })
    await useRoadmapStore().restoreCard('t901')
    expect(useUiStore().toasts).toHaveLength(0)
  })

  it('grows one toast in place for a batch, with Open board only', () => {
    born(card('T902'))
    const ui = useUiStore()
    const id = ui.toasts[0].id
    born(card('T903'))
    born(card('T904'))
    expect(ui.toasts).toHaveLength(1)
    expect(ui.toasts[0]).toMatchObject({
      id,
      title: '3 cards added to Backlog',
      description: 'T902, T903, T904',
      artMeta: 'Backlog'
    })
    expect(labels()).toEqual(['Open board'])
    born(card('T905'))
    born(card('T906', 'review'))
    born(card('T907'))
    expect(ui.toasts[0]).toMatchObject({
      title: '6 cards added',
      description: 'T902, T903, T904, T905 and 2 more',
      artMeta: 'Backlog, Review'
    })
  })

  it('keeps a create and a move in two toasts', () => {
    born(card('T901'))
    changed({ repoKey: REPO, card: card('T700', 'review') })
    const { toasts } = useUiStore()
    expect(toasts.map((t) => t.art)).toEqual(['card-create', 'card-move'])
    expect(toasts[1].artMeta).toBe('T700 · Review')
    expect(labels(1)).toEqual(['Open card', 'Open board'])
  })

  it('says that a card asked for is not on the board it was asked of', () => {
    const ui = useUiStore()
    vi.spyOn(ui, 'openRoadmap').mockImplementation(() => {})
    const roadmap = useRoadmapStore()
    roadmap.openCard(FOLDER, 'gone', 'T999')
    expect(roadmap.takeCardRequest(FOLDER)).toBeNull()
    expect(ui.toasts.map((t) => [t.kind, t.title])).toEqual([
      ['warning', 'T999 is not on the board any more.']
    ])
    expect(roadmap.cardRequest).toBeNull()
  })

  it('Open board opens the board of the toast folder; Open card also asks for its dossier', () => {
    const ui = useUiStore()
    const openRoadmap = vi.spyOn(ui, 'openRoadmap').mockImplementation(() => {})
    const roadmap = useRoadmapStore()
    born(card('T901'))
    ui.toasts[0].artActions![1].handler()
    expect(openRoadmap).toHaveBeenLastCalledWith(FOLDER, 'repo')
    expect(roadmap.cardRequest).toBeNull()
    ui.toasts[0].artActions![0].handler()
    expect(openRoadmap).toHaveBeenCalledTimes(2)
    expect(roadmap.takeCardRequest('/home/u/other')).toBeNull()
    expect(roadmap.takeCardRequest(FOLDER)).toBe('t901')
    expect(roadmap.takeCardRequest(FOLDER)).toBeNull()
  })
})
