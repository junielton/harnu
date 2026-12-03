<script setup lang="ts">
/**
 * The tab strip of one group (tabs shell S-5, design.md §6 "Tab strip", mockup part `tab-strip`). Tabs on the left,
 * the split button at the right end. The close button keeps its 16px at rest and only fades in, so nothing in the
 * strip moves under the pointer. Past the minimum tab width the tab list scrolls and keeps the active tab in view;
 * the split button sits outside the scrolling list and never moves. A double click on the empty part of the strip
 * maximizes the group.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Check,
  ChevronRight,
  Cloud,
  FileText,
  FolderTree,
  Globe,
  Library,
  ListChecks,
  Moon,
  KanbanSquare,
  GitPullRequest,
  CheckSquare,
  NotebookText,
  Shapes,
  SquareSplitHorizontal,
  Terminal,
  X,
  type LucideIcon
} from 'lucide-vue-next'
import AgentConnectionChip from './AgentConnectionChip.vue'
import { useBrowserStore } from '../stores/browser'
import { useHelpersStore, isAgentTerminalPane } from '../stores/helpers'
import { headerTitle } from '../lib/browser-pane'
import { isPaneTab } from '../lib/pane-tabs'
import { isViewTab } from '../lib/view-tab-layout'
import { unseenAgentTabs } from '../lib/pane-tab-sync'
import { PANE_GLYPH, paneTabText, type PaneGlyph } from '../lib/tab-view'
import type { TabLayout } from '../lib/tab-layout'
import { useSessionsStore, type Session } from '../stores/sessions'
import { useKeybindingsStore } from '../stores/keybindings'
import { rowGlyph, type RowGlyph } from './session-dot'
import { sessionTitle } from '../lib/session-label'
import type { Tab, TabGroup } from '../lib/tab-layout'

const props = defineProps<{
  group: TabGroup
  tabs: Record<string, Tab>
  /** The whole layout (pane tab titles count terminals across groups); left out, this group's tabs only. */
  layout?: TabLayout
  /** The folder the strip belongs to (a terminal tab's agent chip reads its pane). */
  folder?: string
  /** This group is the active one: its active tab carries the accent bar. */
  active: boolean
}>()

const emit = defineEmits<{
  focus: [tabId: string]
  /** The keyboard goes to what the active tab shows (a click on a tab, or Enter on it). */
  show: []
  close: [tabId: string]
  split: [down: boolean]
  maximize: []
}>()

const sessions = useSessionsStore()
const { t } = useI18n()

interface TabView {
  id: string
  sessionId: string | null
  title: string
  /** The hover text: the title, or a pane tab's longer form (a path, an address). */
  tooltip: string
  terminal: boolean
  /** The same glyph as the session's sidebar row. */
  dot: RowGlyph | null
  on: boolean
  /** A side pane's tab: its glyph. */
  glyph: LucideIcon | null
  kind: string
  /** A terminal tab an agent can reach: the chip's inputs. */
  chip: { origin?: 'agent'; ownerSessionId: string | null; exited: boolean } | null
  /** Opened by an agent and not shown yet. */
  unseen: boolean
}

const GLYPHS: Record<PaneGlyph, LucideIcon> = {
  terminal: Terminal,
  globe: Globe,
  file: FileText,
  shapes: Shapes,
  notebook: NotebookText,
  'folder-tree': FolderTree,
  'list-checks': ListChecks,
  library: Library,
  review: ChevronRight,
  board: KanbanSquare,
  'pr-stack': GitPullRequest,
  'review-view': CheckSquare
}

const browser = useBrowserStore()
const keybindings = useKeybindingsStore()

/** The close button's tooltip, with the shortcut that does the same: a pane's own close, or a session tab's. */
function closeTitle(tab: TabView): string {
  return tab.kind === 'session'
    ? keybindings.withChord(t('tabs.close'), 'session.close')
    : keybindings.withChord(t('tabs.close'), 'pane.close')
}
const helpers = useHelpersStore()

function paneView(id: string, tab: Tab, on: boolean): TabView {
  const layout: TabLayout =
    props.layout ??
    ({
      version: 1,
      root: { type: 'group', groupId: props.group.id },
      groups: { [props.group.id]: props.group },
      tabs: props.tabs,
      activeGroupId: props.group.id
    } as unknown as TabLayout)
  const state = tab.kind === 'browser' ? browser.states[id] : undefined
  const text = paneTabText(tab, layout, (k, v) => t(k, v ?? {}), state ? headerTitle(state) : null)
  let chip: TabView['chip'] = null
  if (tab.kind === 'terminal' && props.folder) {
    const pane = helpers.byWorktree.get(props.folder)?.panes.find((p) => p.id === id)
    const agent = pane && isAgentTerminalPane(pane) ? pane : null
    chip = {
      origin: agent ? 'agent' : undefined,
      ownerSessionId: agent?.ownerSessionId ?? null,
      exited: !!agent?.exited
    }
  }
  const glyph = PANE_GLYPH[tab.kind]
  return {
    id,
    sessionId: null,
    title: text.title,
    tooltip: text.tooltip,
    terminal: false,
    dot: null,
    on,
    glyph: glyph ? GLYPHS[glyph] : null,
    kind: tab.kind,
    chip,
    unseen: unseenAgentTabs.value.has(id)
  }
}

function terminalIndex(s: Session): number {
  const folder = sessions.folders.find((f) => f.sessions.some((x) => x.sessionId === s.sessionId))
  return folder
    ? sessions.terminalsForFolder(folder).findIndex((x) => x.sessionId === s.sessionId)
    : -1
}

const views = computed<TabView[]>(() =>
  props.group.tabOrder.map((id) => {
    const tab = props.tabs[id]
    const sessionId = tab?.kind === 'session' ? (tab.target ?? null) : null
    const s = sessionId ? sessions.findSessionById(sessionId) : null
    const on = props.group.activeTabId === id
    if (tab && (isPaneTab(tab) || isViewTab(tab))) return paneView(id, tab, on)
    const base = { tooltip: '', glyph: null, kind: 'session', chip: null, unseen: false }
    if (!s) {
      const title = t('tabs.missing')
      return { ...base, id, sessionId, title, tooltip: title, terminal: false, dot: null, on }
    }
    if (s.isShellTerminal) {
      const n = terminalIndex(s)
      const title = n >= 0 ? t('sidebar.terminalLabel', { n: n + 1 }) : t('topbar.terminal')
      return { ...base, id, sessionId, title, tooltip: title, terminal: true, dot: null, on }
    }
    const dot = rowGlyph(s, sessions)
    const title = sessionTitle(s, sessions.allSessions, t) || t('session.unnamed')
    return { ...base, id, sessionId, title, tooltip: title, terminal: false, dot, on }
  })
)

/** The mockup's short tabs (fewer than 10 characters) keep their natural width. */
const isShort = (title: string): boolean => title.length < 10

const listEl = ref<HTMLElement | null>(null)

/** Keep the active tab inside the visible part of the list (spec "Too many tabs"). */
function revealActive(): void {
  const list = listEl.value
  const id = props.group.activeTabId
  if (!list || !id) return
  const el = [...list.querySelectorAll<HTMLElement>('[data-tab-id]')].find(
    (e) => e.dataset.tabId === id
  )
  if (!el) return
  const left = el.offsetLeft - list.offsetLeft
  const right = left + el.offsetWidth
  if (left < list.scrollLeft) list.scrollLeft = left
  else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth
}

watch(
  () => [props.group.activeTabId, props.group.tabOrder.length] as const,
  () => void nextTick(revealActive),
  { immediate: true }
)

/** Set by an arrow key: the tab it shows takes the keyboard focus once the strip draws it active. */
const focusOnShow = ref<string | null>(null)

/**
 * The tabs pattern with automatic activation: one tab is in the Tab order, Left / Right reach the previous / next
 * (wrapping), Home / End the first / last, and the tab reached is shown. A key on the close button stays its own.
 */
/**
 * A click or Enter on a tab: it is shown and the keyboard goes to what it shows, so the operator types at once. The
 * arrow keys only walk the strip (`onTabKey`), and the focus stays on it until Enter.
 */
function onTabPick(tabId: string): void {
  emit('focus', tabId)
  emit('show')
}

/** Enter on a tab opens it; on its close button the button's own click runs (it closes the tab). */
function onTabEnter(ev: KeyboardEvent, tabId: string): void {
  // Only the tab itself: a control inside it (the close button, the agent chip's Disconnect) keeps its own Enter.
  if (ev.target !== ev.currentTarget) return
  ev.preventDefault()
  onTabPick(tabId)
}

/**
 * The keys a focused control of the strip (a tab, its close button, the split button) takes for itself never reach
 * the window's shortcuts, so they never also drive the sidebar's keyboard cursor (`sidebar.cursor.*`): the arrows,
 * Home, End, Enter and Space, without a modifier. Like a focused terminal (`lib/terminalKeymap.ts`), the strip stops
 * them where they are used. Every other key, and any key with a modifier, goes on to the app's shortcuts.
 */
const OWN_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'Enter',
  ' '
])
function keepOwnKeys(ev: KeyboardEvent): void {
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return
  if (OWN_KEYS.has(ev.key)) ev.stopPropagation()
}

function onTabKey(ev: KeyboardEvent, tabId: string): void {
  if (ev.target !== ev.currentTarget) return
  const order = props.group.tabOrder
  const at = order.indexOf(tabId)
  if (at < 0 || order.length === 0) return
  const next =
    ev.key === 'ArrowRight'
      ? order[(at + 1) % order.length]
      : ev.key === 'ArrowLeft'
        ? order[(at - 1 + order.length) % order.length]
        : ev.key === 'Home'
          ? order[0]
          : ev.key === 'End'
            ? order[order.length - 1]
            : undefined
  if (!next) return
  ev.preventDefault()
  focusOnShow.value = next
  emit('focus', next)
}

watch(
  () => props.group.activeTabId,
  (id) => {
    if (!id || id !== focusOnShow.value) return
    focusOnShow.value = null
    void nextTick(() => {
      const el = [...(listEl.value?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? [])].find(
        (e) => e.dataset.tabId === id
      )
      el?.focus({ preventScroll: true })
    })
  }
)

/** A vertical wheel over the strip scrolls it sideways. */
function onWheel(ev: WheelEvent): void {
  const list = listEl.value
  if (!list || ev.deltaX !== 0 || list.scrollWidth <= list.clientWidth) return
  list.scrollLeft += ev.deltaY
  ev.preventDefault()
}

/** A double click on the empty part of the strip (not a tab, not a button) maximizes the group. */
function onDblClick(ev: MouseEvent): void {
  const target = ev.target as Element | null
  if (target?.closest('[data-tab], button')) return
  emit('maximize')
}

const splitTitle = computed(() => t('tabs.split'))
</script>

<template>
  <div
    class="flex h-[30px] shrink-0 items-center gap-0.5 border-b border-border bg-sidebar pr-1 text-[12px]"
    data-dsqa-part="tab-strip"
    @dblclick="onDblClick"
    @keydown="keepOwnKeys"
  >
    <div
      ref="listEl"
      class="tab-list -mb-px flex min-w-0 items-center self-stretch overflow-x-auto overflow-y-hidden"
      role="tablist"
      :aria-label="$t('tabs.list')"
      data-tab-list
      @wheel="onWheel"
    >
      <div
        v-for="tab in views"
        :key="tab.id"
        class="group/tab relative flex min-w-[96px] max-w-[240px] cursor-pointer items-center gap-1.5 self-stretch border-r border-border pl-2.5 pr-[5px]"
        :class="[
          tab.on ? 'shrink-0 bg-bg text-text' : 'text-text-3 hover:text-text',
          tab.on && active ? 'tab-bar' : '',
          isShort(tab.title) ? 'shrink-0' : ''
        ]"
        role="tab"
        :aria-selected="tab.on"
        :title="tab.tooltip"
        :tabindex="tab.on ? 0 : -1"
        data-tab
        :data-tab-id="tab.id"
        :data-session-id="tab.sessionId ?? undefined"
        :data-tab-kind="tab.kind"
        :data-tab-unseen="tab.unseen ? '' : undefined"
        :data-active-group="tab.on && active ? '' : undefined"
        @mousedown.left.prevent="onTabPick(tab.id)"
        @keydown.enter="onTabEnter($event, tab.id)"
        @keydown="onTabKey($event, tab.id)"
      >
        <span
          class="grid size-3 shrink-0 place-items-center"
          data-tab-glyph
          :data-state="tab.dot ?? undefined"
          aria-hidden="true"
        >
          <component :is="tab.glyph" v-if="tab.glyph" :size="12" :stroke-width="1.75" />
          <Terminal v-else-if="tab.terminal" :size="12" :stroke-width="1.75" />
          <Cloud
            v-else-if="tab.dot === 'cloud'"
            :size="11"
            :stroke-width="1.6"
            class="text-text-4"
          />
          <Moon
            v-else-if="tab.dot === 'parked'"
            :size="11"
            :stroke-width="1.6"
            class="text-text-4"
          />
          <Check
            v-else-if="tab.dot === 'completed'"
            :size="11"
            :stroke-width="1.8"
            class="text-text-4"
          />
          <span
            v-else-if="tab.dot"
            class="size-1.5 rounded-full"
            :class="{
              'anim-pulse-dot bg-green': tab.dot === 'working',
              'anim-attention-dot bg-warning': tab.dot === 'needs-input',
              'bg-red': tab.dot === 'failed',
              'border border-red': tab.dot === 'stuck',
              'border border-text-4 opacity-55': tab.dot === 'archived',
              'bg-text-4': tab.dot === 'idle'
            }"
          />
        </span>
        <span class="min-w-0 truncate" data-tab-title>{{ tab.title }}</span>
        <!-- An agent can reach this terminal: who, doing what, and Disconnect (T474 U1). Renders nothing otherwise. -->
        <AgentConnectionChip
          v-if="tab.chip"
          :terminal-id="tab.id"
          :origin="tab.chip.origin"
          :owner-session-id="tab.chip.ownerSessionId"
          :exited="tab.chip.exited"
          @mousedown.stop
        />
        <!-- Opened or written to by an agent and not seen since (tabs shell S-7). -->
        <span
          v-if="tab.unseen"
          class="size-1.5 shrink-0 rounded-full bg-accent"
          role="img"
          :aria-label="$t('tabs.pane.agentNew')"
          :title="$t('tabs.pane.agentNew')"
          data-tab-mark
        />
        <button
          type="button"
          class="grid size-4 shrink-0 place-items-center rounded-xs text-text-3 opacity-0 transition-opacity duration-(--dur-fast) ease-(--ease) group-hover/tab:opacity-100 hover:bg-border-2 hover:text-text focus-visible:opacity-100"
          :class="{ 'opacity-100': tab.on }"
          :title="closeTitle(tab)"
          :aria-label="$t('tabs.closeNamed', { name: tab.title })"
          data-tab-close
          @mousedown.stop.prevent
          @click.stop="emit('close', tab.id)"
        >
          <X :size="11" :stroke-width="2" />
        </button>
      </div>
    </div>
    <span class="min-w-0 flex-1 self-stretch" aria-hidden="true" />
    <button
      type="button"
      class="grid size-[22px] shrink-0 place-items-center rounded-sm text-text-3 hover:bg-surface-2 hover:text-text"
      :title="splitTitle"
      :aria-label="splitTitle"
      data-tab-split
      @click="emit('split', $event.shiftKey)"
    >
      <SquareSplitHorizontal :size="13" :stroke-width="1.75" />
    </button>
  </div>
</template>

<style scoped>
/* The list scrolls without a bar: the strip is 30px tall and a bar would cover the tabs. */
.tab-list {
  scrollbar-width: none;
}
.tab-list::-webkit-scrollbar {
  display: none;
}
/* The accent bar along the top edge of the active group's active tab (mockup `.tab.on::before`). The active tab of
 * another group keeps its fill and has no bar. Drawn out of the flow, so turning it on or off moves no pixel. */
.tab-bar::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 2px;
  background: var(--color-accent);
}
</style>
