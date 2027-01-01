<script setup lang="ts">
/**
 * The side panes of the folder on screen, drawn as tabs (tabs shell S-6, design.md §6 "Tab groups"). Each pane is
 * rendered once here and teleported into the body of the group that holds its tab, so moving its tab to another
 * group, splitting, or showing another tab moves the same component: a terminal keeps its shell, a browser its page,
 * a file its unsaved edit. A pane whose group is not mounted yet is parked here, hidden, until it is.
 *
 * Tabs shell S-8: the folder's views (the Roadmap board, the PR stack, Review) are drawn the same way, each in a
 * `TabViewShell`, with the folder and params its own tab holds. A view that is not on screen is `concealed`: it stops
 * its timers and its polling.
 */
import { computed, onBeforeUnmount, watch, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHelpersStore, type AnyHelperPane } from '../stores/helpers'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { paneComponents } from '../lib/pane-components'
import { createExplorerOpener } from '../lib/explorer-open'
import { openFileTab, opensAsPage } from '../lib/open-file-tab'
import { markTabSeen, tabBodyOf } from '../lib/pane-tab-sync'
import { isViewTab, viewOfTab, type ViewProps, type ViewTabKind } from '../lib/view-tab-layout'
import { createScrollKeeper } from '../lib/keep-scroll'
import TabViewShell from './TabViewShell.vue'
import RoadmapBoard from './RoadmapBoard.vue'
import PrStackCanvas from './PrStackCanvas.vue'
import ReviewPane from './ReviewPane.vue'
import type { ExplorerEntry } from '../../../preload'

const props = defineProps<{
  folder: string
  /** Something sits over the whole layout (a takeover, the Folder View). */
  covered?: boolean
}>()

const helpers = useHelpersStore()
const tabs = useTabsStore()
const ui = useUiStore()
const { t } = useI18n()

const layout = computed(() => tabs.layoutOf(props.folder))
const maximizedId = computed(() => tabs.maximizedGroupOf(props.folder))

/** The group holding each tab. */
const groupOfTab = computed(() => {
  const map = new Map<string, string>()
  for (const g of Object.values(layout.value.groups)) {
    for (const id of g.tabOrder) map.set(id, g.id)
  }
  return map
})

/** Where a tab is drawn: its group's body, whether its group shows it, whether it is on screen at all. */
function placeOf(tabId: string): { body: HTMLElement | null; shown: boolean; concealed: boolean } {
  const groupId = groupOfTab.value.get(tabId)
  const body = groupId ? tabBodyOf(props.folder, groupId) : null
  const shown = !!groupId && layout.value.groups[groupId]?.activeTabId === tabId
  const concealed =
    !shown || !!props.covered || (maximizedId.value !== null && maximizedId.value !== groupId)
  return { body, shown, concealed }
}

interface Placed {
  pane: AnyHelperPane
  body: HTMLElement | null
  shown: boolean
  concealed: boolean
}

function panesOf(): AnyHelperPane[] {
  return helpers.byWorktree.get(props.folder)?.panes ?? []
}

const placed = computed<Placed[]>(() =>
  panesOf()
    .filter((p) => paneComponents[p.type] && layout.value.tabs[p.id])
    .map((pane) => ({ pane, ...placeOf(pane.id) }))
)

const VIEW_COMPONENTS: Record<ViewTabKind, Component> = {
  roadmap: RoadmapBoard,
  'pr-stack': PrStackCanvas,
  review: ReviewPane
}

interface PlacedView {
  tabId: string
  view: ViewProps
  body: HTMLElement | null
  shown: boolean
  concealed: boolean
}

/** The props a view declares, from what its tab holds. */
function viewBindings(view: ViewProps): Record<string, unknown> {
  const common = { hostFolder: view.hostFolder, folderPath: view.folderPath }
  return view.kind === 'review'
    ? { ...common, cardSlug: view.cardSlug, prNumber: view.prNumber }
    : { ...common, repoLabel: view.repoLabel }
}

/** The folder's view tabs, each with what its own tab says it shows. */
const placedViews = computed<PlacedView[]>(() =>
  Object.values(layout.value.tabs)
    .filter(isViewTab)
    .map((tab) => ({ tabId: tab.id, view: viewOfTab(tab, props.folder)!, ...placeOf(tab.id) }))
)

/*
 * Tabs shell S-11: a pane or view moved to another group, hidden by a maximize, or resized keeps its scroll. The
 * DOM drops the scroll of a node it moves or hides, so it is recorded before each placement change and put back
 * after it (and once more a frame later, for content that lays out late).
 */
const keeper = createScrollKeeper()
const placement = computed(() => [
  ...placed.value.map((p) => [p.pane.id, p.body, p.shown]),
  ...placedViews.value.map((v) => [v.tabId, v.body, v.shown]),
  maximizedId.value,
  tabs.expandedGroupOf(props.folder),
  props.covered,
  JSON.stringify(layout.value.root)
])
function scrollRoots(): Map<string, Element> {
  const ids = new Set([
    ...placed.value.map((p) => p.pane.id),
    ...placedViews.value.map((v) => v.tabId)
  ])
  const out = new Map<string, Element>()
  for (const el of document.querySelectorAll<HTMLElement>('[data-tab-pane][data-pane-id]')) {
    const id = el.dataset.paneId!
    if (ids.has(id)) out.set(id, el)
  }
  return out
}
const onScroll = (ev: Event): void => {
  if (ev.target instanceof Element) keeper.note(ev.target)
}
document.addEventListener('scroll', onScroll, { capture: true, passive: true })
onBeforeUnmount(() => document.removeEventListener('scroll', onScroll, { capture: true }))
watch(placement, () => keeper.before(scrollRoots()), { flush: 'pre' })
watch(
  placement,
  () => {
    keeper.after(scrollRoots())
    requestAnimationFrame(() => keeper.after(scrollRoots()))
  },
  { flush: 'post' }
)

/** markdown-read deny code → i18n subkey under `markdownPane.error` (mirrors MarkdownPane's own map). */
function errorKey(code: string): string {
  const map: Record<string, string> = {
    'outside-roots': 'outsideRoots',
    binary: 'binary',
    'too-large': 'tooLarge',
    'not-found': 'notFound',
    'read-failed': 'readFailed',
    'write-failed': 'writeFailed',
    'invalid-path': 'readFailed'
  }
  return `markdownPane.error.${map[code] ?? 'readFailed'}`
}

/** A file opened from the Explorer (T3), each read tied to the folder's latest click (`lib/explorer-open.ts`). */
const openExplorerFile = createExplorerOpener({
  // A page is served by the live panel, which has its own caps, so the text viewer's read is not asked.
  read: (path) =>
    opensAsPage(path) ? Promise.resolve({ ok: true }) : window.api.markdownRead(path),
  openFile: (folder, path, how) => {
    const opts = { preview: how === 'preview' }
    void openFileTab(
      folder,
      path,
      () => void helpers.addMarkdownHelper(folder, path, folder, opts),
      opts
    )
  },
  openCanvas: (folder, path, how) =>
    void helpers.addCanvasHelper(folder, path, folder, { preview: how === 'preview' }),
  refuse: (code) => ui.pushToast({ kind: 'danger', title: t(errorKey(code)) })
})
function onExplorerOpenFile(entry: ExplorerEntry, how: 'preview' | 'pin'): void {
  openExplorerFile(props.folder, entry, how)
}
</script>

<template>
  <div class="hidden" data-tab-pane-park>
    <template v-for="item in placed" :key="item.pane.id">
      <Teleport :to="item.body ?? 'body'" :disabled="!item.body">
        <div
          v-show="item.shown"
          class="absolute inset-0 z-[1] flex min-h-0 min-w-0 bg-bg"
          data-tab-pane
          :data-pane-id="item.pane.id"
          :data-pane-type="item.pane.type"
          @focusin="markTabSeen(item.pane.id)"
          @mousedown="markTabSeen(item.pane.id)"
        >
          <component
            :is="paneComponents[item.pane.type]"
            :pane="item.pane"
            :worktree-path="folder"
            :concealed="item.concealed"
            @open-file="onExplorerOpenFile"
          />
        </div>
      </Teleport>
    </template>
    <template v-for="item in placedViews" :key="item.tabId">
      <Teleport :to="item.body ?? 'body'" :disabled="!item.body">
        <div
          v-show="item.shown"
          class="absolute inset-0 z-[1] flex min-h-0 min-w-0 bg-bg"
          data-tab-pane
          :data-pane-id="item.tabId"
          :data-pane-type="item.view.kind"
        >
          <TabViewShell :kind="item.view.kind" :folder="folder" :tab-id="item.tabId">
            <component
              :is="VIEW_COMPONENTS[item.view.kind]"
              v-bind="viewBindings(item.view)"
              :concealed="item.concealed"
            />
          </TabViewShell>
        </div>
      </Teleport>
    </template>
  </div>
</template>
