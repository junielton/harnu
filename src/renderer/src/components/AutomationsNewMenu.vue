<script setup lang="ts">
/**
 * What **New** and a project's **New here** open (design.md §6 "New menu"): the button and, under it, one item for
 * each thing that can be made. The menu takes the focus and gives it back to the button. On Windows there is no Bot.
 */
import { computed, nextTick, onBeforeUnmount, ref, useId, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { onClickOutside } from '@vueuse/core'
import { Plus, Repeat, Target, UserRound } from '@lucide/vue'
import { useNativeOverlay } from '../composables/useNativeOverlay'
import { isWindows } from '../lib/platform'
import Button from './ui/Button.vue'

export type NewKind = 'automation' | 'worker' | 'bot'

defineOptions({ inheritAttrs: false })
/** `refused`: the kinds that cannot be made now, each with why. */
const props = defineProps<{ label: string; refused?: Partial<Record<NewKind, string>> }>()
const emit = defineEmits<{ pick: [kind: NewKind] }>()
/** Whether the menu is open: the screen's own keys step aside meanwhile. */
const open = defineModel<boolean>('open', { default: false })

const { t } = useI18n()

interface Item {
  id: NewKind
  icon: Component
  name: string
  caption: string
}
const items = computed<Item[]>(() => [
  {
    id: 'automation',
    icon: Repeat,
    name: t('automations.menu.automationName'),
    caption: t('automations.menu.automation')
  },
  {
    id: 'worker',
    icon: Target,
    name: t('automations.menu.workerName'),
    caption: t('automations.menu.worker')
  },
  ...(isWindows()
    ? []
    : [
        {
          id: 'bot' as const,
          icon: UserRound,
          name: t('automations.bots.one'),
          caption: t('automations.menu.bot')
        }
      ])
])

const WIDTH = 300
const EDGE = 8
const button = ref<InstanceType<typeof Button> | null>(null)
const menu = ref<HTMLElement | null>(null)
const place = ref({ top: 0, left: 0 })
const triggerEl = computed(() => button.value?.$el as HTMLElement | undefined)
const itemEls = (): HTMLElement[] => [
  ...(menu.value?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])
]

useNativeOverlay(`automations-new-${useId()}`, menu)
onClickOutside(menu, () => (open.value = false), { ignore: [triggerEl] })

function measure(): void {
  const at = triggerEl.value?.getBoundingClientRect()
  if (!at) return
  const max = Math.max(EDGE, window.innerWidth - EDGE - WIDTH)
  place.value = {
    top: at.bottom + 2,
    left: Math.min(Math.max(at.right - WIDTH, EDGE), max)
  }
}

async function toggle(): Promise<void> {
  const show = !open.value
  open.value = show
  if (!show) return
  measure()
  await nextTick()
  itemEls()[0]?.focus()
}

function close(): void {
  open.value = false
  triggerEl.value?.focus()
}

function pick(kind: NewKind): void {
  // The focus is on the button when a dialog opens, so it comes back there when that closes.
  close()
  emit('pick', kind)
}

/** Caught before the screen and the app see it, so Esc closes the menu and nothing else. */
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Tab') return close()
  if (e.key === 'Escape') close()
  else {
    const els = itemEls()
    const i = els.indexOf(document.activeElement as HTMLElement)
    const to = {
      ArrowDown: (i + 1) % els.length,
      ArrowUp: (Math.max(i, 0) - 1 + els.length) % els.length,
      Home: 0,
      End: els.length - 1
    }[e.key]
    if (to === undefined) return
    els[to]?.focus()
  }
  e.preventDefault()
  e.stopPropagation()
}

function listen(on: boolean): void {
  if (on) {
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', measure)
  } else {
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('resize', measure)
  }
}
watch(open, listen)
onBeforeUnmount(() => listen(false))
</script>

<template>
  <Button
    ref="button"
    variant="primary"
    size="xs"
    v-bind="$attrs"
    aria-haspopup="menu"
    :aria-expanded="open"
    @click="toggle"
  >
    <Plus :size="13" :stroke-width="1.7" aria-hidden="true" />{{ label }}
  </Button>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menu"
      role="menu"
      :aria-label="label"
      data-dsqa-part="new-menu"
      class="anim-fade-in-scale fixed z-50 flex w-[300px] flex-col rounded border border-border-2 bg-surface p-1 shadow-pop"
      :style="{ top: `${place.top}px`, left: `${place.left}px` }"
    >
      <button
        v-for="item in items"
        :key="item.id"
        type="button"
        role="menuitem"
        tabindex="-1"
        :data-menu-item="item.id"
        :disabled="props.refused?.[item.id] !== undefined"
        :title="props.refused?.[item.id]"
        class="flex min-h-12 w-full items-center gap-2.5 rounded-sm px-2.5 py-1 text-left outline-none hover:bg-surface-2 focus-visible:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-40"
        @click="pick(item.id)"
      >
        <component
          :is="item.icon"
          :size="16"
          :stroke-width="1.7"
          class="flex-none text-text-2"
          aria-hidden="true"
        />
        <span class="flex min-w-0 flex-col">
          <span class="truncate text-[12.5px] leading-[18px] font-medium text-text">{{
            item.name
          }}</span>
          <span class="text-[11px] leading-4 text-text-3">{{ item.caption }}</span>
        </span>
      </button>
    </div>
  </Teleport>
</template>
