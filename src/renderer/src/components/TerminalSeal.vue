<script setup lang="ts">
/**
 * The terminal seal (design.md §6 "Terminal seal"): how many artifact tabs this session owns, over the top right
 * of its terminal. The selected session's seal also says when another session's artifact is on screen.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Layers } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import ArtifactsIndex from './ArtifactsIndex.vue'
import { useArtifactsStore } from '../stores/artifacts'
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { artifactTabsOf, useArtifactScreen, useSessionLink } from '../lib/artifact-origin'
import { focusHost } from '../lib/session-host'

const props = defineProps<{ sessionId: string }>()

const { t } = useI18n()
const sessions = useSessionsStore()
const tabs = useTabsStore()
const artifacts = useArtifactsStore()
const screen = useArtifactScreen()
const link = useSessionLink()

const session = computed(() => sessions.findSessionById(props.sessionId))
/** Where the project's records are listed from: the session's own folder. */
const folder = computed(() => session.value?.projectPath ?? null)
watch(
  folder,
  (path) => {
    if (path && !session.value?.isShellTerminal) artifacts.watchFolder(path)
  },
  { immediate: true }
)

const owned = computed(() => artifactTabsOf(tabs.everyLayout, props.sessionId))
/** Another session whose artifact is on screen; only the selected session's seal says so. */
const foreign = computed(() =>
  props.sessionId === sessions.selectedId ? screen.foreign[0] : undefined
)
const recorded = computed(() => !!folder.value && artifacts.recordsOf(folder.value).length > 0)
const visible = computed(
  () =>
    !session.value?.isShellTerminal && (owned.value.length > 0 || !!foreign.value || recorded.value)
)

const words = computed(() => {
  const n = owned.value.length
  if (foreign.value) {
    return `${t('terminalSeal.viewing', { name: link.name(foreign.value) })} ${t('terminalSeal.open', { n }, n)}`
  }
  return n ? t('terminalSeal.open', { n }, n) : t('terminalSeal.none')
})

const sealEl = ref<HTMLElement | null>(null)
const open = computed(() => artifacts.view?.sessionId === props.sessionId)
const shut = (): void => {
  if (open.value) artifacts.closeIndex()
}
function toggle(): void {
  if (open.value) artifacts.closeIndex()
  else artifacts.openIndex(props.sessionId)
}
const selecting = ref(false)

/** Closing from inside the popover hands the focus back to this seal's terminal. */
async function close(back: boolean): Promise<void> {
  shut()
  if (!back) return
  const host = sealEl.value?.closest<HTMLElement>('[data-focus-region]')?.dataset.focusRegion
  await nextTick()
  if (host) focusHost(host)
}

watch(visible, (on) => {
  if (!on) shut()
})

const gone = artifacts.sealDrawn(props.sessionId)
onBeforeUnmount(gone)

/* A drag in this session's terminal is a text selection: the seal fades and lets the pointer through. */
let pressed: { x: number; y: number } | null = null

function onDown(e: MouseEvent): void {
  const target = e.target as Element | null
  if (sealEl.value?.contains(target)) return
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

    <ArtifactsIndex
      v-if="open && folder && sealEl"
      :session-id="sessionId"
      :folder="folder"
      :anchor="sealEl"
      :foreign="foreign"
      @close="close"
    />
  </template>
</template>
