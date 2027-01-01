<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronRight } from '@lucide/vue'
import { useHelpersStore } from '../stores/helpers'
import { checkKey, type MemoryChecks } from '../composables/useMemoryChecks'
import { ignoreSecondClick } from '../composables/useMemoryRestore'
import MemoryRow from './MemoryRow.vue'
import MemoryRowButton from './MemoryRowButton.vue'
import type { CheckRow } from '../../../preload'

/**
 * The checks line of the Memory pane's "review" tab (memory safe store S-10, design.md §6 — Memory
 * pane): one line that counts the entries that need a look, the same height whatever it says, and
 * under it one row per thing to look at. Titles and paths are project text: only ever interpolated.
 */
const props = defineProps<{ folder: string; worktreePath: string; checks: MemoryChecks }>()
/** Open was pressed on a decision: the pane shows it in its own tab. */
const emit = defineEmits<{ decision: [id: string] }>()

const { t } = useI18n()
const helpers = useHelpersStore()

const rows = computed(() => props.checks.rows.value)
const open = ref(false)
/** An entry that Open did not find. */
const gone = ref(false)
watch(
  () => props.folder,
  () => {
    open.value = false
    gone.value = false
  }
)
let alive = true
onBeforeUnmount(() => (alive = false))

/** The line when there is nothing to press. */
const said = computed(() => {
  const status = props.checks.status.value
  return t(`memoryPane.checks.${status === 'ready' ? 'none' : status}`)
})
const listed = computed(() => props.checks.status.value === 'ready' && rows.value.length > 0)
const counted = computed(() =>
  t('memoryPane.checks.count', { count: props.checks.count.value }, props.checks.count.value)
)

/** What a row is: a date that cannot be read is not an end that has passed. */
const what = (row: CheckRow): string =>
  row.flag.kind === 'expired' && !row.expires ? 'badDate' : row.flag.kind
function titleOf(row: CheckRow): string {
  const typed = row.flag.kind === 'clash' && row.entries.some((e) => e.page !== 'decisions')
  return t(`memoryPane.checks.title.${typed ? 'clashEntries' : what(row)}`)
}

/** A path as written, with what would break or reorder its line made visible. */
const shownPath = (path: string): string =>
  path
    .replace(/[\n\r\u2028\u2029]/g, '⏎')
    .replace(/[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, '\uFFFD')

const root = ref<HTMLElement | null>(null)
const rowElements = (): HTMLElement[] => [
  ...(root.value?.querySelectorAll<HTMLElement>('[data-check]') ?? [])
]
const headElement = (): HTMLElement | null | undefined =>
  root.value?.querySelector<HTMLElement>('[data-act="checks"]')
const placeOf = (key: string): number => rows.value.findIndex((r) => checkKey(r) === key)
/** Whether the focus is the list's to move: in it, or lost. */
const focusIsOurs = (): boolean => {
  const held = document.activeElement
  return !held || held === document.body || !!root.value?.contains(held)
}

/** The row that moved up into the place of the one that left, else the head. */
async function dismiss(row: CheckRow): Promise<void> {
  const key = checkKey(row)
  const at = placeOf(key)
  gone.value = false
  const written = props.checks.dismiss(row)
  await nextTick()
  ;(rowElements()[at] ?? headElement() ?? root.value)?.focus()
  if ((await written) || !alive) return
  await nextTick()
  if (!focusIsOurs()) return
  const back = rowElements()[placeOf(key)]
  back?.focus()
  back?.scrollIntoView?.({ block: 'nearest' })
}

/** A held key repeats; one press dismisses one. */
function once(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
}

/** The entry of the row, the newer one of a clash; gone when its file no longer holds it. */
async function openEntry(row: CheckRow, entry: CheckRow['entries'][number]): Promise<void> {
  const folder = props.folder
  const key = checkKey(row)
  const at = placeOf(key)
  gone.value = false
  const res = await window.api.markdownRead(entry.file).catch(() => null)
  if (!alive || folder !== props.folder) return
  const stamped = new RegExp(`^(?:[ \\t]*> entry:[ \\t]*|id:[ \\t]*)['"]?${entry.id}`, 'm')
  // Only a read that says so: any other refusal is for the tab or the pane to explain.
  if (res && (res.ok ? !stamped.test(res.content) : res.code === 'not-found')) {
    gone.value = true
    // The row is leaving: the next one, else the head, as after Dismiss.
    const next = rowElements()[placeOf(key) < 0 ? at : at + 1]
    const target = focusIsOurs() ? (next ?? headElement() ?? root.value) : null
    target?.focus()
    await props.checks.load()
    await nextTick()
    // The head leaves with the last row: the line stays.
    if (target && !target.isConnected && document.activeElement === document.body)
      root.value?.focus()
    return
  }
  if (entry.page === 'decisions') emit('decision', entry.id)
  else helpers.addMarkdownHelper(props.worktreePath, entry.file, props.worktreePath)
}
</script>

<template>
  <div
    ref="root"
    class="no-default-ring outline-none"
    tabindex="-1"
    style="margin-top: 12px"
    data-testid="memory-checks-line"
  >
    <!-- One height, whatever it says: what is below does not move when the answer comes. -->
    <div class="flex items-center" style="height: 24px; gap: 8px">
      <button
        v-if="listed"
        type="button"
        data-act="checks"
        class="flex min-w-0 items-center rounded-xs text-left text-warning"
        style="gap: 6px; height: 24px; padding: 0 9px"
        :aria-expanded="open"
        :title="counted"
        @click="open = !open"
      >
        <ChevronRight
          :size="12"
          :stroke-width="1.6"
          class="shrink-0 transition-transform"
          :class="{ 'rotate-90': open }"
        />
        <span class="min-w-0 truncate" style="font-size: 12px">{{ counted }}</span>
      </button>
      <template v-else>
        <span
          class="min-w-0 truncate text-text-4"
          style="font-size: 11px; padding: 0 9px"
          :title="said"
          >{{ said }}</span
        >
        <button
          v-if="checks.status.value === 'failed'"
          type="button"
          data-act="checks-retry"
          class="shrink-0 whitespace-nowrap rounded-xs text-accent hover:underline"
          style="font-size: 11px"
          @click="checks.load()"
        >
          {{ $t('memoryPane.checks.retry') }}
        </button>
      </template>
    </div>
    <p
      v-if="checks.gitMissing.value"
      class="truncate text-text-4"
      style="height: 24px; line-height: 24px; font-size: 11px; padding: 0 9px"
      :title="$t('memoryPane.checks.noGit')"
      data-testid="memory-checks-nogit"
    >
      {{ $t('memoryPane.checks.noGit') }}
    </p>
    <p
      v-if="gone"
      role="status"
      class="text-warning"
      style="font-size: 12px; padding: 0 9px; margin-bottom: 4px"
    >
      {{ $t('memoryPane.checks.entryGone') }}
    </p>

    <template v-if="open && listed">
      <ul
        class="flex flex-col"
        style="gap: 4px; margin-top: 4px"
        @click.capture="ignoreSecondClick"
      >
        <MemoryRow
          v-for="row in rows"
          :key="checkKey(row)"
          :data-check="row.flag.entryId"
          :data-check-kind="row.flag.kind"
          tabindex="-1"
          :aria-label="titleOf(row)"
          :title="titleOf(row)"
          :kind="$t(`memoryPane.checks.chip.${what(row)}`)"
          tone="warning"
          :collapsible="false"
        >
          <!--
            A path that does not fit beside its title takes a line of its own. The dot is drawn in the
            gap before it, outside its box: on a line of its own that is left of the text, and clipped.
            The clip leaves room for a focus ring.
          -->
          <p
            v-for="(entry, i) in row.entries"
            :key="entry.id"
            class="flex min-w-0 items-baseline text-text-4"
            :class="
              row.path ? 'flex-wrap gap-x-3 [clip-path:inset(-4px_-4px_-4px_-3px)]' : 'gap-x-1'
            "
            style="font-size: 11px; margin-top: 3px"
          >
            <span v-if="row.flag.kind === 'clash'" class="shrink-0">{{
              $t(`memoryPane.checks.${i ? 'newer' : 'older'}`)
            }}</span>
            <button
              type="button"
              data-act="entry"
              class="min-w-0 max-w-full truncate rounded-xs text-left text-text-3 underline-offset-2 transition-colors hover:text-text hover:underline"
              :title="entry.title"
              @click="openEntry(row, entry)"
            >
              {{ entry.title }}
            </button>
            <span
              v-if="row.path"
              class="relative flex min-w-0 max-w-full before:absolute before:right-full before:w-3 before:text-center before:content-['·']"
            >
              <span class="min-w-0 truncate" :title="shownPath(row.path)">{{
                shownPath(row.path)
              }}</span>
            </span>
          </p>
          <p
            v-if="row.movedTo"
            class="truncate text-text-4"
            style="font-size: 11px; margin-top: 3px"
            :title="$t('memoryPane.checks.movedTo', { path: shownPath(row.movedTo) })"
          >
            {{ $t('memoryPane.checks.movedTo', { path: shownPath(row.movedTo) }) }}
          </p>
          <p
            v-if="row.flag.kind === 'expired'"
            class="text-text-4"
            style="font-size: 11px; margin-top: 3px"
          >
            {{
              row.expires
                ? $t('memoryPane.checks.expiredOn', { date: row.expires })
                : $t('memoryPane.checks.badDate')
            }}
          </p>
          <p
            v-if="checks.refused.value.has(checkKey(row))"
            role="alert"
            class="text-warning"
            style="font-size: 12px; margin-top: 4px"
          >
            {{ $t('memoryPane.checks.dismissFailed') }}
          </p>
          <div class="flex flex-wrap items-center" style="gap: 6px; margin-top: 6px">
            <MemoryRowButton data-act="open" @click="openEntry(row, row.entries.at(-1)!)">
              {{ $t('memoryPane.checks.open') }}
            </MemoryRowButton>
            <MemoryRowButton
              data-act="dismiss"
              :title="$t('memoryPane.checks.dismissHint')"
              @keydown="once"
              @click="dismiss(row)"
            >
              {{ $t('memoryPane.checks.dismiss') }}
            </MemoryRowButton>
          </div>
        </MemoryRow>
      </ul>
      <p class="text-text-4" style="font-size: 11px; margin-top: 4px; padding: 0 9px">
        {{ $t('memoryPane.checks.fixHint') }}
      </p>
    </template>
  </div>
</template>
