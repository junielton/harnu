<script setup lang="ts">
/**
 * The tab strip of one group (tabs shell S-5, design.md §6 "Tab strip", mockup part `tab-strip`). Tabs on the left,
 * then `+` (new things), the empty part, the split button and the dots (the folder's views) at the right end (S-10).
 * The close button keeps its 16px at rest and only fades in, so nothing in the strip moves under the pointer. Past the
 * minimum tab width the tab list scrolls and keeps the active tab in view; `+`, split and the dots sit outside the
 * scrolling list and never move. A tab an agent opened behind the active one carries the dot in its glyph slot, a fill
 * and one shine; an end of the list lights while such a tab is hidden past it (tab-attention S-1). A double click on the empty part of the strip maximizes the group; on a session
 * tab's title it renames the session. The corner strip shows a hidden sidebar back and, on macOS, clears the window
 * buttons; the empty part of a top strip drags the window there. While the group is expanded or maximized, an exit
 * button stands left of Split (BUG-334).
 */
import { useArtifactScreen } from '../lib/artifact-origin'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ChevronRight,
  FileText,
  FolderTree,
  Globe,
  Library,
  ListChecks,
  KanbanSquare,
  GitPullRequest,
  CheckSquare,
  NotebookText,
  Shapes,
  SquareSplitHorizontal,
  Terminal,
  X,
  Plus,
  Ellipsis,
  PanelLeftOpen,
  Minimize2,
  type LucideIcon,
  Layers
} from '@lucide/vue'
import AgentConnectionChip from './AgentConnectionChip.vue'
import MissionPill from './MissionPill.vue'
import SessionStatusDot from './SessionStatusDot.vue'
import TabStripMenu from './TabStripMenu.vue'
import { useStripMenus } from '../composables/useStripMenus'
import { startTabPress, tabDrag } from '../composables/useTabDrag'
import { useMissionsStore } from '../stores/missions'
import { useUiStore } from '../stores/ui'
import { useLayoutStore } from '../stores/layout'
import type { StripMenuItemId } from '../lib/strip-menus'
import { STRIP_MENU_ICONS } from '../lib/strip-menu-icons'
import { useBrowserStore } from '../stores/browser'
import { useHelpersStore, isAgentTerminalPane } from '../stores/helpers'
import { headerTitle } from '../lib/browser-pane'
import { isPaneTab } from '../lib/pane-tabs'
import { isViewTab } from '../lib/view-tab-layout'
import {
  markKey,
  pinPreviewTab,
  shineWaiting,
  takeShine,
  unseenAgentTabs,
  windowOnView
} from '../lib/pane-tab-sync'
import { isInView, tabAttention, type ListEnd, type TabBox } from '../lib/tab-attention'
import { PANE_GLYPH, paneTabText, type PaneGlyph } from '../lib/tab-view'
import type { TabLayout } from '../lib/tab-layout'
import { useSessionsStore, type Session } from '../stores/sessions'
import { useKeybindingsStore } from '../stores/keybindings'
import { rowGlyph, terminalGlyph, type RowGlyph } from './session-dot'
import { terminalView } from '../lib/unmanaged-clients'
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
  /** The group's id in its folder's layout (the menus act on it); left out, `group.id`. */
  groupId?: string
  /**
   * The window's duties this strip takes (tabs shell S-10, AC-38): `room` px left clear for the macOS window buttons,
   * the button that shows a hidden sidebar, and a drag area in the empty part. Left out, none.
   */
  chrome?: { room: number; showSidebar: boolean; drag: boolean }
  /** The group is covered (a takeover, a maximized neighbour): its open menus close. */
  covered?: boolean
  /** The group is drawn over the others: the strip says so and offers the way back (BUG-334). */
  wide?: 'expanded' | 'maximized' | null
}>()

const emit = defineEmits<{
  focus: [tabId: string]
  /** The keyboard goes to what the active tab shows (a click on a tab, or Enter on it). */
  show: []
  close: [tabId: string]
  split: [down: boolean]
  /** Maximize the group, or leave the maximized or expanded view it is in. */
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
  /** Opened or written to by an agent and not seen yet. */
  unseen: boolean
  /** An unseen tab whose glyph slot draws the dot: in place of an icon, or of a session's plain idle dot. */
  newDot: boolean
  /** A session tab whose title renames the session on a double click. */
  renamable: boolean
  /** The focused session's active tab, in a mission: it carries the mission pill. */
  mission: boolean
  /** A file's preview tab (T3): its title is italic, and a double click keeps it. */
  preview: boolean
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
const missions = useMissionsStore()
const ui = useUiStore()
const layoutStore = useLayoutStore()
const stripMenus = useStripMenus()
const artifactScreen = useArtifactScreen()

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
  const preview = tab.preview === true
  return {
    id,
    sessionId: null,
    title: text.title,
    tooltip: preview ? `${text.tooltip} · ${t('tabs.previewHint')}` : text.tooltip,
    terminal: false,
    dot: null,
    on,
    glyph: glyph ? GLYPHS[glyph] : null,
    kind: tab.kind,
    chip,
    unseen: unseenAgentTabs.value.has(id),
    newDot: unseenAgentTabs.value.has(id),
    renamable: false,
    mission: false,
    preview
  }
}

function terminalIndex(s: Session): number {
  const folder = sessions.folders.find((f) => f.sessions.some((x) => x.sessionId === s.sessionId))
  return folder
    ? sessions.terminalsForFolder(folder).findIndex((x) => x.sessionId === s.sessionId)
    : -1
}

/** A session keeps its own glyph: only the plain idle dot, or a shell's icon, gives way to the new tab's dot. */
function withDot(view: TabView): TabView {
  const unseen = isUnseen(view.id)
  return { ...view, unseen, newDot: unseen && (view.dot === null || view.dot === 'idle') }
}

/** Whether an agent's tab of this strip is still unseen. */
const isUnseen = (id: string): boolean => unseenAgentTabs.value.has(markKey(props.folder ?? '', id))

const views = computed<TabView[]>(() =>
  props.group.tabOrder.map((id) => {
    const tab = props.tabs[id]
    const sessionId = tab?.kind === 'session' ? (tab.target ?? null) : null
    const s = sessionId ? sessions.findSessionById(sessionId) : null
    const on = props.group.activeTabId === id
    if (tab && (isPaneTab(tab) || isViewTab(tab))) return paneView(id, tab, on)
    const base = {
      tooltip: '',
      glyph: null,
      kind: 'session',
      chip: null,
      unseen: false,
      newDot: false,
      renamable: false,
      mission: false,
      preview: false
    }
    if (!s) {
      const title = t('tabs.missing')
      return withDot({
        ...base,
        id,
        sessionId,
        title,
        tooltip: title,
        terminal: false,
        dot: null,
        on
      })
    }
    if (s.isShellTerminal) {
      const n = terminalIndex(s)
      // T544: an Unmanaged terminal is named by its CLI and paints the `unknown` ring.
      const dot = terminalGlyph(s, sessions)
      if (n < 0) {
        const title = t('tabs.terminal')
        return withDot({
          ...base,
          id,
          sessionId,
          title,
          tooltip: title,
          terminal: true,
          dot,
          on
        })
      }
      const client = sessions.unmanagedClientOf(s.sessionId)
      const { label: title, tooltip } = terminalView({ client, n: n + 1, t })
      return withDot({ ...base, id, sessionId, title, tooltip, terminal: true, dot, on })
    }
    const dot = rowGlyph(s, sessions)
    const title = sessionTitle(s, sessions.allSessions, t) || t('session.unnamed')
    // The mission store follows the focused session: its active tab carries the pill (spec "Mission pill").
    const mission =
      on && s.sessionId === sessions.selectedId && !!missions.v4MissionForSession(s.sessionId)
    return withDot({
      ...base,
      id,
      sessionId,
      title,
      // T545 C5: the glyph is decorative here, so the tab's tooltip says what a signal means.
      tooltip: signalTooltip(title, dot),
      terminal: false,
      dot,
      on,
      renamable: true,
      mission
    })
  })
)

/** A tab whose session has no signal or an unknown state names it after the title (design.md §6). */
function signalTooltip(title: string, dot: RowGlyph): string {
  if (dot === 'no-signal') return `${title} · ${t('session.statusNoSignalHint')}`
  if (dot === 'unknown') return `${title} · ${t('session.statusUnknownHint')}`
  return title
}

/** The mockup's short tabs (fewer than 10 characters) keep their natural width. */
const isShort = (title: string): boolean => title.length < 10

const listEl = ref<HTMLElement | null>(null)

/** The element of the active tab, or null while there is none (or the list is not drawn). */
function activeTabEl(): HTMLElement | null {
  const list = listEl.value
  const id = props.group.activeTabId
  if (!list || !id) return null
  return (
    [...list.querySelectorAll<HTMLElement>('[data-tab-id]')].find((e) => e.dataset.tabId === id) ??
    null
  )
}

/** Keep the active tab inside the visible part of the list (spec "Too many tabs"). */
function revealActive(): void {
  const list = listEl.value
  const el = activeTabEl()
  if (!list || !el) return
  const left = el.offsetLeft - list.offsetLeft
  const right = left + el.offsetWidth
  if (left < list.scrollLeft) list.scrollLeft = left
  else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth
}

/*
 * When the active tab is brought into view (tabs shell S-10): when it becomes active, when the group gets narrower, after
 * a reload (the list's first real width) and when the active tab grows while it is still partly in view. Nothing else
 * moves the list, so a scroll the operator did by hand stays: a tab opened behind the active one, a group that gets
 * wider, or an active tab scrolled wholly out of view that resizes, leaves it where it is.
 */
watch(
  () => props.group.activeTabId,
  () =>
    void nextTick(() => {
      revealActive()
      watchActiveTab()
    }),
  { immediate: true }
)

/* ---- What an agent's tab does in the strip (tab-attention S-1) --------------------------------------------------- */

/** The tabs whose shine is playing. */
const shining = ref<ReadonlySet<string>>(new Set())
/** What the two ends of the list show. */
const ends = ref<{ left: ListEnd; right: ListEnd }>({ left: 'none', right: 'none' })

function boxOf(list: HTMLElement, el: HTMLElement): TabBox {
  return { id: el.dataset.tabId!, left: el.offsetLeft - list.offsetLeft, width: el.offsetWidth }
}

const reducedMotion = (): boolean =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

/**
 * Light the ends of the list and start or drop the shines, from what is drawn now. A shine starts when its tab is in
 * view in a strip that is on screen; it goes when its tab becomes active or the strip leaves the screen, and runs to
 * its end when the tab is scrolled out.
 */
function attend(): void {
  const list = listEl.value
  if (!list) return
  const boxes = [...list.querySelectorAll<HTMLElement>('[data-tab-id]')]
    .filter((el) => isUnseen(el.dataset.tabId!) && el.dataset.tabId !== props.group.activeTabId)
    .map((el) => boxOf(list, el))
  const seen = tabAttention(list, boxes)
  if (seen.left !== ends.value.left || seen.right !== ends.value.right) {
    ends.value = { left: seen.left, right: seen.right }
  }

  const onScreen = !props.covered && windowOnView.value && list.clientWidth > 0
  const next = new Set(
    onScreen
      ? [...shining.value].filter(
          (id) => id !== props.group.activeTabId && props.group.tabOrder.includes(id)
        )
      : []
  )
  if (onScreen) {
    for (const id of seen.inView) {
      if (takeShine(markKey(props.folder ?? '', id)) && !reducedMotion()) next.add(id)
    }
  }
  if (next.size !== shining.value.size || [...next].some((id) => !shining.value.has(id))) {
    shining.value = next
  }
}

/**
 * Once what changed is drawn: one microtask after the tick, so every scroll the same flush asked for (the active tab
 * brought into view, the place kept when a tab is added) is done before the strip reads what is in view. Read any
 * earlier, a tab about to be scrolled out would take its shine where nobody sees it.
 */
function scheduleAttend(): void {
  void nextTick(() => queueMicrotask(attend))
}

watch(
  [
    () => props.group.tabOrder.join('\n'),
    () => props.group.activeTabId,
    () => props.covered,
    unseenAgentTabs,
    shineWaiting,
    windowOnView
  ],
  scheduleAttend
)

// Session tab ids repeat per folder: a strip given another folder drops its shines.
watch(
  () => props.folder,
  () => (shining.value = new Set())
)

function endShine(id: string): void {
  const next = new Set(shining.value)
  next.delete(id)
  shining.value = next
}

/*
 * A tab added out of sight moves nothing (spec "Too many tabs"). The browser does not anchor a horizontal list, so
 * the first tab in view keeps its place by hand: its position is read before the list draws the new tab, and the
 * difference goes to `scrollLeft` once it is drawn.
 */
watch(
  () => ({ folder: props.folder, order: [...props.group.tabOrder] }),
  ({ folder, order }, was) => {
    const list = listEl.value
    const before = was.order
    if (!list || folder !== was.folder || list.scrollWidth <= list.clientWidth) return
    const added = order.filter((id) => !before.includes(id))
    if (added.length === 0 || added.includes(props.group.activeTabId ?? '')) return
    const anchor = [...list.querySelectorAll<HTMLElement>('[data-tab-id]')].find(
      (el) => order.includes(el.dataset.tabId!) && isInView(list, boxOf(list, el))
    )
    if (!anchor) return
    const left = anchor.offsetLeft
    const scrolled = list.scrollLeft
    void nextTick(() => {
      const moved = anchor.offsetLeft - left
      if (moved !== 0) list.scrollLeft = scrolled + moved
    })
  }
)

/** A tab's width changes on its own (a late page title, the mission pill, the agent chip): look again. */
let tabsObserver: ResizeObserver | null = null
function watchTabs(): void {
  if (!tabsObserver) return
  tabsObserver.disconnect()
  for (const el of listEl.value?.querySelectorAll<HTMLElement>('[data-tab-id]') ?? []) {
    tabsObserver.observe(el)
  }
}
watch(
  () => props.group.tabOrder.join('\n'),
  () => void nextTick(watchTabs)
)

/** The list's width the last time it had one; 0 until it is first laid out. */
let listWidth = 0
let listObserver: ResizeObserver | null = null
/**
 * The active tab keeps its full title width (`shrink-0`) while the others shrink, and that width is only applied a frame
 * after it becomes active. Revealing it once, at its old width, left its end clipped; so its own size changes bring it
 * into view again. A tab wholly out of view was scrolled away by hand and is left alone, so a new title or the agent chip
 * never pulls the strip back.
 */
let activeObserver: ResizeObserver | null = null
function watchActiveTab(): void {
  if (!activeObserver) return
  activeObserver.disconnect()
  const el = activeTabEl()
  if (el) activeObserver.observe(el)
}
onMounted(() => {
  const list = listEl.value
  scheduleAttend()
  if (!list || typeof ResizeObserver === 'undefined') return
  tabsObserver = new ResizeObserver(() => attend())
  watchTabs()
  activeObserver = new ResizeObserver(() => {
    const el = activeTabEl()
    if (!el) return
    const left = el.offsetLeft - list.offsetLeft
    const right = left + el.offsetWidth
    // A tab wholly out of view was scrolled away by hand: leave it there.
    if (right <= list.scrollLeft || left >= list.scrollLeft + list.clientWidth) return
    revealActive()
  })
  watchActiveTab()
  listWidth = list.clientWidth
  listObserver = new ResizeObserver(() => {
    const now = list.clientWidth
    // A hidden strip (width 0) keeps the width it had, so coming back shown moves nothing.
    if (now !== 0) {
      const reveal = now < listWidth || listWidth === 0
      listWidth = now
      if (reveal) revealActive()
    }
    attend()
  })
  listObserver.observe(list)
})
onBeforeUnmount(() => {
  listObserver?.disconnect()
  listObserver = null
  activeObserver?.disconnect()
  activeObserver = null
  tabsObserver?.disconnect()
  tabsObserver = null
})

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

/** The event happened in a tab's title while it is being renamed. */
function inRenameField(ev: Event): boolean {
  return (
    ev.target instanceof Element && !!ev.target.closest('[data-tab-title][contenteditable="true"]')
  )
}

/**
 * A left press on a tab arms a drag (tabs shell S-11); the mouse press that follows shows the tab, as a click always
 * did. The drag starts only once the pointer travels, so a click stays a click.
 */
function onTabPress(ev: PointerEvent, tabId: string): void {
  // The rename field is a text field: a press there selects text, it never drags the tab.
  if (inRenameField(ev)) return
  // The pointer goes down before the mouse does: the press is armed before the click shows the tab.
  if (ev.pointerType === 'mouse' && props.folder) {
    startTabPress(ev, props.folder, props.groupId ?? props.group.id, tabId)
  }
}

/**
 * A middle click closes the tab (tabs shell S-11, AC-43). The press and the release are taken from the page, so the
 * X selection is pasted nowhere and no autoscroll starts.
 */
function onTabAux(ev: MouseEvent, tabId: string): void {
  // A middle click in the rename field pastes the X selection there (Linux): the tab stays.
  if (ev.button !== 1 || inRenameField(ev)) return
  ev.preventDefault()
  emit('close', tabId)
}

/** A right click on a tab: that tab's menu (tabs shell S-11), with its session's actions when it shows one. */
function onTabMenu(ev: MouseEvent, tabId: string, sessionId: string | null): void {
  if (!props.folder) return
  ui.openTabMenu({
    folder: props.folder,
    groupId: props.groupId ?? props.group.id,
    tabId,
    sessionId,
    x: ev.clientX,
    y: ev.clientY
  })
}

/** The tab being dragged out of this strip: drawn at half strength while it travels. */
const dragged = computed(() =>
  tabDrag.value && tabDrag.value.fromGroupId === (props.groupId ?? props.group.id)
    ? tabDrag.value.tabId
    : null
)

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

const exitLabel = computed(() =>
  props.wide === 'expanded' ? t('helperPane.exitExpand') : t('tabs.restoreGroup')
)

/**
 * The exit button (BUG-334). It goes away with the state it leaves, so a press from the keyboard (`detail` 0) hands
 * the keyboard to what the tab shows; a mouse press never took it.
 */
function onExit(ev: MouseEvent): void {
  emit('maximize')
  if (ev.detail === 0) emit('show')
}

/* ---- The menus (S-10) ------------------------------------------------------------------------------------------ */

const MENU_ICONS = STRIP_MENU_ICONS

/** A row of `+` or the dots: it acts on this strip's group, also when another group is the active one. */
function onMenuSelect(id: StripMenuItemId, shift: boolean): void {
  if (!props.folder) return
  stripMenus.run(props.folder, props.groupId ?? props.group.id, id, { shift })
}

/* ---- Rename (S-10, spec "Rename the session") -------------------------------------------------------------------- */

/** The tab whose title is being edited. Only one at a time. */
const editingId = ref<string | null>(null)
/** The title the edit started from: Esc puts it back, an unchanged title is not written. */
let editingFrom = ''

function titleEditor(): HTMLElement | null {
  return (
    listEl.value?.querySelector<HTMLElement>('[data-tab-title][contenteditable="true"]') ?? null
  )
}

/** A double click on a preview tab keeps it open as a normal tab (T3). */
function onTabDblClick(tab: TabView): void {
  if (tab.preview && props.folder) pinPreviewTab(props.folder, tab.id)
}

/** A double click on a tab's title: a session's renames it, a preview tab's keeps it. */
function onTitleDblClick(tab: TabView): void {
  if (tab.preview) onTabDblClick(tab)
  else startRename(tab)
}

/** Make the title of `tab` editable, with the keyboard in it and its text selected. */
function startRename(tab: TabView): void {
  if (!tab.renamable) return
  editingId.value = tab.id
  editingFrom = tab.title
  void nextTick(() => {
    const el = titleEditor()
    if (!el) return
    el.textContent = tab.title
    el.focus({ preventScroll: true })
    const range = document.createRange()
    range.selectNodeContents(el)
    const sel = window.getSelection()
    sel?.removeAllRanges()
    sel?.addRange(range)
  })
}

/** End the edit: a changed, non-empty title becomes the session's name (local only, as the rename always was). */
function endRename(commit: boolean): void {
  const id = editingId.value
  if (!id) return
  const text = titleEditor()?.textContent?.trim() ?? ''
  editingId.value = null
  if (!commit || !text || text === editingFrom) return
  const sessionId = props.tabs[id]?.target
  const s = sessionId ? sessions.findSessionById(sessionId) : null
  if (s && !s.isShellTerminal) s.summary = text
}

function onTitleKey(ev: KeyboardEvent): void {
  // Every key typed into the title is the title's own: none reaches the strip or the app's shortcuts.
  ev.stopPropagation()
  if (ev.key === 'Enter') {
    ev.preventDefault()
    endRename(true)
  } else if (ev.key === 'Escape') {
    ev.preventDefault()
    endRename(false)
  }
}

/**
 * `session.rename` and the sidebar row's Rename flip `ui.requestRenameFocus`: the strip that holds the focused
 * session's tab edits its title. `flush: 'post'`: a palette that closes in the same tick restores its focus first.
 */
watch(
  () => ui.requestRenameFocus,
  (asked) => {
    if (!asked) return
    const tab = views.value.find((v) => v.renamable && v.sessionId === sessions.selectedId)
    if (!tab) return
    ui.requestRenameFocus = false
    startRename(tab)
  },
  { flush: 'post', immediate: true }
)

/* ---- The window's duties (S-10, AC-38) ------------------------------------------------------------------------- */

const showSidebarTitle = computed(() =>
  keybindings.withChord(t('sidebar.show'), 'view.toggleSidebar')
)
</script>

<template>
  <div
    class="flex h-[30px] shrink-0 items-center gap-0.5 border-b border-border bg-sidebar pr-1 text-[12px]"
    data-dsqa-part="tab-strip"
    @dblclick="onDblClick"
    @keydown="keepOwnKeys"
  >
    <!-- macOS: the window buttons sit over this corner while the sidebar is hidden; the room drags the window. -->
    <span
      v-if="chrome && chrome.room > 0"
      class="app-drag shrink-0 self-stretch"
      :style="{ width: `${chrome.room}px` }"
      aria-hidden="true"
      data-strip-window-room
    />
    <button
      v-if="chrome?.showSidebar"
      type="button"
      class="mx-1 grid size-[22px] shrink-0 place-items-center rounded-sm text-text-3 hover:bg-surface-2 hover:text-text"
      :title="showSidebarTitle"
      :aria-label="$t('sidebar.show')"
      data-strip-show-sidebar
      @click="layoutStore.revealSidebar()"
    >
      <PanelLeftOpen :size="13" :stroke-width="1.75" />
    </button>
    <!-- The tabs, the `+` and the drag room share the strip's free width. It is a size container, so a tab's cap
         reads that width (`cqw`) instead of a percentage, which the list's natural width would ignore and leave a
         gap before the `+` behind a long, truncated title. The tab's cap keeps 52px of it free: the `+` (4px gap +
         22px button), the drag room's 24px minimum on a top strip, and 2px of slack for subpixel widths. Change one
         of those and change the 52 with it. -->
    <div
      class="flex min-w-0 flex-1 items-center self-stretch [container-type:inline-size]"
      data-strip-tabs-area
    >
      <!-- The list and its two ends: the ends stand over the list's edges and never scroll with it. -->
      <div class="relative -mb-px flex min-w-0 self-stretch">
        <div
          ref="listEl"
          class="tab-list flex min-w-0 items-center self-stretch overflow-x-auto overflow-y-hidden"
          role="tablist"
          :aria-label="$t('tabs.list')"
          data-tab-list
          @wheel="onWheel"
          @scroll="attend"
        >
          <div
            v-for="tab in views"
            :key="tab.id"
            class="group/tab relative flex min-w-[96px] max-w-[min(240px,calc(100cqw-52px))] cursor-pointer items-center gap-1.5 self-stretch border-r border-border pl-2.5 pr-[5px]"
            :class="[
              tab.on
                ? 'shrink-0 bg-bg text-text'
                : tab.unseen
                  ? 'bg-accent-soft text-text-2 hover:text-text'
                  : 'text-text-3 hover:text-text',
              tab.on && active ? 'tab-bar' : '',
              isShort(tab.title) ? 'shrink-0' : '',
              // A tab with the mission pill keeps one width, so a count that changes never moves the strip.
              tab.mission ? 'w-[240px]' : ''
            ]"
            role="tab"
            :aria-selected="tab.on"
            :title="tab.tooltip"
            :tabindex="tab.on ? 0 : -1"
            data-tab
            :data-tab-id="tab.id"
            :data-session-id="tab.sessionId ?? undefined"
            :data-tab-kind="tab.kind"
            :data-tab-preview="tab.preview ? '' : undefined"
            :data-tab-unseen="tab.unseen ? '' : undefined"
            :data-active-group="tab.on && active ? '' : undefined"
            :data-dragging="dragged === tab.id ? '' : undefined"
            @pointerdown.left="onTabPress($event, tab.id)"
            @mousedown.left.prevent="onTabPick(tab.id)"
            @mousedown.middle.prevent
            @mousedown.right.prevent
            @mouseup.middle.prevent
            @auxclick="onTabAux($event, tab.id)"
            @contextmenu.prevent="onTabMenu($event, tab.id, tab.sessionId ?? null)"
            @dblclick="onTabDblClick(tab)"
            @keydown.enter="onTabEnter($event, tab.id)"
            @keydown="onTabKey($event, tab.id)"
          >
            <span
              class="grid size-3 shrink-0 place-items-center"
              data-tab-glyph
              :data-state="tab.dot ?? undefined"
              :title="tab.newDot && tab.kind !== 'session' ? $t('tabs.pane.agentNew') : undefined"
              aria-hidden="true"
            >
              <!-- Opened or written to by an agent and not seen since: the dot takes the slot (tabs shell S-7). -->
              <span v-if="tab.newDot" class="size-1.5 rounded-full bg-accent" data-tab-new-dot />
              <component :is="tab.glyph" v-else-if="tab.glyph" :size="12" :stroke-width="1.75" />
              <Terminal v-else-if="tab.terminal && !tab.dot" :size="12" :stroke-width="1.75" />
              <SessionStatusDot v-else-if="tab.dot" :glyph="tab.dot" :show-hint="false" />
            </span>
            <span v-if="tab.unseen" class="sr-only">{{ $t('tabs.pane.agentNew') }}</span>
            <span
              v-if="editingId === tab.id"
              class="min-w-0 flex-1 cursor-text truncate rounded-xs bg-surface-2 outline-none ring-1 ring-accent-line"
              contenteditable="true"
              spellcheck="false"
              data-tab-title
              @mousedown.stop
              @dblclick.stop
              @keydown="onTitleKey"
              @blur="endRename(true)"
            />
            <span
              v-else
              class="min-w-0 truncate"
              :class="[tab.mission ? 'flex-1' : '', tab.preview ? 'italic' : '']"
              data-tab-title
              @dblclick.stop="onTitleDblClick(tab)"
              >{{ tab.title }}</span
            >
            <!-- The focused session's mission (S-10): its pill opens the Mission dropdown under it. -->
            <MissionPill v-if="tab.mission && tab.sessionId" :session-id="tab.sessionId" />
            <!-- An agent can reach this terminal: who, doing what, and Disconnect (T474 U1). Renders nothing otherwise. -->
            <AgentConnectionChip
              v-if="tab.chip"
              :terminal-id="tab.id"
              :origin="tab.chip.origin"
              :owner-session-id="tab.chip.ownerSessionId"
              :exited="tab.chip.exited"
              @mousedown.stop
            />
            <!-- Artifacts S-2: whose artifact is on screen. The cell is on every session tab, so the mark moves nothing. -->
            <span
              v-if="tab.kind === 'session'"
              class="grid size-4 shrink-0 place-items-center"
              data-tab-owner-cell
            >
              <span
                v-if="tab.sessionId && artifactScreen.foreign.includes(tab.sessionId)"
                class="grid size-3.5 place-items-center rounded-xs bg-warning text-bg"
                role="img"
                :title="$t('tabs.ownerMark')"
                :aria-label="$t('tabs.ownerMark')"
                data-tab-owner-mark
              >
                <Layers :size="10" :stroke-width="2.2" aria-hidden="true" />
              </span>
            </span>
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
            <!-- One shine per opening, over the whole tab; it goes when its second pass ends. -->
            <span
              v-if="!tab.on && shining.has(tab.id)"
              class="tab-shine"
              aria-hidden="true"
              data-tab-shine
            >
              <span class="tab-shine-band" data-tab-shine-band @animationend="endShine(tab.id)" />
            </span>
          </div>
        </div>
        <span
          class="tab-end tab-end--left"
          :data-end="ends.left"
          data-tab-end="left"
          aria-hidden="true"
        />
        <span
          class="tab-end tab-end--right"
          :data-end="ends.right"
          data-tab-end="right"
          aria-hidden="true"
        />
      </div>
      <!-- `+` follows the last tab and stays at the list's right edge when the list scrolls. -->
      <span class="ml-1 flex shrink-0">
        <TabStripMenu
          kind="new"
          :label="$t('tabs.newMenu.label')"
          :icon="Plus"
          :icons="MENU_ICONS"
          :covered="covered"
          @select="onMenuSelect"
        />
      </span>
      <span
        class="min-w-0 flex-1 self-stretch"
        :class="chrome?.drag ? 'app-drag min-w-[24px]' : ''"
        aria-hidden="true"
        data-strip-drag
      />
    </div>
    <!-- Only while the group is expanded or maximized (design.md §6 "Exit button"): left of Split, so it moves neither
         Split nor the dots. -->
    <button
      v-if="wide"
      type="button"
      class="grid size-[22px] shrink-0 place-items-center rounded-sm bg-accent-soft text-accent hover:bg-accent-line hover:text-text"
      :title="keybindings.withChord(exitLabel, 'pane.toggleMaximize')"
      :aria-label="exitLabel"
      data-strip-exit
      :data-dsqa-part="wide === 'expanded' ? 'exit-expanded' : 'restore-group'"
      @mousedown.prevent
      @click="onExit"
    >
      <Minimize2 :size="13" :stroke-width="1.75" />
    </button>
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
    <TabStripMenu
      kind="views"
      :label="$t('tabs.viewsMenu.label')"
      :icon="Ellipsis"
      :icons="MENU_ICONS"
      :covered="covered"
      :folder="folder"
      @select="onMenuSelect"
    />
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
/* The tab being dragged stays in its place at half strength until it lands (design.md §6 "Tab drag"). */
[data-dragging] {
  opacity: 0.5;
}
</style>
