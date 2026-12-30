<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { KEEP_TOAST, useUiStore } from '../stores/ui'
import Toast from './Toast.vue'

/**
 * Bottom-right toast pile. Reads `useUiStore().toasts` and renders one
 * `<Toast>` per entry. The component is intentionally *not* teleported —
 * App.vue mounts `<ToastStack>` *inside* its existing `<Teleport to="body">`
 * block alongside `SessionPreview` / `SessionMenu` / `AddFolderDialog` /
 * `CommandPalette`, so the stack escapes any ancestor stacking context
 * exactly the same way the other floating surfaces do.
 *
 * Z-order: 80 — above the command palette (70). Toasts are non-modal but
 * should never be obscured by the palette overlay while they're still
 * counting down to auto-dismiss; if the user opens ⌘K the toast still
 * peeks out the bottom-right.
 *
 * Stack direction: `flex-direction: column-reverse`. The store appends new
 * toasts to the end of `toasts` (oldest first in DOM order), so with the
 * axis reversed the oldest toast sits in the bottom-right corner and a newer
 * one appears above it. Screen-reader order is still oldest→newest (DOM
 * order) thanks to `aria-live="polite"` on the region wrapper.
 *
 * Entry, leave and the settling of the others are the `toast-*` classes of this
 * `<TransitionGroup>`, in `main.css`. The region stays mounted when empty, so the last toast can
 * leave too.
 */
const ui = useUiStore()

/**
 * A toast that stays would lie over whatever a full-screen view or a dialog puts at the bottom right, and catch its
 * clicks. One marked `yieldsToScreens` is not drawn while either is up (design.md §6 Toast). It stays in the store.
 */
const hasYielding = computed(() => ui.toasts.some((t) => t.yieldsToScreens))
const dialogUp = ref(false)
const covered = computed(() => ui.activeView !== null || dialogUp.value)
const holding = ref(false)
/** Pause before a held toast comes back, so it does not flash between one screen closing and the next opening. */
const BACK_AFTER_MS = 300
let back: ReturnType<typeof setTimeout> | undefined
let dialogs: MutationObserver | undefined

function findDialog(): void {
  dialogUp.value = document.querySelector('[aria-modal="true"]') !== null
}

// The page is watched only while such a toast exists: a terminal changes the DOM all the time.
watch(
  hasYielding,
  (yielding) => {
    dialogs?.disconnect()
    clearTimeout(back)
    if (!yielding) return
    findDialog()
    holding.value = covered.value
    dialogs = new MutationObserver(findDialog)
    dialogs.observe(document.body, { childList: true, subtree: true })
  },
  { immediate: true }
)
watch(covered, (now) => {
  clearTimeout(back)
  if (now) holding.value = true
  else back = setTimeout(() => (holding.value = false), BACK_AFTER_MS)
})
onBeforeUnmount(() => {
  dialogs?.disconnect()
  clearTimeout(back)
})

const drawn = computed(() =>
  holding.value ? ui.toasts.filter((t) => !t.yieldsToScreens) : ui.toasts
)

/**
 * Handle an action click bubbled up from a Toast. Looks the toast up by id,
 * invokes its `action.handler` (await if it's a promise — but don't block
 * the dismiss on a rejection), then dismisses, unless the handler returned
 * `KEEP_TOAST`. If the toast or action has already been removed (race),
 * silently no-ops.
 */
async function onAction(id: string, artAction?: number): Promise<void> {
  const target = ui.toasts.find((t) => t.id === id)
  const action = artAction === undefined ? target?.action : target?.artActions?.[artAction]
  if (!action) {
    ui.dismissToast(id)
    return
  }
  try {
    if ((await action.handler()) === KEEP_TOAST) return
  } catch {
    // The action handler is the caller's responsibility — failures are
    // intentionally swallowed here so a broken handler can't trap the
    // toast on screen forever. Callers wanting error reporting should
    // push a follow-up toast.
  }
  ui.dismissToast(id)
}

/**
 * A leaving toast is already dismissed: it takes no click or focus and is gone from assistive tech
 * while it fades. It is also taken out of the flow where it stands, so the others can close the gap while it
 * fades. Pinned from the right and bottom edges, the two that do not move as the stack shrinks.
 * Every box is read before the first one leaves: several dismissed at once keep their places.
 */
let boxes: Map<Element, { right: string; bottom: string; width: string }> | null = null

function pinLeaving(el: Element): void {
  const toast = el as HTMLElement
  const stack = toast.parentElement
  if (!stack) return
  toast.inert = true
  toast.setAttribute('aria-hidden', 'true')
  if (!boxes) {
    boxes = new Map(
      (Array.from(stack.children) as HTMLElement[]).map((c) => [
        c,
        {
          right: `${stack.clientWidth - c.offsetLeft - c.offsetWidth}px`,
          bottom: `${stack.clientHeight - c.offsetTop - c.offsetHeight}px`,
          width: `${c.offsetWidth}px`
        }
      ])
    )
    queueMicrotask(() => (boxes = null))
  }
  Object.assign(toast.style, { position: 'absolute', ...boxes.get(toast) })
}
</script>

<template>
  <TransitionGroup
    tag="div"
    name="toast"
    style="
      position: fixed;
      bottom: 16px;
      right: 16px;
      z-index: 80;
      display: flex;
      flex-direction: column-reverse;
      align-items: flex-end;
      gap: 8px;
    "
    role="region"
    aria-live="polite"
    @before-leave="pinLeaving"
  >
    <Toast
      v-for="t in drawn"
      :key="t.id"
      :toast="t"
      @dismiss="ui.dismissToast"
      @action="onAction"
    />
  </TransitionGroup>
</template>
