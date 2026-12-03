<script setup lang="ts">
/**
 * One section of the sidebar's bottom dock (design.md §6 "Bottom dock"): a one-line head
 * (label · count · age · chevron) over a body that is capped and scrolls. It knows nothing about
 * what it holds. With nothing in it, it renders nothing and folds itself, so it never comes back
 * already open; whether it is open belongs to the caller, so only an operator gesture opens it.
 */
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { ChevronRight } from '@lucide/vue'
import { formatClock } from '../lib/your-move-view'

const props = defineProps<{
  /** `data-dock` value and the Floating panels island name. */
  dock: 'needs-you' | 'return-here'
  island: 'sidebar-needs-you' | 'sidebar-return'
  label: string
  count: number
  /** When the oldest item arrived (epoch ms). */
  oldestAt: number
  open: boolean
  /** `data-testid` of the head's text line (label, count, age). */
  lineTestid?: string
  /**
   * What the count stands for, in words (`3 sessions, 5 cards waiting`): the head's tooltip, and
   * its accessible name after the label. Unset, the head has neither.
   */
  headTitle?: string
  /**
   * The open body keeps one fixed height, `min(380px, 45vh)`, instead of growing to it, so the head
   * never moves as items come and go (Return here in Your move mode Live). Its basis is that height
   * (`flex-1` would make it 0% and let the content size it); a short window may still shrink it.
   */
  fixedBody?: boolean
  /**
   * Stay on screen at a count of 0: the body still holds rows that just went (Return here in Your
   * move mode Live keeps an answered card in place until the pointer and the focus leave).
   */
  keep?: boolean
}>()
const emit = defineEmits<{ toggle: []; fold: [] }>()

const bodyId = useId()

// One clock per section, running only while it is on screen.
const now = ref(Date.now())
let timer: ReturnType<typeof setInterval> | null = null
function stop(): void {
  if (timer !== null) clearInterval(timer)
  timer = null
}
watch(
  () => props.count > 0 || props.keep,
  (shown) => {
    stop()
    if (!shown) return
    now.value = Date.now()
    timer = setInterval(() => (now.value = Date.now()), 1000)
  },
  { immediate: true }
)
onBeforeUnmount(stop)

// An empty section is folded, also when a gesture asks for it while there is nothing to show.
watch(
  [() => props.count, () => props.open, () => props.keep],
  ([count, open, keep]) => {
    if (count === 0 && open && !keep) emit('fold')
  },
  { immediate: true, flush: 'post' }
)

const age = computed(() => formatClock(now.value - props.oldestAt))

/**
 * Enter and Space press the head; on the window they would also reach `sidebar.cursor.activate`
 * and act on the tree's cursor. Only those two keys stop here, unmodified and left to the button
 * itself; every other key and every chord still reaches the app.
 */
function onHeadKey(e: KeyboardEvent): void {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
}
</script>

<template>
  <!-- `min-h` is the head plus the island's two 1px borders: on a short window an open body gives
       way, never the head. -->
  <section
    v-if="count > 0 || keep"
    :data-dock="dock"
    :data-dsqa-part="dock"
    :data-island="island"
    class="flex min-h-[36px] flex-col"
  >
    <button
      type="button"
      data-dock-head
      class="flex h-[34px] w-full min-w-0 shrink-0 cursor-pointer items-center whitespace-nowrap text-left tabular-nums text-text-2 transition hover:bg-surface-2"
      style="gap: 6px; padding: 0 12px; font-size: 12px; font-weight: 500; line-height: 1.45"
      :aria-expanded="open"
      :aria-controls="bodyId"
      :title="headTitle"
      :aria-label="headTitle ? `${label}, ${headTitle}` : undefined"
      @click="$emit('toggle')"
      @keydown="onHeadKey"
    >
      <!-- One flex item, so the line centres in the head while its parts share a baseline. -->
      <span class="flex min-w-0 items-baseline" style="gap: 6px" :data-testid="lineTestid">
        <span class="min-w-0 truncate">{{ label }}</span>
        {{ ' ' }}
        <span class="shrink-0 text-warning" style="font-weight: 600">{{ count }}</span>
        {{ ' ' }}
        <span v-if="count > 0" class="shrink-0 text-text-4" style="font-size: 11px">{{ age }}</span>
      </span>
      <ChevronRight
        data-dock-chevron
        :size="12"
        :stroke-width="1.8"
        class="ml-auto shrink-0 text-text-4 transition-transform"
        :class="open && 'rotate-90'"
        aria-hidden="true"
      />
    </button>
    <!-- `v-show`, not `v-if`: folding must not throw away what a row keeps (an expanded card). -->
    <div
      v-show="open"
      :id="bodyId"
      data-dock-body
      class="scrollable min-h-0 flex-1 overflow-y-auto"
      :class="fixedBody && 'ym-scroller'"
      :style="
        fixedBody
          ? 'flex: 0 1 auto; height: min(380px, 45vh); padding: 2px 0 6px'
          : 'max-height: min(380px, 45vh); padding: 2px 0 6px'
      "
    >
      <slot />
    </div>
  </section>
</template>
