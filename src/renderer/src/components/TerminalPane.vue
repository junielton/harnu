<script lang="ts">
/**
 * A session host (tabs shell S-2). The live terminals, the boot and wake queues, re-adoption
 * and the injection handlers live in `lib/session-host.ts`; this component only lends its
 * element to that module and says which session it shows.
 */
export { livePtyIdFor, shouldMarkExited } from '../lib/session-host'
</script>

<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount, onMounted, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useUiStore } from '../stores/ui'
import { useFocusRegion, MAIN_PANE_ID } from '../composables/useTerminalFocus'
import { isSpawnRefused } from '../lib/cloud-session'
import { terminalInsetStyle } from '../lib/terminal-inset'
import BootWave from './BootWave.vue'
import {
  ensureReadopted,
  focusHost,
  installSessionHost,
  registerHost,
  sessionBoot,
  setHostCovered,
  setHostPrimary,
  showInHost,
  unregisterHost
} from '../lib/session-host'

const props = withDefaults(
  defineProps<{
    /** This host's id in the shared set; the main pane is `MAIN_PANE_ID`. */
    hostId?: string
    /** The session to show; left out, the host follows the sidebar selection. */
    sessionId?: string | null
    /** Whether this host is its own F6 focus region (a side pane already is one). */
    registerFocus?: boolean
    /** The main pane's inset around the grid; a side pane has its own header and none. */
    padded?: boolean
    /** Another view sits over this host: its session stays on screen but is not visible. */
    covered?: boolean
    /**
     * Background boots open into this host, and a session shown here takes the keyboard. Left out, only the main
     * pane is primary; a tab group is primary while it is the active group.
     */
    primary?: boolean
  }>(),
  {
    hostId: MAIN_PANE_ID,
    sessionId: undefined,
    registerFocus: true,
    padded: true,
    covered: false,
    primary: undefined
  }
)

const sessions = useSessionsStore()
const ui = useUiStore()
const { t: i18n } = useI18n()
const termEl = ref<HTMLDivElement | null>(null)
const rootEl = ref<HTMLDivElement | null>(null)

/**
 * The session this host shows: its own, or the selected one. A session of its own is shown
 * only once the store knows it, so a pane restored before the fleet loads never spawns a
 * stand-in shell for an id it cannot resolve yet.
 */
const shownId = computed<string | null>(() => {
  if (props.sessionId === undefined) return sessions.selectedId
  return props.sessionId && sessions.findSessionById(props.sessionId) ? props.sessionId : null
})

installSessionHost()

/** The boot of the session on show, for the wave over it. A covered pane draws none. */
const boot = computed(() => (props.covered ? undefined : sessionBoot(shownId.value)))

const isPrimary = computed(() => props.primary ?? props.hostId === MAIN_PANE_ID)

// T486 U5b — the main terminal is the first region of the pane focus ring (F6).
// It has no close of its own: `pane.close` leaves it alone (⌘W closes a session).
if (props.registerFocus) {
  useFocusRegion(props.hostId, rootEl, { focus: () => focusHost(props.hostId) })
}

// ---- File drop → path injection (file-explorer Cluster B) ----
// Dragging a file/folder from the OS file manager onto the terminal injects its absolute path
// into the live PTY of the session this host shows (`injectPathIntoSession`). `dragOver` drives the overlay.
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
  const id = shownId.value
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
  if (termEl.value) {
    registerHost(props.hostId, termEl.value, {
      focusRegionId: props.hostId,
      primary: isPrimary.value,
      covered: props.covered
    })
  }
})

watch(
  () => props.covered,
  (covered) => setHostCovered(props.hostId, covered)
)

// A host whose id changes (a reused component) moves its registration with it, or `showInHost` under the new id finds
// nothing and the old id keeps the terminal it had.
watch(
  () => props.hostId,
  async (id, prev) => {
    unregisterHost(prev)
    if (!termEl.value) return
    registerHost(id, termEl.value, {
      focusRegionId: id,
      primary: isPrimary.value,
      covered: props.covered
    })
    if (shownId.value) await ensureReadopted()
    await showInHost(id, shownId.value)
  }
)

watch(isPrimary, (primary) => setHostPrimary(props.hostId, primary))

watch(
  shownId,
  async (id) => {
    // The host div is registered on mount, which comes after this first run.
    if (!termEl.value) await nextTick()
    if (!id) {
      await showInHost(props.hostId, null)
      return
    }
    // Re-adopt any live PTYs first so a reload reconnects (with scrollback) instead of cloning.
    await ensureReadopted()
    await showInHost(props.hostId, id)
  },
  { immediate: true }
)

// BUG-198 G4/G5: when the SAME selected row stops being refused ("Resume anyway", or its
// transcript gained a first turn), show it again: a cached terminal re-attaches, else it spawns.
watch(
  () =>
    [
      shownId.value,
      !isSpawnRefused(
        shownId.value ? (sessions.findSessionById(shownId.value) ?? undefined) : undefined
      )
    ] as const,
  async ([id, allowed], [prevId, prevAllowed]) => {
    if (!id || id !== prevId || !allowed || prevAllowed) return
    if (!termEl.value) await nextTick()
    await showInHost(props.hostId, id)
  }
)

onBeforeUnmount(() => {
  // Detach only: the live terminals outlive a transient unmount (HMR, a parent v-if).
  unregisterHost(props.hostId)
})
</script>

<template>
  <div
    ref="rootEl"
    class="relative h-full w-full"
    :data-focus-region="registerFocus ? hostId : undefined"
    @dragover="onDragOver"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <div ref="termEl" class="h-full w-full bg-bg" :style="padded ? terminalInsetStyle() : ''" />
    <!-- The boot wave, keyed by boot: a session that changes id keeps its wave, and another
         session never inherits one. -->
    <BootWave v-if="boot" :key="boot.id" :boot="boot" />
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
