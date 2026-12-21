<script setup lang="ts">
/**
 * The boot light (design.md §6 "Boot light"), drawn by a tab group over its island while the session it shows
 * boots: a light around the active tab and the terminal, and the Harnu chevron in the centre. It takes no
 * clicks, focus or keys.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  BOOT_LIGHT_FADE_MS,
  BOOT_MARK_DELAY_MS,
  CHEVRON_PATH,
  CHEVRON_VIEWBOX,
  bootLightPath,
  type BootShape,
  type SessionBoot
} from '../lib/boot-light'

const props = defineProps<{
  boot: SessionBoot
  /** The group's island: its strip, active tab and body are measured. Null until the group has drawn it. */
  island: HTMLElement | null
}>()

/** Reduced motion: a still chevron, no light and no fade. Read once. */
const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

// Mounted on a boot that already ended (the steady state of a live session): render nothing.
const gone = ref(props.boot.done)
const markOn = ref(false)

interface Measure {
  shape: BootShape
  body: { left: number; top: number; width: number; height: number }
}
const measured = shallowRef<Measure | null>(null)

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

function stop(): void {
  if (markTimer !== null) clearTimeout(markTimer)
  if (exitTimer !== null) clearTimeout(exitTimer)
  markTimer = null
  exitTimer = null
  unwatch()
}

function remove(): void {
  stop()
  gone.value = true
}

onMounted(() => {
  if (gone.value) return
  markTimer = setTimeout(() => (markOn.value = true), BOOT_MARK_DELAY_MS)
  follow()
})

watch(() => props.island, follow)

watch(
  () => props.boot.done,
  (done) => {
    if (!done || gone.value) return
    if (markTimer !== null) clearTimeout(markTimer)
    markTimer = null
    if (still) {
      remove()
      return
    }
    // The light keeps turning while it fades.
    exitTimer = setTimeout(remove, BOOT_LIGHT_FADE_MS)
  }
)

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

const chevronMask = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${CHEVRON_VIEWBOX}"><path d="${CHEVRON_PATH}"/></svg>`
)}")`
</script>

<template>
  <div
    v-if="!gone"
    class="pointer-events-none absolute inset-0 z-10"
    aria-hidden="true"
    data-boot-light
    :data-leaving="boot.done ? '' : undefined"
  >
    <div
      v-if="!boot.done && backdrop"
      class="boot-light-backdrop absolute flex items-center justify-center overflow-hidden bg-bg"
      :style="backdrop"
      data-boot-backdrop
    >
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
