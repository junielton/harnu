<script setup lang="ts">
/**
 * One tab group (tabs shell S-5, design.md §6 "Tab group", mockup part `tab-group`): its strip and its body. The body
 * is a session host (`TerminalPane`, S-2) keyed by folder and group, so a session moves between groups without a
 * restart; a cloud session draws its panel there instead. A click or the focus inside the group makes it the active
 * group. While the session it shows boots, the group draws the boot light over its island (design.md §6).
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import TabStrip from './TabStrip.vue'
import TerminalPane from './TerminalPane.vue'
import CloudSessionPanel from './CloudSessionPanel.vue'
import BootLight from './BootLight.vue'
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { isCloudStub } from '../lib/cloud-session'
import {
  cornerGroupId,
  hostIdFor,
  sessionShownBy,
  stripChrome,
  topGroupIds
} from '../lib/tab-groups'
import { isMac, macWindowControlsInset } from '../lib/platform'
import { useLayoutStore } from '../stores/layout'
import { focusHost, sessionBoot } from '../lib/session-host'
import { closeTabOf, focusGroupOf, focusTabOf, splitGroupOnScreen } from '../lib/tab-sync'
import { registerTabBody, reportShownTab } from '../lib/pane-tab-sync'
import { isPaneTab } from '../lib/pane-tabs'
import { isViewTab } from '../lib/view-tab-layout'
import { focusRegion } from '../composables/useTerminalFocus'

const props = defineProps<{
  folder: string
  groupId: string
  /** Something sits over this group: its session stays on screen but is not visible. */
  covered: boolean
  /** This group fills the main area over the others. */
  maximized: boolean
}>()

const sessions = useSessionsStore()
const tabs = useTabsStore()
const ui = useUiStore()
const layoutStore = useLayoutStore()
const { t } = useI18n()

const layout = computed(() => tabs.layoutOf(props.folder))
const group = computed(() => layout.value.groups[props.groupId])
const active = computed(() => layout.value.activeGroupId === props.groupId)
const hostId = computed(() => hostIdFor(props.folder, props.groupId))
const shownId = computed(() => sessionShownBy(layout.value, props.groupId))

/**
 * The window's duties this group's strip takes (tabs shell S-10, AC-38): the top-left strip shows a hidden sidebar
 * back and, on macOS, leaves room for the window buttons; on macOS the empty part of every top strip drags the
 * window (Linux and Windows keep the system title bar). A maximized group is the top-left one.
 */
const chrome = computed(() => {
  const root = layout.value.root
  return stripChrome({
    corner: props.maximized || cornerGroupId(root) === props.groupId,
    top: props.maximized || topGroupIds(root).includes(props.groupId),
    covered: props.covered,
    sidebarCollapsed: layoutStore.sidebarCollapsed,
    sidebarHiddenByExpand: tabs.expandedGroupOf(props.folder) === props.groupId,
    mac: isMac,
    inset: macWindowControlsInset
  })
})
/** Why this group is drawn over the others, for the strip's exit button (BUG-334); null when it is not. */
const wide = computed(() => {
  if (!props.maximized) return null
  return tabs.expandedGroupOf(props.folder) === props.groupId ? 'expanded' : 'maximized'
})
const shownSession = computed(() =>
  shownId.value ? sessions.findSessionById(shownId.value) : null
)
/** A cloud stub has no local transcript to resume: its panel shows, and the host asks for nothing. */
const cloud = computed(
  () =>
    !!shownSession.value &&
    isCloudStub(shownSession.value, sessions.isSessionLive(shownSession.value.sessionId))
)

/** The boot of the session on show, for the light over it. A covered group draws none, nor does a cloud panel. */
const boot = computed(() => (props.covered || cloud.value ? undefined : sessionBoot(shownId.value)))
const islandEl = ref<HTMLElement | null>(null)

/** The body a side pane's tab is drawn in (tabs shell S-6): the pane layer teleports the pane here. */
const bodyEl = ref<HTMLElement | null>(null)
let unregister: (() => void) | null = null
watch(
  [bodyEl, () => props.folder, () => props.groupId],
  ([el, folder, groupId]) => {
    unregister?.()
    unregister = el ? registerTabBody(folder, groupId, el) : null
  },
  { immediate: true, flush: 'post' }
)
onBeforeUnmount(() => {
  unregister?.()
  unregister = null
})

/**
 * The tab this group shows with nothing over it is seen (tabs shell S-7): its "new" mark goes, and an agent writing to
 * it does not mark it. A covered group (a takeover, a maximized neighbour, the Folder View) reports nothing.
 *
 * A tab counts as shown only once a frame was painted with it: a tab that is the shown one for a moment nobody can see
 * (the Folder View gives way to a session the operator clicked, whose tab goes on top in the same tick) keeps its
 * mark. Hiding is reported at once, so an agent's write right after never counts as seen.
 */
let pendingShow: number | null = null
function cancelPendingShow(): void {
  if (pendingShow !== null) cancelAnimationFrame(pendingShow)
  pendingShow = null
}
function reportAfterPaint(folder: string, groupId: string, id: string): void {
  cancelPendingShow()
  // The first frame draws the change; the callback of the second runs once it was painted.
  pendingShow = requestAnimationFrame(() => {
    pendingShow = requestAnimationFrame(() => {
      pendingShow = null
      reportShownTab(folder, groupId, id)
    })
  })
}
watch(
  [
    () => group.value?.activeTabId ?? null,
    () => props.covered,
    () => props.folder,
    () => props.groupId
  ],
  ([id, covered, folder, groupId], before) => {
    const [, , wasFolder, wasGroup] = before ?? []
    if (wasFolder && wasGroup && (wasFolder !== folder || wasGroup !== groupId)) {
      reportShownTab(wasFolder, wasGroup, null)
    }
    cancelPendingShow()
    reportShownTab(folder, groupId, null)
    if (!covered && id) reportAfterPaint(folder, groupId, id)
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  cancelPendingShow()
  reportShownTab(props.folder, props.groupId, null)
})

/**
 * The keyboard leaves the strip for the session the group shows. The focus is taken off the strip first, so a terminal
 * that is still being attached takes it when it arrives (`showInHost` never pulls it out of a strip).
 */
function onShow(): void {
  const el = document.activeElement as HTMLElement | null
  if (el?.closest('[role="tablist"]')) el.blur()
  // Tabs shell S-6: a side pane's tab gives it to the pane (its focus region), a session tab to the session host.
  void nextTick(() => {
    const shown = group.value?.activeTabId
    const tab = layout.value.tabs[shown ?? '']
    // Tabs shell S-8: a view's tab (the board, the PR stack, Review) gives it to the view, as a pane's does.
    if (shown && (isPaneTab(tab) || isViewTab(tab))) focusRegion(shown)
    else focusHost(hostId.value)
  })
}

/**
 * A press or the focus anywhere in the group makes it the active one. Only one inside the terminal of the session it
 * shows focuses that session (S-9): the strip, its menus and a file, browser or view drawn in the body do not.
 */
function onGroupEvent(e: Event): void {
  const target = e.target as Node | null
  // A tab's X closes it and nothing else: the group the operator is on and the keyboard stay where they were (S-9).
  if (target instanceof Element && target.closest('[data-tab-close]')) return
  const inTerminal = !!shownId.value && !!target && !!bodyEl.value?.contains(target)
  focusGroupOf(props.folder, props.groupId, inTerminal)
}

function onSplit(down: boolean): void {
  const result = splitGroupOnScreen(props.folder, props.groupId, down ? 'column' : 'row')
  if (result === 'too-small') {
    ui.pushToast({
      kind: 'info',
      title: t('tabs.splitTooSmall'),
      description: t('tabs.splitTooSmallBody')
    })
  }
}
</script>

<template>
  <div v-if="group" class="relative h-full min-h-0 w-full min-w-0">
    <!-- The island clips what it holds, so the boot light sits beside it, in a box that does not. -->
    <section
      ref="islandEl"
      class="relative flex h-full min-h-0 w-full min-w-0 flex-col bg-bg outline-none"
      data-dsqa-part="tab-group"
      data-island="tab-group"
      :data-group-id="groupId"
      :data-active="active ? '' : undefined"
      :data-maximized="maximized ? '' : undefined"
      tabindex="-1"
      @mousedown.capture="onGroupEvent"
      @focusin="onGroupEvent"
    >
      <TabStrip
        :group="group"
        :tabs="layout.tabs"
        :layout="layout"
        :folder="folder"
        :group-id="groupId"
        :active="active"
        :chrome="chrome"
        :wide="wide"
        :covered="covered"
        @focus="(tabId) => focusTabOf(folder, tabId, { followFocus: true })"
        @show="onShow"
        @close="(tabId) => closeTabOf(folder, tabId)"
        @split="onSplit"
        @maximize="tabs.toggleMaximize(folder, groupId)"
      />
      <!-- The terminal is drawn at a fixed pixel size until it refits: out of the flow, so it never sizes the group. -->
      <div ref="bodyEl" class="relative min-h-0 flex-1 overflow-hidden" data-tab-body>
        <div class="absolute inset-0">
          <TerminalPane
            :host-id="hostId"
            :session-id="cloud ? null : shownId"
            :covered="covered"
            :primary="active"
          />
        </div>
        <div v-if="cloud && shownSession" class="absolute inset-0 bg-bg">
          <CloudSessionPanel :session="shownSession" />
        </div>
      </div>
    </section>
    <!-- Keyed by boot: a session that changes id keeps its light, and another session never inherits one. -->
    <BootLight v-if="boot" :key="boot.id" :boot="boot" :island="islandEl" />
  </div>
</template>
