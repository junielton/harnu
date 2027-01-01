<script setup lang="ts">
/**
 * Automations P4 S-4 — the Automations takeover (design.md §6 "Automations (takeover)", spec
 * `docs/specs/2026-12-08-automations-p4-screen/spec.md` "Screen"). Rendered through
 * `TakeoverShell` like every other takeover: the shell owns the 40 px header, the title and the
 * close button; this view's icon, summary, Find and **New** reach it through the two deferred
 * `<Teleport>`s at the end of the template.
 *
 * The main screen is Needs you (when it has rows), Bots (when there are any), Workers (phase 6,
 * `WorkersSection.vue`), then Automations, and nothing for Ideas until they ship: no header, no
 * empty slot. The Automations section groups By project
 * (the default) or By subject. Opening reads `automations:list` and `automations:needs` only: the
 * 14-day bars and the right slot come with the list, never from a run file (R-13).
 *
 * `TakeoverHost.vue` mounts it for view id `scheduler` (slice S-8). Needs you and the old watchdogs
 * dialog its Review opens are S-5's. **Edit**, **Delete** and the Automation item of the New menu
 * (`AutomationsNewMenu.vue`: **New** and **New here**) set the store's one `dialog` state, and
 * `AutomationDialog.vue` (S-7), mounted here, draws it. The Bot item and a bot's card set the bots
 * store's, which `BotDialog.vue` draws.
 *
 * The detail screens, `AutomationDetail.vue`, `AutomationsProject.vue` and `BotDetail.vue`, sit
 * inside the takeover's own state (`store.nav`). Their header actions teleport with the back
 * crumb. Going back (the crumb, or Esc) returns the scroll position and the focus to the card or
 * row that opened the detail (PRD §7.17).
 *
 * Phase 6 adds the worker detail (`WorkerDetail.vue`, `{ view: 'worker', id }`): **Open session**,
 * **Wake now** while asleep and **End it**, which asks once here.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useElementSize, useNow } from '@vueuse/core'
import {
  ChevronLeft,
  ExternalLink,
  MessageCircle,
  Pencil,
  Play,
  Radio,
  Repeat,
  Search,
  Trash2,
  TriangleAlert,
  UserRound,
  Workflow,
  X,
  Zap,
  CircleStop
} from '@lucide/vue'
import { useAutomationsStore } from '../stores/automations'
import { useBotsStore } from '../stores/bots'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useWorkersStore } from '../stores/workers'
import {
  filterAutomations,
  groupAutomations,
  headerSummary,
  type Grouping,
  type Translate
} from '../lib/automations-view'
import {
  headerFit,
  filterWorkers,
  folderWorkers,
  headerActions,
  WEEK_MS,
  withWorkerFolders,
  workingCount
} from '../lib/workers-view'
import { filterBots } from '../lib/bots-view'
import AutomationGroup from './AutomationGroup.vue'
import AutomationDetail from './AutomationDetail.vue'
import AutomationDialog from './AutomationDialog.vue'
import AutomationsNeedsYou, { useNeedsAnnouncer } from './AutomationsNeedsYou.vue'
import AutomationsNewMenu, { type NewKind } from './AutomationsNewMenu.vue'
import AutomationsProject from './AutomationsProject.vue'
import BotCard from './BotCard.vue'
import BotDetail from './BotDetail.vue'
import BotDialog from './BotDialog.vue'
import WatchdogReviewDialog, { watchdogReviewRequested } from './WatchdogReviewDialog.vue'
import WorkerDetail from './WorkerDetail.vue'
import WorkersSection from './WorkersSection.vue'
import Dialog from './ui/Dialog.vue'
import Button from './ui/Button.vue'
import ToggleSwitch from './ui/ToggleSwitch.vue'

const store = useAutomationsStore()
const workers = useWorkersStore()
const bots = useBotsStore()
const sessions = useSessionsStore()
const ui = useUiStore()
const { t } = useI18n()

const now = useNow({ interval: 60_000 })

/** W, the width of the takeover itself: the width steps follow it, not the window. */
const root = ref<HTMLElement | null>(null)
const { width } = useElementSize(root)
/** 760 and under: the header summary hides (the body's parts follow a container query). */
const narrow = computed(() => width.value > 0 && width.value <= 760)
/** A worker's header gives up words as W shrinks; its actions and close never leave. */
const fit = computed(() => headerFit(store.nav.view === 'worker' ? width.value : 0))

let releaseBots: (() => void) | null = null
onMounted(() => {
  releaseBots = bots.wire()
  document.addEventListener('keydown', onEscCapture, true)
  void store.init().catch(() => {})
  void workers.init().catch(() => {})
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onEscCapture, true)
  // The dialog belongs to this screen: it does not come back the next time the screen opens.
  store.closeDialog()
  store.dispose()
  workers.cancelEnd()
  workers.resetFolds()
  workers.dispose()
  bots.closeDialog()
  bots.reviewing = null
  releaseBots?.()
})
watch(now, (at) => bots.tick(at.getTime()))

/** A project's name: the sidebar's alias, or the folder's last segment. */
function nameOf(folder: string): string {
  const known = sessions.folders.find((f) => f.path === folder)
  return known?.alias || folder.split('/').filter(Boolean).pop() || folder
}

const shownBots = computed(() => filterBots(bots.rows, store.appliedQuery, nameOf))
const routineNames = computed(() => new Map(store.items.map((a) => [a.id, a.name])))
const routineName = (id: string): string => routineNames.value.get(id) ?? ''

const visible = computed(() => filterAutomations(store.items, store.appliedQuery, nameOf))
const groups = computed(() => {
  const found = groupAutomations(visible.value, store.grouping, nameOf, now.value.getTime())
  // A search shows automations hits only, so a card with none of them stays out.
  return store.grouping === 'project' && !store.appliedQuery.trim()
    ? withWorkerFolders(found, workers.items, nameOf)
    : found
})
const searching = computed(() => store.appliedQuery.trim() !== '')

const readOnlyTip = computed(() => (store.readOnly ? t('automations.readOnly') : undefined))

// ── Workers (phase 6) ────────────────────────────────────────────────────────────────────────
const workerReadOnlyTip = computed(() => (workers.readOnly ? t('automations.readOnly') : undefined))
const visibleWorkers = computed(() => filterWorkers(workers.items, store.appliedQuery, nameOf))
/** A job to show: one in progress, or one finished this week. */
const shows = (w: (typeof workers.items)[number]): boolean =>
  w.state !== 'finished' || (w.ended?.at ?? 0) >= now.value.getTime() - WEEK_MS
const anyWorker = computed(() => workers.items.some(shows))
const workerHits = computed(() => visibleWorkers.value.some(shows))
/** A search shows only the sections with hits (PRD §7.10). */
const showAutomations = computed(() =>
  searching.value
    ? visible.value.length > 0
    : // By subject too, so the grouping switch stays at hand.
      store.items.length > 0 || workers.items.some((w) => w.state !== 'finished')
)
/** First use: nothing at all to show. */
const firstUse = computed(() => store.empty && bots.rows.length === 0 && !anyWorker.value)
const summary = computed(
  () =>
    headerSummary(store.items, store.needs.length, t as Translate, workingCount(workers.items)) ||
    // Bots or sleeping workers alone are something that exists, and all of it is quiet.
    (anyWorker.value || bots.rows.length > 0 ? t('automations.summary.quiet') : '')
)

// ── New and New here ─────────────────────────────────────────────────────────────────────────
const newOpen = ref(false)
// A menu belongs to the screen it was opened on.
watch(
  () => store.nav.view,
  () => (newOpen.value = false)
)
/** What cannot be made now, with why: automations and bots share a file, workers have their own. */
const refusedNew = computed<Partial<Record<NewKind, string>>>(() => ({
  ...(readOnlyTip.value ? { automation: readOnlyTip.value, bot: readOnlyTip.value } : {}),
  ...(workerReadOnlyTip.value ? { worker: workerReadOnlyTip.value } : {})
}))
function onNew(kind: NewKind, folder?: string): void {
  if (kind === 'automation') return store.openNew(folder)
  if (kind === 'worker') return workers.openNew(folder)
  // A project of the screen can be a general bot's home: another bot does not live in it.
  bots.openNew(folder !== undefined && bots.homes.has(folder) ? undefined : folder)
}
/** The dialog for a new routine is open over a bot's screen. */
const addingRoutine = ref(false)
/** Something on top of this screen has the keys. */
const covered = (): boolean =>
  ui.anyPopoverOpen ||
  newOpen.value ||
  store.dialog !== null ||
  bots.dialog !== null ||
  addingRoutine.value ||
  // The worker dialog and "End it" are dialogs too: they take their own Esc.
  workers.dialog !== null ||
  !!workers.endingId

// ── Find ─────────────────────────────────────────────────────────────────────────────────────
const findInput = ref<HTMLInputElement | null>(null)

function onFindInput(e: Event): void {
  store.setQuery((e.target as HTMLInputElement).value)
}

function clearFind(): void {
  store.clearQuery()
  void nextTick(() => findInput.value?.focus())
}

/**
 * Esc clears the search first, then closes the takeover. In the field the takeover's own Esc
 * binding steps aside (a text field owns Esc), so an empty field closes here.
 */
function onFindEsc(e: KeyboardEvent): void {
  e.preventDefault()
  e.stopPropagation()
  if (store.query) {
    store.clearQuery()
    return
  }
  findInput.value?.blur()
  ui.closeScheduler()
}

/**
 * Outside the field, a search with text takes the first Esc too (document capture). On a detail
 * screen Esc goes back to the main screen before it closes the takeover (PRD §7.17); a dialog
 * on top takes it first.
 */
function onEscCapture(e: KeyboardEvent): void {
  if (e.key === '/') return onSlash(e)
  if (e.key !== 'Escape' || covered()) return
  if (store.nav.view !== 'main') {
    e.preventDefault()
    e.stopPropagation()
    void goBack()
    return
  }
  if (!store.query || e.target === findInput.value) return
  e.preventDefault()
  e.stopPropagation()
  store.clearQuery()
}

/** A field that takes typed text: `/` typed there is text, not the search key. */
function takesText(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false
  return el.isContentEditable || el.closest('input, textarea, select, [contenteditable]') !== null
}

/** `/` focuses the search on the main screen (PRD §7.17), unless something else has the keys. */
function onSlash(e: KeyboardEvent): void {
  if (e.ctrlKey || e.metaKey || e.altKey || takesText(e.target)) return
  if (covered() || store.nav.view !== 'main' || !findInput.value) return
  e.preventDefault()
  findInput.value.focus()
}

/** The rows of a list that ↑ and ↓ move between: automations, finished jobs, a detail's runs. */
const LIST_ROWS = ['automation-row', 'run-row', 'finished-row'] as const

/** ↑ and ↓ move the focus to the row above or below in the same kind of list (PRD §7.17). */
function onListKey(e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
  const row = (e.target as Element | null)?.closest?.('[data-dsqa-part]')
  const part = row?.getAttribute('data-dsqa-part')
  if (!row || !root.value || !LIST_ROWS.includes(part as (typeof LIST_ROWS)[number])) return
  const rows = [...root.value.querySelectorAll<HTMLElement>(`[data-dsqa-part="${part}"]`)]
  const next = rows[rows.indexOf(row as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1)]
  e.preventDefault()
  next?.focus()
}

// ── The detail screens (slice S-6) ──────────────────────────────────────────────────────────
/** The main screen's body: its scroll position is kept across a detail. */
const mainBody = ref<HTMLElement | null>(null)
/**
 * What opens a detail on the main screen: a project's header, an automation row, a job, a bot's card, a
 * Review.
 */
const OPENERS =
  '[data-dsqa-part=project-header], [data-dsqa-part=automation-row], ' +
  '[data-dsqa-part=worker-card], [data-dsqa-part=finished-row], ' +
  '[data-dsqa-part=bot-card], [data-action=review]'
/** Where the main screen was when a detail opened: its scroll and the opener's place or job. */
let returnTo: { scrollTop: number; opener: number; worker?: string; review: boolean } | null = null

/** Note the opener before its click opens the detail (capture phase, so it runs first). */
function noteOpener(e: Event): void {
  const body = mainBody.value
  const opener = (e.target as Element | null)?.closest?.(OPENERS)
  if (!body || !opener) return
  returnTo = {
    scrollTop: body.scrollTop,
    opener: [...body.querySelectorAll(OPENERS)].indexOf(opener),
    worker: opener.getAttribute('data-worker-id') ?? undefined,
    review: opener.matches('[data-action=review]')
  }
}

/** The control in the element whose `attr` is `value`, if it is drawn. */
function within(attr: string, value: string, control: string): HTMLElement | null | undefined {
  return [...(root.value?.querySelectorAll(`[${attr}]`) ?? [])]
    .find((el) => el.getAttribute(attr) === value)
    ?.querySelector<HTMLElement>(control)
}

/**
 * Back to the main screen, at the scroll it had, with the focus on what opened the detail. From a routine that
 * a bot's screen opened, back to that screen, with the focus on the routine.
 */
async function goBack(): Promise<void> {
  const from = store.nav
  store.back()
  if (store.nav.view === 'bot' && from.view === 'automation') {
    await nextTick()
    within('data-routine-id', from.id, '[data-row-main]')?.focus()
    return
  }
  const back = returnTo
  returnTo = null
  await nextTick()
  const body = mainBody.value
  if (!body || !back) return
  body.scrollTop = back.scrollTop
  // A job's card moves as its state does, so it is found by its id. A bot's rows can be other ones by
  // now: its Review when that is what opened it, else its card.
  const openers = [...body.querySelectorAll<HTMLElement>(OPENERS)]
  const opener =
    from.view === 'bot'
      ? ((back.review
          ? within('data-row-id', `proposals:${from.id}`, '[data-action=review]')
          : undefined) ?? within('data-bot-id', from.id, '[data-action=open-bot]'))
      : back.worker
        ? openers.find((el) => el.getAttribute('data-worker-id') === back.worker)
        : openers[back.opener]
  opener?.focus({ preventScroll: true })
}

/** The way back, in the header of a detail. */
const backButton = ref<HTMLButtonElement | null>(null)
// What opened a bot or a routine is gone with its screen: the focus goes to the way back, unless the bot's own
// screen puts it on its suggestions (Review).
watch(
  () => store.nav,
  async (nav, before) => {
    const review = bots.reviewing !== null
    if ((nav.view !== 'bot' && nav.view !== 'automation') || before.view === 'automation' || review)
      return
    await nextTick()
    backButton.value?.focus({ preventScroll: true })
  }
)

const detailBot = computed(() => {
  const nav = store.nav
  return nav.view === 'bot' ? bots.rows.find((r) => r.bot.id === nav.id) : undefined
})
/** The bot whose screen the routine on show was opened from. */
const backToBot = computed(() => {
  const nav = store.nav
  return nav.view === 'automation' && nav.bot !== undefined
    ? bots.rows.find((r) => r.bot.id === nav.bot)?.bot.name
    : undefined
})
// A bot removed while its screen is open.
watch(
  () => store.nav.view === 'bot' && bots.loaded && !detailBot.value,
  (gone) => {
    if (gone) void goBack()
  }
)

const detailAutomation = computed(() => {
  const nav = store.nav
  return nav.view === 'automation' ? store.items.find((a) => a.id === nav.id) : undefined
})

// An automation deleted while its detail is open: back to the main screen.
watch(
  () => store.nav.view === 'automation' && store.loaded && !detailAutomation.value,
  (gone) => {
    if (gone) void goBack()
  }
)

const detailWorker = computed(() => {
  const nav = store.nav
  return nav.view === 'worker' ? workers.items.find((w) => w.id === nav.id) : undefined
})
const workerActions = computed(() =>
  detailWorker.value ? headerActions(detailWorker.value) : null
)
// A job that is no longer kept while its detail is open: back to the main screen.
watch(
  () => store.nav.view === 'worker' && workers.loaded && !detailWorker.value,
  (gone) => {
    if (gone) void goBack()
  }
)

function onSwitch(on: boolean): void {
  const a = detailAutomation.value
  if (a) void store.setEnabled(a.id, on)
}

// ── The grouping switch (design.md "Grouping switch") ───────────────────────────────────────
const GROUPS: readonly Grouping[] = ['project', 'subject']
const groupButtons = ref<HTMLButtonElement[]>([])

function onGroupKey(e: KeyboardEvent, i: number): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  groupButtons.value[(i + 1) % GROUPS.length]?.focus()
}

function setGroupButton(el: unknown, i: number): void {
  if (el instanceof HTMLButtonElement) groupButtons.value[i] = el
}

// ── The old watchdogs review (S-5): Needs you's Review and the Your move card's Review both ask for
// it, the card often before this view is mounted, so the request is read on mount and on every
// later change. ──────────────────────────────────────────────────────────────────────────────────
const watchdogReviewOpen = ref(false)
/** Needs you's polite live region: a row that appears while the takeover is open, once. */
const needsAnnounced = useNeedsAnnouncer(t as Translate)
watch(
  watchdogReviewRequested,
  (asked) => {
    if (!asked) return
    watchdogReviewRequested.value = false
    watchdogReviewOpen.value = true
  },
  { immediate: true }
)

const detailName = computed(() => {
  const nav = store.nav
  if (nav.view === 'automation') return store.items.find((a) => a.id === nav.id)?.name ?? ''
  if (nav.view === 'project') return nameOf(nav.id)
  if (nav.view === 'worker') return detailWorker.value?.goal ?? ''
  if (nav.view === 'bot') return detailBot.value?.bot.name ?? ''
  return ''
})
</script>

<template>
  <div
    ref="root"
    data-dsqa="automations-takeover"
    class="automations-view @container flex min-h-0 flex-1 flex-col bg-bg"
    @keydown="onListKey"
  >
    <div
      v-if="store.readOnly || workers.readOnly"
      role="status"
      data-dsqa-part="read-only-strip"
      class="flex flex-none items-start gap-2 border-b border-border bg-surface px-3 py-2 text-[11.5px] leading-normal text-text-2"
    >
      <TriangleAlert
        :size="13"
        :stroke-width="1.7"
        class="mt-0.5 flex-none text-warning"
        aria-hidden="true"
      />
      <span
        ><strong class="font-semibold text-text">{{ $t('automations.readOnly') }}</strong>
        {{ store.readOnly || workers.readOnly }}</span
      >
    </div>
    <div
      v-if="store.loadError"
      role="alert"
      data-dsqa-part="load-failed-strip"
      class="flex flex-none items-start gap-2 border-b border-red-line bg-red-soft px-3 py-2 text-[11.5px] leading-normal text-text-2"
    >
      <TriangleAlert
        :size="13"
        :stroke-width="1.7"
        class="mt-0.5 flex-none text-red"
        aria-hidden="true"
      />
      <span class="min-w-0 flex-1"
        ><strong class="font-semibold text-text">{{ $t('automations.loadFailed') }}</strong>
        {{ store.loadError }}</span
      >
      <button
        type="button"
        data-action="retry-load"
        class="flex-none font-medium text-text-2 hover:text-text"
        @click="store.refresh()"
      >
        {{ $t('automations.needs.tryAgain') }}
      </button>
    </div>
    <div
      v-if="store.refused"
      role="alert"
      data-dsqa-part="refused-strip"
      class="flex flex-none items-start gap-2 border-b border-red-line bg-red-soft px-3 py-2 text-[11.5px] leading-normal text-text-2"
    >
      <TriangleAlert
        :size="13"
        :stroke-width="1.7"
        class="mt-0.5 flex-none text-red"
        aria-hidden="true"
      />
      <span class="min-w-0 flex-1"
        ><strong class="font-semibold text-text">{{ $t('automations.notSaved') }}</strong>
        {{ store.refused }}</span
      >
      <button
        type="button"
        data-action="dismiss-refused"
        class="flex-none font-medium text-text-2 hover:text-text"
        @click="store.dismissRefused()"
      >
        {{ $t('automations.dismiss') }}
      </button>
    </div>

    <template v-if="store.nav.view === 'main'">
      <div
        v-if="firstUse"
        class="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto px-[18px] py-6"
      >
        <!-- The mockup's `.first`: the 860 column, not the scroller around it. -->
        <div
          data-dsqa-part="first-use"
          class="flex w-full max-w-[860px] flex-col items-center gap-2 text-center"
        >
          <Workflow :size="26" :stroke-width="1.7" class="text-text-4" aria-hidden="true" />
          <h2 class="text-[13px] leading-[18px] font-semibold text-text">
            {{ $t('automations.empty.title') }}
          </h2>
          <p class="text-[12.5px] leading-[18px] text-text-2">{{ $t('automations.empty.line') }}</p>
          <div
            data-dsqa-part="first-use-card"
            class="mt-4 flex w-full max-w-[400px] flex-col items-start gap-2 rounded-[var(--radius-lg)] border border-border bg-sidebar p-4 text-left"
          >
            <span
              class="flex items-center gap-2 text-[13px] leading-[18px] font-semibold text-text"
            >
              <Repeat :size="14" :stroke-width="1.7" class="text-text-3" aria-hidden="true" />
              {{ $t('automations.empty.cardTitle') }}
            </span>
            <p class="text-[12.5px] leading-[18px] text-text-2">
              {{ $t('automations.empty.cardLine') }}
            </p>
            <Button
              variant="soft"
              size="xs"
              data-action="create"
              :disabled="!!store.readOnly"
              :title="readOnlyTip"
              @click="store.openNew()"
              >{{ $t('automations.empty.create') }}</Button
            >
          </div>
        </div>
      </div>

      <div
        v-else
        ref="mainBody"
        data-dsqa-part="body"
        class="flex min-h-0 flex-1 flex-col gap-7 takeover-body overflow-auto pl-[18px] pt-[18px] pb-3"
        @click.capture="noteOpener"
      >
        <!-- Nothing is set up for it until a row exists: opening with none costs nothing (AC-12). -->
        <AutomationsNeedsYou v-if="store.needs.length > 0 && !searching" />

        <section
          v-if="shownBots.length > 0"
          data-dsqa-part="section"
          data-section="bots"
          class="flex min-w-0 flex-col gap-2.5"
          :aria-label="$t('automations.bots.title')"
        >
          <div data-dsqa-part="section-header" class="flex h-6 min-w-0 items-center gap-2">
            <UserRound
              :size="14"
              :stroke-width="1.7"
              class="flex-none text-text-3"
              aria-hidden="true"
            />
            <h2
              data-dsqa-part="section-name"
              class="text-[13px] leading-[18px] font-semibold whitespace-nowrap text-text"
            >
              {{ $t('automations.bots.title') }}
            </h2>
            <span
              data-dsqa-part="section-count"
              class="font-mono text-[11px] leading-4 text-text-3"
              >{{ shownBots.length }}</span
            >
            <span
              data-dsqa-part="section-definition"
              class="min-w-0 truncate text-[11px] leading-4 text-text-3 @max-[760px]:hidden"
              >{{ $t('automations.bots.def') }}</span
            >
          </div>
          <div class="flex min-w-0 flex-col gap-3">
            <BotCard
              v-for="row in shownBots"
              :key="row.bot.id"
              :row="row"
              :name-of="nameOf"
              :routine-name="routineName"
              :now="now.getTime()"
              @open="store.open('bot', row.bot.id)"
              @talk="bots.talk(row.bot.id)"
            />
          </div>
        </section>

        <WorkersSection
          v-if="workers.loaded && (!searching || workerHits)"
          :workers="visibleWorkers"
          :name-of="nameOf"
          :now="now.getTime()"
          scope="main"
          :finished-for="WEEK_MS"
          :finished-label="$t('automations.workers.finished')"
          :show-empty="!searching"
          @open="(id) => store.open('worker', id)"
        />

        <div
          v-if="searching && visible.length === 0 && !workerHits && shownBots.length === 0"
          data-dsqa-part="no-hits"
          class="flex min-h-14 items-center gap-3 rounded-[var(--radius-lg)] border border-dashed border-border px-3.5 text-[12.5px] text-text-3"
        >
          <span class="min-w-0 flex-1 truncate">{{
            $t('automations.search.none', { text: store.appliedQuery.trim() })
          }}</span>
          <Button variant="ghost" size="xs" data-action="clear-search" @click="clearFind">{{
            $t('automations.search.clear')
          }}</Button>
        </div>

        <section
          v-if="showAutomations"
          data-dsqa-part="section"
          data-section="automations"
          class="flex min-w-0 flex-col gap-2.5"
          :aria-label="$t('automations.title')"
        >
          <div data-dsqa-part="section-header" class="flex h-6 min-w-0 items-center gap-2">
            <Repeat
              :size="14"
              :stroke-width="1.7"
              class="flex-none text-text-3"
              aria-hidden="true"
            />
            <h2
              data-dsqa-part="section-name"
              class="text-[13px] leading-[18px] font-semibold whitespace-nowrap text-text"
            >
              {{ $t('automations.title') }}
            </h2>
            <span
              data-dsqa-part="section-count"
              class="font-mono text-[11px] leading-4 text-text-3"
              >{{ visible.length }}</span
            >
            <span
              data-dsqa-part="section-definition"
              class="min-w-0 truncate text-[11px] leading-4 text-text-3 @max-[760px]:hidden"
              >{{ $t('automations.list.def') }}</span
            >
            <span class="flex-1" />
            <div
              role="group"
              data-dsqa-part="group-toggle"
              :aria-label="$t('automations.list.group')"
              class="inline-flex h-6 flex-none overflow-hidden rounded-[var(--radius-sm)] border border-border-2"
            >
              <button
                v-for="(g, i) in GROUPS"
                :key="g"
                :ref="(el) => setGroupButton(el, i)"
                type="button"
                :data-group="g"
                :aria-pressed="store.grouping === g ? 'true' : 'false'"
                :tabindex="store.grouping === g ? 0 : -1"
                class="group-option h-[22px] px-2.5 text-[11px] whitespace-nowrap"
                @click="store.setGrouping(g)"
                @keydown="onGroupKey($event, i)"
              >
                {{
                  g === 'project'
                    ? $t('automations.list.byProject')
                    : $t('automations.list.bySubject')
                }}
              </button>
            </div>
          </div>

          <div class="automation-grid grid items-start gap-3">
            <AutomationGroup
              v-for="group in groups"
              :key="group.key"
              :group="group"
              :grouping="store.grouping"
              :name-of="nameOf"
              :worker-count="group.folder ? folderWorkers(workers.items, group.folder).length : 0"
              @open-automation="(id) => store.open('automation', id)"
              @open-project="(folder) => store.open('project', folder)"
            />
          </div>
        </section>
      </div>

      <div
        v-if="!firstUse"
        data-dsqa-part="caption"
        class="flex h-[30px] flex-none items-center gap-1.5 px-[18px] text-[11px] leading-4 text-text-3"
        :title="$t('automations.caption')"
      >
        <Radio :size="12" :stroke-width="1.7" class="flex-none" aria-hidden="true" />
        <span class="min-w-0 truncate">{{ $t('automations.caption') }}</span>
      </div>
    </template>

    <div
      v-else
      :key="`${store.nav.view} ${store.nav.id}`"
      data-dsqa-part="body"
      class="flex min-h-0 flex-1 flex-col gap-4 takeover-body overflow-auto pl-[18px] pt-[18px] pb-3"
    >
      <AutomationDetail
        v-if="store.nav.view === 'automation' && detailAutomation"
        :key="detailAutomation.id"
        :automation="detailAutomation"
        :name-of="nameOf"
      />
      <AutomationsProject
        v-else-if="store.nav.view === 'project'"
        :key="store.nav.id"
        :folder="store.nav.id"
        :automations="store.items"
        :name-of="nameOf"
        :now="now.getTime()"
        @open-automation="(id) => store.open('automation', id)"
        @open-worker="(id) => store.open('worker', id)"
      />
      <WorkerDetail
        v-else-if="store.nav.view === 'worker'"
        :id="store.nav.id"
        :key="store.nav.id"
        :name-of="nameOf"
        :now="now.getTime()"
      />
      <BotDetail
        v-else-if="detailBot"
        v-model:adding="addingRoutine"
        :row="detailBot"
        :name-of="nameOf"
        :routine-name="routineName"
        :now="now.getTime()"
      />
    </div>
    <div
      v-if="store.nav.view === 'worker'"
      data-dsqa-part="caption"
      class="flex h-[30px] flex-none items-center gap-1.5 px-[18px] text-[11px] leading-4 text-text-3"
      :title="$t('automations.worker.caption')"
    >
      <Radio :size="12" :stroke-width="1.7" class="flex-none" aria-hidden="true" />
      <span class="min-w-0 truncate">{{ $t('automations.worker.caption') }}</span>
    </div>
    <div
      v-if="store.nav.view === 'bot' && detailBot"
      data-dsqa-part="caption"
      class="flex h-[30px] flex-none items-center gap-1.5 px-[18px] text-[11px] leading-4 text-text-3"
      :title="$t('automations.bot.caption')"
    >
      <Radio :size="12" :stroke-width="1.7" class="flex-none" aria-hidden="true" />
      <span class="min-w-0 truncate">{{ $t('automations.bot.caption') }}</span>
    </div>

    <div data-dsqa-part="needs-live" aria-live="polite" aria-atomic="true" class="sr-only">
      {{ needsAnnounced }}
    </div>
    <!-- Mounted only while it is open: a closed dialog sets up nothing at open (AC-12). -->
    <WatchdogReviewDialog
      v-if="watchdogReviewOpen"
      :open="watchdogReviewOpen"
      @close="watchdogReviewOpen = false"
    />
    <!-- New, Edit, Delete and New here only set the store's one `dialog` state; this draws it.
         Mounted only while that state is set, for the same reason (AC-12). -->
    <BotDialog v-if="bots.dialog" />
    <AutomationDialog v-if="store.dialog" />
    <Dialog
      v-if="workers.endingId"
      :open="!!workers.endingId"
      data-dsqa-part="end-dialog"
      size="md"
      :title="$t('automations.worker.endTitle')"
      describedby="worker-end-body"
      initial-focus='[data-action="end-cancel"]'
      @close="workers.cancelEnd()"
    >
      <p id="worker-end-body" class="text-[12.5px] leading-[18px] text-text-2">
        {{ $t('automations.worker.endBody') }}
      </p>
      <template #footer>
        <Button variant="ghost" data-action="end-cancel" @click="workers.cancelEnd()">{{
          $t('automations.delete.cancel')
        }}</Button>
        <Button variant="danger" data-action="end-confirm" @click="workers.end()">{{
          $t('automations.worker.end')
        }}</Button>
      </template>
    </Dialog>

    <Teleport defer to="#takeover-shell-icon">
      <Workflow :size="15" :stroke-width="1.7" class="flex-none text-accent" aria-hidden="true" />
    </Teleport>
    <Teleport defer to="#takeover-shell-actions">
      <template v-if="store.nav.view === 'main'">
        <span
          v-if="summary && !narrow"
          data-dsqa-part="header-summary"
          class="truncate text-[11px] leading-4 text-text-3"
          >{{ summary }}</span
        >
        <span class="flex-1" />
        <label
          v-if="!firstUse"
          data-dsqa-part="find"
          class="find flex h-[26px] min-w-[96px] flex-[0_1_220px] items-center gap-[7px] rounded-[var(--radius-sm)] border border-border-2 bg-bg px-2 text-[11px] text-text-4"
        >
          <Search :size="12" :stroke-width="1.7" class="flex-none" aria-hidden="true" />
          <input
            ref="findInput"
            type="text"
            class="min-w-0 flex-1 bg-transparent text-text outline-none placeholder:text-text-4"
            :value="store.query"
            :placeholder="$t('automations.find')"
            :aria-label="$t('automations.findLabel')"
            @input="onFindInput"
            @keydown.esc="onFindEsc"
          />
          <button
            v-if="store.query"
            type="button"
            data-action="clear-find"
            class="-mr-[3px] flex size-4 flex-none items-center justify-center rounded-[var(--radius-sm)] text-text-3 hover:bg-surface-2 hover:text-text"
            :title="$t('automations.search.clear')"
            :aria-label="$t('automations.search.clear')"
            @click="clearFind"
          >
            <X :size="11" :stroke-width="1.7" />
          </button>
        </label>
        <AutomationsNewMenu
          v-model:open="newOpen"
          data-dsqa-part="new-button"
          :label="$t('automations.new')"
          :refused="refusedNew"
          @pick="(kind) => onNew(kind)"
        />
      </template>
      <template v-else>
        <button
          ref="backButton"
          type="button"
          data-action="back"
          :data-title-off="fit.title ? undefined : ''"
          class="flex h-6 flex-none items-center gap-1 rounded-[var(--radius-sm)] px-1.5 text-[12.5px] text-text-2 hover:bg-surface-2 hover:text-text"
          :title="fit.crumb ? undefined : (backToBot ?? $t('automations.title'))"
          :aria-label="fit.crumb ? undefined : (backToBot ?? $t('automations.title'))"
          @click="goBack"
        >
          <ChevronLeft :size="13" :stroke-width="1.7" aria-hidden="true" /><template
            v-if="fit.crumb"
            >{{ backToBot ?? $t('automations.title') }}</template
          >
        </button>
        <span class="text-text-4" aria-hidden="true">/</span>
        <span class="min-w-0 truncate text-[13px] font-medium text-text">{{ detailName }}</span>
        <span class="flex-1" />
        <template v-if="detailAutomation">
          <Button
            variant="ghost"
            size="xs"
            data-action="run-now"
            :disabled="!!store.readOnly"
            :title="readOnlyTip"
            @click="store.runNow(detailAutomation.id)"
          >
            <Play :size="12" :stroke-width="1.7" aria-hidden="true" />{{
              $t('automations.detail.runNow')
            }}
          </Button>
          <Button
            variant="ghost"
            size="xs"
            data-action="edit"
            :disabled="!!store.readOnly"
            :title="readOnlyTip"
            @click="store.openEdit(detailAutomation.id)"
          >
            <Pencil :size="12" :stroke-width="1.7" aria-hidden="true" />{{
              $t('automations.detail.edit')
            }}
          </Button>
          <button
            type="button"
            data-action="delete"
            class="flex size-[22px] flex-none items-center justify-center rounded-[var(--radius-sm)] text-text-3 hover:bg-surface-2 hover:text-text disabled:cursor-not-allowed disabled:opacity-40"
            :disabled="!!store.readOnly"
            :title="readOnlyTip ?? $t('automations.detail.delete')"
            :aria-label="$t('automations.detail.delete')"
            @click="store.openDelete(detailAutomation.id)"
          >
            <Trash2 :size="13" :stroke-width="1.7" aria-hidden="true" />
          </button>
          <ToggleSwitch
            data-dsqa-part="switch"
            :model-value="detailAutomation.enabled"
            :disabled="!!store.readOnly"
            :title="readOnlyTip"
            :aria-label="$t('automations.detail.enabled')"
            @update:model-value="onSwitch"
          />
        </template>
        <template v-else-if="detailWorker && workerActions">
          <Button
            v-if="workerActions.openSession"
            variant="ghost"
            size="xs"
            data-action="open-session"
            :title="fit.buttons ? undefined : $t('automations.worker.openSession')"
            :aria-label="fit.buttons ? undefined : $t('automations.worker.openSession')"
            @click="sessions.activateSession(detailWorker.sessionId!)"
          >
            <ExternalLink :size="12" :stroke-width="1.7" aria-hidden="true" />
            <template v-if="fit.buttons">{{ $t('automations.worker.openSession') }}</template>
          </Button>
          <Button
            v-if="workerActions.wakeNow"
            variant="ghost"
            size="xs"
            data-action="wake-now"
            :disabled="!!workers.readOnly"
            :title="
              workerReadOnlyTip ?? (fit.buttons ? undefined : $t('automations.worker.wakeNow'))
            "
            :aria-label="fit.buttons ? undefined : $t('automations.worker.wakeNow')"
            @click="workers.wakeNow(detailWorker.id)"
          >
            <Zap :size="12" :stroke-width="1.7" aria-hidden="true" />
            <template v-if="fit.buttons">{{ $t('automations.worker.wakeNow') }}</template>
          </Button>
          <Button
            v-if="workerActions.end"
            variant="danger"
            size="xs"
            data-action="end-worker"
            :disabled="!!workers.readOnly"
            :title="workerReadOnlyTip ?? (fit.buttons ? undefined : $t('automations.worker.end'))"
            :aria-label="fit.buttons ? undefined : $t('automations.worker.end')"
            @click="workers.askEnd(detailWorker.id)"
          >
            <template v-if="fit.buttons">{{ $t('automations.worker.end') }}</template>
            <CircleStop v-else :size="12" :stroke-width="1.7" aria-hidden="true" />
          </Button>
        </template>
        <template v-else-if="detailBot">
          <Button
            variant="ghost"
            size="xs"
            data-action="edit-bot"
            @click="bots.openEdit(detailBot.bot.id)"
          >
            <Pencil :size="12" :stroke-width="1.7" aria-hidden="true" />{{
              $t('automations.detail.edit')
            }}
          </Button>
          <Button
            variant="primary"
            size="xs"
            data-action="talk"
            @click="bots.talk(detailBot.bot.id)"
          >
            <MessageCircle :size="12" :stroke-width="1.7" aria-hidden="true" />{{
              $t('automations.bots.talk')
            }}
          </Button>
        </template>
        <AutomationsNewMenu
          v-else-if="store.nav.view === 'project'"
          v-model:open="newOpen"
          data-action="new-here"
          :label="$t('automations.newHere')"
          :refused="refusedNew"
          @pick="(kind) => store.nav.view === 'project' && onNew(kind, store.nav.id)"
        />
      </template>
    </Teleport>
  </div>
</template>

<style scoped>
/* At its narrowest the shell's own title goes too: the back chevron says where it leads. The
   header is the shell's, so the back button says when, and no other takeover matches. */
:global([data-dsqa-part='header']:has([data-title-off]) > [data-dsqa-part='header-title']) {
  display: none;
}
/* A classic scrollbar never narrows the content (design.md, Automations "Frame": Body
   scrollbar). The content is the takeover's width less the two 18 margins, measured on the
   takeover (`100cqw`), not on the scroller, so a 15 px scrollbar sits in the right margin. */
.takeover-body > * {
  width: calc(100cqw - 36px);
}
.automation-grid {
  grid-template-columns: repeat(auto-fill, minmax(min(400px, 100%), 1fr));
}
.group-option {
  color: var(--color-text-3);
  transition:
    color var(--dur-fast) var(--ease),
    background var(--dur-fast) var(--ease);
}
.group-option:hover {
  color: var(--color-text);
}
.group-option[aria-pressed='true'] {
  background: var(--color-surface-2);
  color: var(--color-text);
}
/* The takeover's ring (design.md "Keyboard and accessibility"): 2 px --color-accent at offset 2
   on every control of the screen, the header actions teleported into the shell's header included.
   Text fields keep their own focus border instead. */
.automations-view :deep(:focus-visible:not(.no-default-ring):not(input, textarea, select)),
button:focus-visible:not(.no-default-ring),
[data-action]:focus-visible:not(.no-default-ring) {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.find:focus-within {
  border-color: var(--color-accent-line);
}
</style>
