import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import type {
  RoadmapCard,
  ColumnKey,
  CardStatus,
  RoadmapWriteCode,
  GeneratorPromptLabels,
  RoadmapWipVerdict
} from '../../../preload'
import { useRoadmapDrainStore } from './roadmap-drain'
import { useSessionsStore } from './sessions'
import { useUiStore, type ToastArtAction } from './ui'
import { i18n } from '../i18n'
import {
  CARD_CREATE_MS,
  cardMoveSchedule,
  createCardMoveBatcher,
  parseCssMs,
  summarizeCardMoves,
  type CardMove
} from '../lib/card-move-toast'

/**
 * Roadmap Kanban store (T80 S1). The renderer projection of a repo's
 * `.harnu/memory/roadmap/` cards into columns. The `.md` files are the single
 * source of truth (T80 §3.1): this store RENDERS the watcher stream and every
 * mutation goes back through the serialized, human `roadmap:*` IPC — the store
 * never writes a file, and there is no path here (or anywhere in the renderer)
 * for an agent to change a card's `status`. That is the mechanical form of the
 * §0 invariant "an agent never moves a card".
 *
 * Cards arrive already parsed + column-derived by the pure `roadmap-core.ts` in
 * main (which normalizes status + fails provenance closed to `agent`). The store
 * only reconciles the flat card set by slug and buckets it into columns — the
 * column order + in-column sort mirror `roadmap-core` (kept renderer-local per the
 * codebase's "mirror the wire shape, don't cross-import main" convention).
 */

/** The five canonical columns, in board order. Mirror of `roadmap-core.COLUMN_ORDER`. */
export const COLUMN_ORDER: readonly ColumnKey[] = [
  'backlog',
  'ready',
  'in-progress',
  'review',
  'done'
]

/** Priority token → sortable rank (lower = higher priority). Mirror of the core. */
function priorityRank(priority: string | undefined): number {
  if (!priority) return Number.POSITIVE_INFINITY
  const named: Record<string, number> = { high: 1, medium: 2, med: 2, normal: 2, low: 3 }
  const t = priority.trim().toLowerCase()
  if (t in named) return named[t]
  const n = Number.parseFloat(t)
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY
}

/** Stable in-column order: priority rank, then id. Mirror of `roadmap-core.compareCards`. */
function compareCards(a: RoadmapCard, b: RoadmapCard): number {
  const pr = priorityRank(a.priority) - priorityRank(b.priority)
  return pr !== 0 ? pr : a.id.localeCompare(b.id)
}

// ---- Artifact model (T130 S3) — mirror of `roadmap-core`'s ONE requirement matrix.

/** The three artifacts the requirement matrix tracks — fixed render order. Mirror of `roadmap-core.ARTIFACT_KEYS`. */
export const ARTIFACT_KEYS = ['spec', 'prd', 'adr'] as const
export type ArtifactKey = (typeof ARTIFACT_KEYS)[number]

/** One artifact's required/present verdict for a card. Mirror of `roadmap-core.ArtifactRequirement`. */
export interface ArtifactRequirement {
  key: ArtifactKey
  required: boolean
  present: boolean
}

const ARCHITECTURAL_DECISION_HEADING_RE = /^##\s+Architectural decision\b/im

/**
 * Whether a card declares an architectural decision (design.md §6) — mirror of
 * `roadmap-core.declaresArchitecturalDecision`.
 */
export function declaresArchitecturalDecision(card: Pick<RoadmapCard, 'body' | 'adr'>): boolean {
  return Boolean(card.adr) || ARCHITECTURAL_DECISION_HEADING_RE.test(card.body ?? '')
}

/**
 * The ONE requirement matrix (T130 S3) — mirror of `roadmap-core.artifactRequirements`
 * (renderer-local per the module's mirroring convention; kept byte-identical in
 * behavior so the board badges, the modal Docs rows, and `lintCardReadiness`
 * below — all renderer-side — can never disagree with each other or with main).
 */
export function artifactRequirements(
  card: Pick<RoadmapCard, 'complexity' | 'body' | 'spec' | 'prd' | 'adr'>
): ArtifactRequirement[] {
  const requiresSpec = card.complexity === 'standard' || card.complexity === 'complex'
  const requiresPrd = card.complexity === 'complex'
  const requiresAdr = declaresArchitecturalDecision(card)
  return [
    { key: 'spec', required: requiresSpec, present: Boolean(card.spec) },
    { key: 'prd', required: requiresPrd, present: Boolean(card.prd) },
    { key: 'adr', required: requiresAdr, present: Boolean(card.adr) }
  ]
}

/** One non-blocking readiness gap code (T105 §3.3). Mirror of `roadmap-core.lintCardReadiness`. */
export interface ReadinessGap {
  code: string
}

const ACCEPTANCE_HEADING_RE = /^##\s+Acceptance criteria\b/im

/**
 * Pure, non-blocking readiness lint (T105 §3.3, extended T130 S3) — mirror of
 * `roadmap-core.lintCardReadiness` (renderer-local per the module's mirroring
 * convention). Drives the board's readiness badge; NEVER refuses a write.
 */
export function lintCardReadiness(
  card: Pick<RoadmapCard, 'complexity' | 'body' | 'spec' | 'prd' | 'adr'>
): ReadinessGap[] {
  const gaps: ReadinessGap[] = []
  const body = card.body ?? ''
  if (card.complexity === 'standard' || card.complexity === 'complex') {
    if (!ACCEPTANCE_HEADING_RE.test(body)) gaps.push({ code: 'missing-acceptance-criteria' })
  }
  for (const req of artifactRequirements(card)) {
    if (req.required && !req.present) gaps.push({ code: `missing-${req.key}` })
  }
  return gaps
}

/** The minimal shape the manifest-drain helpers need. Mirror of `roadmap-core.ManifestDrainCard`. */
export interface ManifestDrainCard {
  slug: string
  approved?: string
}

/**
 * Recover a manifest's declared order from the staggered `approved`
 * timestamps the go wrote (T104 §2.5). Mirror of `roadmap-core.sortManifestQueue`
 * (renderer-local per the module's mirroring convention).
 */
export function sortManifestQueue<T extends ManifestDrainCard>(cards: readonly T[]): T[] {
  return [...cards].sort((a, b) => {
    const aa = a.approved ?? ''
    const bb = b.approved ?? ''
    return aa < bb ? -1 : aa > bb ? 1 : 0
  })
}

/**
 * The single-step decision the drain loop repeats (T104 §2.5) — mirror of
 * `roadmap-core.nextManifestDrainTarget`. Pure: `wipHasRoom` must be
 * re-evaluated by the caller before every call (it isn't static — a
 * dispatch changes it, and a confirm-needed card must not consume a slot).
 */
export function nextManifestDrainTarget(
  queue: readonly ManifestDrainCard[],
  skipped: ReadonlySet<string>,
  wipHasRoom: boolean
): string | null {
  if (!wipHasRoom) return null
  const next = queue.find((c) => !skipped.has(c.slug))
  return next ? next.slug : null
}

export type ColumnMap = Record<ColumnKey, RoadmapCard[]>

function emptyColumns(): ColumnMap {
  return { backlog: [], ready: [], 'in-progress': [], review: [], done: [] }
}

/**
 * The per-repo WIP limit's default and bounds. Mirror of `roadmap-core.WIP_LIMIT` /
 * `WIP_LIMIT_MIN` / `WIP_LIMIT_MAX` (the renderer cannot import `src/main`); main
 * clamps every write, so these only shape the stepper.
 */
export const WIP_LIMIT_BOUNDS = { min: 1, max: 10, default: 5 } as const
const DEFAULT_WIP_LIMIT = WIP_LIMIT_BOUNDS.default
/** How long a card just found on disk is waited for on the board. */
const CARD_WAIT_MS = 2000

export const useRoadmapStore = defineStore('roadmap', () => {
  /** Flat card set for the currently-open board (reconciled by slug). */
  const cards = ref<RoadmapCard[]>([])
  /** The repo memory dir the open board belongs to (guards stale watcher events). */
  const repoKey = ref<string | null>(null)
  /** The folder the board was opened for (the IPC anchor for writes/dispatch). */
  const folderPath = ref<string | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  let subscribed = false

  /** Cards bucketed into the five columns, each sorted (the board's projection). */
  const columns = computed<ColumnMap>(() => {
    const cols = emptyColumns()
    for (const card of cards.value) cols[card.column].push(card)
    for (const key of COLUMN_ORDER) cols[key].sort(compareCards)
    return cols
  })

  /** Count of cards currently in the In Progress column (raw — stale cards included). */
  const inProgressCount = computed(() => columns.value['in-progress'].length)

  /**
   * BUG-197 (ADR-0021): main's verdict on the In Progress WIP ceiling — the repo's
   * limit, the live count and which cards are stale. Computed by the SAME pure
   * function the manifest drain acts on; the board only draws it. `null` until the
   * first answer (and when the preload is older), in which case everything below
   * falls back to the raw column length and the default limit.
   */
  const wip = ref<RoadmapWipVerdict | null>(null)
  /** The repo's WIP limit (default 5 until main answers). */
  const wipLimit = computed(() => wip.value?.limit ?? DEFAULT_WIP_LIMIT)
  /** In Progress cards that hold a slot — the number the ceiling is measured on. */
  const liveInProgressCount = computed(() => wip.value?.liveCount ?? inProgressCount.value)
  /** In Progress cards the verdict calls stale (not counted; badge + one-click fix). */
  const staleSlugs = computed(() => new Set(wip.value?.staleSlugs ?? []))
  /** Why a card is stale (`no-session`, `unmaterialized`, `unknown-session`, `inactive`). */
  function staleReason(slug: string): string | null {
    const card = cards.value.find((c) => c.slug === slug)
    if (!card || card.status !== 'in-progress') return null
    const h = wip.value?.holders.find((x) => x.slug === slug)
    return h && !h.live ? h.reason : null
  }
  /** Live In Progress cards, for the chip popover's "Holding the slots" list. */
  const liveHolders = computed(() =>
    (wip.value?.holders ?? []).filter(
      (h) => h.live && cards.value.some((c) => c.slug === h.slug && c.status === 'in-progress')
    )
  )

  let wipTimer: ReturnType<typeof setTimeout> | null = null

  /** Ask main for the current verdict for the open board (ignores a stale answer). */
  async function refreshWip(): Promise<void> {
    const path = folderPath.value
    if (!path || typeof window.api?.roadmapWipState !== 'function') return
    try {
      const verdict = await window.api.roadmapWipState(path)
      if (folderPath.value !== path) return
      wip.value = verdict
      // The pause is over once a slot is free — forget it so the next one notifies.
      if (!verdict.atCeiling) useRoadmapDrainStore().clearWipPause(path)
    } catch {
      /* keep the last verdict; the next refresh retries */
    }
  }

  /** Coalesce bursts of card events (a drain writes several) into one refresh. */
  function scheduleWipRefresh(): void {
    if (wipTimer) clearTimeout(wipTimer)
    wipTimer = setTimeout(() => {
      wipTimer = null
      void refreshWip()
    }, 250)
  }

  /** Persist the repo's WIP limit (clamped by main) and redraw from the new verdict. */
  async function setWipLimit(limit: number): Promise<void> {
    const path = folderPath.value
    if (!path) return
    await window.api.userProjectsSetWipLimit(path, limit)
    await refreshWip()
  }

  // ---- Card toasts (T874 move, T902 create) ----------------------------------
  // `info` toasts with the mini-board art for changes the operator did NOT make (design.md §6
  // Toast, "Status-change art"): only the watcher's echo reaches them, never the operator's own
  // drag, Close or create. At most one of EACH kind is on screen: while it lives, a new change of
  // that kind grows it in place whatever the time gap; a fresh one follows only once it is gone.
  interface CardToast {
    art: 'card-move' | 'card-create'
    batcher: ReturnType<typeof createCardMoveBatcher>
    id: string | null
    copy: (moves: readonly CardMove[]) => { title: string; description: string; artMeta: string }
  }

  /** `T702, T705 … and N more` */
  function cardIdList(ids: readonly string[]): string {
    const shown = ids.slice(0, 4).join(', ')
    const more = ids.length - 4
    return more > 0
      ? i18n.global.t('roadmap.moveToast.batchMore', { ids: shown, count: more })
      : shown
  }

  /** The meta line: `T702 · Review` for one card; a batch names the column(s) it landed in. */
  function cardToastMeta(moves: readonly CardMove[]): string {
    const t = i18n.global.t
    const columns = [...new Set(moves.map((m) => t(`roadmap.columns.${m.to}`)))].join(', ')
    return moves.length === 1
      ? t('roadmap.cardToast.meta', { id: moves[0].id, column: columns })
      : columns
  }

  const moveToast: CardToast = {
    art: 'card-move',
    batcher: createCardMoveBatcher(),
    id: null,
    copy(moves) {
      const t = i18n.global.t
      const s = summarizeCardMoves(moves)
      const column = s.to ? t(`roadmap.columns.${s.to}`) : ''
      const artMeta = cardToastMeta(moves)
      if (s.count === 1) {
        const key = s.backward ? 'roadmap.moveToast.movedBack' : 'roadmap.moveToast.moved'
        return { title: t(key, { id: s.id ?? '', column }), description: s.title ?? '', artMeta }
      }
      return {
        title: s.to
          ? t('roadmap.moveToast.batchTo', { count: s.count, column })
          : t('roadmap.moveToast.batch', { count: s.count }),
        description: cardIdList(s.ids),
        artMeta
      }
    }
  }

  const createToast: CardToast = {
    art: 'card-create',
    batcher: createCardMoveBatcher(),
    id: null,
    copy(moves) {
      const t = i18n.global.t
      const s = summarizeCardMoves(moves)
      const column = s.to ? t(`roadmap.columns.${s.to}`) : ''
      const artMeta = cardToastMeta(moves)
      if (s.count === 1) {
        return {
          title: t('roadmap.createToast.added', { id: s.id ?? '', column }),
          description: s.title ?? '',
          artMeta
        }
      }
      return {
        title: s.to
          ? t('roadmap.createToast.batch', { count: s.count, column })
          : t('roadmap.createToast.batchMixed', { count: s.count }),
        description: cardIdList(s.ids),
        artMeta
      }
    }
  }

  /**
   * One card's dossier a toast asked to open. The board of `folder` takes it once it is loaded
   * ({@link takeCardRequest}); the board owns which dossier is open.
   */
  const cardRequest = ref<{
    folder: string
    slug: string
    id?: string
    justFound?: boolean
  } | null>(null)
  /** The requests whose wait for the board is running. */
  const awaited = new WeakSet<object>()

  function sayNotOnBoard(request: { slug: string; id?: string }): void {
    useUiStore().pushToast({
      kind: 'warning',
      title: i18n.global.t('diagramPane.links.noCard', { id: request.id ?? request.slug })
    })
  }

  /** Give the board a moment to hear of a card the main process has just found. */
  function awaitCard(request: NonNullable<typeof cardRequest.value>): void {
    if (awaited.has(request)) return
    awaited.add(request)
    setTimeout(() => {
      // A newer request, or this one already taken, is not this one any more.
      if (cardRequest.value !== request) return
      cardRequest.value = null
      sayNotOnBoard(request)
    }, CARD_WAIT_MS)
  }

  /**
   * The requested card's slug, once, for the loaded board of `folder`; null otherwise. A card that
   * board does not have is said, never dropped in silence: at once, or after a short wait when the
   * request is for a card that was `justFound` on disk and the watcher may not have told of yet.
   */
  function takeCardRequest(folder: string): string | null {
    const request = cardRequest.value
    if (!request || request.folder !== folder || folderPath.value !== folder || loading.value) {
      return null
    }
    if (!findCard(request.slug) && request.justFound) {
      awaitCard(request)
      return null
    }
    cardRequest.value = null
    if (findCard(request.slug)) return request.slug
    sayNotOnBoard(request)
    return null
  }

  /** Open (or focus) the folder's board tab. */
  function showBoard(folder: string): void {
    const known = useSessionsStore().findFolderByPath(folder)
    const label = known?.alias || folder.replace(/\/+$/, '').split('/').pop() || folder
    useUiStore().openRoadmap(folder, label)
  }

  /** Show a card's dossier on the board of `folder`: a toast's `Open card`, a canvas link. */
  function openCard(
    folder: string,
    slug: string,
    id?: string,
    found: { justFound?: boolean } = {}
  ): void {
    cardRequest.value = { folder, slug, ...(id ? { id } : {}), ...found }
    showBoard(folder)
  }

  /** `Open card` (one card only) and `Open board`, bound to the board the toast was raised for. */
  function cardToastActions(folder: string, slug: string | null): ToastArtAction[] {
    const t = i18n.global.t
    const board: ToastArtAction = {
      label: t('toast.actions.openBoard'),
      variant: 'ghost',
      icon: 'board',
      handler: () => showBoard(folder)
    }
    if (!slug) return [board]
    const card: ToastArtAction = {
      label: t('toast.actions.openCard'),
      variant: 'soft',
      icon: 'card',
      handler: () => openCard(folder, slug)
    }
    return [card, board]
  }

  function cardToastTimeoutMs(art: CardToast['art']): number {
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const enterMs = parseCssMs(
      getComputedStyle(document.documentElement).getPropertyValue('--dur-enter')
    )
    const moveMs = art === 'card-create' ? CARD_CREATE_MS : undefined
    return cardMoveSchedule({ enterMs, reducedMotion, moveMs }).timeoutMs
  }

  /** Raise one change in its kind's toast (folds into the one still on screen). */
  function announce(toast: CardToast, move: CardMove, slug: string): void {
    const ui = useUiStore()
    const folder = folderPath.value
    if (!folder) return
    let batch = toast.batcher.add(move)
    const content = (): Parameters<typeof ui.updateToast>[1] & { title: string } => ({
      ...toast.copy(batch.moves),
      artActions: cardToastActions(folder, batch.moves.length === 1 ? slug : null),
      timeoutMs: cardToastTimeoutMs(toast.art)
    })
    if (!batch.isNew && toast.id) {
      if (ui.updateToast(toast.id, content())) return
      // The batch's toast was dismissed or timed out: its cards were already shown, so this one starts fresh.
      toast.batcher.reset()
      batch = toast.batcher.add(move)
    }
    toast.id = ui.pushToast({
      kind: 'info',
      ...content(),
      art: toast.art,
      // The art keeps the first move's direction for the toast's life (design.md §6 Toast): a batch
      // that changes direction would otherwise flip the board mid-animation.
      artBackward: summarizeCardMoves(batch.moves).backward,
      persist: false
    })
  }

  function announceMove(card: RoadmapCard, from: ColumnKey, to: ColumnKey): void {
    if (from === to) return
    announce(moveToast, { id: card.id, title: card.title, from, to }, card.slug)
  }

  function announceCreate(card: RoadmapCard): void {
    const move = { id: card.id, title: card.title, from: card.column, to: card.column }
    announce(createToast, move, card.slug)
  }

  // The operator's own create (or archive Undo) can reach the watcher BEFORE its IPC call answers
  // with the slug. While one is in flight, new cards wait here; the answer says which one is theirs.
  let ownWrites = 0
  let held: RoadmapCard[] = []

  async function ownWrite<T extends { ok: boolean }>(
    write: () => Promise<T>,
    slugOf: (result: T) => string | null
  ): Promise<T> {
    ownWrites++
    let own: string | null = null
    try {
      const result = await write()
      if (result.ok) own = slugOf(result)
      return result
    } finally {
      ownWrites--
      if (own) held = held.filter((c) => c.slug !== own)
      if (ownWrites === 0) {
        const others = held
        held = []
        for (const card of others) announceCreate(card)
      }
    }
  }

  /**
   * Reconcile a single card add/change (ignore events from a since-closed board). `born`: the
   * watcher saw a new card file, as opposed to a scan, a change or the operator's own write.
   */
  function upsertCard(eventRepoKey: string, card: RoadmapCard, born = false): void {
    if (repoKey.value !== null && eventRepoKey !== repoKey.value) return
    const idx = cards.value.findIndex((c) => c.slug === card.slug)
    const prevColumn = idx === -1 ? null : cards.value[idx].column
    if (idx === -1) cards.value.push(card)
    else cards.value.splice(idx, 1, card)
    // The card a request waits for: a new object, so that the board takes the request again.
    if (idx === -1 && cardRequest.value?.slug === card.slug) {
      cardRequest.value = { ...cardRequest.value }
    }
    // An agent `move_card`, a dispatch or a Move to Review lands here. The operator's own drag
    // and Close were already applied optimistically, so their echo carries no column change.
    // `repoKey` is null while the board is still loading: nothing is announced for a scan.
    if (repoKey.value !== null) {
      if (prevColumn && prevColumn !== card.column) announceMove(card, prevColumn, card.column)
      if (born && idx === -1) {
        if (ownWrites > 0) held.push(card)
        else announceCreate(card)
      }
    }
    scheduleWipRefresh()
  }

  function removeCard(eventRepoKey: string, slug: string): void {
    if (repoKey.value !== null && eventRepoKey !== repoKey.value) return
    cards.value = cards.value.filter((c) => c.slug !== slug)
    scheduleWipRefresh()
  }

  /** Subscribe once to the watcher stream (guarded for an older preload). */
  function ensureSubscribed(): void {
    if (subscribed) return
    if (typeof window.api.onRoadmapCardAdded !== 'function') return
    subscribed = true
    window.api.onRoadmapCardAdded(({ repoKey: k, card, seed }) => upsertCard(k, card, !seed))
    window.api.onRoadmapCardChanged(({ repoKey: k, card }) => upsertCard(k, card))
    window.api.onRoadmapCardRemoved(({ repoKey: k, slug }) => removeCard(k, slug))
  }

  /**
   * Which open is the latest (tabs shell S-8): a folder switch mounts another folder's board on this one store, so a
   * scan of the folder left behind can come back after the new one's. Only the latest open writes.
   */
  let openSeq = 0

  /** Open (or re-open) the board for a folder: load the scan + arm live updates. */
  async function open(path: string): Promise<void> {
    ensureSubscribed()
    const seq = ++openSeq
    folderPath.value = path
    loading.value = true
    error.value = null
    // Drop the previous board's cards so a slow load doesn't show stale columns.
    cards.value = []
    repoKey.value = null
    wip.value = null
    try {
      const res = await window.api.roadmapLoad(path)
      if (seq !== openSeq) return
      repoKey.value = res.repoKey
      cards.value = res.cards
      void refreshWip()
    } catch (e) {
      if (seq !== openSeq) return
      error.value = e instanceof Error ? e.message : String(e)
      cards.value = []
    } finally {
      if (seq === openSeq) loading.value = false
    }
  }

  function findCard(slug: string): RoadmapCard | undefined {
    return cards.value.find((c) => c.slug === slug)
  }

  /**
   * Move a card to a new column. Optimistically updates the local card so the drop
   * feels instant, then writes via the human `roadmap:setStatus` IPC; the watcher
   * re-emits the authoritative card. On write failure we revert by reloading.
   */
  async function setStatus(
    slug: string,
    status: CardStatus
  ): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const card = findCard(slug)
    const prev = card?.status
    if (card) {
      card.status = status
      card.column = status
    }
    const res = await window.api.roadmapSetStatus({ folder: path, slug, status })
    if (!res.ok) {
      // Revert the optimistic move — reload the authoritative disk state.
      if (card && prev) {
        card.status = prev
        card.column = prev
      }
      void open(path)
    }
    return res
  }

  /** Request the server-side boot prompt (authoritative + linted + capped, §6.4). */
  function bootPrompt(
    slug: string,
    labels: import('../../../preload').BootPromptLabels
  ): ReturnType<typeof window.api.roadmapBootPrompt> {
    return window.api.roadmapBootPrompt({ folder: folderPath.value ?? '', slug, labels })
  }

  /**
   * Plan a dispatch (T80 S2): main decides auto-under-grant vs human confirm and,
   * on the auto path, RESERVES one grant budget unit before returning. The board
   * spawns + binds on `auto`; on spawn failure it must `releaseDispatch(grantId)`.
   */
  function planDispatch(
    slug: string,
    labels: import('../../../preload').BootPromptLabels
  ): ReturnType<typeof window.api.roadmapPlanDispatch> {
    return window.api.roadmapPlanDispatch({ folder: folderPath.value ?? '', slug, labels })
  }

  /** Refund a grant unit reserved by `planDispatch` when the spawn failed (§3.4). */
  function releaseDispatch(grantId: string): Promise<{ ok: true }> {
    return window.api.roadmapReleaseDispatch(grantId)
  }

  /** The id of a live grant covering auto-dispatch for the open board (or null). */
  function grantStatus(): Promise<{ grantId: string | null }> {
    return window.api.roadmapGrantStatus(folderPath.value ?? '')
  }

  /** Merge-evidence (commits ahead of origin/main + refs) for a card's branch (S3). */
  function mergeEvidence(branch: string): ReturnType<typeof window.api.roadmapMergeEvidence> {
    return window.api.roadmapMergeEvidence({ folder: folderPath.value ?? '', branch })
  }

  /** Human-approved move of a bound In Progress card → Review with evidence (S3). */
  function moveToReview(
    slug: string,
    evidence: string[]
  ): ReturnType<typeof window.api.roadmapMoveToReview> {
    return window.api.roadmapMoveToReview({ folder: folderPath.value ?? '', slug, evidence })
  }

  /**
   * Human Close (Review → Done, T103): writes `status: done` and fires the
   * mechanical memory append (`roadmap:closeCard`) — never a raw `setStatus`,
   * so Close always carries its close-trigger side effects. Optimistic column
   * update mirrors `setStatus`; a failure reverts by reloading.
   */
  async function closeCard(
    slug: string
  ): Promise<{ ok: true; epic: boolean } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const card = findCard(slug)
    const prev = card?.status
    if (card) {
      card.status = 'done'
      card.column = 'done'
    }
    const res = await window.api.roadmapCloseCard({ folder: path, slug })
    if (!res.ok) {
      if (card && prev) {
        card.status = prev
        card.column = prev
      }
      void open(path)
    }
    return res
  }

  /**
   * Bind a dispatched session id to a card (writes `session:` + in-progress).
   * `dispatchedWith` (T97, "model·effort") is appended as an audit line on the
   * card body when present — the record of which model/effort actually launched.
   * `substrate` (T102) is written onto the card as the RESOLVED substrate this
   * dispatch actually ran on (post any per-card operator override). `executedIn`
   * (T190) is the SPAWN folder's short branch name — the card's durable OWNER,
   * distinct from `folderPath` above (which is the card's own home folder, used
   * only for the write location) — stamped in the same call, never cleared later.
   */
  function bindSession(
    slug: string,
    sessionId: string,
    dispatchedWith?: string,
    substrate?: string,
    executedIn?: string
  ): ReturnType<typeof window.api.roadmapBindSession> {
    return window.api.roadmapBindSession({
      folder: folderPath.value ?? '',
      slug,
      sessionId,
      ...(dispatchedWith ? { dispatchedWith } : {}),
      ...(substrate ? { substrate } : {}),
      ...(executedIn ? { executedIn } : {})
    })
  }

  /**
   * S2 (card-detail edit engine): full-replace a card's body through the
   * serialized `roadmap:replaceBody` IPC (frontmatter untouched). Optimistic
   * update mirrors `setStatus`/`closeCard`: the local body flips immediately so
   * both the edit-mode Save and the live AC-checkbox toggle feel instant; a
   * failure reverts by reloading. `stampVoided` (ACK-only, never re-derived
   * here) is threaded straight back to the caller — the modal decides whether
   * to show the "manifest ✓ was invalidated" toast.
   */
  async function replaceBody(
    slug: string,
    body: string
  ): Promise<{ ok: true; stampVoided: boolean } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const card = findCard(slug)
    const prev = card?.body
    if (card) card.body = body
    const res = await window.api.roadmapReplaceBody({ folder: path, slug, body })
    if (!res.ok) {
      if (card && prev !== undefined) card.body = prev
      void open(path)
    }
    return res
  }

  /**
   * T130 S4 (E7): append a provenance-stamped entry to a card's body through
   * the serialized `roadmap:appendBody` IPC — the human counterpart to the
   * agent's `update_card.appendBody`. Optimistic update mirrors `replaceBody`:
   * the local body gets the SAME `entry\n\n> provenance: …` shape
   * `appendMemoryEntry` writes server-side (today's date, `author: human`), so
   * the Open-questions "Send" flip (answered block appears, badge drops) feels
   * instant; a failure reverts by reloading.
   */
  async function appendBody(
    slug: string,
    entry: string
  ): Promise<{ ok: true; stampVoided: boolean } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const card = findCard(slug)
    const prev = card?.body
    if (card) {
      const trimmed = card.body.replace(/\s+$/, '')
      const spacer = trimmed.length > 0 ? '\n\n' : ''
      const today = new Date().toISOString().slice(0, 10)
      card.body = `${trimmed}${spacer}${entry.trim()}\n\n> provenance: author=human · at=${today}\n`
    }
    const res = await window.api.roadmapAppendBody({ folder: path, slug, entry })
    if (!res.ok) {
      if (card && prev !== undefined) card.body = prev
      void open(path)
    }
    return res
  }

  /**
   * T130 S4 (M8-Generate, E8): plan a Generate dispatch — the SAME
   * auto-vs-confirm gate `planDispatch` uses (§3.4/T104 §2.4), but for the
   * 3-tier GENERATOR prompt of one artifact instead of the card's own boot
   * prompt. The board spawns (never binds — Generate is a side-task, not a
   * dispatch of the card itself); on spawn failure it must
   * `releaseDispatch(grantId)`, exactly like a normal auto-dispatch.
   */
  function planGenerate(
    slug: string,
    artifact: import('../../../preload').ArtifactKey,
    labels: GeneratorPromptLabels
  ): ReturnType<typeof window.api.roadmapPlanGenerate> {
    return window.api.roadmapPlanGenerate({
      folder: folderPath.value ?? '',
      slug,
      artifact,
      labels
    })
  }

  /**
   * S2: the title inline-edit affordance — writes `title` through the
   * serialized frontmatter writer. Optimistic update mirrors `replaceBody`.
   */
  async function setTitle(
    slug: string,
    title: string
  ): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const card = findCard(slug)
    const prev = card?.title
    if (card) card.title = title
    const res = await window.api.roadmapSetTitle({ folder: path, slug, title })
    if (!res.ok) {
      if (card && prev !== undefined) card.title = prev
      void open(path)
    }
    return res
  }

  /**
   * T80 S2 PR3 (M14/B8/E5): the board's `+ New card` — reuses the SAME id-mint/
   * slug/template engine the agent's `create_card` uses, human-stamped. The
   * card is ALWAYS born Backlog (never an input here). On success the fresh
   * card is upserted into the local set immediately (mirrors `setStatus`'s
   * optimism) so the caller can open its detail modal without waiting on the
   * watcher's own `card:added` event.
   */
  async function createCard(input: {
    title: string
    kind: string
    complexity: string
    body: string
  }): Promise<{ ok: true; slug: string } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const res = await ownWrite(
      () => window.api.roadmapCreateCard({ folder: path, ...input }),
      (r) => (r.ok ? r.card.slug : null)
    )
    if (!res.ok) return res
    upsertCard(repoKey.value ?? '', res.card)
    return { ok: true, slug: res.slug }
  }

  /**
   * T148: archive a card — moves it out of the active board into
   * `roadmap-archive/`. Optimistically drops it from the local set on success
   * (mirrors `createCard`'s immediate upsert); the watcher's own `unlink`
   * event reconciles independently, so this is purely for perceived speed.
   */
  async function archiveCard(
    slug: string
  ): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const res = await window.api.roadmapArchiveCard({ folder: path, slug })
    // Only reconcile the local set if the board still shows the folder this
    // archive was issued for — the user may have navigated away mid-flight.
    if (res.ok && folderPath.value === path) {
      cards.value = cards.value.filter((c) => c.slug !== slug)
    }
    return res
  }

  /**
   * Undo for {@link archiveCard} — restores the card and upserts it back in.
   * `folderOverride` lets the caller pin the restore to the folder the card was
   * archived FROM (captured before the archive), so an Undo clicked after the
   * board navigated elsewhere still targets the right board instead of
   * re-resolving against whatever is open now. The local upsert uses the repo
   * key captured at call-start and only runs if that folder is still the open
   * one — a restore into a since-closed board never mutates the current set.
   */
  async function restoreCard(
    slug: string,
    folderOverride?: string
  ): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderOverride ?? folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const originRepoKey = repoKey.value
    const res = await ownWrite(
      () => window.api.roadmapRestoreCard({ folder: path, slug }),
      () => slug
    )
    if (!res.ok) return res
    if (folderPath.value === path) upsertCard(originRepoKey ?? '', res.card)
    return { ok: true }
  }

  /**
   * T148: permanently delete a card. Irreversible — the modal confirms with
   * the operator before calling this. Optimistic removal, same as `archiveCard`.
   */
  async function deleteCard(
    slug: string
  ): Promise<{ ok: true } | { ok: false; code: RoadmapWriteCode }> {
    const path = folderPath.value
    if (!path) return { ok: false, code: 'bad-args' }
    const res = await window.api.roadmapDeleteCard({ folder: path, slug })
    // Same stale-board guard as `archiveCard`: don't drop a card from a board
    // the user has since navigated away from.
    if (res.ok && folderPath.value === path) {
      cards.value = cards.value.filter((c) => c.slug !== slug)
    }
    return res
  }

  /** The per-kind delegation-packet templates (T105 §3) — seeds the create-mode textarea. */
  function cardTemplates(): Promise<Record<string, string>> {
    return window.api.roadmapCardTemplates()
  }

  /**
   * T130 S3 (E6): convention-scan for a card's prd/adr — a display-only hint
   * the modal's Docs row shows for a required-and-missing artifact; never
   * durable (only the explicit `prd:`/`adr:` field is).
   */
  function scanArtifacts(id: string): Promise<{ prd: string | null; adr: string | null }> {
    const path = folderPath.value
    if (!path) return Promise.resolve({ prd: null, adr: null })
    return window.api.roadmapScanArtifacts({ folder: path, id })
  }

  /**
   * Resolve the routing table's model+effort for a card kind (T97): reads the
   * folder's stored table (human-owned, `routing-policy.json`) merged with the
   * hardcoded per-kind defaults. Called at dispatch time on BOTH paths (manual
   * confirm and the manifest drain) so the resolution is identical either way.
   */
  function resolveRouting(
    kind: string | undefined
  ): ReturnType<typeof window.api.routingPolicyResolve> {
    return window.api.routingPolicyResolve({ folder: folderPath.value ?? '', kind })
  }

  return {
    cardRequest,
    takeCardRequest,
    openCard,
    cards,
    repoKey,
    folderPath,
    loading,
    error,
    columns,
    inProgressCount,
    wip,
    wipLimit,
    liveInProgressCount,
    staleSlugs,
    staleReason,
    liveHolders,
    refreshWip,
    setWipLimit,
    open,
    findCard,
    setStatus,
    bootPrompt,
    planDispatch,
    releaseDispatch,
    grantStatus,
    mergeEvidence,
    moveToReview,
    closeCard,
    bindSession,
    replaceBody,
    appendBody,
    planGenerate,
    setTitle,
    archiveCard,
    restoreCard,
    deleteCard,
    createCard,
    cardTemplates,
    scanArtifacts,
    resolveRouting
  }
})
