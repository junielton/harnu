<script setup lang="ts">
/**
 * One session of Return here in Your move mode Live (design.md §6 "RETURN HERE in Your move mode
 * Live", variation A of docs/design/your-move-by-session/).
 *
 * Closed, it is one 46px button over two lines: the session name and folder, then the ask that
 * has waited longest, with the age and the count in a 28px right lane. Open, it shows that oldest
 * card's body and the session's other cards as 28px ask rows; each opens in place. A closed
 * session renders no card at all (spec AC-17).
 *
 * The panel (`SidebarReturnZone.vue`) owns what is open, the order, the keyboard and what is held
 * in place; this component only draws it. Model-written text is interpolated, never `v-html`.
 */
import { computed, defineComponent, h, type VNode } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CardView } from '../../../main/your-move/core'
import {
  QUEUE_PAGE,
  SESSIONLESS_KEY,
  askText,
  formatAge,
  formatClock,
  moreKeyOf,
  type ShownSession
} from '../lib/your-move-view'
import { sessionTitle } from '../lib/session-label'
import { useSessionsStore } from '../stores/sessions'
import { useYourMoveStore } from '../stores/your-move'
import YourMoveCard from './YourMoveCard.vue'

const props = defineProps<{
  session: ShownSession
  open: boolean
  openCards: ReadonlySet<string>
  /** How many of the session's cards an open session renders (spec AC-17). */
  page: number
  /** The row key that holds the panel's one tab stop. */
  tabKey: string | null
  heights: ReadonlyMap<string, number>
  receipts: ReadonlyMap<string, string>
}>()
const emit = defineEmits<{
  toggle: [key: string]
  more: []
  dealt: [cardId: string, hadFocus: boolean]
}>()

const { t, te } = useI18n()
const sessions = useSessionsStore()
const yourMove = useYourMoveStore()

const MINUTE = 60_000

const first = computed(() => props.session.cards[0])
/** The row of the cards with no session is named for where they come from, with no folder. */
const sessionless = computed(() => props.session.sessionId === SESSIONLESS_KEY)
// One lookup by id into the store's index: naming a session never scans the folders (BUG-261).
const known = computed(() => sessions.sessionIndex.get(sessions.rowIdOf(props.session.sessionId)))
const name = computed(() => {
  if (sessionless.value) return t('automations.title')
  const s = known.value?.session
  return (s && sessionTitle(s, sessions.allSessions, t)) || props.session.sessionId.slice(0, 8)
})
const folder = computed(() => {
  if (sessionless.value) return ''
  const f = first.value?.card.folder ?? ''
  return known.value?.folderAlias || f.split('/').filter(Boolean).pop() || f
})

const askOf = (c: CardView): string => askText(c, t, te)

/**
 * The oldest card's clock to the minute, for the row's tooltip and name: it changes once a
 * minute, so the 1 s store clock does not re-render the row (BUG-261).
 */
const nowMinute = computed(() => Math.floor(yourMove.now / MINUTE))
/** `formatClock` to the minute (`00m` in the first one): a tooltip needs no seconds. */
const clockOf = (openedAt: number): string => {
  const m = Math.max(0, nowMinute.value - Math.floor(openedAt / MINUTE))
  return m > 0 ? formatClock(m * MINUTE) : '00m'
}
const oldestClock = computed(() => (first.value ? clockOf(first.value.card.openedAt) : ''))
const cardsText = computed(() =>
  t('yourMove.queue.cards', { n: props.session.left }, props.session.left)
)
/** `name · folder`, or the name alone: the row of the sessionless cards has no folder. */
const who = (separator: string): string =>
  [name.value, folder.value].filter(Boolean).join(separator)
const rowTitle = computed(() =>
  t('yourMove.queue.rowTitle', {
    who: who(' · '),
    cards: cardsText.value,
    clock: oldestClock.value
  })
)
const rowLabel = computed(() =>
  t('yourMove.queue.rowLabel', {
    who: who(', '),
    cards: cardsText.value,
    clock: oldestClock.value,
    ask: first.value ? askOf(first.value.card) : ''
  })
)

/** The rows under the open card: the session's other cards, up to the page. */
const rest = computed(() => props.session.cards.slice(1, Math.max(1, props.page)))
const hidden = computed(() => Math.max(0, props.session.cards.length - Math.max(1, props.page)))

/* eslint-disable vue/one-component-per-file -- two render-only children, private to this row: being
   components is what isolates the 1 s clock to the age span (BUG-261). */
/**
 * A row's age. Its own component, so the queue's 1 s timer re-renders this span and nothing else;
 * the text (largest unit only) changes at most once a minute (BUG-261, BUG-271).
 */
const RowAge = defineComponent({
  props: { openedAt: { type: Number, required: true } },
  setup(p) {
    const age = computed(() => formatAge(yourMove.now - p.openedAt))
    return () => h('span', { class: 'ym-t', 'data-ym-age': '' }, age.value)
  }
})

/** A chevron cropped to its ink (19 of 24 units), so it ends on the digits' x. */
const chevron = (up: boolean, cls: string): VNode =>
  h(
    'svg',
    {
      class: `ym-ic ${cls}`,
      width: 9.5,
      height: 12,
      viewBox: '0 0 19 24',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 1.8,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'aria-hidden': 'true'
    },
    [h('path', { d: up ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6' })]
  )
const Lane = defineComponent({
  props: { openedAt: { type: Number, required: true }, open: Boolean, chevrons: Boolean },
  setup(p) {
    return () =>
      h('span', { class: 'ym-lane' }, [
        h(RowAge, { openedAt: p.openedAt }),
        ...(p.chevrons ? [chevron(p.open, 'ym-up'), chevron(!p.open, 'ym-dn')] : [])
      ])
  }
})

/* eslint-enable vue/one-component-per-file */

const tabIndexOf = (key: string): number => (props.tabKey === key ? 0 : -1)
const rowTip = (c: CardView, open: boolean): string => {
  const waiting = t('yourMove.card.clock', { time: clockOf(c.openedAt) })
  return open ? waiting : `${askOf(c)}\n${waiting}`
}
</script>

<template>
  <div
    v-if="first"
    class="ym-ses"
    :class="open && 'ym-open'"
    :data-ym-session="session.sessionId"
    :data-open="open"
  >
    <button
      type="button"
      class="ym-l1"
      data-ym-row
      :data-ym-key="session.sessionId"
      :tabindex="tabIndexOf(session.sessionId)"
      :aria-expanded="open"
      :title="rowTitle"
      :aria-label="rowLabel"
      @click="emit('toggle', session.sessionId)"
    >
      <span class="ym-tx">
        <span class="ym-nm truncate" data-ym-name>{{ name }}</span>
        <span v-if="folder" class="ym-fo truncate" data-ym-folder>{{ folder }}</span>
        <Lane :opened-at="first.card.openedAt" :open="open" chevrons />
      </span>
    </button>
    <div class="ym-ask1" :class="first.gone && 'ym-done'">
      <span class="ym-q" :title="open ? undefined : askOf(first.card)" data-ym-ask>{{
        askOf(first.card)
      }}</span>
      <!-- The figure is always there, hidden at one: an empty box would change the line for a frame. -->
      <span
        class="ym-cnt"
        :class="{ 'ym-cnt-off': session.left < 2 }"
        :aria-hidden="session.left > 1 ? undefined : 'true'"
        data-ym-count
        >{{ session.left }}</span
      >
    </div>

    <template v-if="open">
      <YourMoveCard
        :card="first.card"
        :gone="first.gone"
        :receipt="receipts.get(first.card.id)"
        :height="heights.get(first.card.id)"
        @dealt="(f: boolean) => emit('dealt', first!.card.id, f)"
      />
      <div v-if="rest.length" class="ym-rest">
        <div v-for="c in rest" :key="c.card.id" :data-ym-card="c.card.id">
          <button
            type="button"
            class="ym-row"
            :class="c.gone && 'ym-done'"
            data-ym-row
            :data-ym-key="c.card.id"
            :tabindex="tabIndexOf(c.card.id)"
            :aria-expanded="openCards.has(c.card.id)"
            :title="rowTip(c.card, openCards.has(c.card.id))"
            @click="emit('toggle', c.card.id)"
          >
            <span class="ym-q">{{ askOf(c.card) }}</span>
            <Lane :opened-at="c.card.openedAt" />
          </button>
          <YourMoveCard
            v-if="openCards.has(c.card.id)"
            :card="c.card"
            :gone="c.gone"
            :receipt="receipts.get(c.card.id)"
            :height="heights.get(c.card.id)"
            @dealt="(f: boolean) => emit('dealt', c.card.id, f)"
          />
        </div>
        <button
          v-if="hidden > 0"
          type="button"
          :tabindex="tabIndexOf(moreKeyOf(session.sessionId))"
          class="ym-more"
          data-testid="your-move-more-cards"
          data-ym-row
          :data-ym-key="moreKeyOf(session.sessionId)"
          @click="emit('more')"
        >
          {{ $t('yourMove.queue.more', { n: $n(Math.min(QUEUE_PAGE, hidden)), left: $n(hidden) }) }}
        </button>
      </div>
    </template>
  </div>
</template>
