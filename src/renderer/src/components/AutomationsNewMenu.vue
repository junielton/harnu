<script setup lang="ts">
/**
 * Automations P6 S-8 — the takeover header's **New** and its menu (design.md §6 "New menu", PRD
 * §7.14): an automation or a worker. The view owns Esc (it must close this menu before it leaves a
 * screen), so `open` is its model and `focusTrigger` puts the focus back.
 */
import { nextTick, ref, watch } from 'vue'
import { onClickOutside } from '@vueuse/core'
import { Plus, Repeat, Target } from '@lucide/vue'
import { useAutomationsStore } from '../stores/automations'
import { useWorkersStore } from '../stores/workers'
import Button from './ui/Button.vue'

const store = useAutomationsStore()
const workers = useWorkersStore()
const open = defineModel<boolean>('open', { required: true })

const root = ref<HTMLElement | null>(null)
const menu = ref<HTMLElement | null>(null)

const items = (): HTMLElement[] => [
  ...(menu.value?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? [])
]

watch(open, async (isOpen) => {
  if (!isOpen) return
  await nextTick()
  items()[0]?.focus()
})
onClickOutside(root, () => (open.value = false))

function onKey(e: KeyboardEvent): void {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
  e.preventDefault()
  e.stopPropagation()
  const list = items()
  const at = list.indexOf(document.activeElement as HTMLElement)
  list[(at + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus()
}

function pick(kind: 'automation' | 'worker'): void {
  open.value = false
  if (kind === 'automation') return store.openNew()
  // The item leaves with the menu: the worker dialog gives the focus back to New instead.
  focusTrigger()
  workers.openNew()
}

function focusTrigger(): void {
  root.value?.querySelector<HTMLElement>('[data-dsqa-part=new-button]')?.focus()
}
defineExpose({ focusTrigger })

const ITEM =
  'flex min-h-12 w-full items-center py-1 gap-2.5 rounded-[var(--radius-sm)] px-2 text-left hover:bg-surface-2 focus-visible:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40'
</script>

<template>
  <span ref="root" class="relative flex flex-none">
    <Button
      variant="primary"
      size="xs"
      data-dsqa-part="new-button"
      aria-haspopup="menu"
      :aria-expanded="open"
      @click="open = !open"
    >
      <Plus :size="13" :stroke-width="1.7" aria-hidden="true" />{{ $t('automations.new') }}
    </Button>
    <div
      v-if="open"
      ref="menu"
      role="menu"
      data-dsqa-part="new-menu"
      :aria-label="$t('automations.new')"
      class="anim-fade-in-scale absolute top-[calc(100%+2px)] right-0 z-30 w-[300px] rounded-[7px] border border-border-2 bg-surface p-1 shadow-pop"
      @keydown="onKey"
    >
      <button
        type="button"
        role="menuitem"
        data-new="automation"
        :class="ITEM"
        :disabled="!!store.readOnly"
        :title="store.readOnly ? $t('automations.readOnly') : undefined"
        @click="pick('automation')"
      >
        <Repeat :size="16" :stroke-width="1.7" class="flex-none text-text-3" aria-hidden="true" />
        <span class="flex min-w-0 flex-col">
          <span class="text-[12.5px] leading-[18px] text-text">{{
            $t('automations.menu.automationName')
          }}</span>
          <span class="text-[11px] leading-4 text-text-3">{{
            $t('automations.menu.automation')
          }}</span>
        </span>
      </button>
      <button
        type="button"
        role="menuitem"
        data-new="worker"
        :class="ITEM"
        :disabled="!!workers.readOnly"
        :title="workers.readOnly ? $t('automations.readOnly') : undefined"
        @click="pick('worker')"
      >
        <Target :size="16" :stroke-width="1.7" class="flex-none text-text-3" aria-hidden="true" />
        <span class="flex min-w-0 flex-col">
          <span class="text-[12.5px] leading-[18px] text-text">{{
            $t('automations.menu.workerName')
          }}</span>
          <span class="text-[11px] leading-4 text-text-3">{{ $t('automations.menu.worker') }}</span>
        </span>
      </button>
    </div>
  </span>
</template>
