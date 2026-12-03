/**
 * Tabs shell S-8 (AC-30): what a folder's view tab was showing, kept while the tab lives.
 *
 * Only one folder's tabs are mounted at a time, so a trip to another folder unmounts the board, the PR stack and
 * Review while their tabs stay. Each view writes here what the operator set (filter text, scroll, selection, pan and
 * zoom, a half-written New card) and reads it back when its tab is mounted again. Keyed by the folder whose layout
 * holds the tab and the kind of view; forgotten when that tab closes. In memory only: nothing is written to disk, and a
 * window reload starts clean.
 */

import { defineStore } from 'pinia'

/** The view kinds that are tabs of their folder (`lib/view-tab-layout.ts` VIEW_TAB_KINDS). */
export type ViewMemoryKind = 'roadmap' | 'pr-stack' | 'review'

/** A New card the operator was writing. */
export interface NewCardDraft {
  kind: string
  complexity: string
  title: string
  body: string
  /** The kind the body was last seeded for, so a kind change still reseeds an untouched body. */
  seededFor: string | null
}

/** The board: its filter bar and where it was scrolled. */
export interface BoardMemory {
  search: string
  kinds: string[]
  group: string
  hideDone: boolean
  scope: string | null
  scrollX: number
  /** Each column's own scroll, by column key. */
  columnScroll: Record<string, number>
  newCard: NewCardDraft | null
}

/** The PR stack: its view of the canvas, for the repo it was showing. */
export interface PrStackMemory {
  repo: string
  /** The graph's shape the view was set on; another shape is fitted instead. */
  shape: string | null
  scale: number
  panX: number
  panY: number
  expandedId: string | null
  trayOpen: boolean
}

/** Review: what it showed, for the diff it showed it on. */
export interface ReviewMemory {
  /** The folder, head and base commits the state belongs to; another diff starts fresh. */
  subject: string
  expanded: Record<string, boolean>
  selection: unknown
  scrollTop: number
}

interface MemoryOf {
  roadmap: BoardMemory
  'pr-stack': PrStackMemory
  review: ReviewMemory
}

export const useViewMemoryStore = defineStore('viewMemory', () => {
  /** Not reactive on purpose: a view reads it once when mounted and writes it as the operator acts. */
  const memory = new Map<string, unknown>()

  const keyOf = (hostFolder: string, kind: ViewMemoryKind): string => `${hostFolder}\n${kind}`

  function recall<K extends ViewMemoryKind>(hostFolder: string, kind: K): MemoryOf[K] | null {
    return (memory.get(keyOf(hostFolder, kind)) as MemoryOf[K] | undefined) ?? null
  }

  function remember<K extends ViewMemoryKind>(
    hostFolder: string,
    kind: K,
    state: MemoryOf[K]
  ): void {
    memory.set(keyOf(hostFolder, kind), state)
  }

  /** The view's tab closed: what it showed goes with it. */
  function forget(hostFolder: string, kind: ViewMemoryKind): void {
    memory.delete(keyOf(hostFolder, kind))
  }

  return { recall, remember, forget }
})
