/**
 * Your move: card state (pure core).
 *
 * A card is one item only the operator can unblock. Every function here is a pure
 * reducer over {@link YourMoveState}: it returns a new state and never mutates its input,
 * so the store can commit-then-swap and a failed write leaves memory untouched.
 *
 * No `node:` import on purpose: this file runs in the plain `node` vitest env and in any
 * future renderer view alike.
 */

import type { MissionYouItem } from '../mcp/tool-handlers'

export const CARD_KINDS = ['decide', 'go_no_go', 'provide', 'do', 'check'] as const
export type CardKind = (typeof CARD_KINDS)[number]
export type CardSource =
  | 'judge'
  | 'verb'
  | 'mission'
  | 'human-gate'
  | 'death'
  | 'judge-failure'
  /** The one offer to review old delivery watchdogs (`source-watchdogs.ts`); it has no session. */
  | 'watchdogs'
  /** A Needs you row of the Automations takeover (`source-automations.ts`); it has no session. */
  | 'automations'
/** Which stream of inspections filed the card: what the queue may show is decided per lane. */
export type CardLane = 'live' | 'observe' | 'mid-turn'
/** The one setting: Off judges nothing, Observe stores cards for the debug view, Live feeds the queue. */
export type YourMoveMode = 'off' | 'observe' | 'live'
export type CloseReason =
  | 'answered'
  | 'judge'
  | 'not-for-me'
  | 'already-handled'
  | 'source-resolved'
  /** A newer judged turn of the same session replaced it (BUG-308). */
  | 'superseded'
  /** No activity for {@link EXPIRE_AFTER_DAYS} days (BUG-308). */
  | 'expired'
  | 'archived'
  | 'folder-removed'
  /** Opened before the moment Your move was switched on or started fresh (T848). */
  | 'fresh-start'
export type DeliveryFailure = 'wake-timeout' | 'process-gone' | 'not-confirmed' | 'refused'

export interface CardDelivery {
  state: 'queued' | 'sent' | 'failed'
  text: string
  at: number
  failure?: DeliveryFailure
}

export interface NeedsPointer {
  rowId: string
  action:
    | 'copyCommand'
    | 'tryAgain'
    | 'chooseFolder'
    | 'removeUnmigrated'
    | 'runAll'
    | 'onlyNewest'
    /** A worker's row (Automations P6): `answer` and `reviewPrompt` open its session. */
    | 'answer'
    | 'reviewPrompt'
    | 'extend'
    | 'confirmNo'
    | 'confirmYes'
  /**
   * P5 S-5: the row's other answers, shown before `action` (the many-events row's Run all). Absent
   * when the row has one.
   */
  also?: Array<NeedsPointer['action']>
  /** Copy command only: the command that signs in again. */
  command?: string
  /** Choose folder only: the folder that is missing. */
  folder?: string
  /** A worker's question or approval only: the session it is answered in. */
  sessionId?: string
}

export interface MissionPointer {
  missionId: string
  root: string
  item: MissionYouItem
}

export interface YourMoveCard {
  id: string
  sessionId: string
  folder: string
  kind: CardKind
  ask: string
  /** System cards render their text through `$t`; `ask` keeps the English fallback. */
  askKey?: { key: string; params: Record<string, string> }
  context?: string
  blocks?: string
  options?: string[]
  recommended?: string
  link?: string
  confidence?: 'high' | 'low'
  evidence?: string
  source: CardSource
  sourceKey?: string
  lane: CardLane
  mission?: MissionPointer
  /** An `automations` card: the Needs you row it stands for, and the button that solves it. */
  needs?: NeedsPointer
  openedAt: number
  updatedAt: number
  closedAt?: number
  closedBy?: CloseReason
  delivery?: CardDelivery
  cue?: { lastCuedAt: number; nudges: number }
}

/** What the renderer is handed for one card: the card plus what the queue may offer on it. */
export type CardView = YourMoveCard & { answerable: boolean; optionDeliverable: boolean[] }

export interface SessionCursor {
  /** Where the live (Stop-driven) inspection reads from. Unset until a Stop or a first sight sets it. */
  offset?: number
  /** Where the hidden mid-turn inspection reads from. */
  shadowOffset?: number
  lastInspectedAt: number
}

export interface YourMoveState {
  version: 1
  cards: YourMoveCard[]
  cursors: Record<string, SessionCursor>
}

export interface JudgeNew {
  kind: CardKind
  ask: string
  context?: string
  blocks?: string
  options?: string[]
  recommended?: string
  link?: string
  confidence?: 'high' | 'low'
  evidence?: string
}

export interface Verdict {
  new: JudgeNew[]
  /** Gate v1 sends bare ids: a judge update bumps `updatedAt` and keeps `ask`, unless one is given. */
  update: { id: string; ask?: string }[]
  close: string[]
}

export interface StructuredDraft extends Omit<JudgeNew, 'confidence' | 'evidence'> {
  sessionId: string
  folder: string
  source: CardSource
  sourceKey: string
  lane: CardLane
  askKey?: YourMoveCard['askKey']
  mission?: MissionPointer
  needs?: NeedsPointer
  /**
   * When the source itself last changed (a mission record's own change time). It is the only way
   * re-filing an unchanged draft moves the card's clock: the pass that re-files it is not activity.
   */
  activityAt?: number
}

const DAY_MS = 86_400_000
/** A live card with no activity for this long closes as expired (BUG-308). */
export const EXPIRE_AFTER_DAYS = 7
export const EXPIRE_AFTER_MS = EXPIRE_AFTER_DAYS * DAY_MS
/** How long a closed card is kept for undo and audit; the store never grows past open + this. */
export const CLOSED_WINDOW_DAYS = 7
const PRUNE_AFTER_MS = CLOSED_WINDOW_DAYS * DAY_MS
const MAX_CLOSED = 1000

export function emptyState(): YourMoveState {
  return { version: 1, cards: [], cursors: {} }
}

const isOpen = (c: YourMoveCard): boolean => c.closedAt === undefined

/** Sources the judge sees and may update or close; the rest are pointers owned by their source. */
const isJudgeOwned = (c: YourMoveCard): boolean => c.source === 'judge' || c.source === 'verb'

/** The open cards the judge is shown for one session and lane. */
export function openCardsFor(s: YourMoveState, sessionId: string, lane: CardLane): YourMoveCard[] {
  return s.cards.filter(
    (c) => isOpen(c) && c.sessionId === sessionId && c.lane === lane && isJudgeOwned(c)
  )
}

/** Model text is untrusted: only plain http(s) links survive. */
function safeLink(link: string | undefined): string | undefined {
  if (!link) return undefined
  try {
    const u = new URL(link)
    return u.protocol === 'http:' || u.protocol === 'https:' ? link : undefined
  } catch {
    return undefined
  }
}

function cleanOptions(options: string[] | undefined): string[] | undefined {
  if (!options) return undefined
  const out = options.filter((o) => typeof o === 'string' && o.trim().length > 0)
  return out.length > 0 ? out : undefined
}

function fromJudgeNew(
  n: JudgeNew,
  id: string,
  input: { sessionId: string; folder: string; lane: CardLane; now: number }
): YourMoveCard {
  const options = cleanOptions(n.options)
  return {
    id,
    sessionId: input.sessionId,
    folder: input.folder,
    kind: n.kind,
    ask: n.ask.trim(),
    context: n.context?.trim() || undefined,
    blocks: n.blocks?.trim() || undefined,
    options,
    recommended:
      options && n.recommended && options.includes(n.recommended) ? n.recommended : undefined,
    link: safeLink(n.link),
    confidence: n.confidence,
    evidence: n.evidence,
    source: 'judge',
    lane: input.lane,
    openedAt: input.now,
    updatedAt: input.now
  }
}

/**
 * Fold one judge verdict into the state.
 *
 * `update` refreshes `ask` and `updatedAt` only: `openedAt` is the operator's clock and never
 * moves. `close` is honoured only when the segment held an `[OPERATOR]` entry: a model
 * alone can never decide the operator dealt with something. `newIds` are minted by the
 * caller so a re-fold of the same verdict (a multi-part run committed again) reuses them,
 * and a card already present under that id, closed by the operator meanwhile, stays closed.
 */
export function applyVerdict(
  s: YourMoveState,
  input: {
    sessionId: string
    folder: string
    verdict: Verdict
    newIds: string[]
    hasOperatorEntry: boolean
    lane: CardLane
    now: number
  }
): YourMoveState {
  const { sessionId, verdict, now } = input
  const updates = new Map(verdict.update.map((u) => [u.id, u.ask]))
  const closes = new Set(input.hasOperatorEntry ? verdict.close : [])
  const cards = s.cards.map((c) => {
    if (!isOpen(c) || c.sessionId !== sessionId || !isJudgeOwned(c)) return c
    if (closes.has(c.id)) return { ...c, closedAt: now, closedBy: 'judge' as const }
    if (!updates.has(c.id)) return c
    const ask = updates.get(c.id)?.trim()
    return { ...c, ask: ask ? ask : c.ask, updatedAt: now }
  })
  const known = new Set(cards.map((c) => c.id))
  verdict.new.forEach((n, i) => {
    const id = input.newIds[i]
    if (!id || known.has(id)) return
    if (!CARD_KINDS.includes(n.kind) || typeof n.ask !== 'string' || n.ask.trim() === '') return
    known.add(id)
    cards.push(fromJudgeNew(n, id, input))
  })
  return { ...s, cards }
}

/**
 * Move one cursor field. A session never seen before starts both fields at `to` when the live
 * cursor moves first, but a mid-turn first sight sets only the shadow cursor: with no live
 * offset the Stop that follows reads the recent tail instead of nothing.
 */
export function advanceCursor(
  s: YourMoveState,
  sessionId: string,
  field: 'offset' | 'shadowOffset',
  to: number,
  now: number
): YourMoveState {
  const prev = s.cursors[sessionId]
  const base: Partial<SessionCursor> = prev ?? (field === 'offset' ? { offset: to } : {})
  const next: SessionCursor = { ...base, [field]: to, lastInspectedAt: now }
  return { ...s, cursors: { ...s.cursors, [sessionId]: next } }
}

/**
 * After a live inspection judged up to `to`, the shadow cursor follows it: a long turn must read
 * only the text since that Stop, not every turn already judged. Never backward, and a session
 * with no cursor gains none.
 */
export function followLive(s: YourMoveState, sessionId: string, to: number): YourMoveState {
  const prev = s.cursors[sessionId]
  if (!prev) return s
  return {
    ...s,
    cursors: {
      ...s.cursors,
      [sessionId]: { ...prev, shadowOffset: Math.max(prev.shadowOffset ?? 0, to) }
    }
  }
}

export function closeCard(
  s: YourMoveState,
  cardId: string,
  reason: CloseReason,
  now: number
): YourMoveState {
  return closeWhere(s, (c) => c.id === cardId, reason, now)
}

/**
 * A judged turn the operator typed in replaces what the earlier ones of its session left
 * (BUG-308): the open judge cards close except the ones this turn filed or restated (`keep`).
 * With `before`, only cards last filed before that moment close: a card newer than the
 * operator's last words is still unanswered.
 */
export function supersedeJudgeCards(
  s: YourMoveState,
  sessionId: string,
  keep: ReadonlySet<string>,
  now: number,
  before = Infinity
): YourMoveState {
  return closeWhere(
    s,
    (c) =>
      c.source === 'judge' && c.sessionId === sessionId && !keep.has(c.id) && c.updatedAt < before,
    'superseded',
    now
  )
}

/** Each session's newest batch of judge cards: a hidden mid-turn look never sets it. */
function newestBatches(s: YourMoveState): Map<string, number> {
  const newest = new Map<string, number>()
  for (const c of s.cards) {
    if (!isOpen(c) || c.source !== 'judge' || c.lane === 'mid-turn') continue
    if (c.updatedAt > (newest.get(c.sessionId) ?? 0)) newest.set(c.sessionId, c.updatedAt)
  }
  return newest
}

const isOlderTurn = (c: YourMoveCard, newest: ReadonlyMap<string, number>): boolean =>
  c.source === 'judge' && c.updatedAt < (newest.get(c.sessionId) ?? 0)

/** The sessions holding a judge card from an earlier turn: the only ones worth a transcript read. */
export function sessionsWithOlderTurns(s: YourMoveState): string[] {
  const newest = newestBatches(s)
  return [
    ...new Set(s.cards.filter((c) => isOpen(c) && isOlderTurn(c, newest)).map((c) => c.sessionId))
  ]
}

/**
 * The same rule for cards already on disk. A turn leaves its cards with one `updatedAt` (filed
 * and restated alike). A card older than its session's newest batch closes only when the operator
 * typed after it (`repliedAt`); a session with no known reply keeps everything.
 */
export function supersedeOlderTurns(
  s: YourMoveState,
  repliedAt: ReadonlyMap<string, number>,
  now: number
): YourMoveState {
  const newest = newestBatches(s)
  return closeWhere(
    s,
    (c) => isOlderTurn(c, newest) && c.updatedAt < (repliedAt.get(c.sessionId) ?? -Infinity),
    'superseded',
    now
  )
}

/**
 * Live cards with no activity for {@link EXPIRE_AFTER_DAYS} days close; history keeps them. A
 * mission card is not judged by its own clock: its activity is the mission record's, which only
 * the mission source reads (`source-mission.ts` closes the card of a stale mission).
 */
export function expireStale(s: YourMoveState, now: number): YourMoveState {
  return closeWhere(
    s,
    (c) =>
      c.lane === 'live' &&
      c.source !== 'mission' &&
      // An automations card stands while its row does: only its source closes it.
      c.source !== 'automations' &&
      now - c.updatedAt > EXPIRE_AFTER_MS,
    'expired',
    now
  )
}

export function closeCards(
  s: YourMoveState,
  ids: ReadonlySet<string>,
  reason: CloseReason,
  now: number
): YourMoveState {
  return closeWhere(s, (c) => ids.has(c.id), reason, now)
}

/**
 * The sources a cutoff closes. A mission or human-gate card states something owed right now and
 * comes back from its source if it closed, so it is never cut.
 */
const CUT_SOURCES: ReadonlySet<CardSource> = new Set(['judge', 'verb', 'death', 'judge-failure'])

const isCut = (c: YourMoveCard, since: number): boolean =>
  isOpen(c) && CUT_SOURCES.has(c.source) && c.openedAt <= since

/**
 * Close, in every lane, the open cards of the cut sources opened before `since` (T848). The
 * millisecond of the cutoff itself counts as before: a judge run takes seconds, so a card filed in
 * that millisecond comes from a run that started before it.
 */
export function closeBeforeCutoff(s: YourMoveState, since: number, now: number): YourMoveState {
  return closeWhere(s, (c) => isCut(c, since), 'fresh-start', now)
}

/** What a cutoff at `since` would close, the sessions those cards come from, and what stays. */
export function freshCounts(
  s: YourMoveState,
  since: number
): { close: number; sessions: number; keep: number } {
  let close = 0
  let keep = 0
  const sessions = new Set<string>()
  for (const c of s.cards) {
    if (isCut(c, since)) {
      close++
      sessions.add(c.sessionId)
    } else if (isOpen(c) && !CUT_SOURCES.has(c.source)) {
      keep++
    }
  }
  return { close, sessions: sessions.size, keep }
}

function closeWhere(
  s: YourMoveState,
  pick: (c: YourMoveCard) => boolean,
  reason: CloseReason,
  now: number
): YourMoveState {
  let changed = false
  const cards = s.cards.map((c) => {
    if (!isOpen(c) || !pick(c)) return c
    changed = true
    return { ...c, closedAt: now, closedBy: reason }
  })
  return changed ? { ...s, cards } : s
}

function draftToCard(d: StructuredDraft, id: string, now: number): YourMoveCard {
  const options = cleanOptions(d.options)
  return {
    id,
    sessionId: d.sessionId,
    folder: d.folder,
    kind: d.kind,
    ask: d.ask,
    askKey: d.askKey,
    context: d.context,
    blocks: d.blocks,
    options,
    recommended:
      options && d.recommended && options.includes(d.recommended) ? d.recommended : undefined,
    link: safeLink(d.link),
    source: d.source,
    sourceKey: d.sourceKey,
    lane: d.lane,
    mission: d.mission,
    ...(d.needs ? { needs: d.needs } : {}),
    openedAt: now,
    updatedAt: now
  }
}

/** Whether two cards say the same thing to the operator. */
function sameContent(a: YourMoveCard, b: YourMoveCard): boolean {
  const said = (c: YourMoveCard): string =>
    JSON.stringify([
      c.kind,
      c.ask,
      c.askKey ?? null,
      c.context ?? null,
      c.blocks ?? null,
      c.options ?? null,
      c.recommended ?? null,
      c.link ?? null
    ])
  return said(a) === said(b)
}

/**
 * The open card `prev` as `draft` says it now: same id, same `openedAt`. `updatedAt` moves only
 * when the card says something else, when the filing is a real event (`touch`), or when the
 * source itself changed since: re-filing an unchanged card must not keep it alive forever.
 */
export function refreshCard(
  prev: YourMoveCard,
  draft: StructuredDraft,
  now: number,
  touch = false
): YourMoveCard {
  const fresh = draftToCard(draft, prev.id, prev.openedAt)
  const moved = touch || !sameContent(prev, fresh)
  return {
    ...prev,
    ...fresh,
    openedAt: prev.openedAt,
    updatedAt: moved ? now : Math.max(prev.updatedAt, Math.min(draft.activityAt ?? 0, now)),
    delivery: prev.delivery,
    cue: prev.cue
  }
}

/** Did this very card expire, with nothing new at its source since? Then it is not filed again. */
function stillExpired(s: YourMoveState, draft: StructuredDraft): boolean {
  const asFiled = draftToCard(draft, '', 0)
  return s.cards.some(
    (c) =>
      c.closedBy === 'expired' &&
      c.source === draft.source &&
      c.sourceKey === draft.sourceKey &&
      sameContent(c, asFiled) &&
      (draft.activityAt ?? 0) <= (c.closedAt ?? 0)
  )
}

/**
 * File a structured card, or refresh the open one with the same source and key (clock kept).
 * `touch` says the filing is a real event (a session stopped again), not a pass re-reading what
 * is still there.
 */
export function upsertStructured(
  s: YourMoveState,
  draft: StructuredDraft,
  mintId: () => string,
  now: number,
  opts: { touch?: boolean } = {}
): YourMoveState {
  const at = s.cards.findIndex(
    (c) => isOpen(c) && c.source === draft.source && c.sourceKey === draft.sourceKey
  )
  if (at === -1) {
    if (!opts.touch && stillExpired(s, draft)) return s
    return { ...s, cards: [...s.cards, draftToCard(draft, mintId(), now)] }
  }
  const cards = s.cards.slice()
  cards[at] = refreshCard(cards[at], draft, now, opts.touch)
  return { ...s, cards }
}

/** The `your_move` verb files or refreshes at most this many cards per session and UTC hour. */
export const YOUR_MOVE_LIMIT_PER_HOUR = 30

/**
 * File a card for the `your_move` verb, or refresh one this session filed before.
 *
 * Without `cardId` a new `verb` card is born (no `sourceKey`: the judge reconciles
 * duplicates). With one, the open `verb` card of the same session is refreshed in place:
 * its content and `updatedAt` change, `openedAt` never does, so the clock keeps running.
 * A closed card, another session's card and an unknown id are all `CARD_NOT_FOUND`. There is
 * deliberately no way to close from here: an agent can never decide the operator dealt with
 * something.
 */
export function fileFromVerb(
  s: YourMoveState,
  input: {
    folder: string
    sessionId: string
    kind: CardKind
    ask: string
    blocks?: string
    options?: string[]
    recommended?: string
    cardId?: string
    lane: CardLane
  },
  mintId: () => string,
  now: number
): { state: YourMoveState; cardId: string; refreshed: boolean } | { error: 'CARD_NOT_FOUND' } {
  const options = cleanOptions(input.options)
  const content = {
    kind: input.kind,
    ask: input.ask.trim(),
    blocks: input.blocks?.trim() || undefined,
    options,
    recommended:
      options && input.recommended && options.includes(input.recommended)
        ? input.recommended
        : undefined
  }
  if (input.cardId !== undefined) {
    const at = s.cards.findIndex(
      (c) =>
        c.id === input.cardId && isOpen(c) && c.sessionId === input.sessionId && c.source === 'verb'
    )
    if (at === -1) return { error: 'CARD_NOT_FOUND' }
    const cards = s.cards.slice()
    cards[at] = { ...cards[at], ...content, updatedAt: now }
    return { state: { ...s, cards }, cardId: input.cardId, refreshed: true }
  }
  const id = mintId()
  const card: YourMoveCard = {
    id,
    sessionId: input.sessionId,
    folder: input.folder,
    ...content,
    source: 'verb',
    lane: input.lane,
    openedAt: now,
    updatedAt: now
  }
  return { state: { ...s, cards: [...s.cards, card] }, cardId: id, refreshed: false }
}

/**
 * Make the open cards of one source match what is owed right now: upsert every owed draft,
 * close the in-scope open cards whose key is no longer owed as `source-resolved`. A scope
 * with `sessionId` or `missionIds` never reaches cards outside it.
 */
export function reconcileSource(
  s: YourMoveState,
  scope: { source: CardSource; sessionId?: string; missionIds?: readonly string[] },
  owed: readonly StructuredDraft[],
  mintId: () => string,
  now: number
): YourMoveState {
  const owedKeys = new Set(owed.map((d) => d.sourceKey))
  const inScope = (c: YourMoveCard): boolean =>
    c.source === scope.source &&
    (scope.sessionId === undefined || c.sessionId === scope.sessionId) &&
    (scope.missionIds === undefined ||
      (c.mission !== undefined && scope.missionIds.includes(c.mission.missionId)))
  let next = closeWhere(
    s,
    (c) => inScope(c) && !(c.sourceKey !== undefined && owedKeys.has(c.sourceKey)),
    'source-resolved',
    now
  )
  for (const d of owed) next = upsertStructured(next, d, mintId, now)
  return next
}

export function closeForSessions(
  s: YourMoveState,
  ids: readonly string[],
  reason: CloseReason,
  now: number
): YourMoveState {
  const set = new Set(ids)
  return closeWhere(s, (c) => set.has(c.sessionId), reason, now)
}

/**
 * Close every open card of exactly this folder. A folder nested under it (a worktree, a
 * separately pinned subfolder) is its own folder: it is closed only when it is itself removed.
 */
export function closeForFolder(
  s: YourMoveState,
  folder: string,
  reason: CloseReason,
  now: number
): YourMoveState {
  const root = folder.length > 1 ? folder.replace(/\/+$/, '') : folder
  // An automations card's folder is only a label: its row, not the sidebar, decides when it closes.
  return closeWhere(s, (c) => c.folder === root && c.source !== 'automations', reason, now)
}

/** Forget where every session was read up to: the next first sight starts at the end again. */
export function resetCursors(s: YourMoveState): YourMoveState {
  return { ...s, cursors: {} }
}

/**
 * Closed cards older than the 7-day window go, and at most 1000 closed cards stay. This drops no
 * open card: what closes an idle one is {@link expireStale}.
 */
export function pruneClosed(s: YourMoveState, now: number): YourMoveState {
  const keep = s.cards.filter((c) => isOpen(c) || now - (c.closedAt ?? 0) <= PRUNE_AFTER_MS)
  const closed = keep.filter((c) => !isOpen(c))
  if (closed.length <= MAX_CLOSED && keep.length === s.cards.length) return s
  const drop = new Set(
    closed
      .slice()
      .sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
      .slice(MAX_CLOSED)
      .map((c) => c.id)
  )
  return { ...s, cards: keep.filter((c) => !drop.has(c.id)) }
}

/** The Settings pane shows the card list this many at a time. */
export const HISTORY_PAGE_SIZE = 25

/**
 * One page of the list the Settings pane shows: open cards newest first, then closed cards by
 * closing time. Main hands over a page, never the whole list, so opening the pane costs O(page)
 * over IPC and in the renderer however many cards the store holds. A negative or non-numeric
 * `offset` reads as 0 and `limit` never exceeds {@link HISTORY_PAGE_SIZE}.
 */
export function cardsPage(
  s: YourMoveState,
  offset: number,
  limit: number
): { total: number; cards: YourMoveCard[] } {
  const from = Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0
  const size = Number.isFinite(limit)
    ? Math.min(HISTORY_PAGE_SIZE, Math.max(0, Math.floor(limit)))
    : HISTORY_PAGE_SIZE
  const open: YourMoveCard[] = []
  const closed: YourMoveCard[] = []
  for (const c of s.cards) (isOpen(c) ? open : closed).push(c)
  open.sort((a, b) => b.openedAt - a.openedAt)
  // The closed tail is only sorted when the page reaches into it.
  if (open.length < from + size) closed.sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0))
  const all = open.length >= from + size ? open : [...open, ...closed]
  return { total: s.cards.length, cards: all.slice(from, from + size) }
}
