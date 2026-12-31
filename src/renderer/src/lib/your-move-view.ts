/**
 * Your move: the queue's view model (design.md §6 "RETURN HERE in Your move mode Live").
 *
 * Pure: it decides which cards the queue lists, in what order, and which buttons each one
 * offers. It renders nothing and calls nothing; `YourMoveCard.vue` and the store act on the
 * {@link CardAction}s it returns. Every `label` that reaches a button is model-written text and
 * is only ever shown through text interpolation.
 */

import type { CardView, NeedsPointer } from '../../../main/your-move/core'

export type AnswerRequest =
  | { kind: 'option'; index: number }
  | { kind: 'go' | 'no-go'; label: string }
  | { kind: 'done' | 'looks-right' }

export type CardAction =
  | { type: 'answer'; request: AnswerRequest }
  | { type: 'open-session' }
  | { type: 'open-link'; url: string }
  | { type: 'open-mission'; missionId: string }
  | { type: 'looks-wrong' }
  /** The old watchdogs offer (Automations phase 2, S-5): open the review over the Scheduler. */
  | { type: 'review-watchdogs' }
  /** The old watchdogs offer: keep them, which removes nothing and answers the offer. */
  | { type: 'keep-watchdogs' }
  /** An Automations Needs you row (P4 S-5): the button that solves it, as the row's own. */
  | { type: 'needs-act'; needs: NeedsPointer }

export interface CardButton {
  id: string
  /** Text the card carries (an option): shown as is. */
  label?: string
  /** An i18n key for a fixed button. */
  labelKey?: string
  recommended?: boolean
  action: CardAction
}

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const pad = (n: number): string => String(n).padStart(2, '0')

/**
 * `00m 05s` in the first minute, then minutes only: `02m`, `1h 02m`, `2d 03h 04m`. A clock past
 * its first minute keeps one text for a whole minute, so a queue of old cards writes nothing to
 * the page on most seconds (BUG-271).
 */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms))
  const days = Math.floor(total / DAY)
  const hours = Math.floor((total % DAY) / HOUR)
  const minutes = Math.floor((total % HOUR) / MINUTE)
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(minutes)}m`
  if (hours > 0) return `${hours}h ${pad(minutes)}m`
  if (minutes > 0) return `${pad(minutes)}m`
  return `00m ${pad(Math.floor(total / SECOND))}s`
}

/** Oldest `openedAt` first; a new array, the input is never reordered. */
export function sortOldestFirst(cards: readonly CardView[]): CardView[] {
  return cards.slice().sort((a, b) => a.openedAt - b.openedAt)
}

/** What the queue lists: open cards of the `live` lane, oldest first. */
export function queueCards(cards: readonly CardView[]): CardView[] {
  return sortOldestFirst(cards.filter((c) => c.closedAt === undefined && c.lane === 'live'))
}

/** How many cards the queue renders at a time: its cost must not grow with the open count (BUG-271). */
export const QUEUE_PAGE = 25

export interface QueuePage {
  /** The first `shown` cards of the queue, in the queue's order. */
  cards: CardView[]
  /** How many open cards are not rendered. */
  hidden: number
  /** What the next "more" click adds: a full page, or what is left; 0 when nothing is hidden. */
  next: number
}

/** The rendered part of the queue: its first `shown` cards, and what the "more" button offers. */
export function pageOfQueue(queue: readonly CardView[], shown: number): QueuePage {
  const cards = queue.slice(0, Math.max(0, shown))
  const hidden = queue.length - cards.length
  return { cards, hidden, next: Math.min(QUEUE_PAGE, hidden) }
}

/** A row's age: its largest unit only (`8d`, `3h`, `47m`); the full clock is the row's tooltip. */
export function formatAge(ms: number): string {
  const total = Math.max(0, Math.floor(ms))
  if (total >= DAY) return `${Math.floor(total / DAY)}d`
  if (total >= HOUR) return `${Math.floor(total / HOUR)}h`
  return `${Math.floor(total / MINUTE)}m`
}

// ---- Return here by session (design.md §6 "RETURN HERE in Your move mode Live") -------------

/** How many session rows the panel renders at a time (spec AC-17). */
export const SESSION_PAGE = 50

/**
 * The group of the cards that have no session (`automations`, `watchdogs`: their `sessionId` is
 * empty). Never a session id, and never empty: the panel reads it back from `data-ym-key`.
 */
export const SESSIONLESS_KEY = 'no-session'

/** One session of the queue: its open live cards, oldest first. */
export interface SessionGroup {
  sessionId: string
  cards: CardView[]
}

/**
 * The queue grouped by session. `queue` is oldest first ({@link queueCards}), so a session's
 * place is its oldest card's and its cards stay oldest first; every card lands in one group.
 * The cards with no session share the group {@link SESSIONLESS_KEY}.
 */
export function groupBySession(queue: readonly CardView[]): SessionGroup[] {
  const byId = new Map<string, SessionGroup>()
  for (const c of queue) {
    const key = c.sessionId || SESSIONLESS_KEY
    let g = byId.get(key)
    if (!g) byId.set(key, (g = { sessionId: key, cards: [] }))
    g.cards.push(c)
  }
  return [...byId.values()]
}

/** The order the panel opened with: sessions, and the cards of each, by id. */
export interface HeldOrder {
  sessions: string[]
  cards: Record<string, string[]>
}

export function orderOf(groups: readonly SessionGroup[]): HeldOrder {
  const cards: Record<string, string[]> = {}
  for (const g of groups) cards[g.sessionId] = g.cards.map((c) => c.id)
  return { sessions: groups.map((g) => g.sessionId), cards }
}

/** `items` in the order of `held`; what `held` does not know joins at the end, in its own order. */
function byHeld<T>(
  items: readonly T[],
  held: readonly string[] | undefined,
  id: (t: T) => string
): T[] {
  if (!held || held.length === 0) return items.slice()
  const at = new Map(held.map((k, i) => [k, i]))
  const known = items.filter((t) => at.has(id(t)))
  known.sort((a, b) => at.get(id(a))! - at.get(id(b))!)
  return known.concat(items.filter((t) => !at.has(id(t))))
}

/**
 * Groups in the held order, so nothing moves while the panel is open (spec AC-15): a session or a
 * card that arrives joins at the end. `null` is the natural order, oldest first.
 */
export function inHeldOrder(
  groups: readonly SessionGroup[],
  held: HeldOrder | null
): SessionGroup[] {
  if (!held) return groups.slice()
  return byHeld(groups, held.sessions, (g) => g.sessionId).map((g) => ({
    sessionId: g.sessionId,
    cards: byHeld(g.cards, held.cards[g.sessionId], (c) => c.id)
  }))
}

/** A card as the panel shows it: `gone` once it left the queue while the panel held it. */
export interface ShownCard {
  card: CardView
  gone: boolean
}

export interface ShownSession {
  sessionId: string
  cards: ShownCard[]
  /** How many open cards the session has: the drawn ones still open, plus `waiting`. */
  left: number
  /** Open cards that arrived for this OPEN session while held: counted, not drawn yet. */
  waiting: number
}

/**
 * What the panel draws. While `hold` (the pointer or the keyboard focus is in the panel), a card
 * that left the queue stays where it was, marked `gone`, so no row moves under the operator
 * (spec AC-14). A new session joins at the end at once: nothing is below it. A new card joins at
 * the end of a closed session at once (a closed session draws no card row), but for a session in
 * `open` it waits, counted in `left`, until the hold ends: drawn, it would push every row below
 * (delta 1 B). Without `hold` it is `live` as is.
 */
export function shownSessions(
  live: readonly SessionGroup[],
  prev: readonly ShownSession[],
  hold: boolean,
  open: ReadonlySet<string> = new Set()
): ShownSession[] {
  const fresh = (g: SessionGroup): ShownSession => ({
    sessionId: g.sessionId,
    cards: g.cards.map((card) => ({ card, gone: false })),
    left: g.cards.length,
    waiting: 0
  })
  if (!hold || prev.length === 0) return live.map(fresh)
  const liveById = new Map(live.map((g) => [g.sessionId, g]))
  const out: ShownSession[] = prev.map((p) => {
    const g = liveById.get(p.sessionId)
    const byId = new Map((g?.cards ?? []).map((c) => [c.id, c]))
    const cards: ShownCard[] = p.cards.map((s) => {
      const now = byId.get(s.card.id)
      return now ? { card: now, gone: false } : { card: s.card, gone: true }
    })
    const had = new Set(p.cards.map((s) => s.card.id))
    const arrived = (g?.cards ?? []).filter((c) => !had.has(c.id))
    const waits = open.has(p.sessionId)
    if (!waits) for (const c of arrived) cards.push({ card: c, gone: false })
    const waiting = waits ? arrived.length : 0
    return {
      sessionId: p.sessionId,
      cards,
      left: cards.filter((c) => !c.gone).length + waiting,
      waiting
    }
  })
  const had = new Set(prev.map((p) => p.sessionId))
  for (const g of live) if (!had.has(g.sessionId)) out.push(fresh(g))
  return out
}

/** The walk key of a session's "Show N more" cards button (a stop of the arrow walk, delta 1 D). */
export const moreKeyOf = (sessionId: string): string => `more:${sessionId}`
/** The walk key of the panel's "Show N more" sessions button. */
export const MORE_SESSIONS_KEY = 'more:sessions'
export const isMoreKey = (key: string): boolean => key.startsWith('more:')

/** Where keyboard focus goes after a card is dealt with: a row key (a session or a card id), or the dock head. */
export type FocusTarget = { row: string } | 'head'

/** A shown card's row key: the session row for the session's first card, its own row otherwise. */
export function rowKeyOf(s: ShownSession, cardId: string): string {
  return s.cards[0]?.card.id === cardId ? s.sessionId : cardId
}

/**
 * After `cardId` is dealt with: the session's next open card, then the session itself while a
 * card waits for it, then the next session that still has one (then the ones before it, nearest first), then the dock head (spec AC-16).
 */
export function nextFocusAfter(shown: readonly ShownSession[], cardId: string): FocusTarget {
  const at = shown.findIndex((s) => s.cards.some((c) => c.card.id === cardId))
  if (at < 0) return 'head'
  const s = shown[at]
  const i = s.cards.findIndex((c) => c.card.id === cardId)
  const next = s.cards
    .slice(i + 1)
    .concat(s.cards.slice(0, i))
    .find((c) => !c.gone && c.card.id !== cardId)
  if (next) return { row: rowKeyOf(s, next.card.id) }
  // A card waits for this session (delta 1 B): stay on it, closing and opening it draws the card.
  if (s.waiting > 0) return { row: s.sessionId }
  const other = shown
    .slice(at + 1)
    .concat(shown.slice(0, at).reverse())
    .find((x) => x.waiting > 0 || x.cards.some((c) => !c.gone && c.card.id !== cardId))
  return other ? { row: other.sessionId } : 'head'
}

/** A system card renders its own key; the English `ask` stays the fallback for an unknown one. */
export function askText(
  card: CardView,
  t: (key: string, params: Record<string, string>, plural: number) => string,
  te: (key: string) => boolean
): string {
  const k = card.askKey
  if (!k || !te(k.key)) return card.ask
  const n = Number(k.params?.n)
  return t(k.key, k.params ?? {}, Number.isFinite(n) ? n : 1)
}

/** A model-written link is only ever followed when it is a plain http(s) URL. */
export function safeHttpUrl(link: string | undefined): string | null {
  if (!link) return null
  try {
    const u = new URL(link)
    return u.protocol === 'http:' || u.protocol === 'https:' ? link : null
  } catch {
    return null
  }
}

const OPEN_SESSION: CardButton = {
  id: 'open-session',
  labelKey: 'yourMove.buttons.openSession',
  action: { type: 'open-session' }
}

const fixed = (id: string, labelKey: string, action: CardAction): CardButton => ({
  id,
  labelKey,
  action
})

/** The answer buttons of a judge or verb card, before Open session. */
function answerButtons(card: CardView): CardButton[] {
  switch (card.kind) {
    case 'decide': {
      const options = card.options ?? []
      const buttons: CardButton[] = options.map((label, index) => ({
        id: `option-${index}`,
        label,
        recommended: label === card.recommended,
        // An option the PTY must not be typed (a slash command, escape bytes) only opens the session.
        action:
          card.optionDeliverable[index] === true
            ? { type: 'answer', request: { kind: 'option', index } }
            : { type: 'open-session' }
      }))
      const at = buttons.findIndex((b) => b.recommended)
      if (at > 0) buttons.unshift(...buttons.splice(at, 1))
      return buttons
    }
    case 'go_no_go':
      return [
        fixed('go', 'yourMove.buttons.go', {
          type: 'answer',
          request: { kind: 'go', label: 'Go' }
        }),
        fixed('no-go', 'yourMove.buttons.noGo', {
          type: 'answer',
          request: { kind: 'no-go', label: 'No-go' }
        })
      ]
    case 'do':
      return [fixed('done', 'yourMove.buttons.done', { type: 'answer', request: { kind: 'done' } })]
    case 'check':
      return [
        fixed('looks-right', 'yourMove.buttons.looksRight', {
          type: 'answer',
          request: { kind: 'looks-right' }
        }),
        fixed('looks-wrong', 'yourMove.buttons.somethingWrong', { type: 'looks-wrong' })
      ]
    case 'provide':
      // A secret never passes through a card.
      return []
  }
}

/** The label of each action an `automations` card can carry: the Needs you row's own words. */
const NEEDS_LABEL: Record<NeedsPointer['action'], string> = {
  copyCommand: 'automations.needs.copyCommand',
  tryAgain: 'automations.needs.tryAgain',
  chooseFolder: 'automations.needs.chooseFolder',
  removeUnmigrated: 'automations.needs.remove',
  runAll: 'automations.needs.runAll',
  onlyNewest: 'automations.needs.onlyNewest',
  answer: 'automations.needs.answer',
  reviewPrompt: 'automations.needs.review',
  extend: 'automations.worker.more',
  confirmNo: 'automations.needs.confirmNo',
  confirmYes: 'automations.needs.confirmYes'
}

/**
 * The buttons of one card, in display order. Open session is there for every card that has a
 * session. A card from a mission points at the mission; a death, judge-failure or human-gate card
 * has nothing to answer.
 */
export function buttonsFor(card: CardView): CardButton[] {
  if (card.source === 'automations') {
    // A Needs you row of the Automations takeover has no session of its own: its one button is the
    // row's solving action, and pressing it acts on the cause (spec §Needs you, AC-13). A worker's
    // question or approval names the session it is answered in.
    const needs = card.needs
    if (!needs || !(needs.action in NEEDS_LABEL)) return []
    // P5 S-5: a row with several answers (many-events) shows each, its solving one last.
    const others = (needs.also ?? []).filter((a) => a in NEEDS_LABEL)
    if (others.length === 0) {
      return [fixed('needs-act', NEEDS_LABEL[needs.action], { type: 'needs-act', needs })]
    }
    const { also: _also, ...rest } = needs
    void _also
    return [...others, needs.action].map((action) =>
      fixed(`needs-act-${action}`, NEEDS_LABEL[action], {
        type: 'needs-act',
        needs: { ...rest, action }
      })
    )
  }
  if (card.source === 'watchdogs') {
    // The offer has no session to open: Keep them, or Review in the dialog over the Scheduler.
    return [
      fixed('keep-watchdogs', 'automations.update.keep', { type: 'keep-watchdogs' }),
      fixed('review-watchdogs', 'automations.update.review', { type: 'review-watchdogs' })
    ]
  }
  if (card.source === 'mission') {
    const buttons = [OPEN_SESSION]
    if (card.mission) {
      buttons.push(
        fixed('open-mission', 'yourMove.buttons.openMission', {
          type: 'open-mission',
          missionId: card.mission.missionId
        })
      )
    }
    return buttons
  }
  if (card.source !== 'judge' && card.source !== 'verb') return [OPEN_SESSION]

  const buttons: CardButton[] = []
  const url = card.kind === 'do' ? safeHttpUrl(card.link) : null
  if (url) buttons.push(fixed('open-link', 'yourMove.buttons.openLink', { type: 'open-link', url }))
  if (card.answerable) buttons.push(...answerButtons(card))
  buttons.push(OPEN_SESSION)
  return buttons
}
