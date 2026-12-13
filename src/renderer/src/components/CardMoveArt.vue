<script setup lang="ts">
/* global Keyframe, KeyframeAnimationOptions */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { CARD_CREATE_MS, cardMoveSchedule, parseCssMs } from '../lib/card-move-toast'

/**
 * T874: the card-move toast's mini-board (design.md §6 Toast, "Status-change art"; §7
 * Motion, "Card move"). Two tall wordless columns with ghost cards; one highlighted card lifts,
 * slides from the left column to the right one and settles, then the destination column breathes once. Generic on
 * purpose: the columns never map the board's real statuses.
 *
 * T902: with `create`, the same two-column frame announces a new card instead: nothing travels, a
 * dashed empty slot appears at the top of the left column and the card fades and scales into it.
 *
 * Every colour is a theme utility (`fill-*` / `stroke-*` → `var(--color-*)`), so a theme switch
 * recolours the art live. Motion is the Web Animations API on the SVG groups, timed by the pure
 * `cardMoveSchedule`; under `prefers-reduced-motion` (or without WAAPI) the art sits on its end
 * frame from the first paint. `backward` mirrors the whole board, so the card travels right to
 * left. The meaning is in the toast title (the stack's `aria-live` region reads it); the SVG is
 * one `role="img"` with a short generic name.
 */

const props = defineProps<{ backward?: boolean; create?: boolean }>()

/**
 * Geometry in viewBox units (300 × 100, fixed, so the art's height is known from the first frame and
 * the toast stack never shifts): two 144-wide columns, 12 apart, each 99 tall with four 14-tall card
 * slots on an 18 pitch.
 */
const COL_W = 144
const COL_H = 99
const COL_X = [0, 156] as const
const SLOT_H = 14
const slotY = (k: number): number => 18 + k * 18
const BAR_W = 56
const DX = COL_X[1] - COL_X[0]

/**
 * Where the ghost cards rest, and the accent card's slot. A move: three ghosts in each column, the
 * card is the fourth of the left one. A create: the card takes the left column's top slot and its
 * ghosts rest one slot lower. The create's DOM *is* its end frame, so every animation only plays
 * towards it.
 */
const columns = [
  { x: COL_X[0], ghosts: props.create ? [1, 2, 3] : [0, 1, 2] },
  { x: COL_X[1], ghosts: [0, 1, 2] }
]
const cardSlot = props.create ? 0 : 3
/** The column that breathes: where the card ends up. */
const destX = props.create ? COL_X[0] : COL_X[1]

const mover = ref<SVGGElement | null>(null)
const slot = ref<SVGRectElement | null>(null)
const breathe = ref<SVGRectElement | null>(null)
const animations: Animation[] = []

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function showEndFrame(): void {
  if (mover.value && !props.create) mover.value.style.transform = `translate(${DX}px, 0)`
}

/** The move: lift, slide, settle. */
function moveFrames(ease: string): Keyframe[] {
  // `--ease` per segment (lift, slide, settle), never over the whole effect: on the whole 1400 ms
  // its fast start would finish the slide in the first third and leave a long, invisible settle.
  return [
    { transform: 'translate(0, 0) scale(1)', easing: ease },
    { transform: 'translate(0, -2px) scale(1.06)', offset: 0.18, easing: ease },
    { transform: `translate(${DX}px, -2px) scale(1.06)`, offset: 0.82, easing: ease },
    { transform: `translate(${DX}px, 0) scale(1)` }
  ]
}

/** The create: the dashed slot appears, the card fades and scales into it, the outline leaves. */
function playCreate(card: SVGGElement, timing: KeyframeAnimationOptions, ease: string): void {
  animations.push(
    card.animate(
      [
        { transform: 'scale(0.6)', opacity: 0 },
        { transform: 'scale(0.6)', opacity: 0, offset: 0.4, easing: ease },
        { transform: 'scale(1.06)', opacity: 1, offset: 0.78, easing: ease },
        { transform: 'scale(1)', opacity: 1 }
      ],
      timing
    )
  )
  if (slot.value)
    animations.push(
      slot.value.animate(
        [
          { opacity: 0, easing: ease },
          { opacity: 1, offset: 0.25 },
          { opacity: 1, offset: 0.6 },
          { opacity: 0 }
        ],
        timing
      )
    )
}

onMounted(() => {
  const card = mover.value
  const column = breathe.value
  if (!card || !column) return
  const root = getComputedStyle(document.documentElement)
  const schedule = cardMoveSchedule({
    enterMs: parseCssMs(root.getPropertyValue('--dur-enter')),
    reducedMotion: reducedMotion(),
    moveMs: props.create ? CARD_CREATE_MS : undefined
  })
  if (schedule.moveMs === 0 || typeof card.animate !== 'function') {
    showEndFrame()
    return
  }
  const ease = root.getPropertyValue('--ease').trim() || 'ease-out'
  const timing: KeyframeAnimationOptions = {
    duration: schedule.moveMs,
    delay: schedule.startMs,
    fill: 'both'
  }
  if (props.create) playCreate(card, timing, ease)
  else animations.push(card.animate(moveFrames(ease), timing))
  animations.push(
    column.animate([{ opacity: 0 }, { opacity: 1, offset: 0.35 }, { opacity: 0 }], {
      duration: schedule.breatheMs,
      delay: schedule.breatheStartMs,
      easing: ease,
      fill: 'both'
    })
  )
})

onBeforeUnmount(() => {
  for (const a of animations) a.cancel()
})
</script>

<template>
  <svg
    class="block h-auto w-full overflow-visible"
    viewBox="0 0 300 100"
    role="img"
    :aria-label="$t(props.create ? 'roadmap.createToast.art' : 'roadmap.moveToast.art')"
  >
    <g :transform="props.backward ? 'matrix(-1 0 0 1 300 0)' : undefined">
      <template v-for="(col, i) in columns" :key="`col-${i}`">
        <rect
          class="fill-bg stroke-border"
          :x="col.x + 0.5"
          y="0.5"
          :width="COL_W - 1"
          :height="COL_H"
          rx="4"
        />
        <rect class="fill-border-2" :x="col.x + 7" y="7" width="16" height="3" rx="1.5" />
      </template>
      <rect
        ref="breathe"
        class="fill-accent-soft stroke-accent-line"
        :x="destX + 0.5"
        y="0.5"
        :width="COL_W - 1"
        :height="COL_H"
        rx="4"
        opacity="0"
      />
      <template v-for="(col, i) in columns" :key="`ghosts-${i}`">
        <template v-for="k in col.ghosts" :key="k">
          <rect
            class="fill-surface-2 stroke-border"
            :x="col.x + 6.5"
            :y="slotY(k) + 0.5"
            :width="COL_W - 13"
            :height="SLOT_H"
            rx="3"
          />
          <rect
            class="fill-border-2"
            :x="col.x + 11"
            :y="slotY(k) + 6"
            :width="BAR_W"
            height="2"
            rx="1"
          />
        </template>
      </template>
      <rect
        v-if="props.create"
        ref="slot"
        class="fill-accent-soft stroke-accent"
        :x="COL_X[0] + 6.5"
        :y="slotY(cardSlot) + 0.5"
        :width="COL_W - 13"
        :height="SLOT_H"
        rx="3"
        stroke-dasharray="4 3"
        opacity="0"
      />
      <g ref="mover" style="transform-box: fill-box; transform-origin: center">
        <rect
          class="fill-accent"
          :x="COL_X[0] + 6.5"
          :y="slotY(cardSlot) + 0.5"
          :width="COL_W - 13"
          :height="SLOT_H"
          rx="3"
        />
        <rect
          class="fill-accent-ink"
          :x="COL_X[0] + 11"
          :y="slotY(cardSlot) + 6"
          :width="BAR_W"
          height="2"
          rx="1"
          opacity="0.55"
        />
      </g>
    </g>
  </svg>
</template>
