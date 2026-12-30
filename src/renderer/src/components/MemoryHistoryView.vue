<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeft } from '@lucide/vue'
import {
  historyDay,
  historyTime,
  historyWhen,
  ignoreSecondClick,
  type MemoryRestore
} from '../composables/useMemoryRestore'
import type { HistoryRow, HistoryStatus, MemoryScope } from '../../../preload'
import MemoryRowButton from './MemoryRowButton.vue'
import MemoryBackupFoot from './MemoryBackupFoot.vue'
import SegmentedControl from './ui/SegmentedControl.vue'

/**
 * The history of a memory, in the place of the pane's tab (memory safe store S-4, design.md §6 —
 * Memory pane): where the last save stands, what is held, and one row per change. Its restores go
 * through the pane's {@link MemoryRestore}, which says how each one ended.
 */
const props = defineProps<{
  folder: string
  restore: MemoryRestore
  /** Counts the pane's reloads. */
  revision: number
  /** Where the backup buttons stand: the pane's foot. */
  foot?: HTMLElement | null
}>()
const emit = defineEmits<{
  back: []
  /** The history was read, which takes a snapshot: what the pane knows of it may be old. */
  read: []
}>()

const { t, locale } = useI18n()

const scope = ref<'project' | 'global'>('project')
const target = (): MemoryScope =>
  scope.value === 'global' ? { global: true } : { folder: props.folder }

/** The page the list is filtered to. */
const only = ref<string | null>(null)
const state = ref<'loading' | 'ready' | 'error'>('loading')
const status = ref<HistoryStatus | null>(null)
const rows = ref<HistoryRow[]>([])
const next = ref<string | null>(null)
/** Whether git is there, as last read: the foot does not blink while another scope is read. */
const gitThere = ref(false)

/** Rows that moved under a still pointer take no press from it for this long. */
const MOVED_MS = 1000
let movedAt = -Infinity
const topOf = (list: HistoryRow[]): string => `${list[0]?.commit}:${list[0]?.page}`

/** The list asked last: an older answer is dropped. */
let asked = 0
onUnmounted(() => asked++)

const listed = (
  whose: MemoryScope,
  cursor?: string
): ReturnType<Window['api']['memoryHistoryList']> =>
  window.api.memoryHistoryList(whose, { page: only.value ?? undefined, cursor })

/**
 * The newest rows, as many hundreds as are on screen, and where the history stands. The rows there
 * stay until the new ones come.
 */
async function load(): Promise<void> {
  const at = ++asked
  const whose = target()
  const had = rows.value.length
  try {
    const list = await listed(whose)
    while (list.ok && list.next && list.rows.length < had) {
      const older = await listed(whose, list.next)
      if (!older.ok) break
      list.rows.push(...older.rows)
      list.next = older.next
    }
    if (at !== asked) return
    // After the list, which takes a snapshot.
    const res = await window.api.memoryHistoryStatus(whose)
    if (at !== asked) return
    if (!list.ok || !res.ok) {
      state.value = 'error'
      return
    }
    const held = focused()
    if (rows.value.length && topOf(rows.value) !== topOf(list.rows)) movedAt = Date.now()
    rows.value = list.rows
    next.value = list.next
    status.value = res.status
    gitThere.value = res.status.enabled
    state.value = 'ready'
    moreFailed.value = false
    emit('read')
    await keepFocus(held)
  } catch {
    if (at === asked) state.value = 'error'
  }
}

/** Another list: the rows on screen are not of it. */
function startOver(): Promise<void> {
  rows.value = []
  next.value = null
  moreFailed.value = false
  state.value = 'loading'
  return load()
}

const reading = ref(false)
const moreFailed = ref(false)

async function more(): Promise<void> {
  const cursor = next.value
  if (!cursor || reading.value) return
  reading.value = true
  moreFailed.value = false
  const at = asked
  const res = await listed(target(), cursor).catch(() => null)
  reading.value = false
  if (at !== asked) return
  if (!res?.ok) {
    moreFailed.value = true
    return
  }
  const held = focused()
  rows.value = [...rows.value, ...res.rows]
  next.value = res.next
  await keepFocus(held)
}

onMounted(startOver)
// Another memory: what was on its way for the one before is not shown.
watch([() => props.folder, scope], () => {
  only.value = null
  status.value = null
  props.restore.reset()
  void startOver()
})
// The pane counts its reloads, a restore's among them.
watch(
  () => props.revision,
  () => void load()
)
// A question means the page moved on: the rows behind it show the change that did it.
watch(
  () => props.restore.ask.value,
  (asked) => asked && void load()
)

// ---- The keyboard ---------------------------------------------------------------

const root = ref<HTMLElement | null>(null)

/** The button of the view the keyboard is on, if it is on one. */
function focused(): Element | null {
  const el = document.activeElement
  return el && root.value?.contains(el) ? el : null
}

/** A button that went with what it did leaves the keyboard on Back, not on nothing. */
async function keepFocus(held: Element | null): Promise<void> {
  await nextTick()
  if (held && !held.isConnected) {
    root.value?.querySelector<HTMLElement>('[data-act="back"]')?.focus()
  }
}

// ---- The filter -----------------------------------------------------------------

/** The button pressed goes with the rows: the keyboard goes to what undoes it. */
async function show(page: string | null): Promise<void> {
  only.value = page
  void startOver()
  await nextTick()
  root.value?.querySelector<HTMLElement>(`[data-act="${page ? 'clear-filter' : 'back'}"]`)?.focus()
}

// ---- The list -------------------------------------------------------------------

const days = computed(() => {
  const out: { label: string; rows: HistoryRow[] }[] = []
  for (const row of rows.value) {
    const day = historyDay(row.at)
    const label =
      day === 'date'
        ? new Date(row.at).toLocaleDateString(locale.value, { dateStyle: 'medium' })
        : t(`memoryPane.history.${day}`)
    if (out[out.length - 1]?.label === label) out[out.length - 1].rows.push(row)
    else out.push({ label, rows: [row] })
  }
  return out
})

/** An added page has no earlier version, and what replaced a link none that can be written. */
const restorable = (row: HistoryRow): boolean => row.change !== 'added' && !row.link

const busy = computed(() => props.restore.running.value !== null)
function restoring(row: HistoryRow): boolean {
  const request = props.restore.running.value
  return request?.kind === 'page' && request.commit === row.commit && request.page === row.page
}

function restorePage(event: MouseEvent, row: HistoryRow): void {
  // A key is on the button it is on: only a pointer, `detail` above 0, is caught by moved rows.
  if (event.detail > 0 && Date.now() - movedAt < MOVED_MS) return
  const { commit, page, at } = row
  // The newest row of a page is a restore: pressing it undoes that, which is asked first.
  const undo = !!row.restored && rows.value.find((r) => r.page === page) === row
  void props.restore.run({ kind: 'page', scope: target(), commit, page, at, ...(undo && { undo }) })
}

const restoreName = (row: HistoryRow): string =>
  restoring(row)
    ? t('memoryPane.history.restoring')
    : t('memoryPane.history.restoreNamed', {
        page: row.page,
        when: historyWhen(row.at, locale.value, t)
      })

// ---- Where it stands ------------------------------------------------------------

const held = computed(() => status.value?.held ?? [])
/** History has the only copy of a held page, or of a folder that is gone. */
const unclearable = computed(() => !!status.value?.folderMissing || held.value.length > 0)
const heldText = computed(() => {
  const count = held.value.length
  const key = held.value.some((h) => h.why === 'emptied') ? 'heldMixed' : 'held'
  return t(`memoryPane.history.${key}`, { count }, count)
})

/** Accepts what the line says is held: the token is of the same read. */
function accept(): void {
  const token = status.value?.heldToken ?? ''
  void props.restore.run({ kind: 'accept', scope: target(), token })
}

/** Why nothing is being saved, when something is in the way. */
const trouble = computed(() => {
  const s = status.value
  if (!s) return ''
  if (s.notFollowed) {
    const { link, why } = s.notFollowed
    return t(`memoryPane.history.${why === 'unknown' ? 'notChecked' : 'notFollowed'}`, { link })
  }
  if (!s.lastFailure) return ''
  return t('memoryPane.history.saveFailed', { reason: whyNotSaved(s.lastFailure.message) })
})

/** The reasons of git, and of the system under it, that have words and a next step of their own. */
const REASONS: [string, RegExp][] = [
  ['noGit', /spawn git ENOENT/],
  ['diskFull', /no space left|ENOSPC|disk quota|EDQUOT/i],
  ['permission', /permission denied|insufficient permission|read-only file|EACCES|EPERM|EROFS/i],
  ['lock', /\.lock'?: File exists|another git process|cannot lock ref/i]
]
/** The folders of an absolute path, Unix or Windows: only the name after them is shown. */
const FOLDERS = /(?<![\w.~])(?:[A-Za-z]:)?[\\/](?:[^\\/'":\n]*[\\/])+/g

/** Why a save failed, without the command that failed or where its files are. */
function whyNotSaved(message: string): string {
  const known = REASONS.find(([, reason]) => reason.test(message))
  if (known) return t(`memoryPane.history.failedWhy.${known[0]}`)
  const line = message
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('Command failed:'))
    .pop()
  if (!line) return t('memoryPane.history.failedWhy.unknown')
  const plain = line.replace(/^(fatal|error|warning): /, '').replace(FOLDERS, '')
  return t('memoryPane.history.failedWhy.other', { line: plain.replace(/\.$/, '') })
}

const saved = computed(() => {
  const at = status.value?.lastSnapshotAt
  if (!at) return t('memoryPane.history.neverSaved')
  return t('memoryPane.history.lastSaved', { when: historyWhen(at, locale.value, t) })
})

const leftOut = computed(() => {
  const files = status.value?.leftOut ?? []
  if (!files.length) return ''
  const named = files.map((f) => `${f.path} (${t(`memoryPane.history.leftOutWhy.${f.why}`)})`)
  return t('memoryPane.history.leftOut', { files: named.join(', ') })
})
</script>

<template>
  <div ref="root" data-testid="memory-history" @click.capture="ignoreSecondClick">
    <button
      type="button"
      class="flex items-center rounded-xs text-text-3 hover:text-text"
      style="gap: 4px; height: 18px; margin-bottom: 8px; font-size: 11.5px"
      data-act="back"
      @click="emit('back')"
    >
      <ArrowLeft :size="12" :stroke-width="1.6" />
      {{ t('memoryPane.history.back') }}
    </button>

    <div class="flex flex-wrap items-center justify-between" style="gap: 6px">
      <h2 class="font-semibold text-text" style="font-size: 13px">
        {{ t('memoryPane.history.title') }}
      </h2>
      <div data-testid="history-scope">
        <SegmentedControl
          v-model="scope"
          size="sm"
          :aria-label="t('memoryPane.history.scope.label')"
          :options="[
            { value: 'project', label: t('memoryPane.history.scope.project') },
            { value: 'global', label: t('memoryPane.history.scope.global') }
          ]"
        />
      </div>
    </div>

    <div v-if="state === 'error'" style="margin-top: 8px">
      <p class="text-warning" style="font-size: 12px" role="alert">
        {{ t('memoryPane.history.error') }}
      </p>
      <MemoryRowButton data-act="try-again" style="margin-top: 6px" @click="startOver">
        {{ t('memoryPane.history.tryAgain') }}
      </MemoryRowButton>
    </div>
    <p v-else-if="!status" class="text-text-3" style="font-size: 12px; margin-top: 8px">
      {{ t('memoryPane.history.loading') }}
    </p>
    <p v-else-if="!status.enabled" class="text-text-3" style="font-size: 12px; margin-top: 12px">
      {{ t('memoryPane.history.off') }}
    </p>

    <template v-else>
      <div
        v-if="trouble || leftOut || !held.length"
        class="text-text-3 [overflow-wrap:anywhere]"
        style="font-size: 11px; line-height: 16px; margin-top: 4px"
        data-testid="history-state"
      >
        <p v-if="trouble" class="text-warning">
          {{ trouble }}
          <button
            type="button"
            class="whitespace-nowrap rounded-xs text-accent hover:underline"
            data-act="try-again"
            @click="load"
          >
            {{ t('memoryPane.history.tryAgain') }}
          </button>
        </p>
        <p v-else-if="!held.length">{{ saved }}</p>
        <p v-if="leftOut">{{ leftOut }}</p>
      </div>

      <div
        v-if="held.length"
        class="flex flex-wrap items-center rounded-sm border border-warning-line bg-warning-soft"
        style="gap: 6px 12px; padding: 7px 8px; margin-top: 8px"
        data-testid="history-held"
      >
        <span class="min-w-0 text-text-2" style="flex: 1 1 180px; font-size: 12px">{{
          heldText
        }}</span>
        <span class="ml-auto flex min-w-0 flex-wrap items-center justify-end" style="gap: 6px">
          <MemoryRowButton
            tone="accent"
            data-act="restore-all"
            :aria-disabled="busy || undefined"
            @click="restore.run({ kind: 'memory', scope: target() })"
          >
            {{ t('memoryPane.history.restoreAll') }}
          </MemoryRowButton>
          <MemoryRowButton
            data-act="accept-removal"
            :title="t('memoryPane.history.acceptRemovalHint')"
            :aria-disabled="busy || undefined"
            @click="accept"
          >
            {{ t('memoryPane.history.acceptRemoval', { count: held.length }, held.length) }}
          </MemoryRowButton>
        </span>
      </div>

      <div
        v-if="only"
        class="flex flex-wrap items-baseline text-text-3 [overflow-wrap:anywhere]"
        style="gap: 4px 8px; font-size: 11px; margin-top: 10px"
      >
        <span class="min-w-0">{{ t('memoryPane.history.filtered', { page: only }) }}</span>
        <button
          type="button"
          class="whitespace-nowrap rounded-xs text-accent hover:underline"
          data-act="clear-filter"
          @click="show(null)"
        >
          {{ t('memoryPane.history.clearFilter') }}
        </button>
      </div>

      <p v-if="state === 'loading'" class="text-text-3" style="font-size: 12px; margin-top: 12px">
        {{ t('memoryPane.history.loading') }}
      </p>
      <p v-else-if="!rows.length" class="text-text-3" style="font-size: 12px; margin-top: 12px">
        {{
          only ? t('memoryPane.history.filterEmpty', { page: only }) : t('memoryPane.history.empty')
        }}
      </p>

      <template v-for="day in days" :key="day.label">
        <h3 class="eyebrow text-text-4" style="margin: 12px 0 4px" data-testid="history-day">
          {{ day.label }}
        </h3>
        <ul class="flex flex-col" style="gap: 4px">
          <li
            v-for="row in day.rows"
            :key="`${row.commit}:${row.page}`"
            class="flex flex-wrap items-center rounded-sm border border-border"
            style="gap: 4px 8px; min-height: 32px; padding: 3px 8px"
            data-testid="history-row"
          >
            <span
              class="shrink-0 font-mono tabular-nums text-text-4"
              style="width: 38px; font-size: 10.5px"
              >{{ historyTime(row.at, locale) }}</span
            >
            {{ ' ' }}
            <span class="flex min-w-0 items-baseline" style="flex: 1 1 160px; gap: 6px">
              <button
                type="button"
                class="min-w-0 truncate rounded-xs text-left text-text hover:underline"
                style="font-size: 12px"
                :title="t('memoryPane.history.filter', { page: row.page })"
                data-act="filter"
                @click="show(row.page)"
              >
                {{ row.page }}
              </button>
              {{ ' ' }}
              <span class="shrink-0 text-text-4" style="font-size: 11px">{{
                t(`memoryPane.history.change.${row.restored ? 'restored' : row.change}`)
              }}</span>
              {{ ' ' }}
            </span>
            <!-- A row with nothing to restore holds the button's place, so no row differs. -->
            <MemoryRowButton
              class="ml-auto shrink-0"
              :class="{ invisible: !restorable(row) }"
              :data-act="restorable(row) ? 'restore' : undefined"
              :data-testid="restorable(row) ? undefined : 'history-restore-space'"
              :aria-hidden="restorable(row) ? undefined : true"
              :tabindex="restorable(row) ? undefined : -1"
              :aria-label="restorable(row) ? restoreName(row) : undefined"
              :aria-disabled="(restorable(row) && busy) || undefined"
              @click="restorable(row) && restorePage($event, row)"
            >
              <!-- Both labels share a cell, so the button keeps its width while it works. -->
              <span class="grid whitespace-nowrap">
                <span class="col-start-1 row-start-1" :class="{ invisible: restoring(row) }">{{
                  t('memoryPane.history.restore')
                }}</span>
                <span class="col-start-1 row-start-1" :class="{ invisible: !restoring(row) }">{{
                  t('memoryPane.history.restoring')
                }}</span>
              </span>
            </MemoryRowButton>
          </li>
        </ul>
      </template>

      <div v-if="next" style="margin-top: 8px">
        <MemoryRowButton data-act="more" :aria-disabled="reading || undefined" @click="more">
          {{ t('memoryPane.history.more') }}
        </MemoryRowButton>
        <p
          v-if="moreFailed"
          class="text-warning"
          style="font-size: 11px; margin-top: 4px"
          role="alert"
        >
          {{ t('memoryPane.history.error') }}
        </p>
      </div>
    </template>

    <Teleport v-if="foot && gitThere" :to="foot">
      <MemoryBackupFoot
        strip
        :restore="restore"
        :scope="target()"
        :blocked="unclearable"
        :waiting="!status"
      />
    </Teleport>
  </div>
</template>
