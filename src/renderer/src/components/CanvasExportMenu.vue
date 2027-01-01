<script setup lang="ts">
/**
 * The canvas pane's Export button and its menu (design.md §6 "Diagram pane → Export menu"). The
 * anatomy and the keyboard are the tab strip menus' (`TabStripMenu.vue`): a `role="menu"` list
 * teleported to `<body>` and placed by the same function, a trigger that never takes the focus on a
 * click, and the focus given back to where it was. The button is the pane header's 18px icon button.
 */
import { computed, nextTick, onBeforeUnmount, ref, useId, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { onClickOutside } from '@vueuse/core'
import { Copy, ImageDown, ImagePlay } from '@lucide/vue'
import { useNativeOverlay } from '../composables/useNativeOverlay'
import { useKeyboardReturn } from '../composables/useKeyboardReturn'
import { placeStripMenu } from '../lib/strip-menus'

export type CanvasExportChoice = 'copy' | 'png' | 'svg'

const props = defineProps<{
  /** Nothing to export. */
  disabled: boolean
  /** An export is being drawn: it reads as disabled and does nothing, but keeps the focus. */
  busy: boolean
}>()
const emit = defineEmits<{ select: [choice: CanvasExportChoice] }>()

const { t } = useI18n()

const triggerRef = ref<HTMLButtonElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)
const itemRefs = ref<Array<HTMLElement | null>>([])
const open = ref(false)
const focusedIndex = ref(0)
const place = ref<{ top: number; left: number } | null>(null)
const keyboard = useKeyboardReturn()

useNativeOverlay(`canvas-export-menu-${useId()}`, menuRef)
onClickOutside(menuRef, () => close(false), { ignore: [triggerRef] })

const off = computed(() => props.disabled || props.busy)

const rows = computed<{ id: CanvasExportChoice; label: string; icon: Component }[]>(() => [
  { id: 'copy', label: t('diagramPane.export.copy'), icon: Copy },
  { id: 'png', label: t('diagramPane.export.savePng'), icon: ImageDown },
  { id: 'svg', label: t('diagramPane.export.saveSvg'), icon: ImagePlay }
])

function measure(): void {
  const trigger = triggerRef.value?.getBoundingClientRect()
  const menu = menuRef.value
  if (!trigger) return
  place.value = placeStripMenu({
    trigger,
    // The laid-out size: the menu opens scaled down (`.anim-fade-in-scale`).
    menu: { width: menu?.offsetWidth || 200, height: menu?.offsetHeight ?? 0 },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    align: 'end'
  })
}

function focusItem(index: number): void {
  focusedIndex.value = index
  itemRefs.value[index]?.focus()
}

async function openMenu(focusFirst: boolean): Promise<void> {
  if (off.value) return
  keyboard.take(!focusFirst)
  open.value = true
  focusedIndex.value = 0
  await nextTick()
  measure()
  if (!focusFirst) return
  // Until the place is in the DOM the menu is hidden, and a hidden row takes no focus.
  await nextTick()
  if (open.value) focusItem(0)
}

function close(restore: boolean, toPage = false): void {
  if (!open.value) return
  const inside = !!menuRef.value?.contains(document.activeElement)
  open.value = false
  keyboard.giveBack({ restore, inside, toPage })
}

function select(choice: CanvasExportChoice): void {
  close(true)
  emit('select', choice)
}

function onTriggerKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    e.stopPropagation()
    if (open.value) close(true, true)
    else void openMenu(true)
  }
}

/** The index an arrow, Home or End moves to, or `null` for another key. */
function moveTo(key: string): number | null {
  const n = rows.value.length
  if (key === 'ArrowDown') return (focusedIndex.value + 1) % n
  if (key === 'ArrowUp') return (focusedIndex.value - 1 + n) % n
  if (key === 'Home') return 0
  if (key === 'End') return n - 1
  return null
}

function onMenuKey(e: KeyboardEvent): void {
  const next = moveTo(e.key)
  if (next === null && !['Enter', ' ', 'Escape', 'Tab'].includes(e.key)) return
  if (e.key === 'Tab') return close(true)
  e.preventDefault()
  e.stopPropagation()
  if (next !== null) focusItem(next)
  else if (e.key === 'Escape') close(true, true)
  else select(rows.value[focusedIndex.value].id)
}

/**
 * Opened with the mouse, the menu leaves the keyboard where it was; its keys still belong to it,
 * caught before anything else sees them: Esc and Tab close it, the others walk into it.
 */
const MENU_KEYS = new Set(['Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '])

function onWindowKey(e: KeyboardEvent): void {
  if (!open.value || !MENU_KEYS.has(e.key) || menuRef.value?.contains(e.target as Node)) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'Escape' || e.key === 'Tab') return close(false, e.key === 'Escape')
  focusItem(e.key === 'ArrowUp' || e.key === 'End' ? rows.value.length - 1 : 0)
}

function listen(on: boolean): void {
  if (on) {
    window.addEventListener('resize', measure)
    window.addEventListener('keydown', onWindowKey, true)
  } else {
    window.removeEventListener('resize', measure)
    window.removeEventListener('keydown', onWindowKey, true)
  }
}
watch(open, listen)
watch(off, (now) => {
  if (now) close(false)
})
onBeforeUnmount(() => listen(false))
</script>

<template>
  <button
    ref="triggerRef"
    type="button"
    class="flex shrink-0 items-center justify-center rounded transition"
    :class="
      off
        ? 'cursor-default text-text-disabled hover:bg-transparent'
        : open
          ? 'bg-surface-2 text-text'
          : 'text-text-3 hover:bg-surface-2 hover:text-text'
    "
    style="width: 18px; height: 18px"
    :disabled="disabled"
    :aria-disabled="off"
    :title="$t('diagramPane.export.label')"
    :aria-label="$t('diagramPane.export.label')"
    aria-haspopup="menu"
    :aria-expanded="open"
    data-testid="diagram-export"
    @mousedown.stop.prevent
    @click="open ? close(false, true) : openMenu(false)"
    @keydown="onTriggerKey"
  >
    <ImageDown :size="12" :stroke-width="1.5" />
  </button>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuRef"
      role="menu"
      :aria-label="$t('diagramPane.export.label')"
      class="anim-fade-in-scale fixed z-50 flex min-w-[200px] flex-col rounded border border-border-2 bg-surface p-1 text-text-2 shadow-pop"
      :style="place ? { top: `${place.top}px`, left: `${place.left}px` } : { visibility: 'hidden' }"
      @keydown="onMenuKey"
    >
      <button
        v-for="(row, i) in rows"
        :key="row.id"
        :ref="(el) => (itemRefs[i] = el as HTMLElement | null)"
        type="button"
        role="menuitem"
        :tabindex="i === focusedIndex ? 0 : -1"
        class="group/mi flex h-[26px] w-full items-center gap-2 whitespace-nowrap rounded-sm px-2 text-left text-[12px] text-text-2 outline-none hover:bg-surface-2 hover:text-text focus-visible:bg-surface-2 focus-visible:text-text"
        @focus="focusedIndex = i"
        @click="select(row.id)"
      >
        <component
          :is="row.icon"
          :size="13"
          :stroke-width="1.6"
          class="shrink-0 text-text-3 group-hover/mi:text-text"
        />
        <span class="min-w-0 flex-1 truncate">{{ row.label }}</span>
      </button>
    </div>
  </Teleport>
</template>
