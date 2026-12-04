// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { createScrollKeeper } from '../src/renderer/src/lib/keep-scroll'

/**
 * Tabs shell S-11 (packet note; S-8 verifier round 2): splitting the group of a view reset the sideways scroll of the
 * Roadmap board and the scroll of Review, and maximizing and back left the board at 0. A pane or view moves as the
 * same DOM node, but a node moved in the DOM, or hidden and shown again, loses its scroll. The keeper records every
 * scrolled element of a pane or view before a placement change, while it is on screen, and puts the offsets back
 * after the change. A terminal is left alone: xterm keeps its own scrollback.
 *
 * jsdom has no layout, so scroll offsets are plain properties here, reset by hand where a browser resets them.
 */

function scrollable(): HTMLElement {
  const el = document.createElement('div')
  let top = 0
  let left = 0
  Object.defineProperty(el, 'scrollTop', {
    get: () => top,
    set: (v: number) => void (top = v),
    configurable: true
  })
  Object.defineProperty(el, 'scrollLeft', {
    get: () => left,
    set: (v: number) => void (left = v),
    configurable: true
  })
  return el
}

/** What a browser does to a node it moves or hides: its scroll goes back to 0. */
function lose(...els: HTMLElement[]): void {
  for (const el of els) {
    el.scrollTop = 0
    el.scrollLeft = 0
  }
}

let groupA: HTMLElement
let groupB: HTMLElement
let board: HTMLElement
let columns: HTMLElement
let column: HTMLElement
let review: HTMLElement
let reviewList: HTMLElement
let terminal: HTMLElement
let xtermViewport: HTMLElement

beforeEach(() => {
  document.body.innerHTML = ''
  groupA = document.createElement('section')
  groupB = document.createElement('section')
  document.body.append(groupA, groupB)
  board = document.createElement('div')
  columns = scrollable()
  column = scrollable()
  columns.append(column)
  board.append(columns)
  review = document.createElement('div')
  reviewList = scrollable()
  review.append(reviewList)
  terminal = document.createElement('div')
  const xterm = document.createElement('div')
  xterm.className = 'xterm'
  xtermViewport = scrollable()
  xterm.append(xtermViewport)
  terminal.append(xterm)
  groupA.append(board, review, terminal)
})

const roots = (): Map<string, HTMLElement> =>
  new Map([
    ['roadmap', board],
    ['review', review],
    ['term', terminal]
  ])

describe('the scroll of a view', () => {
  it('comes back after a move to another group (a split, a drag)', () => {
    const keep = createScrollKeeper()
    columns.scrollLeft = 640
    column.scrollTop = 120
    reviewList.scrollTop = 900
    keep.before(roots())
    groupB.append(board, review)
    lose(columns, column, reviewList)
    keep.after(roots())
    expect(columns.scrollLeft).toBe(640)
    expect(column.scrollTop).toBe(120)
    expect(reviewList.scrollTop).toBe(900)
  })

  it('comes back after a maximize and back, through a hidden spell', () => {
    const keep = createScrollKeeper()
    columns.scrollLeft = 300
    keep.before(roots())
    // Maximize another group: the board is hidden.
    board.style.display = 'none'
    lose(columns)
    keep.after(roots())
    // Back: before the change it is hidden, so what it shows now (0) is not taken as its scroll.
    keep.before(roots())
    board.style.display = ''
    keep.after(roots())
    expect(columns.scrollLeft).toBe(300)
  })

  it('takes a new scroll the operator made since, and leaves a terminal alone', () => {
    const keep = createScrollKeeper()
    columns.scrollLeft = 300
    xtermViewport.scrollTop = 50
    keep.before(roots())
    keep.after(roots())
    // The operator scrolls; a resize follows.
    columns.scrollLeft = 80
    keep.before(roots())
    lose(columns, xtermViewport)
    keep.after(roots())
    expect(columns.scrollLeft).toBe(80)
    expect(xtermViewport.scrollTop).toBe(0)
  })

  it('forgets a pane or view that went away', () => {
    const keep = createScrollKeeper()
    columns.scrollLeft = 300
    keep.before(roots())
    keep.after(new Map([['review', review]]))
    expect(keep.size()).toBe(1)
  })
})

describe('a scroll noted as it happens', () => {
  it('is kept even when the move lands before the record', () => {
    const keep = createScrollKeeper()
    board.setAttribute('data-tab-pane', '')
    board.dataset.paneId = 'roadmap'
    columns.scrollLeft = 410
    keep.note(columns)
    // The group re-rendered first: by `before`, the board is already out of the page.
    board.remove()
    lose(columns)
    keep.before(roots())
    groupB.append(board)
    keep.after(roots())
    expect(columns.scrollLeft).toBe(410)
  })
})
