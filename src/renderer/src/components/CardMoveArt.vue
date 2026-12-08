<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { cardMoveSchedule, parseCssMs } from '../lib/card-move-toast'

/**
 * T874: the card-move toast's mini-board (design.md §6 Toast, "Status-change art"; §7
 * Motion, "Card move"). Two tall wordless columns with ghost cards; one highlighted card lifts,
 * slides from the left column to the right one and settles, then the destination column breathes once. Generic on
 * purpose: the columns never map the board's real statuses.
 *
 * Every colour is a theme utility (`fill-*` / `stroke-*` → `var(--color-*)`), so a theme switch
 * recolours the art live. Motion is the Web Animations API on the SVG groups, timed by the pure
 * `cardMoveSchedule`; under `prefers-reduced-motion` (or without WAAPI) the art sits on its end
 * frame from the first paint. `backward` mirrors the whole board, so the card travels right to
 * left. The meaning is in the toast title (the stack's `aria-live` region reads it); the SVG is
 * one `role="img"` with a short generic name.
 */

const props = defineProps<{ backward?: boolean }>()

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
/** Ghost cards per column. The mover is the fourth card: it starts in column 0 at slot 3 and lands in column 1 at slot 3. */
const GHOSTS = [3, 3] as const
const MOVER_SLOT = 3
const BAR_W = 56
const DX = COL_X[1] - COL_X[0]

const mover = ref<SVGGElement | null>(null)
const breathe = ref<SVGRectElement | null>(null)
const animations: Animation[] = []

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false
}

function showEndFrame(): void {
  if (mover.value) mover.value.style.transform = `translate(${DX}px, 0)`
}

onMounted(() => {
  const card = mover.value
  const column = breathe.value
  if (!card || !column) return
  const root = getComputedStyle(document.documentElement)
  const schedule = cardMoveSchedule({
    enterMs: parseCssMs(root.getPropertyValue('--dur')),
    reducedMotion: reducedMotion()
  })
  if (schedule.moveMs === 0 || typeof card.animate !== 'function') {
    showEndFrame()
    return
  }
  const ease = root.getPropertyValue('--ease').trim() || 'ease-out'
  // `--ease` per segment (lift, slide, settle), never over the whole effect: on the whole 1400 ms
  // its fast start would finish the slide in the first third and leave a long, invisible settle.
  animations.push(
    card.animate(
      [
        { transform: 'translate(0, 0) scale(1)', easing: ease },
        { transform: 'translate(0, -2px) scale(1.06)', offset: 0.18, easing: ease },
        { transform: `translate(${DX}px, -2px) scale(1.06)`, offset: 0.82, easing: ease },
        { transform: `translate(${DX}px, 0) scale(1)` }
      ],
      { duration: schedule.moveMs, delay: schedule.startMs, fill: 'both' }
    ),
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
    :aria-label="$t('roadmap.moveToast.art')"
  >
    <g :transform="props.backward ? 'matrix(-1 0 0 1 300 0)' : undefined">
      <template v-for="(x, i) in COL_X" :key="`col-${i}`">
        <rect
          class="fill-bg stroke-border"
          :x="x + 0.5"
          y="0.5"
          :width="COL_W - 1"
          :height="COL_H"
          rx="4"
        />
        <rect class="fill-border-2" :x="x + 7" y="7" width="16" height="3" rx="1.5" />
      </template>
      <rect
        ref="breathe"
        class="fill-accent-soft stroke-accent-line"
        :x="COL_X[1] + 0.5"
        y="0.5"
        :width="COL_W - 1"
        :height="COL_H"
        rx="4"
        opacity="0"
      />
      <template v-for="(x, i) in COL_X" :key="`ghosts-${i}`">
        <template v-for="k in GHOSTS[i]" :key="k">
          <rect
            class="fill-surface-2 stroke-border"
            :x="x + 6.5"
            :y="slotY(k - 1) + 0.5"
            :width="COL_W - 13"
            :height="SLOT_H"
            rx="3"
          />
          <rect
            class="fill-border-2"
            :x="x + 11"
            :y="slotY(k - 1) + 6"
            :width="BAR_W"
            height="2"
            rx="1"
          />
        </template>
      </template>
      <g ref="mover" style="transform-box: fill-box; transform-origin: center">
        <rect
          class="fill-accent"
          :x="COL_X[0] + 6.5"
          :y="slotY(MOVER_SLOT) + 0.5"
          :width="COL_W - 13"
          :height="SLOT_H"
          rx="3"
        />
        <rect
          class="fill-accent-ink"
          :x="COL_X[0] + 11"
          :y="slotY(MOVER_SLOT) + 6"
          :width="BAR_W"
          height="2"
          rx="1"
          opacity="0.55"
        />
      </g>
    </g>
  </svg>
</template>
