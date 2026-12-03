<script setup lang="ts">
/**
 * RETURN HERE (T37 — closure axis), the dock's second section (design.md §6 "Return here"). It
 * lists sessions the operator FORGOT: a `needs-input` session they haven't viewed in ~10 min and
 * aren't currently viewing (`sessions.forgottenSessions`, already filtered + reactive). It exists
 * so a blocked-and-abandoned session doesn't get lost. Not rendered while there is nothing.
 *
 * Each row is per session (this axis is flat, not per-folder): an amber `needs-input` dot, the
 * session summary, and a muted folder alias. Whole-row click jumps to the session
 * (`activateSession`); the × dismisses (`markSessionSeen` — stamps last-viewed = now).
 *
 * Your move (design.md §6 "RETURN HERE in Your move mode Live"): when the setting is Live the
 * section lists the global queue of Your move cards instead, one row per session
 * (`YourMoveSession`), the ask that has waited longest on the row. It is global on purpose: a card
 * from another project shows whatever the list is showing. In Off and Observe nothing about the
 * legacy rows changes. Cards have no ×: see `YourMoveCard.vue`.
 *
 * The panel owns what no row may do alone (spec AC-14 to AC-17): the order it opened with (what
 * arrives joins at the end), a dealt-with card held in place at its exact height until the pointer
 * and the keyboard focus have both left, the one tab stop and its arrow keys, the scroll anchor
 * that keeps a clicked row under the pointer, and the paging of sessions and cards.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from 'lucide-vue-next'
import type { CardView } from '../../../main/your-move/core'
import { useSessionsStore } from '../stores/sessions'
import type { Session } from '../stores/sessions'
import { useLayoutStore } from '../stores/layout'
import { useYourMoveStore } from '../stores/your-move'
import {
  MORE_SESSIONS_KEY,
  QUEUE_PAGE,
  SESSION_PAGE,
  inHeldOrder,
  isMoreKey,
  moreKeyOf,
  nextFocusAfter,
  orderOf,
  shownSessions,
  type HeldOrder,
  type ShownSession
} from '../lib/your-move-view'
import { sessionTitle } from '../lib/session-label'
import SidebarDockSection from './SidebarDockSection.vue'
import YourMoveSession from './YourMoveSession.vue'

const sessions = useSessionsStore()
const layout = useLayoutStore()
const yourMove = useYourMoveStore()
const { t, te } = useI18n()

onMounted(() => void yourMove.init())

const live = computed(() => yourMove.mode === 'live')
/** In Live the head counts sessions, like the rows (spec AC-13); the cards are in its title. */
const count = computed(() =>
  live.value ? yourMove.sessionCount : sessions.forgottenSessions.length
)
const headTitle = computed(() =>
  live.value
    ? t('yourMove.queue.waiting', {
        sessions: t('yourMove.queue.sessions', { n: yourMove.sessionCount }, yourMove.sessionCount),
        cards: t('yourMove.queue.cards', { n: yourMove.count }, yourMove.count)
      })
    : undefined
)
/** A forgotten session has been waiting since its last activity. */
const oldestAt = computed(() =>
  live.value
    ? (yourMove.oldestAt ?? Date.now())
    : Math.min(...sessions.forgottenSessions.map((s) => Date.parse(s.modified) || Date.now()))
)

// ---- the panel in mode Live -------------------------------------------------------------

const panel = ref<HTMLElement | null>(null)
const scroller = (): HTMLElement | null =>
  panel.value?.closest<HTMLElement>('[data-dock-body]') ?? null
const section = (): HTMLElement | null => panel.value?.closest<HTMLElement>('[data-dock]') ?? null

/** What is drawn: the queue by session, in the held order, with held cards in place. */
const shown = shallowRef<ShownSession[]>([])
/** The last `shown` that still had a card: where focus goes after it is dealt with. */
let lastShown: ShownSession[] = []
/** The order the panel opened with; null while folded (spec AC-15). */
let held: HeldOrder | null = null
let wasOpen = false

const openSessions = ref(new Set<string>())
const openCards = ref(new Set<string>())
/** Sessions the operator closed since the panel opened: a lone session is not reopened for them. */
let closedByHand = new Set<string>()

/** Sessions rendered, and cards rendered per open session (BUG-271, spec AC-17). */
const sessionsShown = ref(SESSION_PAGE)
const cardPages = ref(new Map<string, number>())
const pageOf = (id: string): number => cardPages.value.get(id) ?? QUEUE_PAGE
const visible = computed(() => shown.value.slice(0, sessionsShown.value))
const sessionsHidden = computed(() => Math.max(0, shown.value.length - sessionsShown.value))

/** True while the pointer or the keyboard focus is in the section: dealt-with cards stay. */
const holding = ref(false)
let pointerIn = false
let settleTimer: ReturnType<typeof setTimeout> | null = null
/** The last input was a key: only then does focus scroll a row into view. */
let keyboard = false

/** Exact body heights of held cards, measured unrounded before they went (spec AC-14). */
const heights = shallowRef(new Map<string, number>())

/** The element of `selector` whose `data-*` value is `value`: ids are compared, never put in a selector. */
function byData(selector: string, key: 'cardId' | 'ymKey', value: string): HTMLElement | null {
  for (const el of panel.value?.querySelectorAll<HTMLElement>(selector) ?? []) {
    if (el.dataset[key] === value) return el
  }
  return null
}
const bodyOf = (id: string): HTMLElement | null =>
  byData('[data-testid="your-move-card"]', 'cardId', id)
const rowEl = (key: string): HTMLElement | null => byData('[data-ym-row]', 'ymKey', key)

watch(
  [() => yourMove.groups, () => layout.returnHereOpen, holding, live, openSessions],
  ([groups, open, hold, isLive]) => {
    if (!isLive) {
      shown.value = []
      return
    }
    if (open && !wasOpen) {
      // Opened again: oldest first, everything closed, first pages (spec AC-15).
      held = null
      openSessions.value = new Set()
      openCards.value = new Set()
      closedByHand = new Set()
      sessionsShown.value = SESSION_PAGE
      cardPages.value = new Map()
    }
    wasOpen = open
    const ordered = inHeldOrder(groups, open ? held : null)
    if (open) held = orderOf(ordered)
    // A card for an open session waits for the hold to end: drawn now, it would push the rows below.
    const next = shownSessions(ordered, shown.value, hold && open, openSessions.value)
    // Measure what just went while it is still on the page (a pre-flush watcher runs before the DOM
    // update), unrounded: a rounded offsetHeight grows a held card by a fraction of a pixel.
    const before = new Set(
      shown.value.flatMap((x) => x.cards.filter((c) => c.gone).map((c) => c.card.id))
    )
    let measured: Map<string, number> | null = null
    for (const x of next) {
      for (const c of x.cards) {
        if (!c.gone || before.has(c.card.id)) continue
        const el = bodyOf(c.card.id)
        if (el)
          (measured ??= new Map(heights.value)).set(c.card.id, el.getBoundingClientRect().height)
      }
    }
    if (measured) heights.value = measured
    if (shown.value.length) lastShown = shown.value
    shown.value = next
    if (
      next.length === 1 &&
      !closedByHand.has(next[0].sessionId) &&
      !openSessions.value.has(next[0].sessionId)
    ) {
      openSessions.value = new Set([next[0].sessionId])
    }
  },
  { immediate: true }
)

/** What replaces a held card's buttons: what closed it, read from its closed record. */
const receipts = computed(() => {
  const out = new Map<string, string>()
  const gone = shown.value.flatMap((x) => x.cards.filter((c) => c.gone).map((c) => c.card.id))
  if (gone.length === 0) return out
  const byId = new Map(yourMove.cards.map((c) => [c.id, c]))
  for (const id of gone) out.set(id, receiptOf(byId.get(id)))
  return out
})
function receiptOf(c: CardView | undefined): string {
  const by = c?.closedAt !== undefined ? c.closedBy : undefined
  if (by === 'not-for-me') return t('yourMove.exits.notForMe')
  if (by === 'already-handled') return t('yourMove.exits.alreadyHandled')
  if (by === 'answered' && c?.delivery?.text)
    return t('yourMove.receipt.sent', { text: c.delivery.text })
  const key = `yourMove.closedBy.${by}`
  return by && te(key)
    ? t('yourMove.receipt.closed', { reason: t(key) })
    : t('yourMove.receipt.gone')
}

/**
 * The stops on screen, top to bottom: what the arrows walk and the tab stop may sit on. Each
 * "Show N more" button is a stop after the rows it follows (delta 1 D).
 */
const rowKeys = computed(() => {
  const keys: string[] = []
  for (const x of visible.value) {
    keys.push(x.sessionId)
    if (openSessions.value.has(x.sessionId)) {
      const page = Math.max(1, pageOf(x.sessionId))
      for (const c of x.cards.slice(1, page)) keys.push(c.card.id)
      if (x.cards.length > page) keys.push(moreKeyOf(x.sessionId))
    }
  }
  if (sessionsHidden.value > 0) keys.push(MORE_SESSIONS_KEY)
  return keys
})
const tabKey = ref<string | null>(null)
const rovingKey = computed(() =>
  tabKey.value !== null && rowKeys.value.includes(tabKey.value)
    ? tabKey.value
    : (rowKeys.value[0] ?? null)
)

/** Run `change` while the row `key` keeps its y to the pixel: rows above a click never move. */
async function keepRow(key: string | null, change: () => void): Promise<void> {
  const el = key ? rowEl(key) : null
  const y = el?.getBoundingClientRect().top
  change()
  await nextTick()
  const now = key ? rowEl(key) : null
  const box = scroller()
  if (now && box && y !== undefined) box.scrollTop += now.getBoundingClientRect().top - y
}

/** Keyboard only: scroll an opened row's card into view. A mouse click never scrolls. */
function reveal(key: string): void {
  const el = rowEl(key)
  const box = scroller()
  if (!el || !box) return
  const block = (el.closest('[data-ym-card]') ?? el.closest('[data-ym-session]')) as HTMLElement
  const b = block.getBoundingClientRect()
  const v = box.getBoundingClientRect()
  const over = Math.min(b.bottom - v.bottom, el.getBoundingClientRect().top - v.top)
  if (over > 0) box.scrollTop += over
}

async function toggle(key: string): Promise<void> {
  const isSession = shown.value.some((x) => x.sessionId === key)
  const set = isSession ? openSessions : openCards
  const opening = !set.value.has(key)
  await keepRow(key, () => {
    const next = new Set(set.value)
    if (opening) next.add(key)
    else {
      next.delete(key)
      if (isSession) closedByHand.add(key)
    }
    set.value = next
  })
  rowEl(key)?.focus({ preventScroll: true })
  if (opening && keyboard) reveal(key)
}

/** "Show N more": the next page comes, and the focus goes to its first row (delta 1 D). */
async function moreSessions(): Promise<void> {
  const from = sessionsShown.value
  sessionsShown.value += SESSION_PAGE
  await nextTick()
  const first = visible.value[from]
  if (first) rowEl(first.sessionId)?.focus({ preventScroll: !keyboard })
}
async function moreCards(id: string): Promise<void> {
  const from = Math.max(1, pageOf(id))
  const next = new Map(cardPages.value)
  next.set(id, pageOf(id) + QUEUE_PAGE)
  cardPages.value = next
  await nextTick()
  const first = shown.value.find((x) => x.sessionId === id)?.cards[from]
  if (first) rowEl(first.card.id)?.focus({ preventScroll: !keyboard })
}

/** A card was answered or exited: focus goes on to the next card, session, or the dock head (AC-16). */
async function dealt(cardId: string, hadFocus: boolean): Promise<void> {
  await nextTick()
  if (!hadFocus) return
  const from = shown.value.some((x) => x.cards.some((c) => c.card.id === cardId))
    ? shown.value
    : lastShown
  const target = nextFocusAfter(from, cardId)
  const el =
    target === 'head'
      ? section()?.querySelector<HTMLElement>('[data-dock-head]')
      : rowEl(target.row)
  el?.focus({ preventScroll: !keyboard })
}

// ---- holding: pointer and keyboard focus ----

function hold(): void {
  if (settleTimer !== null) clearTimeout(settleTimer)
  settleTimer = null
  holding.value = true
}
function focusVisibleIn(): boolean {
  const a = document.activeElement
  if (!a || !section()?.contains(a)) return false
  try {
    return a.matches(':focus-visible')
  } catch {
    return false
  }
}
/** Both out: held cards leave after 200ms, and the first row still on screen keeps its y. */
function settle(): void {
  if (settleTimer !== null) clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    settleTimer = null
    if (pointerIn || focusVisibleIn() || !holding.value) return
    const top = scroller()?.getBoundingClientRect().top ?? 0
    const gone = new Set(
      shown.value.flatMap((x) => x.cards.filter((c) => c.gone).map((c) => c.card.id))
    )
    const left = new Set(shown.value.filter((x) => x.left > 0).map((x) => x.sessionId))
    const anchor = rowKeys.value.find((k) => {
      const el = rowEl(k)
      return (
        el &&
        el.getBoundingClientRect().top >= top &&
        !gone.has(k) &&
        (left.has(k) || !shown.value.some((x) => x.sessionId === k))
      )
    })
    void keepRow(anchor ?? null, () => {
      holding.value = false
    })
  }, 200)
}
const onEnter = (): void => {
  pointerIn = true
  keyboard = false
  hold()
}
const onLeave = (): void => {
  pointerIn = false
  settle()
}
const onFocusIn = (e: FocusEvent): void => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('[data-ym-row]')
  if (row?.dataset.ymKey) tabKey.value = row.dataset.ymKey
  if (focusVisibleIn()) hold()
}
let focusOutTimer: ReturnType<typeof setTimeout> | null = null
const onFocusOut = (): void => {
  if (focusOutTimer !== null) clearTimeout(focusOutTimer)
  focusOutTimer = setTimeout(() => {
    focusOutTimer = null
    settle()
  }, 0)
}
const onPointerDown = (): void => {
  keyboard = false
}

let attached: HTMLElement | null = null
function attach(): void {
  const el = section()
  if (el === attached) return
  detach()
  attached = el
  // A section mounted under a resting pointer gets no pointerenter until it moves.
  try {
    pointerIn = el?.matches(':hover') ?? false
  } catch {
    pointerIn = false
  }
  if (pointerIn) hold()
  el?.addEventListener('pointerenter', onEnter)
  el?.addEventListener('pointerleave', onLeave)
  el?.addEventListener('focusin', onFocusIn)
  el?.addEventListener('focusout', onFocusOut)
  el?.addEventListener('pointerdown', onPointerDown)
}
function detach(): void {
  attached?.removeEventListener('pointerenter', onEnter)
  attached?.removeEventListener('pointerleave', onLeave)
  attached?.removeEventListener('focusin', onFocusIn)
  attached?.removeEventListener('focusout', onFocusOut)
  attached?.removeEventListener('pointerdown', onPointerDown)
  attached = null
  // Unmounted under the pointer, the section sends no pointerleave: forget what it last saw, or
  // the next attach would hold dealt-with cards for a pointer that has long gone.
  pointerIn = false
  holding.value = false
  for (const t of [settleTimer, focusOutTimer]) if (t !== null) clearTimeout(t)
  settleTimer = focusOutTimer = null
}
/** The right lane ends on the dock chevron's x: the padding gives back the scrollbar gutter. */
function measureGutter(): void {
  const box = scroller()
  if (box && panel.value)
    panel.value.style.setProperty('--ym-gut', `${box.offsetWidth - box.clientWidth}px`)
}
watch(
  panel,
  (el) => {
    if (el) {
      attach()
      measureGutter()
    } else detach()
  },
  { flush: 'post' }
)
watch(
  () => layout.returnHereOpen,
  () => void nextTick(measureGutter)
)
onBeforeUnmount(detach)

// ---- keyboard: one tab stop, arrows walk the rows (spec AC-16) ----

function onKey(e: KeyboardEvent): void {
  // A chord belongs to the app: the panel uses bare keys only (delta 1 C).
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
  keyboard = true
  const target = e.target as HTMLElement
  /** A key the panel acts on goes no further: the window's shortcuts would act on it too. */
  const own = (): void => {
    e.preventDefault()
    e.stopPropagation()
  }
  // Enter and Space press the focused button natively; the sidebar must not activate its cursor too.
  if ((e.key === 'Enter' || e.key === ' ') && target.closest('button')) e.stopPropagation()
  /** Up, Down, Home and End walk the stops from `from`. */
  const walk = (from: string): boolean => {
    const keys = rowKeys.value
    const i = keys.indexOf(from)
    const to =
      e.key === 'ArrowDown'
        ? keys[Math.min(i + 1, keys.length - 1)]
        : e.key === 'ArrowUp'
          ? keys[Math.max(i - 1, 0)]
          : e.key === 'Home'
            ? keys[0]
            : e.key === 'End'
              ? keys[keys.length - 1]
              : null
    if (to === null) return false
    own()
    if (to) rowEl(to)?.focus()
    return true
  }
  const sessionOf = (el: HTMLElement): HTMLElement | null => {
    const ses = el.closest<HTMLElement>('[data-ym-session]')?.dataset.ymSession
    return ses ? rowEl(ses) : null
  }
  const row = target.closest<HTMLElement>('[data-ym-row]')
  if (row) {
    const key = row.dataset.ymKey!
    if (walk(key)) return
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') own()
    if (isMoreKey(key)) {
      // A session's "Show N more" goes back to its session, like its card rows.
      if (e.key === 'ArrowLeft' || e.key === 'Escape') {
        const ses = sessionOf(row)
        if (ses) {
          own()
          ses.focus()
        }
      }
      return
    }
    const isOpen = row.getAttribute('aria-expanded') === 'true'
    if (e.key === 'ArrowRight') {
      if (!isOpen) return void toggle(key)
      return void actionsOf(row)[0]?.focus()
    }
    if (e.key === 'ArrowLeft' || e.key === 'Escape') {
      if (isOpen) {
        own()
        return void toggle(key)
      }
      if (!shown.value.some((x) => x.sessionId === key)) {
        own()
        sessionOf(row)?.focus()
      }
      // Esc on a closed session row does nothing here: it stays the app's.
    }
    return
  }
  const action = target.closest<HTMLElement>('[data-ym-action]')
  if (!action) return
  const body = action.closest<HTMLElement>('[data-testid="your-move-card"]')
  const list = body ? [...body.querySelectorAll<HTMLElement>('[data-ym-action]')] : []
  const j = list.indexOf(action)
  const back = rowOfBody(body)
  if (e.key === 'ArrowRight') {
    own()
    list[j + 1]?.focus()
  } else if (e.key === 'ArrowLeft') {
    own()
    if (j > 0) list[j - 1].focus()
    else back?.focus()
  } else if (e.key === 'Escape' || e.key === 'ArrowUp') {
    // Up from a card's buttons is its own row, the stop right above them.
    own()
    back?.focus()
  } else if (back?.dataset.ymKey) walk(back.dataset.ymKey)
}
/** The buttons of the card a row opens: the session row's first card, or the card row's own. */
function actionsOf(row: HTMLElement): HTMLElement[] {
  const card = row.closest<HTMLElement>('[data-ym-card]')
  const body = card
    ? card.querySelector<HTMLElement>('[data-testid="your-move-card"]')
    : row.parentElement?.querySelector<HTMLElement>(':scope > [data-testid="your-move-card"]')
  return body ? [...body.querySelectorAll<HTMLElement>('[data-ym-action]')] : []
}
function rowOfBody(body: HTMLElement | null): HTMLElement | null {
  if (!body) return null
  const card = body.closest<HTMLElement>('[data-ym-card]')
  if (card) return card.querySelector<HTMLElement>('[data-ym-row]')
  return (
    body
      .closest<HTMLElement>('[data-ym-session]')
      ?.querySelector<HTMLElement>(':scope > [data-ym-row]') ?? null
  )
}

/** Row label — the shared session name (BUG-78, the sidebar row's own), else the
 *  "New session" placeholder. */
function labelFor(s: Session): string {
  return sessionTitle(s, sessions.allSessions, t) || t('session.newPlaceholder')
}
</script>

<template>
  <SidebarDockSection
    dock="return-here"
    island="sidebar-return"
    :label="$t('sidebar.returnHere.title')"
    :count="count"
    :oldest-at="oldestAt"
    :open="layout.returnHereOpen"
    :head-title="headTitle"
    :fixed-body="live"
    :keep="live && shown.length > 0"
    line-testid="your-move-eyebrow"
    @toggle="layout.returnHereOpen = !layout.returnHereOpen"
    @fold="layout.returnHereOpen = false"
  >
    <!-- Your move: one row per session -->
    <div v-if="live" ref="panel" class="ym-panel" @keydown="onKey">
      <YourMoveSession
        v-for="x in visible"
        :key="x.sessionId"
        :session="x"
        :open="openSessions.has(x.sessionId)"
        :open-cards="openCards"
        :page="pageOf(x.sessionId)"
        :tab-key="rovingKey"
        :heights="heights"
        :receipts="receipts"
        @toggle="toggle"
        @more="moreCards(x.sessionId)"
        @dealt="dealt"
      />
      <button
        v-if="sessionsHidden > 0"
        type="button"
        :tabindex="rovingKey === MORE_SESSIONS_KEY ? 0 : -1"
        class="ym-more"
        data-testid="your-move-more"
        data-ym-row
        :data-ym-key="MORE_SESSIONS_KEY"
        @click="moreSessions"
      >
        {{
          $t('yourMove.queue.moreSessions', {
            n: $n(Math.min(SESSION_PAGE, sessionsHidden)),
            left: $n(sessionsHidden)
          })
        }}
      </button>
    </div>

    <!-- Flat list of forgotten sessions -->
    <div v-else style="padding-bottom: 4px">
      <button
        v-for="s in sessions.forgottenSessions"
        :key="s.sessionId"
        class="group relative flex w-full cursor-pointer items-center text-left text-text-2 transition hover:bg-surface hover:text-text"
        style="height: 28px; padding-left: 12px; padding-right: 8px; gap: 8px; font-size: 12.5px"
        @click="sessions.activateSession(s.sessionId)"
      >
        <!-- Amber needs-input dot (--color-warning) -->
        <span
          class="anim-attention-dot shrink-0 rounded-full bg-warning"
          style="width: 6px; height: 6px"
          :aria-label="$t('session.statusNeedsInput')"
        />

        <!-- Session summary -->
        <span class="flex-1 truncate">{{ labelFor(s) }}</span>

        <!-- Muted folder alias -->
        <span class="shrink-0 truncate text-text-4" style="font-size: 10.5px; max-width: 96px">{{
          sessions.folderAliasOf(s.sessionId)
        }}</span>

        <!-- Dismiss (mark as seen) — role=button span so it isn't a <button>
             nested in the row <button>; stop propagation so it doesn't also jump. -->
        <span
          role="button"
          tabindex="0"
          class="flex shrink-0 items-center justify-center rounded text-text-3 transition hover:bg-surface-2 hover:text-text"
          style="width: 18px; height: 18px"
          :aria-label="$t('sidebar.returnHere.dismiss')"
          :title="$t('sidebar.returnHere.dismiss')"
          @click.stop="sessions.markSessionSeen(s.sessionId)"
          @keydown.enter.stop.prevent="sessions.markSessionSeen(s.sessionId)"
          @keydown.space.stop.prevent="sessions.markSessionSeen(s.sessionId)"
        >
          <X :size="12" :stroke-width="1.8" />
        </span>
      </button>
    </div>
  </SidebarDockSection>
</template>
