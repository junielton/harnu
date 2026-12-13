<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useEventListener, useMutationObserver, useResizeObserver } from '@vueuse/core'
import { hexToHsv, hsvToHex, normalizeHex, type Hsv } from '../lib/tag-colours'

const props = defineProps<{
  initial: `#${string}`
  recent: readonly `#${string}`[]
  anchor: HTMLElement
  beside: HTMLElement
}>()

const emit = defineEmits<{
  change: [hex: `#${string}`]
  done: [hex: `#${string}`]
  cancel: []
}>()

const root = useTemplateRef('root')
const field = useTemplateRef('field')
const hex = ref<string>(props.initial)
const current = ref(props.initial)
const hsv = ref(hexToHsv(props.initial))
const validHex = computed(() => normalizeHex(hex.value))

function applyHex(text: string): void {
  hex.value = text
  const normalized = normalizeHex(text)
  if (!normalized) return
  current.value = normalized
  hsv.value = hexToHsv(normalized, hsv.value.hue)
  emit('change', normalized)
}

function applyHsv(next: Hsv): void {
  hsv.value = next
  current.value = hsvToHex(next)
  hex.value = current.value
  emit('change', current.value)
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function pointAt(event: PointerEvent): void {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  applyHsv({
    hue: hsv.value.hue,
    saturation: clampUnit((event.clientX - rect.left) / rect.width),
    value: 1 - clampUnit((event.clientY - rect.top) / rect.height)
  })
}

function startDrag(event: PointerEvent): void {
  if (!event.isPrimary || event.button !== 0) return
  const target = event.currentTarget as HTMLElement
  target.focus({ preventScroll: true })
  target.setPointerCapture(event.pointerId)
  pointAt(event)
}

function drag(event: PointerEvent): void {
  if ((event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) pointAt(event)
}

function adjustField(event: KeyboardEvent): void {
  const step = event.shiftKey ? 0.1 : 0.01
  const horizontal = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
  const vertical = Number(event.key === 'ArrowUp') - Number(event.key === 'ArrowDown')
  if (!horizontal && !vertical) return
  event.preventDefault()
  applyHsv({
    hue: hsv.value.hue,
    saturation: clampUnit(hsv.value.saturation + horizontal * step),
    value: clampUnit(hsv.value.value + vertical * step)
  })
}

function finish(): void {
  if (validHex.value) emit('done', validHex.value)
}

// Keep Tab in the picker until Done or Escape returns focus to the menu.
function trapTab(event: KeyboardEvent): void {
  const controls = root.value?.querySelectorAll<HTMLElement>(
    '[tabindex="0"], input, button:not(:disabled)'
  )
  if (!controls?.length) return
  const first = controls[0]
  const last = controls[controls.length - 1]
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

const position = ref<{ left: number; top: number; width: number }>()
const MARGIN = 8
const PREFERRED_WIDTH = 216

function place(): void {
  const panel = root.value
  if (!panel) return
  const { beside, anchor } = props
  // Use layout edges so the opening animation cannot put the picker over the menu.
  const menuLeft = beside.offsetLeft
  const menuRight = menuLeft + beside.offsetWidth
  const rightSpace = window.innerWidth - menuRight - MARGIN * 2
  const leftSpace = menuLeft - MARGIN * 2
  const right = rightSpace >= PREFERRED_WIDTH || rightSpace >= leftSpace
  const width = Math.min(PREFERRED_WIDTH, Math.max(0, right ? rightSpace : leftSpace))
  position.value = {
    width,
    left: right ? menuRight + MARGIN : menuLeft - MARGIN - width,
    top: Math.max(
      MARGIN,
      Math.min(
        anchor.getBoundingClientRect().top,
        window.innerHeight - panel.getBoundingClientRect().height - MARGIN
      )
    )
  }
}

useEventListener(window, 'resize', () => requestAnimationFrame(place))
useEventListener(() => props.beside, 'scroll', place)
useResizeObserver(root, place)
useResizeObserver(() => props.beside, place)
useMutationObserver(() => props.beside, place, { attributeFilter: ['style'] })

onMounted(place)

// Focus only once the teleported panel has been positioned and revealed.
watch(
  () => Boolean(position.value),
  () => {
    field.value?.focus({ preventScroll: true })
    field.value?.select()
  },
  { flush: 'post', once: true }
)

defineExpose({
  contains: (target: EventTarget | null) => target instanceof Node && root.value?.contains(target)
})
</script>

<template>
  <Teleport to="body">
    <div
      ref="root"
      data-color-picker
      role="dialog"
      :aria-label="$t('colourTags.custom')"
      class="fixed z-50 grid transition-none max-h-[calc(100dvh-1rem)] gap-2 overflow-auto rounded border border-border-2 bg-surface p-2 shadow-pop"
      :style="{
        opacity: position ? undefined : 0,
        pointerEvents: position ? undefined : 'none',
        width: (position?.width ?? PREFERRED_WIDTH) + 'px',
        left: position?.left + 'px',
        top: position?.top + 'px'
      }"
      @keydown.stop
      @keydown.tab="trapTab"
      @keydown.esc.prevent="$emit('cancel')"
      @contextmenu.prevent
    >
      <div
        data-picker-field
        class="colour-picker-field relative h-28 touch-none rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        :style="{ '--picker-hue': `hsl(${hsv.hue} 100% 50%)` }"
        role="slider"
        tabindex="0"
        :aria-label="$t('colourTags.field')"
        :aria-valuenow="Math.round(hsv.saturation * 100)"
        :aria-valuetext="
          $t('colourTags.fieldValue', {
            saturation: Math.round(hsv.saturation * 100),
            value: Math.round(hsv.value * 100)
          })
        "
        @keydown="adjustField"
        @pointerdown.prevent="startDrag"
        @pointermove="drag"
      >
        <span
          aria-hidden="true"
          class="colour-picker-handle pointer-events-none absolute -translate-1/2"
          :style="{ left: hsv.saturation * 100 + '%', top: (1 - hsv.value) * 100 + '%' }"
        />
      </div>

      <input
        class="colour-picker-hue w-full min-w-0 cursor-pointer appearance-none rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        type="range"
        min="0"
        max="360"
        step="1"
        :value="hsv.hue"
        :aria-label="$t('colourTags.hue')"
        @input="applyHsv({ ...hsv, hue: ($event.target as HTMLInputElement).valueAsNumber })"
      />

      <div v-if="recent.length" class="flex flex-wrap gap-1" :aria-label="$t('colourTags.recent')">
        <button
          v-for="colour in recent"
          :key="colour"
          type="button"
          data-recent-colour
          class="size-6 cursor-pointer rounded-sm border border-border-2 focus-visible:outline-2 focus-visible:outline-accent"
          :style="{ backgroundColor: colour }"
          :title="$t('colourTags.useColour', { colour })"
          :aria-label="$t('colourTags.useColour', { colour })"
          @click="applyHex(colour)"
        />
      </div>

      <div class="flex min-w-0 items-center gap-1">
        <span
          class="size-6 shrink-0 rounded-sm border border-border-2"
          :style="{ backgroundColor: current }"
          :title="$t('colourTags.preview', { colour: current })"
          aria-hidden="true"
        />
        <input
          ref="field"
          class="min-w-0 flex-1 rounded-sm border border-border-2 bg-bg px-1 py-1 font-mono text-[11px] text-text focus-visible:outline-1 focus-visible:outline-accent aria-invalid:border-red"
          type="text"
          autocomplete="off"
          spellcheck="false"
          :aria-label="$t('colourTags.hex')"
          :aria-invalid="!validHex"
          :value="hex"
          @input="applyHex(($event.target as HTMLInputElement).value)"
          @keydown.enter.prevent="finish"
        />
        <button
          type="button"
          class="rounded-sm border border-border-2 bg-surface-2 px-2 py-1 text-[12px] text-text hover:border-accent focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
          :disabled="!validHex"
          @click="finish"
        >
          {{ $t('colourTags.done') }}
        </button>
      </div>
    </div>
  </Teleport>
</template>
