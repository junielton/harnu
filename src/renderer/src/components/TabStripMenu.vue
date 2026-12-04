<script setup lang="ts">
/**
 * One menu of a tab strip (tabs shell S-10, design.md §6 "Tab strip menus", mockup parts `menu-new` and `menu-views`):
 * `+` makes new things, the dots hold the views of the folder and the ways out of Harnu (design.md §6 "Four menus,
 * one job each"): Open in {editor} is named after the configured editor, and Pull requests on GitHub is disabled until
 * the folder's origin is read, and for good when it is not on GitHub. A 22px trigger and a `role="menu"` list teleported to
 * `<body>`, placed under the trigger and held inside the window (`lib/strip-menus.ts`). The trigger never takes the
 * focus on a click, so the keyboard stays where the operator was typing; a menu walked with the keyboard gives it back
 * where it was when it closes. A browser page under the list freezes instead of painting over it.
 */
import { computed, nextTick, onBeforeUnmount, ref, useId, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { onClickOutside } from '@vueuse/core'
import { useNativeOverlay } from '../composables/useNativeOverlay'
import { useKeyboardReturn } from '../composables/useKeyboardReturn'
import { useKeybindingsStore } from '../stores/keybindings'
import { useEditorButton } from '../composables/useEditorButton'
import { githubPullsUrlOf, probeGithubPulls } from '../lib/github-pulls'
import {
  placeStripMenu,
  stripMenuItems,
  STRIP_MENU_CHORD,
  STRIP_MENU_LABEL,
  STRIP_MENU_SEPARATOR_BEFORE,
  type StripMenuItemId,
  type StripMenuKind
} from '../lib/strip-menus'

export interface StripMenuRow {
  id: StripMenuItemId
  icon: Component
}

const props = defineProps<{
  kind: StripMenuKind
  /** The trigger's tooltip and the menu's accessible name. */
  label: string
  /** The trigger's glyph. */
  icon: Component
  /** The glyph of each row. */
  icons: Record<string, Component>
  /** The strip is covered (a takeover, a maximized neighbour): an open menu closes rather than float over it. */
  covered?: boolean
  /** The folder the rows act on: Pull requests on GitHub reads its origin. */
  folder?: string
}>()
const emit = defineEmits<{ select: [id: StripMenuItemId, shift: boolean] }>()

const { t } = useI18n()
const keybindings = useKeybindingsStore()
const editorButton = useEditorButton()

const triggerRef = ref<HTMLButtonElement | null>(null)
const menuRef = ref<HTMLElement | null>(null)
const itemRefs = ref<Array<HTMLElement | null>>([])
const open = ref(false)
const focusedIndex = ref(0)
const place = ref<{ top: number; left: number } | null>(null)
/** Where the keyboard goes back when the menu closes: an element of the app, or the page that had it. */
const keyboard = useKeyboardReturn()

useNativeOverlay(`strip-menu-${props.kind}-${useId()}`, menuRef)
onClickOutside(menuRef, () => close(false), { ignore: [triggerRef] })

const rows = computed(() =>
  stripMenuItems(props.kind).map((id) => {
    const chord = STRIP_MENU_CHORD[id]
    // Pull requests on GitHub runs only for a folder whose origin is on GitHub: drawn always, so a late answer moves
    // no row, disabled until it is read and for good when it is not on GitHub (with the reason as its tooltip).
    const pulls = id === 'github-pulls' && props.folder ? githubPullsUrlOf(props.folder) : undefined
    const disabled = id === 'github-pulls' && !pulls
    return {
      id,
      label: id === 'open-in-editor' ? editorButton.label.value : t(STRIP_MENU_LABEL[id]),
      hint: chord ? keybindings.chordLabel(chord) : '',
      icon: props.icons[id],
      separatorBefore: STRIP_MENU_SEPARATOR_BEFORE.has(id),
      disabled,
      title: disabled && pulls === null ? t('tabs.viewsMenu.githubPullsNone') : undefined
    }
  })
)

function measure(): void {
  const trigger = triggerRef.value?.getBoundingClientRect()
  // The laid-out size, not the on-screen box: the menu opens at `scale(0.97)` (`.anim-fade-in-scale`).
  const menu = menuRef.value
  if (!trigger) return
  place.value = placeStripMenu({
    trigger,
    menu: { width: menu?.offsetWidth || 200, height: menu?.offsetHeight ?? 0 },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    align: props.kind === 'new' ? 'start' : 'end'
  })
}

async function openMenu(focusFirst: boolean): Promise<void> {
  // Opened with the mouse: the click may have taken the keyboard from a page.
  keyboard.take(!focusFirst)
  if (props.kind === 'views' && props.folder) void probeGithubPulls(props.folder)
  open.value = true
  focusedIndex.value = 0
  await nextTick()
  measure()
  if (focusFirst) itemRefs.value[0]?.focus()
}

/**
 * Close; the keyboard goes back where it was when the menu took it (never when it stayed outside the menu). `toPage`
 * (Esc, the menu's own button): a page that had the keyboard at the click gets it back. Any other close leaves a page
 * alone, and never hands the keyboard to the app element that kept `activeElement` while the page had it.
 */
function close(restore: boolean, toPage = false): void {
  if (!open.value) return
  const inside = !!menuRef.value?.contains(document.activeElement)
  open.value = false
  keyboard.giveBack({ restore, inside, toPage })
}

function select(index: number, shift: boolean): void {
  const row = rows.value[index]
  // A disabled row is never run, and the menu stays open.
  if (!row || row.disabled) return
  close(true)
  emit('select', row.id, shift)
}

function move(step: 1 | -1): void {
  const n = rows.value.length
  focusedIndex.value = (focusedIndex.value + step + n) % n
  itemRefs.value[focusedIndex.value]?.focus()
}

function onTriggerKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    e.stopPropagation()
    if (open.value) close(true, true)
    else void openMenu(true)
  }
}

function onMenuKey(e: KeyboardEvent): void {
  const consume = (): void => {
    e.preventDefault()
    e.stopPropagation()
  }
  switch (e.key) {
    case 'ArrowDown':
      consume()
      move(1)
      break
    case 'ArrowUp':
      consume()
      move(-1)
      break
    case 'Home':
      consume()
      focusedIndex.value = 0
      itemRefs.value[0]?.focus()
      break
    case 'End':
      consume()
      focusedIndex.value = rows.value.length - 1
      itemRefs.value[focusedIndex.value]?.focus()
      break
    case 'Enter':
    case ' ':
      consume()
      select(focusedIndex.value, e.shiftKey)
      break
    case 'Escape':
      consume()
      close(true, true)
      break
    case 'Tab':
      close(true)
      break
  }
}

function onResize(): void {
  if (open.value) measure()
}

/**
 * A menu opened with the mouse leaves the keyboard where it was (a terminal, a page). While it is open, its keys still
 * belong to it, caught before anything else sees them, so Claude Code never gets a key meant for the menu: Esc closes
 * it, Tab closes it, an arrow, Home, End, Enter or Space walks into it (Enter and Space pick nothing the operator has
 * not seen focused). Once the keyboard is in the menu, `onMenuKey` takes over and closing gives it back.
 */
const MENU_KEYS = new Set(['Escape', 'Tab', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '])

function onWindowKey(e: KeyboardEvent): void {
  if (!open.value || !MENU_KEYS.has(e.key) || menuRef.value?.contains(e.target as Node)) return
  e.preventDefault()
  e.stopPropagation()
  if (e.key === 'Escape' || e.key === 'Tab') {
    close(false, e.key === 'Escape')
    return
  }
  const last = e.key === 'ArrowUp' || e.key === 'End'
  focusedIndex.value = last ? rows.value.length - 1 : 0
  itemRefs.value[focusedIndex.value]?.focus()
}

function listen(on: boolean): void {
  if (on) {
    window.addEventListener('resize', onResize)
    window.addEventListener('keydown', onWindowKey, true)
  } else {
    window.removeEventListener('resize', onResize)
    window.removeEventListener('keydown', onWindowKey, true)
  }
}
watch(open, listen)
watch(
  () => props.covered,
  (covered) => {
    if (covered) close(false)
  }
)
onBeforeUnmount(() => listen(false))
</script>

<template>
  <button
    ref="triggerRef"
    type="button"
    class="grid size-[22px] shrink-0 place-items-center rounded-sm transition-colors duration-(--dur-fast) ease-(--ease)"
    :class="open ? 'bg-surface-2 text-text' : 'text-text-3 hover:bg-surface-2 hover:text-text'"
    :title="label"
    :aria-label="label"
    aria-haspopup="menu"
    :aria-expanded="open"
    :data-strip-menu-trigger="kind"
    @mousedown.prevent
    @click="open ? close(false, true) : openMenu(false)"
    @keydown="onTriggerKey"
  >
    <component :is="icon" :size="13" :stroke-width="1.75" />
  </button>
  <Teleport to="body">
    <div
      v-if="open"
      ref="menuRef"
      role="menu"
      :aria-label="label"
      class="anim-fade-in-scale fixed z-50 flex min-w-[200px] flex-col rounded border border-border-2 bg-surface p-1 text-text-2 shadow-pop"
      :style="place ? { top: `${place.top}px`, left: `${place.left}px` } : { visibility: 'hidden' }"
      :data-strip-menu="kind"
      @keydown="onMenuKey"
    >
      <template v-for="(row, i) in rows" :key="row.id">
        <div
          v-if="row.separatorBefore"
          role="separator"
          class="border-t border-border"
          style="margin: 4px 2px"
          data-strip-menu-separator
        />
        <button
          :ref="(el) => (itemRefs[i] = el as HTMLElement | null)"
          type="button"
          role="menuitem"
          :tabindex="i === focusedIndex ? 0 : -1"
          :aria-disabled="row.disabled ? 'true' : undefined"
          :title="row.title"
          class="group/mi flex h-[26px] w-full items-center gap-2 whitespace-nowrap rounded-sm px-2 text-left text-[12px] outline-none focus-visible:bg-surface-2"
          :class="
            row.disabled
              ? 'cursor-default text-text-disabled'
              : 'text-text-2 hover:bg-surface-2 hover:text-text focus-visible:text-text'
          "
          :data-menu-item="row.id"
          @focus="focusedIndex = i"
          @click="select(i, $event.shiftKey)"
        >
          <component
            :is="row.icon"
            :size="13"
            :stroke-width="1.6"
            class="shrink-0"
            :class="row.disabled ? '' : 'text-text-3 group-hover/mi:text-text'"
          />
          <span class="min-w-0 flex-1 truncate">{{ row.label }}</span>
          <span v-if="row.hint" class="ml-3 shrink-0 text-eyebrow text-text-4">{{ row.hint }}</span>
        </button>
      </template>
    </div>
  </Teleport>
</template>
