<script setup lang="ts">
/**
 * The boot light (design.md §6 "Boot light"), drawn by a tab group over its island while the session it shows
 * boots: a light around the active tab and the terminal, the Harnu chevron in the centre and lines written
 * down the terminal behind it. It takes no clicks, focus or keys.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  BOOT_EXIT_FALLBACK_MS,
  BOOT_LINE_ROW_PX,
  BOOT_LINES_WRITE_MS,
  BOOT_MARK_DELAY_MS,
  CHEVRON_PATH,
  CHEVRON_VIEWBOX,
  bootLightPath,
  bootLineCount,
  bootLines,
  type BootLine,
  type BootShape,
  type SessionBoot
} from '../lib/boot-light'
import { TERMINAL_INSET } from '../lib/terminal-inset'

const props = defineProps<{
  boot: SessionBoot
  /** The group's island: its strip, active tab and body are measured. Null until the group has drawn it. */
  island: HTMLElement | null
}>()

/** Reduced motion: a still chevron and still lines, no light and no fade. Read once. */
const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

// Mounted on a boot that already ended (the steady state of a live session): render nothing.
const gone = ref(props.boot.done)
const markOn = ref(false)

interface Measure {
  shape: BootShape
  body: { left: number; top: number; width: number; height: number }
}
const measured = shallowRef<Measure | null>(null)

/** The bars still being written: their covers. A bar with none is drawn written. */
const covers = shallowRef<BootLine[]>([])
/** When the covers go: a little after the last bar, so the frame the animation started late is in. */
const COVERS_GONE_MS = BOOT_LINES_WRITE_MS + 100

const rows = computed(() => {
  const body = measured.value?.body
  return body ? bootLineCount(body.width, body.height) : 0
})
const lines = computed(() => bootLines(rows.value))

// A row that leaves never comes back to be written, and a row that arrives has no cover.
watch(rows, (count) => (covers.value = covers.value.filter((line) => line.row < count)))

let writtenTimer: ReturnType<typeof setTimeout> | null = null
let markTimer: ReturnType<typeof setTimeout> | null = null
let exitTimer: ReturnType<typeof setTimeout> | null = null
let resize: ResizeObserver | null = null
let changes: MutationObserver | null = null
let scroller: Element | null = null

function measure(): void {
  const island = props.island
  const strip = island?.querySelector('[data-dsqa-part="tab-strip"]')
  const list = island?.querySelector('[data-tab-list]')
  const body = island?.querySelector('[data-tab-body]')
  if (!island || !strip || !list || !body) return
  const box = island.getBoundingClientRect()
  const tab = list.querySelector('[data-tab][aria-selected="true"]')?.getBoundingClientRect()
  const view = list.getBoundingClientRect()
  const under = body.getBoundingClientRect()
  measured.value = {
    shape: {
      width: box.width,
      height: box.height,
      rule: strip.getBoundingClientRect().bottom - box.top - 0.5,
      tab: tab ? { left: tab.left - box.left, right: tab.right - box.left } : null,
      view: { left: view.left - box.left, right: view.right - box.left }
    },
    body: {
      left: under.left - box.left,
      top: under.top - box.top,
      width: under.width,
      height: under.height
    }
  }
}

/** The island, the list and every tab: a sibling that changes size moves the active tab. */
function watchSizes(): void {
  const island = props.island
  if (!resize || !island) return
  resize.disconnect()
  for (const el of [island, ...island.querySelectorAll('[data-tab-list], [data-tab]')]) {
    resize.observe(el)
  }
}

function unwatch(): void {
  resize?.disconnect()
  changes?.disconnect()
  scroller?.removeEventListener('scroll', measure)
  resize = null
  changes = null
  scroller = null
}

/** Measure now, and again whenever the island, the strip or a tab changes. */
function follow(): void {
  unwatch()
  const island = props.island
  if (!island || gone.value) return
  if (typeof ResizeObserver !== 'undefined') resize = new ResizeObserver(measure)
  const strip = island.querySelector('[data-dsqa-part="tab-strip"]')
  if (strip) {
    changes = new MutationObserver((records) => {
      if (records.some((r) => r.type === 'childList')) watchSizes()
      measure()
    })
    changes.observe(strip, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true
    })
  }
  scroller = island.querySelector('[data-tab-list]')
  scroller?.addEventListener('scroll', measure, { passive: true })
  watchSizes()
  measure()
}

/** 150 ms in: the chevron enters and the lines start being written. */
function showMark(): void {
  markOn.value = true
  if (still) return
  covers.value = lines.value
  writtenTimer = setTimeout(() => (covers.value = []), COVERS_GONE_MS)
}

/** Stop what is still to happen on screen. The covers stay as they are: gone early, they would show a bar. */
function clearEntry(): void {
  if (markTimer !== null) clearTimeout(markTimer)
  if (writtenTimer !== null) clearTimeout(writtenTimer)
  markTimer = null
  writtenTimer = null
}

function stop(): void {
  clearEntry()
  if (exitTimer !== null) clearTimeout(exitTimer)
  exitTimer = null
  unwatch()
}

function remove(): void {
  stop()
  gone.value = true
}

onMounted(() => {
  if (gone.value) return
  markTimer = setTimeout(showMark, BOOT_MARK_DELAY_MS)
  follow()
})

watch(() => props.island, follow)

watch(
  () => props.boot.done,
  (done) => {
    if (!done || gone.value) return
    clearEntry()
    if (still) {
      remove()
      return
    }
    // The whole layer fades as one; what moves in it keeps moving meanwhile. The end of the fade removes
    // it: painting the first output can hold the frame the fade starts on for longer than the fade takes.
    exitTimer = setTimeout(remove, BOOT_EXIT_FALLBACK_MS)
  }
)

function faded(event: TransitionEvent): void {
  if (props.boot.done && event.propertyName === 'opacity') remove()
}

onBeforeUnmount(stop)

/** The light is seen only through the outline: an SVG the size of the island, used as its mask. */
const beam = computed(() => {
  const m = measured.value
  if (still || !m) return null
  const { width, height } = m.shape
  const d = bootLightPath(m.shape)
  if (!d) return null
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" fill="none" stroke="#000" stroke-width="2"><path d="${d}"/></svg>`
  return {
    mask: `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
    // The turning square reaches every corner of the island.
    reach: `${Math.ceil(Math.hypot(width, height))}px`
  }
})

const backdrop = computed(() => {
  const b = measured.value?.body
  if (!b) return null
  return {
    left: `${b.left}px`,
    top: `${b.top}px`,
    width: `${b.width}px`,
    height: `${b.height}px`
  }
})

/** The box of the lines: the terminal inside its inset, as tall as their rows. */
const linesBox = computed(() => ({
  top: `${TERMINAL_INSET.top}px`,
  left: `${TERMINAL_INSET.x}px`,
  right: `${TERMINAL_INSET.x}px`,
  height: `${rows.value * BOOT_LINE_ROW_PX}px`
}))

/** A bar is 8px high in the middle of its row. */
const BAR = { top: 6, height: 8 }

/** The grey and the glow are seen only through the bars. Percent widths follow the pane by themselves. */
const linesMask = computed(() => {
  const rects = lines.value
    .map(
      (l) =>
        `<rect y="${l.row * BOOT_LINE_ROW_PX + BAR.top}" width="${l.width}%" height="${BAR.height}" rx="4"/>`
    )
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${rects}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
})

/** A cover is 1px bigger than its bar on every side, so no edge of the bar shows before its turn. */
function coverStyle(line: BootLine): Record<string, string> {
  return {
    top: `${line.row * BOOT_LINE_ROW_PX + BAR.top - 1}px`,
    left: '-1px',
    width: `calc(${line.width}% + 2px)`,
    height: `${BAR.height + 2}px`,
    animationDelay: `${line.delay}ms`,
    animationDuration: `${line.duration}ms`
  }
}

const chevronMask = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CHEVRON_VIEWBOX}"><path d="${CHEVRON_PATH}"/></svg>`
)}")`
</script>

<template>
  <div
    v-if="!gone"
    class="boot-light pointer-events-none absolute inset-0 z-10"
    aria-hidden="true"
    data-boot-light
    :data-leaving="boot.done ? '' : undefined"
    @transitionend.self="faded"
  >
    <div
      v-if="backdrop"
      class="boot-light-backdrop absolute flex items-center justify-center overflow-hidden bg-bg"
      :style="backdrop"
      data-boot-backdrop
    >
      <!-- Before the chevron, so it stays in front of them. -->
      <div v-if="markOn && lines.length" class="boot-lines absolute inset-0" data-boot-lines>
        <div class="absolute" :style="linesBox">
          <div
            class="boot-lines-shape absolute inset-0 overflow-hidden bg-border"
            :style="{ maskImage: linesMask }"
            data-boot-shape
          >
            <div v-if="!still" class="boot-lines-glow" data-boot-glow />
          </div>
          <div
            v-for="line in covers"
            :key="line.row"
            class="boot-lines-cover absolute bg-bg"
            :style="coverStyle(line)"
            data-boot-cover
          />
        </div>
      </div>
      <div v-if="markOn" class="boot-mark relative h-28 w-[75px] shrink-0" data-boot-mark>
        <svg class="h-full w-full fill-accent" :viewBox="CHEVRON_VIEWBOX">
          <path :d="CHEVRON_PATH" fill-opacity="0.28" />
        </svg>
        <div
          v-if="!still"
          class="boot-mark-shine absolute inset-0 overflow-hidden"
          :style="{ maskImage: chevronMask }"
        >
          <div class="boot-mark-sweep h-full" />
        </div>
      </div>
    </div>
    <div
      v-if="beam"
      class="boot-light-beam absolute inset-0 overflow-hidden"
      :style="{ maskImage: beam.mask }"
      data-boot-beam
    >
      <div class="boot-light-turn" :style="{ width: beam.reach }" />
    </div>
  </div>
</template>
