/**
 * How linked work is going, as the board shows it (canvas links S-4, `design.md` §6 "How linked
 * work is going"): the words of a state, in the app's language, and the mark beside its glyph, a dot or a cross. The state
 * itself is the main process's to say (`main/canvas-link-status.ts`).
 */
import type { LinkState } from '../../../../main/canvas-link-status'

export interface ShownState {
  state: LinkState
  words: string
}

/** The other states' keys under `diagramPane.links.state`. A card's column has the board's name. */
const WORDS: Partial<Record<LinkState, string>> = {
  'not-on-board': 'notOnBoard',
  draft: 'draft',
  open: 'open',
  'draft-failing': 'draftFailing',
  'open-failing': 'openFailing',
  merged: 'merged',
  closed: 'closed',
  unknown: 'unknown'
}

export function linkStateWords(state: LinkState, t: (key: string) => string): string {
  const key = WORDS[state]
  return key ? t(`diagramPane.links.state.${key}`) : t(`roadmap.columns.${state}`)
}

interface Dot {
  /** The class of the dot on a chip (SVG) and in the popover's row (HTML). */
  svg: string
  html: string
  /** A ring with nothing in it: there is no work to speak of, or it is not known. */
  empty?: true
  /** A cross in the dot's place: told by shape, since a theme's accent can look like its red. */
  cross?: true
}

const full = (svg: string, html: string): Dot => ({ svg, html })
const EMPTY: Dot = { svg: 'stroke-text-4', html: 'border border-text-4 bg-surface', empty: true }

const cross = (svg: string, html: string): Dot => ({ svg, html, cross: true })
const FAILING = cross('stroke-red', 'text-red')

/**
 * The cross, drawn once for the chip and the links list, around its centre: 6 by 6 with its round
 * ends, over a wider line in the fill behind it, which keeps it clear of the glyph as a dot's ring
 * does.
 */
export const LINK_CROSS = { path: 'M-2.1-2.1L2.1 2.1M2.1-2.1L-2.1 2.1', line: 1.8, ground: 3.8 }

export const LINK_STATE_DOTS: Readonly<Record<LinkState, Dot>> = {
  backlog: full('fill-text-4', 'bg-text-4'),
  ready: full('fill-text-2', 'bg-text-2'),
  'in-progress': full('fill-accent', 'bg-accent'),
  review: full('fill-warning', 'bg-warning'),
  done: full('fill-green', 'bg-green'),
  'not-on-board': EMPTY,
  draft: full('fill-text-3', 'bg-text-3'),
  open: full('fill-green', 'bg-green'),
  'draft-failing': FAILING,
  'open-failing': FAILING,
  merged: full('fill-accent', 'bg-accent'),
  closed: cross('stroke-text-4', 'text-text-4'),
  unknown: EMPTY
}
