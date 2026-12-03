<script lang="ts">
/**
 * A session host (tabs shell S-2). The live terminals, the boot and wake queues, re-adoption
 * and the injection handlers live in `lib/session-host.ts`; this component only lends its
 * element to that module and says which session it shows.
 */
export { livePtyIdFor, shouldMarkExited } from '../lib/session-host'
</script>

<script setup lang="ts">
import { ref, watch, onBeforeUnmount, onMounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useFocusRegion, MAIN_PANE_ID } from '../composables/useTerminalFocus'
import { isSpawnRefused } from '../lib/cloud-session'
import {
  activate,
  detachCurrent,
  ensureReadopted,
  focusAttached,
  installSessionHost,
  registerHost,
  unregisterHost
} from '../lib/session-host'

const sessions = useSessionsStore()
const ui = useUiStore()
const { t: i18n } = useI18n()
const termEl = ref<HTMLDivElement | null>(null)
const rootEl = ref<HTMLDivElement | null>(null)

installSessionHost()

// T486 U5b — the main terminal is the first region of the pane focus ring (F6).
// It has no close of its own: `pane.close` leaves it alone (⌘W closes a session).
useFocusRegion(MAIN_PANE_ID, rootEl, { focus: focusAttached })

// ---- File drop → path injection (file-explorer Cluster B) ----
// Dragging a file/folder from the OS file manager onto the terminal injects its absolute path
// into the SELECTED session's live PTY (`injectPathIntoSession`). `dragOver` drives the overlay.
const dragOver = ref(false)

function onDragOver(e: DragEvent): void {
  // Only react to OS file drags, not text/element drags inside the app.
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  dragOver.value = true
}

function onDragLeave(e: DragEvent): void {
  // xterm's nested canvas layers fire `dragleave` on the wrapper; clear only on a real leave.
  const related = e.relatedTarget as Node | null
  const host = e.currentTarget as HTMLElement
  if (related && host.contains(related)) return
  dragOver.value = false
}

async function onDrop(e: DragEvent): Promise<void> {
  e.preventDefault()
  dragOver.value = false
  const files = e.dataTransfer?.files
  if (!files || files.length === 0) return
  const id = sessions.selectedId
  if (!id) return
  let anyInjected = false
  for (const file of Array.from(files)) {
    // `File.path` was removed in Electron 32+; resolve via the preload bridge.
    const p = window.api.getPathForFile(file)
    if (!p) continue
    if (sessions.injectPathIntoSession(id, p)) anyInjected = true
  }
  // No live PTY (a dormant/synthetic session) → say why the drop did nothing.
  if (!anyInjected) {
    ui.pushToast({
      kind: 'info',
      title: i18n('terminalDrop.notLiveTitle'),
      description: i18n('terminalDrop.notLiveBody')
    })
  }
}

onMounted(() => {
  if (termEl.value) registerHost(termEl.value)
})

watch(
  () => sessions.selectedId,
  async (id) => {
    if (!id) {
      detachCurrent()
      return
    }
    // The host div may not exist until the next tick on the first selection.
    if (!termEl.value) await nextTick()
    // Re-adopt any live PTYs first so a reload reconnects (with scrollback) instead of cloning.
    await ensureReadopted()
    await activate(id)
  },
  { immediate: true }
)

// BUG-198 G4/G5: when the SAME selected row stops being refused ("Resume anyway", or its
// transcript gained a first turn), show it again: a cached terminal re-attaches, else it spawns.
watch(
  () => [sessions.selectedId, !isSpawnRefused(sessions.selectedSession ?? undefined)] as const,
  async ([id, allowed], [prevId, prevAllowed]) => {
    if (!id || id !== prevId || !allowed || prevAllowed) return
    if (!termEl.value) await nextTick()
    await activate(id)
  }
)

onBeforeUnmount(() => {
  // Detach only: the live terminals outlive a transient unmount (HMR, a parent v-if).
  if (termEl.value) unregisterHost(termEl.value)
})
</script>

<template>
  <div
    ref="rootEl"
    class="relative h-full w-full"
    :data-focus-region="MAIN_PANE_ID"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div ref="termEl" class="h-full w-full bg-bg" style="padding: 14px 24px 0" />
    <!-- Drop affordance (file-explorer Cluster B): ring + centered hint so the
         drag-a-file-onto-a-session capability is discoverable. `pointer-events-none`
         keeps the overlay out of the drag hit-testing so it never triggers a
         spurious dragleave. -->
    <div
      v-if="dragOver"
      class="anim-overlay-fade pointer-events-none absolute inset-0 z-20 flex items-center justify-center ring-1 ring-inset ring-accent-line"
    >
      <span class="rounded-md bg-surface px-3 py-1.5 text-sm text-text-2 shadow-pop">
        {{ $t('terminalDrop.hint') }}
      </span>
    </div>
  </div>
</template>
