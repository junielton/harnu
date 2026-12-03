<script setup lang="ts">
/**
 * The side panes of the folder on screen, drawn as tabs (tabs shell S-6, design.md §6 "Tab groups"). Each pane is
 * rendered once here and teleported into the body of the group that holds its tab, so moving its tab to another
 * group, splitting, or showing another tab moves the same component: a terminal keeps its shell, a browser its page,
 * a file its unsaved edit. A pane whose group is not mounted yet is parked here, hidden, until it is.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useHelpersStore, type AnyHelperPane } from '../stores/helpers'
import { useTabsStore } from '../stores/tabs'
import { useUiStore } from '../stores/ui'
import { paneComponents } from '../lib/pane-components'
import { hasCanvasSuffix } from '../lib/canvas-suffix'
import { markTabSeen, REVIEW_SLOT, tabBodyOf } from '../lib/pane-tab-sync'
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
    .map((pane) => {
      // Until S-8 the Review is a takeover over the groups: its companion stands beside it, in the Review's slot.
      const slot = pane.type === 'review-companion' ? tabBodyOf(props.folder, REVIEW_SLOT) : null
      if (slot) return { pane, body: slot, shown: true, concealed: false }
      const groupId = groupOfTab.value.get(pane.id)
      const body = groupId ? tabBodyOf(props.folder, groupId) : null
      const shown = !!groupId && layout.value.groups[groupId]?.activeTabId === pane.id
      const concealed =
        !shown || !!props.covered || (maximizedId.value !== null && maximizedId.value !== groupId)
      return { pane, body, shown, concealed }
    })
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

/** The Explorer's eye icon: a canvas opens as a canvas tab, any other file as a file tab (refusals as a toast). */
function onExplorerOpenFile(entry: ExplorerEntry): void {
  if (entry.isDir) return
  const wt = props.folder
  if (hasCanvasSuffix(entry.path)) {
    helpers.addCanvasHelper(wt, entry.path, wt)
    return
  }
  void window.api.markdownRead(entry.path).then((res) => {
    if (res.ok) helpers.addMarkdownHelper(wt, entry.path, wt)
    else ui.pushToast({ kind: 'danger', title: t(errorKey(res.code)) })
  })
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
  </div>
</template>
