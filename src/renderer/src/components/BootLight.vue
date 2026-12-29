<script setup lang="ts">
/**
 * The boot light (design.md §6 "Boot light"), drawn by a tab group over its island while the session it shows
 * boots: a light around the active tab and the terminal, and lines written down the terminal, one on each of
 * its rows. It takes no clicks, focus or keys.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  BOOT_EXIT_FALLBACK_MS,
  BOOT_LINES_DELAY_MS,
  BOOT_LINES_WRITE_MS,
  bootLightPath,
  bootLineCount,
  bootLines,
  bootWords,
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

/** Reduced motion: still lines, no light and no fade. Read once. */
const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

// Mounted on a boot that already ended (the steady state of a live session): render nothing.
const gone = ref(props.boot.done)
const linesOn = ref(false)

interface Measure {
  shape: BootShape
  body: { left: number; top: number; width: number; height: number }
}
const measured = shallowRef<Measure | null>(null)

/** The lines still being written: their covers. A line with none is drawn written. */
const covers = shallowRef<BootLine[]>([])
/** When the covers go: a little after the last line, so the frame the animation started late is in. */
const COVERS_GONE_MS = BOOT_LINES_WRITE_MS + 100

const rows = computed(() => {
  const body = measured.value?.body
  return body ? bootLineCount(body.height, props.boot.rowHeight) : 0
})
const lines = computed(() => bootLines(rows.value))

/** The lines are on screen: what decides how long the exit takes. */
const written = computed(() => linesOn.value && lines.value.length > 0)

// A row that leaves never comes back to be written, and a row that arrives has no cover.
watch(rows, (count) => (covers.value = covers.value.filter((line) => line.row < count)))

let writtenTimer: ReturnType<typeof setTimeout> | null = null
let linesTimer: ReturnType<typeof setTimeout> | null = null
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

/** 150 ms in: the lines start being written. */
function showLines(): void {
  linesOn.value = true
  if (still) return
  covers.value = lines.value
  writtenTimer = setTimeout(() => (covers.value = []), COVERS_GONE_MS)
}

/** Stop what is still to happen on screen. The covers stay as they are: gone early, they would show a line. */
function clearEntry(): void {
  if (linesTimer !== null) clearTimeout(linesTimer)
  if (writtenTimer !== null) clearTimeout(writtenTimer)
  linesTimer = null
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
  linesTimer = setTimeout(showLines, BOOT_LINES_DELAY_MS)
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

/** The box of the lines: the terminal inside its inset, as tall as its rows. */
const linesBox = computed(() => ({
  top: `${TERMINAL_INSET.top}px`,
  left: `${TERMINAL_INSET.x}px`,
  right: `${TERMINAL_INSET.x}px`,
  height: `${rows.value * props.boot.rowHeight}px`
}))

/** A bar is 8px high in the middle of its row. */
const BAR_HEIGHT = 8
const barTop = (row: number): number =>
  row * props.boot.rowHeight + (props.boot.rowHeight - BAR_HEIGHT) / 2

/** The grey and the glow are seen only through the words. */
const linesMask = computed(() => {
  const inset = (measured.value?.body.width ?? 0) - TERMINAL_INSET.x * 2
  const rects = bootWords(lines.value, inset)
    .map(
      (w) =>
        `<rect x="${w.x}" y="${barTop(w.row)}" width="${w.width}" height="${BAR_HEIGHT}" rx="4"/>`
    )
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">${rects}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
})

/**
 * One cover over a whole line, 1px bigger than its bars so no edge shows before its turn. A percent width
 * follows the pane by itself.
 */
function coverStyle(line: BootLine): Record<string, string> {
  return {
    top: `${barTop(line.row) - 1}px`,
    left: '-1px',
    width: `calc(${line.width}% + 2px)`,
    height: `${BAR_HEIGHT + 2}px`,
    animationDelay: `${line.delay}ms`,
    animationDuration: `${line.duration}ms`
  }
}
</script>

<template>
  <div
    v-if="!gone"
    class="boot-light pointer-events-none absolute inset-0 z-10"
    aria-hidden="true"
    data-boot-light
    :data-leaving="boot.done ? '' : undefined"
    :data-written="written ? '' : undefined"
    @transitionend.self="faded"
  >
    <div
      v-if="backdrop"
      class="boot-light-backdrop absolute overflow-hidden bg-bg"
      :style="backdrop"
      data-boot-backdrop
    >
      <div v-if="written" class="absolute" :style="linesBox" data-boot-lines>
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
