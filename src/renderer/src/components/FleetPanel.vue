<script setup lang="ts">
/**
 * The Fleet panel (design.md §6 "Fleet icon and panel", tabs shell spec "The Fleet"). Floats above the
 * footer's right end and takes no room from the panes. Urgent sessions (needs input, errored, stuck) are
 * cards with what they wait on; the others are one line each, all of them unless the operator set a
 * fold count in the filter popover. A needs-input card has
 * no Allow or Deny: Needs you owns it (BUG-2), and the card links to its row there. The order button and
 * the state filter are the removed Fleet rail's, stored under its keys (`stores/layout.ts`).
 *
 * Not a popover: no click elsewhere closes it and no other footer popover does either. Its `x`, the
 * footer icon, Esc while it has the focus, a click on a session and a click on a browser page it covers
 * close it. It also opens by itself for a failed or stuck session (`lib/fleet-arrival.ts`) and never
 * takes the focus when it does. While the pointer is over it, it never gets shorter, and its filter
 * popover hangs from the panel's bottom, so the control under the pointer does not move.
 */
import FleetRing from './FleetRing.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { onClickOutside, useNow } from '@vueuse/core'
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  Inbox,
  Layers,
  ListFilter,
  TriangleAlert,
  X
} from '@lucide/vue'
import { useSessionsStore } from '../stores/sessions'
import { useLayoutStore } from '../stores/layout'
import { useUiStore } from '../stores/ui'
import { useNativeOverlay } from '../composables/useNativeOverlay'
import { sessionTitle } from '../lib/session-label'
import {
  FLEET_FOLD_BOUNDS,
  FLEET_LIST_STATES,
  fleetCounts,
  fleetPanelView,
  orderFleetList,
  type FleetEntry,
  type FleetListState
} from '../lib/fleet-list'
import { failureBadge } from './failure-badge'
import { humanizeDuration } from './usage-format'
import Stepper from './ui/Stepper.vue'
import ToggleSwitch from './ui/ToggleSwitch.vue'

const sessions = useSessionsStore()
const layout = useLayoutStore()
const ui = useUiStore()
const { t } = useI18n()
const now = useNow({ interval: 30_000 })

const showAll = ref(false)
const filterOpen = ref(false)

const ordered = computed(() => orderFleetList(sessions.fleetEntries, layout.fleetOrder))
/** Unfiltered: the filter changes the list only, never the counts. */
const counts = computed(() => fleetCounts(sessions.fleetEntries))
const view = computed(() =>
  fleetPanelView(ordered.value, {
    hidden: layout.fleetHiddenStates,
    showAll: showAll.value,
    foldAfter: layout.fleetFoldAfter
  })
)
// A new fold count applies at once, also to a list the operator had unfolded.
watch(
  () => layout.fleetFoldAfter,
  () => (showAll.value = false)
)
const filterActive = computed(() => layout.fleetHiddenStates.size > 0)
const allHidden = computed(
  () => ordered.value.length > 0 && view.value.cards.length + view.value.rows.length === 0
)

const STATE_KEY: Record<FleetListState, string> = {
  'needs-input': 'needsInput',
  errored: 'errored',
  stuck: 'stuck',
  working: 'working',
  done: 'done'
}
const stateLabel = (state: FleetListState): string => t(`fleet.state.${STATE_KEY[state]}`)

function titleOf(id: string): string {
  const s = sessions.findSessionById(id)
  return (s && sessionTitle(s, sessions.allSessions, t)) || t('session.newPlaceholder')
}

function stateAgeMs(id: string): number | null {
  const since = sessions.fleetStateSince(id)
  return since === null ? null : Math.max(0, now.value.getTime() - since)
}

function ageOf(id: string): string {
  const ms = stateAgeMs(id)
  if (ms === null) return ''
  return ms < 60_000 ? t('fleet.now') : humanizeDuration(ms)
}

/** What the session waits on: the question, the failure or the silence. */
function lineOf(e: FleetEntry): string {
  const s = sessions.findSessionById(e.sessionId)
  if (e.state === 'needs-input') {
    return s?.whatsHappening || t('fleet.line.needsInput')
  }
  if (e.state === 'errored') {
    const badge = s && failureBadge(s.failureReason, s.resetsAt, now.value.getTime())
    return badge ? t(badge.labelKey) : t('fleet.line.failed')
  }
  if (e.state === 'stuck') {
    return t('fleet.line.stuck', { time: humanizeDuration(stateAgeMs(e.sessionId) ?? 0) })
  }
  return s?.whatsHappening ?? ''
}

const cards = computed(() =>
  view.value.cards.map((e) => {
    const title = titleOf(e.sessionId)
    const folder = sessions.folderHeaderLabelOf(e.sessionId)
    const line = lineOf(e)
    return {
      ...e,
      title,
      folder,
      age: ageOf(e.sessionId),
      words: line.split(/(\s+)/).filter(Boolean),
      label: `${title}, ${stateLabel(e.state)}, ${folder}`
    }
  })
)

const rows = computed(() =>
  view.value.rows.map((e) => {
    const folder = sessions.folderHeaderLabelOf(e.sessionId)
    const line = lineOf(e)
    return {
      ...e,
      title: titleOf(e.sessionId),
      age: ageOf(e.sessionId),
      tip: line ? `${folder}: ${line}` : folder
    }
  })
)

const moreLabel = computed(() => {
  if (showAll.value) return t('fleet.showLess')
  return (['working', 'done'] as const)
    .filter((s) => (view.value.folded[s] ?? 0) > 0)
    .map((s) => {
      const n = view.value.folded[s] ?? 0
      return t(`fleet.more.${s}`, n, { named: { n } })
    })
    .join(' · ')
})

const orderLabel = computed(() =>
  t(layout.fleetOrder === 'newest-first' ? 'fleet.order.newestFirst' : 'fleet.order.oldestFirst')
)

function openSession(id: string): void {
  sessions.activateSession(id)
  ui.closeFleetPanel()
}

/** BUG-2: Needs you owns a session that waits on the operator. Reveal its row there, close the panel. */
function openInNeedsYou(id: string): void {
  layout.revealInNeedsYou(id)
  ui.closeFleetPanel()
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape') return
  e.stopPropagation()
  if (filterOpen.value) filterOpen.value = false
  else ui.closeFleetPanel()
}

// A browser page under the panel freezes into a still picture instead of drawing over it.
const rootEl = ref<HTMLElement | null>(null)
useNativeOverlay('fleet-panel', rootEl)

// Tabs shell S-4: a click on the still picture of a browser page the panel covers closes the panel. The page
// thaws, and main gives it the keyboard back (`view-host.ts`), so the operator goes on where they were.
function onPagePointerDown(e: PointerEvent): void {
  const picture = (e.target as Element | null)?.closest?.('[data-testid="browser-frozen"]')
  const panel = rootEl.value
  if (!picture || !panel) return
  const a = picture.getBoundingClientRect()
  const b = panel.getBoundingClientRect()
  if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
    ui.closeFleetPanel()
  }
}
onMounted(() => document.addEventListener('pointerdown', onPagePointerDown, true))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onPagePointerDown, true))

// The filter popover closes on a click outside it and its button; the panel does not.
const filterEl = ref<HTMLElement | null>(null)
const filterButtonEl = ref<HTMLElement | null>(null)
onClickOutside(filterEl, () => (filterOpen.value = false), { ignore: [filterButtonEl] })
// Over a short panel the popover reaches above it, so a browser page there freezes for it too.
useNativeOverlay('fleet-filter', filterEl)

// The popover opens under the header, then hangs from the panel's bottom, which never moves: a fold
// change that grows or shortens the panel leaves it where it is. Over a panel too short for it, its
// bottom is the panel's bottom, so it stays on screen.
const FILTER_TOP = 34
const filterBottom = ref<number | null>(null)
watch(filterOpen, async (open) => {
  filterBottom.value = null
  if (!open) return
  await nextTick()
  if (!rootEl.value || !filterEl.value) return
  const room = rootEl.value.offsetHeight - FILTER_TOP - filterEl.value.offsetHeight
  filterBottom.value = Math.max(0, room)
})

// While the pointer is over the panel it never gets shorter: it keeps the tallest height it reached, so the
// control under the pointer does not move when a session leaves the list. Once the pointer leaves, the
// panel fits its content again (2026-12-04 tester notes: an auto-opened panel kept a tall, empty height).
const panelEl = ref<HTMLElement | null>(null)
const minHeight = ref(0)
const pointerInside = ref(false)
let observer: ResizeObserver | null = null
// The layout height, not the drawn box: the opening animation scales the panel, and a height read
// mid-animation would let it shrink by that much afterwards.
const layoutHeight = (): number => panelEl.value?.offsetHeight ?? 0
function onPanelEnter(): void {
  pointerInside.value = true
  minHeight.value = layoutHeight()
}
function onPanelLeave(): void {
  pointerInside.value = false
  minHeight.value = 0
}
onMounted(() => {
  if (typeof ResizeObserver === 'undefined' || !panelEl.value) return
  observer = new ResizeObserver(() => {
    if (!pointerInside.value) return
    const h = layoutHeight()
    if (h > minHeight.value) minHeight.value = h
  })
  observer.observe(panelEl.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    ref="rootEl"
    data-fleet-panel
    class="anim-fade-in-scale fixed z-40 text-text"
    style="right: 8px; bottom: 32px; width: 300px; font-size: 12px; line-height: 1.45"
    @keydown="onKeydown"
    @pointerenter="onPanelEnter"
    @pointerleave="onPanelLeave"
  >
    <section
      ref="panelEl"
      data-dsqa-part="fleet-panel"
      class="flex flex-col overflow-hidden rounded-lg border border-border-2 bg-sidebar shadow-pop"
      :style="{
        maxHeight: 'min(640px, calc(100vh - 40px))',
        minHeight: minHeight ? `${minHeight}px` : undefined
      }"
      :aria-label="t('fleet.title')"
    >
      <header
        class="flex shrink-0 items-center border-b border-border text-text-2"
        style="height: 30px; gap: 6px; padding: 0 4px 0 12px; font-size: 12px"
      >
        <Layers :size="12" :stroke-width="1.7" class="shrink-0" aria-hidden="true" />
        <span class="font-medium">{{ t('fleet.title') }}</span>
        <span class="min-w-0 flex-1" />
        <button
          type="button"
          data-fleet-order
          class="grid shrink-0 place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
          style="width: 22px; height: 22px"
          :title="orderLabel"
          :aria-label="orderLabel"
          @click="layout.toggleFleetOrder()"
        >
          <ArrowDownWideNarrow
            v-if="layout.fleetOrder === 'newest-first'"
            :size="13"
            :stroke-width="1.7"
          />
          <ArrowUpNarrowWide v-else :size="13" :stroke-width="1.7" />
        </button>
        <button
          ref="filterButtonEl"
          type="button"
          data-fleet-filter-button
          :data-active="filterActive"
          class="relative grid shrink-0 place-items-center rounded-sm transition-colors hover:bg-surface-2"
          :class="[
            filterActive ? 'text-accent' : 'text-text-3 hover:text-text',
            filterOpen ? 'bg-surface-2 text-text' : ''
          ]"
          style="width: 22px; height: 22px"
          :title="t('fleet.filter.title')"
          :aria-label="t('fleet.filter.title')"
          :aria-expanded="filterOpen"
          @click="filterOpen = !filterOpen"
        >
          <ListFilter :size="13" :stroke-width="1.7" />
          <span
            v-if="filterActive"
            class="absolute rounded-full bg-accent"
            style="top: 2px; right: 2px; width: 6px; height: 6px"
          />
        </button>
        <button
          type="button"
          data-fleet-close
          class="grid shrink-0 place-items-center rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
          style="width: 22px; height: 22px"
          :title="t('fleet.close')"
          :aria-label="t('fleet.close')"
          @click="ui.closeFleetPanel()"
        >
          <X :size="13" :stroke-width="1.7" />
        </button>
      </header>

      <!-- An urgent session the filter hides is never silent. -->
      <button
        v-if="view.hiddenUrgent > 0"
        type="button"
        data-fleet-hidden
        class="flex w-full shrink-0 items-center border-b border-border text-left text-warning transition-colors hover:bg-surface"
        style="gap: 6px; padding: 7px 12px; font-size: 11px"
        @click="layout.showAllFleetStates()"
      >
        <TriangleAlert :size="12" :stroke-width="1.8" class="shrink-0" aria-hidden="true" />
        <span class="min-w-0 flex-1">{{
          t('fleet.filter.hiddenUrgent', view.hiddenUrgent, { named: { n: view.hiddenUrgent } })
        }}</span>
        <span class="shrink-0 underline" style="font-size: 10.5px">{{
          t('fleet.filter.showAll')
        }}</span>
      </button>

      <div class="scrollable flex min-h-0 flex-col overflow-y-auto" style="gap: 6px; padding: 8px">
        <div
          v-for="card in cards"
          :key="card.sessionId"
          :data-fleet-card="card.sessionId"
          data-dsqa-part="fleet-card"
          class="shrink-0 overflow-hidden rounded border bg-surface"
          :class="card.state === 'needs-input' ? 'border-warning-line' : 'border-red-line'"
        >
          <button
            type="button"
            data-fleet-open
            class="group flex w-full min-w-0 flex-col text-left"
            style="gap: 3px; padding: 7px 10px"
            :title="t('fleet.open')"
            :aria-label="card.label"
            @click="openSession(card.sessionId)"
          >
            <span class="flex w-full items-center" style="gap: 8px">
              <FleetRing :state="card.state" />
              <!-- Title and age share one baseline; the pair is centred on the ring. -->
              <span class="flex min-w-0 flex-1 items-baseline" style="gap: 8px">
                <span
                  class="min-w-0 flex-1 truncate text-ui text-text underline-offset-[3px] group-hover:underline"
                  >{{ card.title }}</span
                >
                <span
                  class="shrink-0 text-right text-caption tabular-nums text-text-4"
                  style="min-width: 24px"
                  >{{ card.age }}</span
                >
              </span>
            </span>
            <span
              class="w-full whitespace-pre-wrap font-mono text-caption text-text-2 [overflow-wrap:anywhere]"
              style="padding-left: 24px"
              ><template v-for="(word, i) in card.words" :key="i"
                ><span v-if="word.trim()" class="inline-block max-w-full">{{ word }}</span
                ><template v-else>{{ word }}</template></template
              ></span
            >
            <span class="w-full truncate text-caption text-text-4" style="padding-left: 24px">{{
              card.folder
            }}</span>
          </button>
          <button
            v-if="card.state === 'needs-input'"
            type="button"
            data-fleet-needs-you
            class="flex items-center text-caption text-text-3 underline-offset-[3px] transition-colors hover:text-text hover:underline"
            style="gap: 5px; padding: 0 10px 8px 34px"
            :title="t('fleet.openInNeedsYouTitle')"
            :aria-label="t('fleet.openInNeedsYouAria', { session: card.title })"
            @click="openInNeedsYou(card.sessionId)"
          >
            <Inbox :size="12" :stroke-width="1.7" class="shrink-0" aria-hidden="true" />
            {{ t('fleet.openInNeedsYou') }}
          </button>
        </div>

        <div v-if="rows.length || view.foldable" class="shrink-0">
          <button
            v-for="row in rows"
            :key="row.sessionId"
            type="button"
            :data-fleet-row="row.sessionId"
            class="flex w-full items-center rounded-sm text-left text-text-2 transition-colors hover:bg-surface hover:text-text"
            style="height: 26px; gap: 8px; padding: 0 10px; font-size: 12px"
            :title="row.tip"
            @click="openSession(row.sessionId)"
          >
            <span
              v-if="row.state === 'done'"
              class="grid shrink-0 place-items-center text-text-4"
              style="width: 16px; height: 16px"
              aria-hidden="true"
            >
              <Check :size="12" :stroke-width="1.8" />
            </span>
            <FleetRing v-else :state="row.state" />
            <span class="flex min-w-0 flex-1 items-baseline" style="gap: 8px">
              <span class="min-w-0 flex-1 truncate">{{ row.title }}</span>
              <span
                class="shrink-0 text-right text-caption tabular-nums text-text-4"
                style="min-width: 24px"
                >{{ row.age }}</span
              >
            </span>
          </button>
          <button
            v-if="view.foldable"
            type="button"
            data-fleet-more
            class="w-full rounded-sm text-left text-caption text-text-4 transition-colors hover:bg-surface hover:text-text-2"
            style="height: 26px; padding: 0 10px 0 34px"
            :aria-expanded="showAll"
            @click="showAll = !showAll"
          >
            {{ moreLabel }}
          </button>
        </div>

        <button
          v-if="allHidden"
          type="button"
          data-fleet-all-hidden
          class="w-full text-center text-text-4 transition-colors hover:text-text-2"
          style="padding: 20px 12px; font-size: 12px"
          @click="layout.showAllFleetStates()"
        >
          {{ t('fleet.filter.allHidden') }} · {{ t('fleet.filter.showAll') }}
        </button>
        <p
          v-else-if="ordered.length === 0"
          class="text-center text-text-4"
          style="padding: 20px 12px; font-size: 12px"
        >
          {{ t('fleet.empty') }}
        </p>
      </div>
    </section>

    <div
      v-if="filterOpen"
      ref="filterEl"
      data-fleet-filter
      role="dialog"
      :aria-label="t('fleet.filter.title')"
      class="anim-fade-in-scale absolute overflow-hidden rounded-sm border border-border-2 bg-surface shadow-pop"
      :style="filterBottom === null ? { top: `${FILTER_TOP}px` } : { bottom: `${filterBottom}px` }"
      style="right: 28px; width: 220px; z-index: 1"
    >
      <div
        class="flex items-center border-b border-border text-text"
        style="height: 32px; padding: 0 10px; font-size: 11.5px; font-weight: 500"
      >
        <span class="min-w-0 flex-1">{{ t('fleet.filter.title') }}</span>
        <button
          v-if="filterActive"
          type="button"
          class="rounded-sm text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
          style="padding: 2px 5px; font-size: 10.5px; font-weight: 500"
          @click="layout.showAllFleetStates()"
        >
          {{ t('fleet.filter.showAll') }}
        </button>
      </div>
      <div
        v-for="state in FLEET_LIST_STATES"
        :key="state"
        :data-fleet-filter-row="state"
        class="flex items-center text-text-2"
        style="gap: 8px; padding: 6px 10px; font-size: 11.5px"
      >
        <Check
          v-if="state === 'done'"
          :size="11"
          :stroke-width="1.8"
          class="shrink-0 text-text-4"
          aria-hidden="true"
        />
        <span
          v-else
          class="shrink-0 rounded-full"
          :class="{
            'anim-attention-blink bg-warning': state === 'needs-input',
            'bg-red': state === 'errored',
            'border border-red': state === 'stuck',
            'bg-green': state === 'working'
          }"
          style="width: 6px; height: 6px; margin: 0 2.5px"
          aria-hidden="true"
        />
        <span class="min-w-0 flex-1 truncate">{{ stateLabel(state) }}</span>
        <span
          data-fleet-count
          class="shrink-0 tabular-nums text-text-4"
          style="font-size: 10.5px"
          >{{ counts[state] }}</span
        >
        <ToggleSwitch
          :model-value="!layout.fleetHiddenStates.has(state)"
          :aria-label="t('fleet.filter.toggleAria', { state: stateLabel(state) })"
          @update:model-value="layout.toggleFleetState(state)"
        />
      </div>
      <div
        data-fleet-fold
        class="flex items-center border-t border-border text-text-2"
        style="gap: 8px; padding: 6px 10px; font-size: 11.5px"
      >
        <span class="min-w-0 flex-1">{{ t('fleet.filter.foldRows') }}</span>
        <Stepper
          :value="layout.fleetFoldAfter ?? t('fleet.filter.foldAll')"
          :label="t('fleet.filter.foldRows')"
          :decrease-label="t('fleet.filter.foldFewer')"
          :increase-label="t('fleet.filter.foldMore')"
          :can-decrease="layout.fleetFoldAfter !== null"
          :can-increase="(layout.fleetFoldAfter ?? 0) < FLEET_FOLD_BOUNDS.max"
          @decrease="layout.stepFleetFoldAfter(-1)"
          @increase="layout.stepFleetFoldAfter(1)"
        />
      </div>
    </div>
  </div>
</template>
