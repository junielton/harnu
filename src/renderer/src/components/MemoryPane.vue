<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useFocusRegion } from '../composables/useTerminalFocus'
import { useI18n } from 'vue-i18n'
import { ArrowUpRight, GitBranch, History, NotebookText, RotateCcw } from '@lucide/vue'
import { useHelpersStore, type AnyHelperPane } from '../stores/helpers'
import { pageProse, useMemoryStore } from '../stores/memory'
import { useMemoryImportStore } from '../stores/memory-import'
import { useSessionsStore } from '../stores/sessions'
import { historyWhen, ignoreSecondClick, useMemoryRestore } from '../composables/useMemoryRestore'
import { revealEntry, useMemoryChecks } from '../composables/useMemoryChecks'
import { useUiStore } from '../stores/ui'
import MarkdownRenderer from './MarkdownRenderer.vue'
import Button from './ui/Button.vue'
import { closedMemoryText } from '../lib/memory-closed-text'
import MemoryImportStrip from './MemoryImportStrip.vue'
import MemoryKeptStrip from './MemoryKeptStrip.vue'
import MemoryGraphView from './MemoryGraphView.vue'
import MemoryReview from './MemoryReview.vue'
import MemoryHistoryView from './MemoryHistoryView.vue'
import MemoryRestoreSaid from './MemoryRestoreSaid.vue'
import MemoryBackupFoot from './MemoryBackupFoot.vue'
import type {
  HelperPane,
  HistoryStatus,
  MemoryPaneData,
  MemoryScope,
  DigestMeta
} from '../../../preload'

/**
 * Folder-backed project-memory viewer pane (T79 S3, design.md §6 — Memory pane).
 * The non-PTY twin of `MarkdownPane`: owns the pane chrome (header +
 * reload/close/resize, and the button that puts the history in the tab's place) and a tab strip
 * (**hot · decisions · timeline · graph · review**), reads
 * the repo's memory through the confined `memory:read` IPC (via `useMemoryStore`,
 * shared with the folder-hover cue), and renders each page via the reusable
 * `MarkdownRenderer`. The timeline is the default view of the `sessions/` digests
 * (§4.2): a digest carrying a session id becomes a link that reveals the session
 * in the sidebar, degrading gracefully when no matching session is loaded.
 */
interface Props {
  /** The shared pane union (TabPaneLayer routes only `type:'memory'` here). */
  pane: AnyHelperPane
  worktreePath: string
  /** The pane is not on screen. */
  concealed?: boolean
}
const props = defineProps<Props>()

const { t, locale } = useI18n()
const helpers = useHelpersStore()
const memory = useMemoryStore()
const imports = useMemoryImportStore()
const sessions = useSessionsStore()
const ui = useUiStore()

/** The repo folder this pane shows memory for (TabPaneLayer guarantees `memory`). */
const paneFolder = computed<string>(() => (props.pane as HelperPane).folder ?? '')

/** Cross-platform basename — the renderer has no node `path`. */
function basename(p: string): string {
  return (
    p
      .replace(/[/\\]+$/, '')
      .split(/[/\\]/)
      .pop() || p
  )
}
const folderName = computed<string>(() => basename(paneFolder.value))

const TABS = ['hot', 'decisions', 'timeline', 'graph', 'review'] as const
type Tab = (typeof TABS)[number]
const tab = ref<Tab>('hot')

// Safe store S-10: the checks line of "review" lists them, and the tab counts them.
const checks = useMemoryChecks(() => paneFolder.value)
/** What waits for a yes and what needs a look: the number on the "review" tab. */
const waiting = computed(() => memory.waitingCount(paneFolder.value) + checks.count.value)

// "Needs you" asks this folder's pane for the tab, whether the pane is new or already open.
watch(
  () => memory.proposedAsked,
  (asked) => {
    if (!asked || asked !== paneFolder.value) return
    memory.proposedAsked = null
    selectTab('review')
  },
  { immediate: true }
)

function selectTab(next: Tab): void {
  if (historyOpen.value) void closeHistory(next === tab.value)
  tab.value = next
  if (next !== 'review') return
  void memory.loadConsolidation(paneFolder.value)
  // Code can move with no write to the memory: opening the tab asks again.
  void checks.load()
}

/** Open on a flagged decision: its tab, on the page as it is now, at the entry. */
async function openDecision(id: string): Promise<void> {
  await load(true)
  selectTab('decisions')
  await nextTick()
  if (!bodyEl.value) return
  revealEntry(bodyEl.value, id)
  bodyEl.value.focus({ preventScroll: true })
}

// Memory safe store S-4: the history takes the tab's place, and the tab stays as it was.
const historyOpen = ref(false)
const restore = useMemoryRestore()
/** The empty pane's Restore memory writes, so it takes the same guard as every other such button. */
function restoreAll(event: MouseEvent): void {
  if (!restore.press(event)) return
  void restore.run({ kind: 'memory', scope: { folder: paneFolder.value } })
}

/** Where this folder's history stands, for the header's button and the empty pane. */
const history = ref<HistoryStatus | null>(null)
/** Pages of the memory of every project that its history holds back. */
const globalHeld = ref<HistoryStatus['held']>([])
/** The tab's scroll while the history is in its place. */
let tabScroll = 0
/** Where the history view puts its backup buttons. */
const backupHost = ref<HTMLElement | null>(null)

async function loadHistory(): Promise<void> {
  const folder = paneFolder.value
  // Unknown: the button stays as it is when nothing is wrong, and the view says more.
  const read = async (scope: MemoryScope): Promise<HistoryStatus | null> => {
    try {
      const res = await window.api.memoryHistoryStatus(scope)
      return res.ok ? res.status : null
    } catch {
      return null
    }
  }
  const [next, global] = await Promise.all([read({ folder }), read({ global: true })])
  if (folder !== paneFolder.value) return
  history.value = next
  globalHeld.value = global?.held ?? []
}

/** Whether the history knows a page that was removed and is still gone; cards and index apart. */
const removedKnown = ref(false)

/** Asked of an empty pane whose history holds nothing. The list takes a snapshot first. */
async function pagesRemoved(folder: string): Promise<boolean> {
  const res = await window.api.memoryHistoryList({ folder }).catch(() => null)
  if (!res?.ok) return false
  const seen = new Set<string>()
  // Newest first: the first row of a page says whether it is gone.
  return res.rows.some((row) => {
    if (seen.has(row.page)) return false
    seen.add(row.page)
    const counts = row.page !== 'index.md' && !row.page.startsWith('roadmap/')
    return counts && row.change === 'removed'
  })
}

/** What the header's button warns of: pages held back, else a save that did not happen. */
const historyAlert = computed<string | null>(() => {
  const s = history.value
  if (!s?.enabled) return null
  const warns = (held: HistoryStatus['held'], whose: string): string => {
    const mixed = held.some((h) => h.why === 'emptied') ? 'Mixed' : ''
    return t(`memoryPane.history.${whose}${mixed}`, { count: held.length }, held.length)
  }
  if (s.held.length) return warns(s.held, 'buttonHeld')
  if (globalHeld.value.length) return warns(globalHeld.value, 'buttonHeldGlobal')
  return s.lastFailure || s.notFollowed ? t('memoryPane.history.buttonFailed') : null
})

/** What the empty pane says when Restore memory brings something back: the pages it holds. */
const historyHolds = computed<string | null>(() => {
  const s = history.value
  const count = s?.enabled ? s.held.length : 0
  if (!s || !count) return null
  const when = s.lastSnapshotAt ? historyWhen(s.lastSnapshotAt, locale.value, t) : ''
  return t('memoryPane.history.emptyHolds', { count, when }, count)
})

/** Which memory the history view opens on. */
const historyStartsOn = ref<'project' | 'global'>('project')
/** The button warns of pages held back in the memory of every project, and of no other. */
const onlyGlobalHeld = computed(
  () => !!history.value?.enabled && !history.value.held.length && globalHeld.value.length > 0
)

async function openHistory(on: 'project' | 'global'): Promise<void> {
  if (historyOpen.value) return closeHistory(true)
  historyStartsOn.value = on
  // A hidden scroller may forget where it was.
  tabScroll = bodyEl.value?.scrollTop ?? 0
  historyOpen.value = true
}

/** Leaves the view; `back` puts the tab where it was scrolled to. */
async function closeHistory(back: boolean): Promise<void> {
  historyOpen.value = false
  restore.reset()
  void loadHistory()
  await nextTick()
  if (bodyEl.value) bodyEl.value.scrollTop = back ? tabScroll : 0
}

async function onHistoryBack(): Promise<void> {
  await closeHistory(true)
  historyButton.value?.focus()
}

/** The scroller on screen: the tab's, or the history's. */
function focusBody(): void {
  const el = historyOpen.value ? historyEl.value : bodyEl.value
  el?.focus()
}

// A restore wrote, or may have: the pane reads the memory again, and no session is told to.
watch(
  () => restore.changed.value,
  async () => {
    const held = document.activeElement
    graphRevision.value++
    await load(true)
    // The empty pane's button goes with the memory it brought back.
    await nextTick()
    if (held && !held.isConnected) focusBody()
  }
)

type ViewState =
  { status: 'loading' } | { status: 'ready'; data: MemoryPaneData } | { status: 'error' }
const state = ref<ViewState>({ status: 'loading' })

/** Load (or refresh) the repo memory. Keeps current content visible on reload. */
async function load(force = false): Promise<void> {
  const folder = paneFolder.value
  if (!folder) {
    state.value = { status: 'error' }
    return
  }
  if (state.value.status !== 'ready') state.value = { status: 'loading' }
  refusedOver.value = null
  void memory.loadConsolidation(folder)
  // The foot offers the import on every tab, so the pane asks, not only the strip.
  void imports.send(folder, 'state')
  // What waits is counted on the tab, so it is read before the tab is opened.
  void memory.loadLane(folder)
  void memory.loadGlobal()
  void checks.load()
  // Read together, so the marker is there on the first paint and nothing moves under it.
  const stands = loadHistory()
  const [data] = await Promise.all([
    memory.load(folder, { force }),
    memory.loadInjection(folder),
    memory.loadSessionDigests(folder)
  ])
  // Only the empty pane says it: a memory that is there does not wait for its history.
  if (data && !data.exists) {
    await stands
    const s = history.value
    const ask = !!s?.enabled && !s.held.length && s.lastSnapshotAt !== null
    const removed = ask && (await pagesRemoved(folder))
    // The list took a snapshot: what is held may have changed with it.
    if (ask) await loadHistory()
    removedKnown.value = removed
  }
  state.value = data ? { status: 'ready', data } : { status: 'error' }
}

/** A write that came while the pane was hidden: it is asked about when the pane is shown. */
let missedWrite = false
function checksChanged(dir?: string): void {
  if (!checks.concerns(dir)) return
  if (props.concealed) missedWrite = true
  else void checks.load()
}
watch(
  () => props.concealed,
  (hidden) => {
    if (hidden || !missedWrite) return
    missedWrite = false
    void checks.load()
  }
)

/** Another pane or a session answered or proposed: the number follows. */
let unsubscribe: unknown[] = []
onMounted(() => {
  unsubscribe = [
    window.api.onMemoryProposalsChanged?.(() => void memory.loadLane(paneFolder.value)),
    window.api.onMemoryGlobalChanged?.(() => void memory.loadGlobal()),
    window.api.onMemoryChecksChanged?.(checksChanged)
  ]
  void load()
})
onUnmounted(() => unsubscribe.forEach((off) => typeof off === 'function' && off()))

// The store may swap the pane's folder (a dedup hit re-targeting the same id).
watch(
  () => paneFolder.value,
  (next, prev) => {
    if (!next || next === prev) return
    historyOpen.value = false
    restore.reset()
    history.value = null
    globalHeld.value = []
    removedKnown.value = false
    void load()
  }
)

// The folder menu's switch shows in an open pane at once.
watch(
  () => sessions.memoryConsolidationPaths,
  () => void memory.loadConsolidation(paneFolder.value)
)

const data = computed<MemoryPaneData | null>(() =>
  state.value.status === 'ready' ? state.value.data : null
)

/** Why the project's memory is closed, when it is: nothing of it was read. */
const closed = computed(() => data.value?.notFollowed ?? null)

/** Content for the active tab (hot/decisions), or `null` when that page is absent. */
const activePageContent = computed<string | null>(() => {
  const d = data.value
  if (!d) return null
  if (tab.value === 'hot') return d.hot && pageProse(d.hot)
  if (tab.value === 'decisions') return d.decisions
  return null
})

/** `HH:MM`, with the day in front when it is not today's. */
function injectedAt(iso: string): string {
  const at = new Date(iso)
  const today = at.toDateString() === new Date().toDateString()
  return at.toLocaleString(locale.value, {
    ...(today ? {} : { day: '2-digit', month: '2-digit' }),
    hour: '2-digit',
    minute: '2-digit'
  })
}

/** Why no folder gets a digest, while the switch file cannot be read. */
const stoppedReason = computed<string>(() =>
  memory.digestsUnreadable
    ? t('memoryPane.injection.digestsUnreadable', { file: memory.digestsUnreadable })
    : ''
)

const digestsOff = computed<boolean>(() => memory.peekSessionDigests(paneFolder.value) === false)
const notesOff = computed<boolean>(() => memory.peekInjection(paneFolder.value)?.enabled === false)
/** Something of this folder is off that a button here can switch on. */
const switchedOff = computed<boolean>(
  () => !stoppedReason.value && (digestsOff.value || notesOff.value)
)

/** The one line above the hot note: what is off for the folder is said first. */
const injectionLine = computed<string>(() => {
  if (stoppedReason.value) return stoppedReason.value
  if (digestsOff.value && notesOff.value) return t('memoryPane.injection.bothOff')
  if (notesOff.value) return t('memoryPane.injection.notGiven')
  // Only the summaries are off: said first, then what the line would have said.
  if (digestsOff.value) return `${t('memoryPane.empty.off')} ${handoffLine.value}`.trim()
  return handoffLine.value
})

/** What a starting session was last given, or why none is. */
const handoffLine = computed<string>(() => {
  const state = memory.peekInjection(paneFolder.value)
  if (!state) return ''
  if (state.hooksOff) return t('memoryPane.injection.hooksOff')
  const last = state.last
  if (!last) return t('memoryPane.injection.none')
  let line = t('memoryPane.injection.last', {
    time: injectedAt(last.at),
    source: last.source,
    chars: last.chars.toLocaleString(locale.value),
    session: last.sessionId.slice(0, 8)
  })
  if (last.snapshot && last.branch)
    line += t('memoryPane.injection.branch', { branch: last.branch })
  if (last.promptChars > 0) line += t('memoryPane.injection.prompts')
  return line
})

/** The sentence a refused press was made over, while its failure is said in its place. */
const refusedOver = ref<string | null>(null)
const turnOnFailed = computed<boolean>(() => refusedOver.value !== null)

// The failure words belong to a press: a switch that changes any other way takes them away. Sync,
// so the writes of the press itself are behind before it says whether one did not take.
watch([digestsOff, notesOff, stoppedReason], () => (refusedOver.value = null), { flush: 'sync' })

/** The empty pane's button: for the summaries, or to try again what a press left off. */
const emptyTurnOn = computed<boolean>(
  () => switchedOff.value && (digestsOff.value || turnOnFailed.value)
)

/** A "Turn on" of the pane that switches the summaries on is on screen: the strip shows none. */
const offersSummaries = computed<boolean>(() => {
  const d = data.value
  if (!d || !digestsOff.value || stoppedReason.value) return false
  return d.exists ? tab.value === 'hot' : tab.value !== 'review'
})

/** Switches on each of the two that is off; a switch still off afterwards did not take. */
async function turnOn(): Promise<void> {
  const folder = paneFolder.value
  const held = document.activeElement
  const said = injectionLine.value
  refusedOver.value = null
  // Both writes are waited for, also when the first one to answer is a refusal.
  await Promise.allSettled([
    digestsOff.value && memory.setSessionDigestsEnabled(folder, true),
    notesOff.value && memory.setInjectionEnabled(folder, true)
  ])
  refusedOver.value = switchedOff.value ? said : null
  // The button goes with what it switched: the keyboard stays in the pane.
  await nextTick()
  if (held && !held.isConnected) bodyEl.value?.focus()
}

const timeline = computed<DigestMeta[]>(() => data.value?.timeline ?? [])

/**
 * Resolve each digest to a loaded session (§4.2) — prefer the full provenance
 * session id, else the 8-char filename prefix. Computed once per timeline/session
 * change so timeline rows can render their "open session" affordance cheaply.
 */
const resolvedSessions = computed<Map<string, string>>(() => {
  const map = new Map<string, string>()
  for (const d of timeline.value) {
    const hit = sessions.allSessions.find(
      (s) =>
        (d.sessionId && s.sessionId === d.sessionId) ||
        (d.sessionShort.length > 0 && s.sessionId.startsWith(d.sessionShort))
    )
    if (hit) map.set(d.page, hit.sessionId)
  }
  return map
})

/** A digest is "linkable" when it names a session (id or short prefix) at all. */
function hasSessionRef(d: DigestMeta): boolean {
  return !!d.sessionId || d.sessionShort.length > 0
}

/**
 * The evidence badge of a timeline row (memory U1 S-8): the digest's header token as a chip.
 * A commit-backed digest, and one written before the token existed, has none.
 */
function evidenceBadge(
  d: DigestMeta
): { key: 'noCommits' | 'noGit' | 'orphan'; tone: string } | null {
  switch (d.evidence) {
    case 'no-commits':
      return { key: 'noCommits', tone: 'border-border bg-surface text-text-3' }
    case 'no-git':
      return { key: 'noGit', tone: 'border-border bg-surface text-text-3' }
    case 'orphan':
      return { key: 'orphan', tone: 'border-accent-line bg-accent-soft text-accent' }
    default:
      return null
  }
}

/**
 * Click a timeline digest → reveal + select its originating session in the
 * sidebar. Degrades gracefully: a digest whose session isn't loaded (deleted,
 * or from another machine) steers with a toast instead of navigating nowhere.
 */
function onOpenDigest(d: DigestMeta): void {
  if (!hasSessionRef(d)) return
  const sessionId = resolvedSessions.value.get(d.page)
  if (!sessionId) {
    ui.pushToast({ kind: 'warning', title: t('memoryPane.sessionNotFound') })
    return
  }
  const session = sessions.allSessions.find((s) => s.sessionId === sessionId)
  if (session) sessions.revealFolder(session.projectPath)
  sessions.select(sessionId)
}

/** Memory U4: the graph tab's share of a reload, which reads every page again. */
const graphRevision = ref(0)
/** The graph tab draws its own board over the whole body: no padding, no scroll. */
const boardShown = computed(() => tab.value === 'graph' && data.value?.exists === true)

function reload(): void {
  if (boardShown.value || historyOpen.value) graphRevision.value++
  void load(true)
}

/**
 * The import sits under the digests and under a memory that has none yet. While it is offered it
 * is on every tab, and so it is once pressed: a first import makes the memory exist, which would
 * otherwise take it away.
 */
const showImport = computed<boolean>(() => {
  if (!data.value || closed.value) return false
  if (tab.value === 'timeline' || !data.value.exists) return true
  const phase = imports.peek(paneFolder.value)?.phase
  if (phase && phase !== 'idle') return true
  return imports.offered(paneFolder.value)
})

const footEl = ref<HTMLDivElement | null>(null)
/** The offer was closed in this pane, on this folder: the strip keeps its cell. */
const closedHere = ref(false)
watch(paneFolder, () => (closedHere.value = false))

/** Closing takes its button away, and on most tabs the strip with it. */
async function onImportClosed(): Promise<void> {
  closedHere.value = true
  if (!footEl.value?.contains(document.activeElement)) return
  await nextTick()
  const left = footEl.value?.querySelector<HTMLButtonElement>(
    '[data-testid="memory-import"] button'
  )
  if (left) left.focus()
  else bodyEl.value?.focus()
}

function onClose(): void {
  helpers.removeHelper(props.worktreePath, props.pane.id)
}

// T486 U5b — a region of the pane focus ring: F6 focuses its scroll body (focusing
// the overflow-hidden root would leave PageDown / arrows with no scroller to drive),
// `pane.close` runs the header X's close. The root draws the design.md §6
// "Pane focus" outline while focus is inside.
const rootEl = ref<HTMLDivElement | null>(null)
const bodyEl = ref<HTMLDivElement | null>(null)
const historyEl = ref<HTMLDivElement | null>(null)
const historyButton = ref<HTMLButtonElement | null>(null)
useFocusRegion(props.pane.id, rootEl, {
  focus: focusBody,
  close: onClose
})
</script>

<template>
  <!-- Mirrors MarkdownPane's shell: a 24px header, a tab strip, then a padded
       scroll body. Non-PTY, so no xterm padding-top hack. -->
  <div
    ref="rootEl"
    class="flex h-full w-full flex-col overflow-hidden bg-bg group/pane no-default-ring"
    :data-focus-region="pane.id"
    :aria-label="$t('memoryPane.label')"
  >
    <header
      class="flex h-6 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-2 text-[11px] text-text-2 transition-colors group-focus-within/pane:text-text"
    >
      <NotebookText :size="12" :stroke-width="1.6" class="shrink-0 text-text-3" />
      <span class="min-w-0 flex-1 truncate" :title="paneFolder">{{ folderName }}</span>
      <button
        ref="historyButton"
        class="flex shrink-0 items-center justify-center rounded transition hover:bg-surface-2"
        :class="[
          historyAlert ? 'text-warning' : 'text-text-3 hover:text-text',
          { 'bg-surface-2': historyOpen }
        ]"
        style="width: 18px; height: 18px"
        :title="historyAlert ?? $t('memoryPane.history.title')"
        :aria-label="historyAlert ?? $t('memoryPane.history.title')"
        :aria-pressed="historyOpen"
        data-testid="memory-history-button"
        @mousedown.stop
        @click="openHistory(onlyGlobalHeld ? 'global' : 'project')"
      >
        <History :size="12" :stroke-width="1.5" />
      </button>
      <button
        class="flex shrink-0 items-center justify-center rounded text-text-3 transition hover:bg-surface-2 hover:text-text"
        style="width: 18px; height: 18px"
        :title="$t('memoryPane.reload')"
        :aria-label="$t('memoryPane.reload')"
        @mousedown.stop
        @click="reload"
      >
        <RotateCcw :size="12" :stroke-width="1.5" />
      </button>
    </header>

    <!-- Tab strip: hot · decisions · timeline · graph · review (design.md §6 — Memory pane) -->
    <div class="flex shrink-0 items-center border-b border-border bg-bg px-2" role="tablist">
      <button
        v-for="tb in TABS"
        :key="tb"
        role="tab"
        :aria-selected="!historyOpen && tab === tb"
        class="relative whitespace-nowrap transition-colors"
        :class="!historyOpen && tab === tb ? 'text-text' : 'text-text-3 hover:text-text-2'"
        style="padding: 6px 6px; font-size: 11.5px"
        @click="selectTab(tb)"
      >
        {{ $t(`memoryPane.tab.${tb}`) }}
        <span
          v-if="tb === 'review' && waiting"
          class="tabular-nums text-text-3"
          style="font-size: 10.5px"
          :title="$t('memoryPane.review.tabCount', { count: waiting })"
          data-testid="memory-review-count"
          >{{ waiting }}</span
        >
        <span
          v-if="!historyOpen && tab === tb"
          class="absolute inset-x-1 bottom-0 bg-accent"
          style="height: 1.5px"
        />
      </button>
    </div>

    <!-- The history takes the tab's place, in a scroller of its own. -->
    <div
      v-if="historyOpen"
      ref="historyEl"
      class="no-default-ring scrollable min-h-0 flex-1 overflow-y-auto outline-none"
      tabindex="-1"
      style="padding: 14px 16px"
    >
      <MemoryHistoryView
        :folder="paneFolder"
        :restore="restore"
        :revision="graphRevision"
        :foot="backupHost"
        :starts-on="historyStartsOn"
        @back="onHistoryBack"
        @read="loadHistory"
      />
    </div>

    <div
      v-show="!historyOpen"
      ref="bodyEl"
      class="no-default-ring min-h-0 flex-1 outline-none"
      :class="boardShown ? 'overflow-hidden' : 'scrollable overflow-y-auto'"
      tabindex="-1"
      data-testid="memory-body"
      :style="boardShown ? undefined : 'padding: 14px 16px'"
    >
      <!-- A closed memory says why, and shows nothing of it. -->
      <div
        v-if="closed"
        class="flex flex-col items-center justify-center text-center"
        :class="{ 'h-full': tab !== 'review' }"
        style="padding: 24px; gap: 6px"
        data-testid="memory-closed"
      >
        <div class="text-text-2" style="font-size: 12.5px; font-weight: 600">
          {{ $t('memoryPane.closed.title') }}
        </div>
        <div
          class="break-words text-text-3"
          style="font-size: 11.5px; max-width: 280px; line-height: 1.5"
        >
          {{ closedMemoryText($t, closed) }}
        </div>
      </div>

      <!-- review: what waits also before the repository has memory files -->
      <MemoryReview
        v-if="tab === 'review'"
        :folder="paneFolder"
        :worktree-path="worktreePath"
        :checks="checks"
        @decision="openDecision"
        @spent="bodyEl?.focus()"
      />

      <!-- Said above, with nothing below it. -->
      <template v-else-if="closed" />

      <!-- Loading / error / empty-memory states -->
      <div v-else-if="state.status === 'loading'" class="text-text-3" style="font-size: 12px">
        {{ $t('memoryPane.loading') }}
      </div>
      <div
        v-else-if="state.status === 'error'"
        class="flex h-full items-center justify-center text-center text-text-3"
        style="font-size: 12px; padding: 24px"
      >
        {{ $t('memoryPane.error') }}
      </div>
      <!-- Top-aligned under "sessions": the kept row takes height from below, and centred
           words would rise with it. -->
      <div
        v-else-if="data && !data.exists"
        class="flex h-full flex-col items-center text-center"
        :class="tab === 'timeline' ? 'justify-start' : 'justify-center'"
        style="padding: 24px; gap: 6px"
      >
        <div class="text-text-2" style="font-size: 12.5px; font-weight: 600">
          {{ $t('memoryPane.empty.title') }}
        </div>
        <!-- What the history holds comes first: it is what brings the memory back. -->
        <div v-if="historyHolds" class="contents" @click.capture="ignoreSecondClick">
          <div
            class="text-text-3"
            style="font-size: 11.5px; max-width: 280px; line-height: 1.5; margin-bottom: 4px"
          >
            {{ historyHolds }}
          </div>
          <!-- One under the other, the way back to the memory first. -->
          <MemoryBackupFoot
            class="flex-col items-center"
            style="gap: 10px"
            :restore="restore"
            :scope="{ folder: paneFolder }"
            :acts="['load']"
          >
            <Button
              size="xs"
              variant="primary"
              data-act="restore-all"
              :class="{ 'opacity-40': restore.running.value }"
              :aria-disabled="!!restore.running.value || undefined"
              @click="restoreAll"
            >
              {{ $t('memoryPane.history.restoreAll') }}
            </Button>
          </MemoryBackupFoot>
        </div>
        <template v-else-if="removedKnown">
          <div
            class="text-text-3"
            style="font-size: 11.5px; max-width: 280px; line-height: 1.5; margin-bottom: 4px"
          >
            {{ $t('memoryPane.history.emptyRemoved') }}
          </div>
          <Button size="xs" variant="ghost" data-act="open-history" @click="openHistory('project')">
            {{ $t('memoryPane.history.openHistory') }}
          </Button>
        </template>
        <!-- Two lines held while it has a button under it, so a failure does not move it. -->
        <div
          v-if="!historyHolds"
          :class="turnOnFailed ? 'text-warning' : 'text-text-3'"
          :role="turnOnFailed ? 'alert' : undefined"
          style="font-size: 11.5px; max-width: 280px; line-height: 1.5"
          :style="emptyTurnOn ? 'min-height: 3em' : undefined"
        >
          {{
            turnOnFailed
              ? $t('memoryPane.turnOnFailed')
              : digestsOff && !stoppedReason
                ? $t('memoryPane.empty.off')
                : $t('memoryPane.empty.body')
          }}
        </div>
        <Button v-if="emptyTurnOn && !historyHolds" size="xs" variant="primary" @click="turnOn">
          {{ $t('memoryPane.turnOn') }}
        </Button>
        <div
          v-if="stoppedReason"
          class="break-words text-warning"
          style="font-size: 11.5px; max-width: 280px; line-height: 1.5"
        >
          {{ stoppedReason }}
        </div>
        <!-- With or without a history, a saved file brings a memory back. -->
        <MemoryBackupFoot
          v-if="!historyHolds && history?.enabled !== false"
          :restore="restore"
          :scope="{ folder: paneFolder }"
          :acts="['load']"
        />
      </div>

      <!-- graph: the pages that link to each other (memory U4) -->
      <template v-else-if="tab === 'graph'">
        <MemoryGraphView
          v-if="!historyOpen"
          :folder="paneFolder"
          :worktree-path="worktreePath"
          :revision="graphRevision"
        />
      </template>

      <!-- hot / decisions: rendered markdown, or a per-tab empty note -->
      <template v-else-if="tab === 'hot' || tab === 'decisions'">
        <!-- With its button the sentence wraps and the button keeps to the first line. -->
        <div
          v-if="tab === 'hot' && injectionLine"
          :class="[
            switchedOff
              ? 'flex items-baseline gap-2 break-words'
              : stoppedReason
                ? 'break-words'
                : 'truncate',
            stoppedReason ? 'text-warning' : 'text-text-3'
          ]"
          style="font-size: 11px; line-height: 16px; margin-bottom: 10px"
          :title="turnOnFailed ? $t('memoryPane.turnOnFailed') : injectionLine"
          data-testid="memory-injection-line"
        >
          <template v-if="switchedOff">
            <!-- The refusal shares the sentence's cell, so the note below does not move. -->
            <span class="grid min-w-0 flex-1">
              <span
                class="col-start-1 row-start-1"
                :class="{ invisible: turnOnFailed }"
                :aria-hidden="turnOnFailed || undefined"
                >{{ refusedOver ?? injectionLine }}</span
              >
              <span v-if="turnOnFailed" role="alert" class="col-start-1 row-start-1 text-warning">{{
                $t('memoryPane.turnOnFailed')
              }}</span>
            </span>
            <button
              type="button"
              class="shrink-0 whitespace-nowrap text-accent hover:underline"
              @click="turnOn"
            >
              {{ $t('memoryPane.turnOn') }}
            </button>
          </template>
          <template v-else>{{ injectionLine }}</template>
        </div>
        <MarkdownRenderer v-if="activePageContent" :source="activePageContent" />
        <div v-else class="text-text-3" style="font-size: 12px">
          {{ tab === 'hot' ? $t('memoryPane.hotEmpty') : $t('memoryPane.decisionsEmpty') }}
        </div>
      </template>

      <!-- timeline: the digests, newest first (§4.2) -->
      <template v-else>
        <div v-if="timeline.length === 0" class="text-text-3" style="font-size: 12px">
          {{ $t('memoryPane.timelineEmpty') }}
        </div>
        <ul v-else style="display: flex; flex-direction: column; gap: 2px">
          <li v-for="d in timeline" :key="d.page">
            <component
              :is="hasSessionRef(d) ? 'button' : 'div'"
              class="w-full text-left transition-colors"
              :class="
                hasSessionRef(d) ? 'cursor-pointer text-text-2 hover:bg-surface-2' : 'text-text-2'
              "
              style="border-radius: 5px; padding: 7px 8px; display: block"
              :title="hasSessionRef(d) ? $t('memoryPane.openSession') : undefined"
              @click="onOpenDigest(d)"
            >
              <div class="flex items-baseline" style="gap: 8px">
                <span
                  class="tabular-nums shrink-0 text-text-4 font-mono"
                  style="font-size: 10.5px"
                  >{{ d.date || '—' }}</span
                >
                <span class="min-w-0 flex-1 truncate" style="font-size: 12px">{{ d.title }}</span>
                <ArrowUpRight
                  v-if="hasSessionRef(d)"
                  :size="12"
                  :stroke-width="1.6"
                  class="shrink-0 text-text-4"
                />
              </div>
              <!-- Provenance (author / branch) — visible per §7 (injection mitigation) -->
              <div
                v-if="d.author || d.branch || evidenceBadge(d)"
                class="flex items-center text-text-4"
                style="gap: 8px; margin-top: 3px; font-size: 10.5px"
              >
                <span v-if="d.author" class="shrink-0">{{ d.author }}</span>
                <span v-if="d.branch" class="flex min-w-0 items-center" style="gap: 3px">
                  <GitBranch :size="10" :stroke-width="1.6" class="shrink-0" />
                  <span class="truncate font-mono">{{ d.branch }}</span>
                </span>
                <span
                  v-if="evidenceBadge(d)"
                  class="shrink-0 rounded-xs border px-1.5 py-px text-eyebrow"
                  :class="evidenceBadge(d)!.tone"
                  :title="$t(`memoryPane.evidence.${evidenceBadge(d)!.key}Hint`)"
                  :data-evidence="d.evidence"
                  data-testid="memory-evidence-badge"
                  >{{ $t(`memoryPane.evidence.${evidenceBadge(d)!.key}`) }}</span
                >
              </div>
            </component>
          </li>
        </ul>
      </template>
    </div>

    <div ref="footEl" class="shrink-0">
      <MemoryRestoreSaid :restore="restore" @spent="focusBody" />
      <!-- Under what is said, so that the buttons stay where they were pressed. -->
      <div ref="backupHost" />
      <!-- Under "sessions" for as long as that tab is open, with or without a row: its live
           region outlives the row. -->
      <div v-if="tab === 'timeline'" v-show="!historyOpen">
        <MemoryKeptStrip :folder="paneFolder" />
      </div>
      <MemoryImportStrip
        v-if="showImport"
        v-show="!historyOpen"
        :folder="paneFolder"
        :turn-on-offered="offersSummaries"
        :held-cell="closedHere"
        @imported="reload"
        @closed="onImportClosed"
      />
    </div>
  </div>
</template>
