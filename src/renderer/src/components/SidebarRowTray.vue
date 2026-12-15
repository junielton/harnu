<script setup lang="ts">
import { computed, onBeforeUnmount, useId, useTemplateRef, type Component } from 'vue'
import SidebarTrayCell from './SidebarTrayCell.vue'

type Tone = 'quiet' | 'accent' | 'warn'

export interface TrayItem {
  id: string
  label: string
  icon?: Component
  count?: number
  tone?: Tone
  fold: 'overflow' | 'never'
  onActivate?: () => void
}

const props = defineProps<{ items: readonly TrayItem[] }>()
const emit = defineEmits<{ overflowOpen: [] }>()

const tones: Record<Tone, string> = {
  quiet: 'text-text-4',
  accent: 'text-accent',
  warn: 'text-warning'
}

const folded = computed(() => props.items.filter((item) => item.fold === 'overflow'))
const overflowTone = computed(() => {
  if (folded.value.some((item) => item.tone === 'warn')) return tones.warn
  if (folded.value.some((item) => item.tone === 'accent')) return tones.accent
  return tones.quiet
})

const popoverId = useId()
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const popover = useTemplateRef<HTMLElement>('popover')
let observer: ResizeObserver | undefined

function onToggle(event: ToggleEvent): void {
  observer?.disconnect()
  if (event.newState !== 'open' || !trigger.value) return
  // A resize to the inline layout hides the trigger through the container query.
  // Close the top-layer popover as well, so it stays closed if the row narrows again.
  observer = new ResizeObserver(() => {
    if (trigger.value?.getClientRects().length) return
    observer?.disconnect()
    if (popover.value?.matches(':popover-open')) popover.value.hidePopover()
  })
  observer.observe(trigger.value)
}

onBeforeUnmount(() => observer?.disconnect())

function closeOverflow(): void {
  if (!popover.value?.matches(':popover-open')) return
  popover.value.hidePopover()
  trigger.value?.focus()
}
</script>

<template>
  <div data-sidebar-row-tray class="flex shrink-0 items-center justify-end gap-1">
    <SidebarTrayCell
      v-if="folded.length"
      data-tray-item="overflow"
      class="hidden @max-[240px]/sidebar-row:flex"
    >
      <button
        ref="trigger"
        type="button"
        :popovertarget="popoverId"
        :title="$t('sidebar.tray.showMore', folded.length)"
        :aria-label="$t('sidebar.tray.showMore', folded.length)"
        class="grid size-full cursor-pointer place-items-center text-[10px] leading-none whitespace-nowrap tabular-nums"
        :class="overflowTone"
        @click.stop="emit('overflowOpen')"
        @keydown.enter.stop
        @keydown.space.stop
        @keydown.esc.stop="closeOverflow"
      >
        {{ $t('sidebar.tray.moreCount', { count: folded.length }) }}
      </button>
    </SidebarTrayCell>
    <div
      v-if="folded.length"
      :id="popoverId"
      ref="popover"
      popover="auto"
      role="group"
      :aria-label="$t('sidebar.tray.label')"
      class="fixed mx-0 my-2 max-h-[50vh] w-max max-w-[min(15rem,calc(100vw-1rem))] overflow-auto rounded-lg border border-border-2 bg-surface-2 p-1 text-xs text-text shadow-pop [position-area:bottom_span-right] [position-try-fallbacks:flip-inline,flip-block,flip-inline_flip-block] @min-[240px]/sidebar-row:hidden"
      @toggle="onToggle"
      @click.stop
      @contextmenu.stop
      @keydown.esc.stop="closeOverflow"
    >
      <ul>
        <li v-for="item in folded" :key="item.id">
          <component
            :is="item.onActivate ? 'button' : 'span'"
            :type="item.onActivate ? 'button' : undefined"
            class="flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left"
            :class="item.onActivate && 'cursor-pointer hover:bg-accent-soft'"
            @click="
              () => {
                if (!item.onActivate) return
                closeOverflow()
                item.onActivate()
              }
            "
            @keydown.enter.stop
            @keydown.space.stop
          >
            <component
              :is="item.icon"
              v-if="item.icon"
              :size="11"
              :stroke-width="1.6"
              aria-hidden="true"
              class="shrink-0"
              :class="tones[item.tone ?? 'quiet']"
            />
            {{ item.label }}
          </component>
        </li>
      </ul>
    </div>
    <SidebarTrayCell
      v-for="item in items"
      :key="item.id"
      :data-tray-item="item.id"
      :span="item.count === undefined ? 1 : 2"
      :class="item.fold === 'overflow' && '@max-[240px]/sidebar-row:hidden'"
    >
      <slot :name="`item-${item.id}`" :item="item">
        <component
          :is="item.onActivate ? 'button' : 'span'"
          :type="item.onActivate ? 'button' : undefined"
          :role="item.onActivate ? undefined : 'img'"
          :title="item.label"
          :aria-label="item.label"
          :data-signal="item.id"
          class="flex items-center justify-center gap-0.75 text-eyebrow leading-none whitespace-nowrap tabular-nums"
          :class="[tones[item.tone ?? 'quiet'], item.onActivate && 'cursor-pointer']"
          @click="
            (event) => {
              if (!item.onActivate) return
              event.stopPropagation()
              item.onActivate()
            }
          "
          @keydown.enter.stop
          @keydown.space.stop
        >
          <component
            :is="item.icon"
            v-if="item.icon"
            :size="11"
            :stroke-width="1.6"
            class="shrink-0"
            aria-hidden="true"
          />
          {{ item.count }}
        </component>
      </slot>
    </SidebarTrayCell>
    <SidebarTrayCell v-if="$slots.end" data-tray-item="end">
      <slot name="end" />
    </SidebarTrayCell>
  </div>
</template>
