<script setup lang="ts">
/**
 * The boot wave (design.md §6 "Boot wave"): a dot grid over a terminal pane while its CLI session
 * boots, fading into the terminal from the first byte. It takes no clicks, focus or keys.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { BOOT_WAVE_FADE_MS, drawBootWave, type SessionBoot } from '../lib/boot-wave'

const props = defineProps<{ boot: SessionBoot }>()

// Mounted on a boot that already ended (the steady state of a live session): render nothing.
const gone = ref(props.boot.done)
const leaving = ref(false)
const canvasEl = ref<HTMLCanvasElement | null>(null)

/** Reduced motion: one still frame, and no fade. Read once, on mount. */
let still = false
let frame: number | null = null
let exitTimer: ReturnType<typeof setTimeout> | null = null
let observer: ResizeObserver | null = null

function stop(): void {
  if (frame !== null) cancelAnimationFrame(frame)
  if (exitTimer !== null) clearTimeout(exitTimer)
  observer?.disconnect()
  frame = null
  exitTimer = null
  observer = null
}

function remove(): void {
  stop()
  gone.value = true
}

/** Draw on `canvas` until stopped: moving, or one frame redrawn on resize under reduced motion. */
function start(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const color = getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim()

  /** One frame at `t` ms, on a canvas first brought to its size in device pixels. */
  const paint = (t: number): void => {
    const dpr = window.devicePixelRatio || 1
    const width = Math.round(canvas.clientWidth * dpr)
    const height = Math.round(canvas.clientHeight * dpr)
    // Setting a size clears the canvas, so only when it changed.
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    drawBootWave(ctx, width, height, dpr, t, color)
  }

  paint(0)
  if (still) {
    observer = new ResizeObserver(() => paint(0))
    observer.observe(canvas)
    return
  }
  const mountedAt = performance.now()
  const loop = (): void => {
    paint(performance.now() - mountedAt)
    frame = requestAnimationFrame(loop)
  }
  frame = requestAnimationFrame(loop)
}

onMounted(() => {
  if (!canvasEl.value) return
  still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  start(canvasEl.value)
})

watch(
  () => props.boot.done,
  (done) => {
    if (!done || gone.value) return
    if (still) {
      remove()
      return
    }
    // The wave keeps moving while it fades.
    leaving.value = true
    exitTimer = setTimeout(remove, BOOT_WAVE_FADE_MS)
  }
)

onBeforeUnmount(stop)
</script>

<template>
  <div
    v-if="!gone"
    class="pointer-events-none absolute inset-0 z-10"
    aria-hidden="true"
    data-boot-wave
    :data-leaving="leaving ? '' : undefined"
  >
    <div class="boot-wave-backdrop absolute inset-0 bg-bg"></div>
    <div class="boot-wave-dots absolute inset-0">
      <canvas ref="canvasEl" class="anim-overlay-fade h-full w-full"></canvas>
    </div>
  </div>
</template>
