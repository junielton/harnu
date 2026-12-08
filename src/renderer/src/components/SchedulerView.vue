<script setup lang="ts">
/**
 * Scheduler takeover (T295 — T291 U5) — the global, footer-pill-launched
 * main-pane view over the recurring-worker engine (T294/U4). Anatomy per
 * `docs/specs/2026-09-07-scheduler-takeover/spec.html`, root `scheduler-takeover`
 * / `scheduler-empty`.
 *
 * Rendered through `TakeoverShell` like every other takeover (BUG-120): the
 * shell owns the root's height, the 40px header, the title and the close
 * button, so this file owns neither. This view's own header content (the
 * `Clock` icon, the live worker counter, the New worker button) reaches the
 * shell's header through the two `<Teleport>` landing zones at the bottom of
 * the template, the way `SystemMonitor.vue` does.
 *
 * The root is a plain `flex-1 min-h-0` flex child. `h-full` here asked for
 * 100% of the SHELL from BELOW the shell's 40px header — a declaration that is
 * wrong about its own box — but it never overflowed anything, and that was
 * measured, not reasoned: this view is the shell's ONLY flex child, so the
 * default `flex-shrink: 1` absorbs the 40px surplus exactly and a `h-full`
 * root still lands at `shell − 40px`. Rebuilt with `h-full` restored, and
 * again with the whole pre-BUG-120 component, the takeover's bottom edge sits
 * exactly on the footer's top edge. It is removed because the declaration is
 * a latent trap (one sibling at this level, or a `flex-none`, turns it into a
 * real 40px spill) and because every other takeover is sized this way — not
 * because it caused the reported bug. What the operator actually reported was
 * the DOUBLED BAR at the bottom: this view's own `footerNote` strip carried
 * the status footer's exact treatment and sat flush on it (see the caption's
 * own comment in the template below), plus the doubled header this migration
 * removes.
 *
 * One piece of state lives here rather than in the store because it is a pure
 * UI approximation, not persisted engine state:
 *
 * - `runningSinceByKey` — main says only WHETHER a project is running, never
 *   since when. The moment it is first seen running is its approximate start;
 *   at most one 30s beat off, which never shows on screen.
 *
 * Automations P3: one row per project of an automation, and every next time is
 * main's (`projects[].nextRunAt`) — this view computes none.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNow } from '@vueuse/core'
import { Clock, Plus, TriangleAlert } from '@lucide/vue'
import { useSchedulerStore } from '../stores/scheduler'
import { useSessionsStore } from '../stores/sessions'
import SchedulerFolderGroup from './SchedulerFolderGroup.vue'
import SchedulerListFilters from './SchedulerListFilters.vue'
import SchedulerUpNext from './SchedulerUpNext.vue'
import SchedulerWorkerRow from './SchedulerWorkerRow.vue'
import { projectStatus, workerState } from './scheduler-format'
import {
  buildFolderGroups,
  chipCounts,
  defaultSelection,
  entryKey,
  filterEntries,
  projectRuns,
  runTicks,
  stateFilterFor,
  upNext,
  withoutSkips,
  type ListEntry,
  type StateFilter
} from './scheduler-list'
import SchedulerWorkerDetail from './SchedulerWorkerDetail.vue'
import WatchdogReviewDialog, { watchdogReviewRequested } from './WatchdogReviewDialog.vue'
import Button from './ui/Button.vue'
import type { AutomationView } from '../../../preload'

const scheduler = useSchedulerStore()
const sessions = useSessionsStore()
const { t } = useI18n()

const now = useNow({ interval: 1000 })
const nowMs = computed(() => now.value.getTime())

// ── boot + a 30s refresh (matches the ticker's own cadence): main's next times,
// then EVERY automation's last runs (T590: ticks on every row). The safety net
// under the store's pushes. ────────────────────────────────────────────────
let refreshTimer: ReturnType<typeof setInterval> | null = null

onMounted(async () => {
  await scheduler.init()
  refreshTimer = setInterval(() => {
    void scheduler
      .refresh()
      .then(() => scheduler.loadAllRuns())
      .catch(() => {})
  }, 30_000)
})
onBeforeUnmount(() => {
  if (refreshTimer) clearInterval(refreshTimer)
})

// ── the old watchdogs review (Automations phase 2, S-5): the Your move card asks for it, often
// before this view is mounted, so the request is read on mount and on every later change. ──────
const watchdogReviewOpen = ref(false)
watch(
  watchdogReviewRequested,
  (asked) => {
    if (!asked) return
    watchdogReviewRequested.value = false
    watchdogReviewOpen.value = true
  },
  { immediate: true }
)

// A `worker` automation (phase 6) has no prompt to edit here.
const shown = computed(() => scheduler.automations.filter((a) => a.do.kind === 'prompt'))

// ── running-since approximation (shared by rows + the detail pane) ─────────
const runningSinceByKey = ref<Record<string, number>>({})
watch(
  () =>
    shown.value.flatMap((a) =>
      a.projects.filter((p) => p.running).map((p) => entryKey(a.id, p.folder))
    ),
  (running) => {
    const seen = runningSinceByKey.value
    runningSinceByKey.value = Object.fromEntries(
      running.map((key) => [key, seen[key] ?? Date.now()])
    )
  },
  { immediate: true }
)

// ── entries → folder groups (T590) ────────────────────────────────────────
// One entry per project of an automation. Group order and header stats come from
// ALL of them; the search and the chips only narrow which rows are shown, so a
// folder's hue, health and position don't jump while filtering.
function folderNameFor(path: string): string {
  const folder = sessions.folders.find((f) => f.path === path)
  return folder?.alias || path.split('/').filter(Boolean).pop() || path || '—'
}
function folderBranchFor(path: string): string | null {
  return sessions.folders.find((f) => f.path === path)?.gitBranch ?? null
}

const entries = computed<ListEntry[]>(() =>
  shown.value.flatMap((automation) =>
    automation.folders.map((folder) => {
      const runs = withoutSkips(
        projectRuns(
          scheduler.runsByWorker[automation.id] ?? [],
          folder,
          automation.folders[0] ?? ''
        )
      )
      const project = automation.projects.find((p) => p.folder === folder)
      const running = project?.running === true
      return {
        automation,
        folder,
        runs,
        running,
        nextAt: project?.nextRunAt,
        queued: automation.perFolder[folder]?.pending !== undefined,
        state: workerState(projectStatus(automation, folder), {
          running,
          lastStatus: runs[runs.length - 1]?.status
        })
      }
    })
  )
)

const groups = computed(() =>
  buildFolderGroups(entries.value, (path) => ({
    name: folderNameFor(path),
    branch: folderBranchFor(path)
  }))
)

// ── search + state chips (T590) ───────────────────────────────────────────
const query = ref('')
const stateFilter = ref<StateFilter>('all')

const searched = computed(() =>
  filterEntries(entries.value, { query: query.value, filter: 'all', folderName: folderNameFor })
)
const counts = computed(() => chipCounts(searched.value))
const visibleKeys = computed(
  () =>
    new Set(
      searched.value
        .filter((e) => stateFilter.value === 'all' || stateFilterFor(e.state) === stateFilter.value)
        .map((e) => entryKey(e.automation.id, e.folder))
    )
)
const shownGroups = computed(() =>
  groups.value
    .map((group) => ({
      group,
      rows: group.entries.filter((e) => visibleKeys.value.has(entryKey(e.automation.id, e.folder)))
    }))
    .filter((g) => g.rows.length > 0)
)
const isFiltering = computed(() => query.value.trim() !== '' || stateFilter.value !== 'all')
function clearFilter(): void {
  query.value = ''
  stateFilter.value = 'all'
}

// ── selection: keep it valid, default to the first VISIBLE row (the first row
// of the first folder) ─────────────────────────────────────────────────────
watch(
  shown,
  (list) => {
    if (scheduler.selectedId && list.some((a) => a.id === scheduler.selectedId)) return
    const first = defaultSelection(groups.value)
    scheduler.selectedId = first?.id ?? null
    scheduler.selectedFolder = first?.folder ?? null
  },
  { immediate: true }
)

const selected = computed<AutomationView | undefined>(() =>
  shown.value.find((a) => a.id === scheduler.selectedId)
)
/** The row that was opened, or the first project when that one is gone. */
const selectedFolder = computed(() => {
  const folders = selected.value?.folders ?? []
  const opened = scheduler.selectedFolder
  return opened && folders.includes(opened) ? opened : (folders[0] ?? '')
})
const isSelected = (e: ListEntry): boolean =>
  e.automation.id === scheduler.selectedId && e.folder === selectedFolder.value

/** The detail says "running" for the automation: since the first of its running projects. */
const selectedRunningSince = computed(() => {
  const a = selected.value
  if (!a) return undefined
  const since = a.projects.flatMap((p) => runningSinceByKey.value[entryKey(a.id, p.folder)] ?? [])
  return since.length > 0 ? Math.min(...since) : undefined
})

// ── collapse state (T590) — per-viewer conveniences, never load-bearing: every
// storage access is guarded and the view renders correctly without it. Collapsing
// never touches `selectedId`. ──────────────────────────────────────────────
const FOLDERS_COLLAPSED_KEY = 'om2tab.scheduler.collapsedFolders'
const UPNEXT_COLLAPSED_KEY = 'om2tab.scheduler.upNextCollapsed'

function readCollapsedFolders(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FOLDERS_COLLAPSED_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((p): p is string => typeof p === 'string') : []
  } catch {
    return []
  }
}
function readUpNextCollapsed(): boolean {
  try {
    return localStorage.getItem(UPNEXT_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}
function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* storage unavailable — the in-memory state still works for this viewer */
  }
}

const collapsedFolders = ref<string[]>(readCollapsedFolders())
function isCollapsed(path: string): boolean {
  return collapsedFolders.value.includes(path)
}
function setCollapsedFolders(next: string[]): void {
  collapsedFolders.value = next
  writeStorage(FOLDERS_COLLAPSED_KEY, JSON.stringify(next))
}
function toggleFolder(path: string): void {
  setCollapsedFolders(
    isCollapsed(path)
      ? collapsedFolders.value.filter((p) => p !== path)
      : [...collapsedFolders.value, path]
  )
}
const allCollapsed = computed(
  () => shownGroups.value.length > 0 && shownGroups.value.every((g) => isCollapsed(g.group.path))
)
function toggleAllFolders(): void {
  if (allCollapsed.value) {
    const shown = new Set(shownGroups.value.map((g) => g.group.path))
    setCollapsedFolders(collapsedFolders.value.filter((p) => !shown.has(p)))
  } else {
    setCollapsedFolders([
      ...new Set([...collapsedFolders.value, ...shownGroups.value.map((g) => g.group.path)])
    ])
  }
}

const upNextCollapsed = ref(readUpNextCollapsed())
function toggleUpNext(): void {
  upNextCollapsed.value = !upNextCollapsed.value
  writeStorage(UPNEXT_COLLAPSED_KEY, upNextCollapsed.value ? '1' : '0')
}
// Up next answers "what is next", not "what matches": it steps aside while filtering.
const upNextItems = computed(() => (isFiltering.value ? [] : upNext(entries.value, nowMs.value)))

// ── actions ──────────────────────────────────────────────────────────────
function select(e: ListEntry): void {
  scheduler.selectedId = e.automation.id
  scheduler.selectedFolder = e.folder
}
function togglePin(a: AutomationView): void {
  void scheduler.setPinned(a.id, typeof a.pinnedAt !== 'number')
}
// Row delete is one click away behind a hover-revealed icon (right next to
// Run now, in a 46px row) — unlike the Settings tab's inline confirm panel,
// there's no room here for a styled confirm, so this mirrors `SessionMenu.vue`
// `onDelete`'s `window.confirm` for the same class of one-click-destroys-data
// action, reusing the Settings tab's own `scheduler.delete.*` copy.
function deleteAutomation(a: AutomationView): void {
  const name = a.name || t('scheduler.settings.namePlaceholder')
  const runCount = scheduler.runsByWorker[a.id]?.length ?? 0
  const lines = [
    t('scheduler.delete.title', { name }),
    '',
    t('scheduler.delete.body', { n: runCount })
  ]
  if (a.folders.length > 1) lines.push(t('scheduler.delete.projects', { n: a.folders.length }))
  if (!window.confirm(lines.join('\n'))) return
  void scheduler.remove(a.id)
}

const detailRef = ref<InstanceType<typeof SchedulerWorkerDetail> | null>(null)

/** "New worker": create it with main's defaults, select it, jump to Settings, focus Name. */
async function createWorker(): Promise<void> {
  let folder: string | undefined =
    sessions.selectedSession?.projectPath ?? sessions.folders[0]?.path
  // An automation needs a project; with none known, ask for one.
  if (!folder) folder = (await window.api.dialogOpenDirectory()).path ?? undefined
  if (!folder) return
  if (!(await scheduler.create(folder))) return
  await nextTick()
  detailRef.value?.openSettingsAndFocusName()
}
</script>

<template>
  <!-- BUG-120: `flex-1 min-h-0`, never `h-full` — this is a flex child of
       `TakeoverShell`'s column, sitting BELOW its 40px header, so `h-full`
       asks for a whole shell's height from one header lower down. Measured
       rather than assumed: it does not currently overflow (this view is the
       shell's only flex child, so `flex-shrink` absorbs the 40px exactly), but
       it is a latent trap — a sibling here, or `flex-none`, makes it a real
       spill over the status footer. `min-h-0` is what lets the list/detail
       split below actually shrink and scroll. -->
  <div
    class="flex min-h-0 flex-1 flex-col bg-bg"
    :data-dsqa="shown.length === 0 ? 'scheduler-empty' : 'scheduler-takeover'"
  >
    <div
      v-if="scheduler.readOnly"
      class="flex flex-none items-start gap-2 border-b border-border bg-surface px-3 py-2 text-[11.5px] leading-[1.5] text-text-2"
      role="status"
      data-read-only
    >
      <TriangleAlert :size="13" :stroke-width="1.7" class="mt-[1px] shrink-0 text-warning" />
      <span class="min-w-0">
        <b class="font-semibold text-text">{{ t('scheduler.readOnly') }}</b>
        {{ scheduler.readOnly }}
      </span>
    </div>
    <div
      v-if="scheduler.saveError"
      class="flex flex-none items-start gap-2 border-b border-red-line bg-red-soft px-3 py-2 text-[11.5px] leading-[1.5] text-text-2"
      role="alert"
      data-save-error
    >
      <TriangleAlert :size="13" :stroke-width="1.7" class="mt-[1px] shrink-0 text-red" />
      <span class="min-w-0 flex-1">
        <b class="font-semibold text-red">{{ t('scheduler.notSaved') }}</b>
        {{ scheduler.saveError }}
      </span>
      <button
        type="button"
        class="shrink-0 rounded-sm px-1 text-[11px] text-text-2 transition-colors hover:bg-surface-2 hover:text-text"
        @click="scheduler.saveError = null"
      >
        {{ t('scheduler.dismiss') }}
      </button>
    </div>

    <div
      v-if="shown.length === 0"
      class="flex flex-1 flex-col items-center justify-center gap-2.5 px-10 text-center"
    >
      <Clock :size="26" :stroke-width="1.4" class="text-text-4" />
      <div class="text-[13px] font-medium text-text">{{ t('scheduler.emptyTitle') }}</div>
      <p class="max-w-[380px] text-[12px] leading-[1.6] text-text-3">
        {{ t('scheduler.emptyBody') }}
      </p>
      <Button variant="primary" class="mt-1" @click="createWorker">
        <Plus :size="12" :stroke-width="1.8" />
        {{ t('scheduler.newWorker') }}
      </Button>
    </div>

    <template v-else>
      <div class="flex min-h-0 flex-1">
        <div
          class="flex w-[340px] flex-none flex-col overflow-hidden border-r border-border bg-sidebar"
          data-worker-list
        >
          <SchedulerListFilters
            v-model:query="query"
            v-model:filter="stateFilter"
            :counts="counts"
            :all-collapsed="allCollapsed"
            @toggle-all="toggleAllFolders"
          />
          <SchedulerUpNext
            :items="upNextItems"
            :collapsed="upNextCollapsed"
            :folder-name="folderNameFor"
            @toggle="toggleUpNext"
          />

          <div
            class="scrollable min-h-0 flex-1 overflow-y-auto"
            role="listbox"
            :aria-label="t('scheduler.title')"
          >
            <SchedulerFolderGroup
              v-for="{ group, rows } in shownGroups"
              :key="group.path"
              :group="group"
              :collapsed="isCollapsed(group.path)"
              :now-ms="nowMs"
              @toggle="toggleFolder(group.path)"
            >
              <SchedulerWorkerRow
                v-for="e in rows"
                :key="entryKey(e.automation.id, e.folder)"
                :automation="e.automation"
                :folder="e.folder"
                :selected="isSelected(e)"
                :running="e.running"
                :last-status="e.runs[e.runs.length - 1]?.status"
                :next-at="e.nextAt"
                :queued="e.queued"
                :running-since-ms="runningSinceByKey[entryKey(e.automation.id, e.folder)]"
                :now-ms="nowMs"
                :ticks="runTicks(e.runs, e.running)"
                @select="select(e)"
                @pin="togglePin(e.automation)"
                @run-now="scheduler.runNow(e.automation.id, e.folder)"
                @try-again="scheduler.tryAgain(e.automation.id)"
                @stop="scheduler.stop(e.automation.id, e.folder)"
                @delete="deleteAutomation(e.automation)"
              />
            </SchedulerFolderGroup>

            <div
              v-if="shownGroups.length === 0 && shown.length > 0"
              class="px-5 py-10 text-center text-[12px] text-text-3"
              data-list-empty
            >
              <b class="mb-1 block font-medium text-text-2">{{
                query.trim()
                  ? t('scheduler.list.emptyTitle', { q: query.trim() })
                  : t('scheduler.list.emptyTitleFilter')
              }}</b>
              {{ t('scheduler.list.emptyBody') }}
              <div>
                <button
                  type="button"
                  class="mt-2.5 h-[22px] rounded-sm border border-border-2 bg-transparent px-2 text-[11px] text-text-2 transition-colors hover:bg-surface hover:text-text"
                  data-clear-filter
                  @click="clearFilter"
                >
                  {{ t('scheduler.list.clearFilter') }}
                </button>
              </div>
            </div>
          </div>
        </div>

        <SchedulerWorkerDetail
          v-if="selected"
          ref="detailRef"
          :automation="selected"
          :folder="selectedFolder"
          :running="scheduler.runningIds.includes(selected.id)"
          :running-since-ms="selectedRunningSince"
          :now-ms="nowMs"
        />
      </div>

      <!-- BUG-120: a caption on the view's own ground, NOT a bar. With
           `border-t border-border bg-surface` this carried the app status
           footer's exact treatment — same background token, same top border,
           same 11px type — and sat flush on it: 54px of chrome reading as one
           doubled bar, the mirror of the doubled header above. The footer keeps
           its border as the single real boundary at the bottom of the window. -->
      <div class="flex h-[30px] flex-none items-center gap-1.5 px-3 text-[11px] text-text-4">
        <Clock :size="11" :stroke-width="1.6" class="shrink-0" />
        {{ t('scheduler.footerNote') }}
      </div>
    </template>
  </div>

  <!-- Automations phase 2, S-5: the old watchdogs review, asked for by its Your move card. -->
  <WatchdogReviewDialog :open="watchdogReviewOpen" @close="watchdogReviewOpen = false" />

  <!-- BUG-120: this view's header content, rendered into the shared
       `TakeoverShell` header (design.md §6 "TakeoverShell — shared chrome") via
       `Teleport` — a dynamically swapped view can't fill a named slot of the
       ancestor wrapping it. `defer` is required, not decorative: opening the
       Scheduler as the FIRST takeover of a session mounts the shell's landing
       zones and this source in the same synchronous pass, and without it Vue
       resolves the target before the header span is in the document — a silent
       no-icon, no error. Placed AFTER the body so the first root node stays a
       real element (Vue Test Utils resolves `wrapper.element` off the first
       root, and a Teleport placeholder there breaks every `find`/`get`). -->
  <Teleport to="#takeover-shell-icon" defer>
    <Clock :size="15" :stroke-width="1.7" class="shrink-0 text-accent" />
  </Teleport>
  <Teleport to="#takeover-shell-actions" defer>
    <span v-if="shown.length > 0" class="text-[11px] text-text-3">
      {{
        t('scheduler.subtitle', {
          workers: shown.length,
          running: scheduler.runningIds.length
        })
      }}
    </span>
    <span class="flex-1" />
    <Button v-if="shown.length > 0" variant="primary" class="shrink-0" @click="createWorker">
      <Plus :size="12" :stroke-width="1.8" />
      {{ t('scheduler.newWorker') }}
    </Button>
  </Teleport>
</template>
