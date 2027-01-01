<script setup lang="ts">
/**
 * The terminal seal (design.md §6 "Terminal seal"): how many artifact tabs this session owns, over the top right
 * of its terminal. The selected session's seal also says when another session's artifact is on screen.
 */
import { useBrowserStore } from '../stores/browser'
import { headerTitle } from '../lib/browser-pane'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import { FileText, Globe, Image, Layers, ListChecks, Shapes } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import {
  artifactKind,
  artifactTabsOf,
  useArtifactScreen,
  useSessionLink,
  type ArtifactKind,
  type ArtifactTab
} from '../lib/artifact-origin'
import { folderOnScreen, focusTabOf, jumpToAgentTab } from '../lib/tab-sync'
import { paneTabText } from '../lib/tab-view'

const props = defineProps<{ sessionId: string }>()

const { t } = useI18n()
const sessions = useSessionsStore()
const tabs = useTabsStore()
const browser = useBrowserStore()
const screen = useArtifactScreen()
const link = useSessionLink()

const ICONS: Record<ArtifactKind, Component> = {
  doc: FileText,
  image: Image,
  canvas: Shapes,
  page: Globe,
  walk: ListChecks
}

const owned = computed(() => artifactTabsOf(tabs.everyLayout, props.sessionId))
/** Another session whose artifact is on screen; only the selected session's seal says so. */
const foreign = computed(() =>
  props.sessionId === sessions.selectedId ? screen.foreign[0] : undefined
)
const visible = computed(
  () =>
    !sessions.findSessionById(props.sessionId)?.isShellTerminal &&
    (owned.value.length > 0 || !!foreign.value)
)

const words = computed(() => {
  const n = owned.value.length
  const own = t('terminalSeal.open', { n }, n)
  return foreign.value
    ? `${t('terminalSeal.viewing', { name: link.name(foreign.value) })} ${own}`
    : own
})

const rows = computed(() =>
  owned.value.map((entry) => {
    // Named as its tab is in the strip: a browser tab by the page's own title.
    const state = entry.tab.kind === 'browser' ? browser.states[entry.tab.id] : undefined
    return {
      ...entry,
      name: paneTabText(
        entry.tab,
        entry.layout,
        (k, v) => t(k, v ?? {}),
        state ? headerTitle(state) : null
      ).title,
      kind: artifactKind(entry.tab)
    }
  })
)

const sealEl = ref<HTMLElement | null>(null)
const popoverEl = ref<HTMLElement | null>(null)
const open = ref(false)
const selecting = ref(false)

async function toggle(): Promise<void> {
  open.value = !open.value
  if (!open.value) return
  await nextTick()
  popoverEl.value?.querySelector('button')?.focus()
}

function dismiss(): void {
  open.value = false
  sealEl.value?.focus()
}

watch(visible, (on) => {
  if (!on) open.value = false
})

async function show({ folder, tab }: ArtifactTab): Promise<void> {
  open.value = false
  await tabs.load(folder)
  if (folder === folderOnScreen(sessions)) focusTabOf(folder, tab.id)
  else jumpToAgentTab(folder, tab.id)
}

function goToOwner(): void {
  open.value = false
  if (foreign.value) void link.goTo(foreign.value)
}

/* A drag in this session's terminal is a text selection: the seal fades and lets the pointer through. */
let pressed: { x: number; y: number } | null = null

function onDown(e: MouseEvent): void {
  const target = e.target as Element | null
  if (sealEl.value?.contains(target) || popoverEl.value?.contains(target)) return
  open.value = false
  const terminal = target?.closest?.<HTMLElement>('[data-terminal-session]')
  if (e.button === 0 && terminal?.dataset.terminalSession === props.sessionId) {
    pressed = { x: e.clientX, y: e.clientY }
  }
}

function onMove(e: MouseEvent): void {
  if (!pressed) return
  if (e.buttons === 0) return onUp()
  if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 4) selecting.value = true
}

function onUp(): void {
  pressed = null
  selecting.value = false
}

onMounted(() => {
  window.addEventListener('mousedown', onDown, true)
  window.addEventListener('mousemove', onMove, true)
  window.addEventListener('mouseup', onUp, true)
})
onBeforeUnmount(() => {
  window.removeEventListener('mousedown', onDown, true)
  window.removeEventListener('mousemove', onMove, true)
  window.removeEventListener('mouseup', onUp, true)
})
</script>

<template>
  <template v-if="visible">
    <button
      ref="sealEl"
      type="button"
      class="absolute top-1.5 right-3 z-20 flex h-[26px] max-w-[min(240px,calc(100%-20px))] items-center gap-1 rounded-md border border-border-2 bg-surface-2 pr-1.5 pl-1 text-[11px]/4 text-text-2 shadow-pop transition-[opacity,color,border-color] duration-(--dur-fast) ease-(--ease) hover:border-text-3 hover:text-text"
      :class="selecting ? 'pointer-events-none opacity-15' : ''"
      :title="words"
      :aria-label="words"
      :aria-expanded="open"
      data-testid="terminal-seal"
      @click="toggle"
    >
      <span
        class="grid h-4 w-4 shrink-0 place-items-center"
        :data-foreign="!!foreign"
        data-testid="terminal-seal-cell"
      >
        <span
          class="grid h-3.5 w-3.5 place-items-center rounded-xs"
          :class="foreign ? 'bg-warning text-bg' : ''"
        >
          <Layers
            :size="foreign ? 10 : 12"
            :stroke-width="foreign ? 2.2 : 1.8"
            aria-hidden="true"
          />
        </span>
      </span>
      <span v-if="owned.length" class="tabular-nums" data-testid="terminal-seal-count">{{
        owned.length
      }}</span>
    </button>

    <div
      v-if="open"
      ref="popoverEl"
      class="anim-fade-in-scale absolute top-9 right-3 z-30 w-[264px] max-w-[calc(100%-44px)] rounded-lg border border-border-2 bg-surface-2 p-1.5 shadow-pop"
      data-testid="terminal-seal-popover"
      @keydown.esc.stop.prevent="dismiss"
    >
      <p class="truncate px-1.5 pt-0.5 pb-1 text-[11px] font-semibold text-text-2">
        {{ $t('terminalSeal.header', { n: owned.length, name: link.name(sessionId) }) }}
      </p>
      <template v-if="foreign">
        <button
          type="button"
          class="grid h-7 w-full grid-cols-[16px_minmax(0,1fr)] items-center gap-2 rounded-sm px-1.5 text-left text-xs text-text hover:bg-surface focus-visible:bg-surface"
          data-seal-goto
          @click="goToOwner"
        >
          <span class="grid h-4 w-4 place-items-center">
            <span class="grid h-3.5 w-3.5 place-items-center rounded-xs bg-warning text-bg">
              <Layers :size="10" :stroke-width="2.2" aria-hidden="true" />
            </span>
          </span>
          <span class="truncate">{{ $t('terminalSeal.goTo', { name: link.name(foreign) }) }}</span>
        </button>
        <div class="my-1 border-t border-border-2" />
      </template>
      <div v-if="rows.length" class="max-h-[200px] overflow-y-auto [scrollbar-gutter:stable]">
        <button
          v-for="row in rows"
          :key="`${row.folder}:${row.tab.id}`"
          type="button"
          class="grid h-7 w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-2 rounded-sm px-1.5 text-left text-xs text-text hover:bg-surface focus-visible:bg-surface"
          data-seal-row
          @click="show(row)"
        >
          <span class="grid h-4 w-4 place-items-center text-text-2">
            <component :is="ICONS[row.kind]" :size="12" :stroke-width="1.6" aria-hidden="true" />
          </span>
          <span class="truncate">{{ row.name }}</span
          >{{ ' '
          }}<span class="text-[11px] text-text-2">{{ $t(`terminalSeal.kind.${row.kind}`) }}</span>
        </button>
      </div>
      <p v-else class="px-1.5 py-1 text-xs text-text-2">{{ $t('terminalSeal.empty') }}</p>
    </div>
  </template>
</template>
