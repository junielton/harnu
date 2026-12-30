<script setup lang="ts">
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronRight } from '@lucide/vue'
import { useMemoryStore } from '../stores/memory'
import { useMemoryImportStore } from '../stores/memory-import'
import { useSessionsStore } from '../stores/sessions'
import Button from './ui/Button.vue'
import MemoryProposedLane from './MemoryProposedLane.vue'
import MemoryGlobalLane from './MemoryGlobalLane.vue'
import MemoryChecksLine from './MemoryChecksLine.vue'
import type { MemoryChecks } from '../composables/useMemoryChecks'

/**
 * The Memory pane's "review" tab (memory first use, design.md §6 — Memory pane): the consolidation
 * line, what waits for a yes, the checks line, then two folded lists. The rows and their answers
 * are the lanes'; this puts them in order and keeps the focus going from one to the next.
 */
/** `checks` is the pane's, which counts it on the tab; without it there is no checks line. */
const props = defineProps<{ folder: string; worktreePath: string; checks?: MemoryChecks }>()
/** `spent`: an answer left no row to go to, so the pane takes the focus on its body. */
const emit = defineEmits<{ spent: []; decision: [id: string] }>()

const { t, locale } = useI18n()
const memory = useMemoryStore()
const imports = useMemoryImportStore()
const sessions = useSessionsStore()

const lane = computed(() => memory.lane(props.folder))
/** Nothing is said to wait, or not to, about a log that cannot be read. */
const unreadable = computed(() => !!lane.value?.unreadable)
const waiting = computed(() => memory.waitingCount(props.folder))
const nothing = computed(
  () =>
    !!lane.value &&
    !unreadable.value &&
    !!memory.globalList &&
    !memory.globalFailed &&
    waiting.value === 0
)

// The consolidation line.
const view = computed(() => memory.consolidation(props.folder))
/** The switch belongs to the repository: a linked worktree's pane switches its main checkout. */
const checkout = computed(() => imports.checkoutOf(props.folder) ?? props.folder)
const failed = computed(() => sessions.consolidationFailed === checkout.value)

/** The reasons that name where they were found: a worktree, a folder or a file. */
const IN_FOLDER: Record<string, string> = {
  'digests-off': 'memoryPane.sweep.digestsOffIn',
  'other-provider': 'memoryPane.sweep.otherProviderIn',
  'settings-unreadable': 'memoryPane.sweep.settingsUnreadableIn',
  'transcripts-unreadable': 'memoryPane.sweep.transcriptsUnreadableIn',
  'digests-unreadable': 'memoryPane.injection.digestsUnreadable'
}

/** The last beat in words: what a tick did, how it ended, or why it did not run. */
const runText = computed<string>(() => {
  const report = view.value?.lastReport
  if (!report) return t('memoryPane.sweep.never')
  if ('skipped' in report) {
    return report.folder
      ? t(IN_FOLDER[report.skipped], { folder: report.folder, file: report.folder })
      : t(`memoryPane.sweep.skipped.${report.skipped}`)
  }
  const session = report.sessionId.slice(0, 8)
  if (report.status !== 'ok') return t(`memoryPane.sweep.${report.status}`, { session })
  const key = report.refused > 0 ? 'okRefused' : 'ok'
  return t(`memoryPane.sweep.${key}`, {
    session,
    proposed: report.proposed,
    applied: report.applied,
    parked: report.parked,
    refused: report.refused
  })
})

/** The sweep line: the last run, then the sessions left out of it for good, when there are any. */
const sweepText = computed<string>(() => {
  const left = view.value?.lastReport?.otherModel
  return left ? `${runText.value} · ${t('memoryPane.sweep.otherModel', left)}` : runText.value
})
const sweepAt = computed<string | undefined>(() => {
  const report = view.value?.lastReport
  return report ? new Date(report.at).toLocaleString(locale.value) : undefined
})

/** Whole days since the oldest digest still to consolidate, or null when none waits. */
const waitingDays = computed<number | null>(() => {
  const date = view.value?.oldestPending
  if (!date) return null
  const [y, m, d] = date.split('-').map(Number)
  const today = new Date()
  const from = Date.UTC(y, m - 1, d)
  const to = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.max(0, Math.round((to - from) / 86_400_000))
})

const root = ref<HTMLElement | null>(null)
/** The switch was pressed here: the button that replaces it takes the focus. */
let pressed = false

/** The folder menu's own disclosure; nothing is switched on before it is confirmed. */
function turnOn(): void {
  pressed = true
  sessions.consolidationFailed = null
  sessions.consolidationPrompt = checkout.value
}

function turnOff(): void {
  pressed = true
  void sessions.setMemoryConsolidation(checkout.value, false)
}

watch(
  () => view.value?.enabled,
  async (now, before) => {
    if (!pressed || before === undefined || now === before) return
    pressed = false
    await nextTick()
    const held = document.activeElement
    if (held && held !== document.body && !root.value?.contains(held)) return
    root.value?.querySelector<HTMLElement>('[data-act^="consolidation-"]')?.focus()
  }
)

// The lists. A page opened from one of them takes the place of everything else.
const viewing = ref<'waiting' | 'kept' | null>(null)
const open = reactive({ applied: false, shared: false })
type List = keyof typeof open
const counts = computed<Record<List, number>>(() => ({
  applied: lane.value?.applied.length ?? 0,
  shared: memory.globalList?.accepted.length ?? 0
}))
/** What could not be read has no list: nothing says it is empty. */
const lists = computed<List[]>(() => {
  const shown: List[] = []
  if (!unreadable.value) shown.push('applied')
  if (!memory.globalFailed) shown.push('shared')
  return shown
})

const waitingList = ref<HTMLElement | null>(null)
const keptLists = reactive<Record<List, HTMLElement | null>>({ applied: null, shared: null })

function showPage(which: 'waiting' | 'kept', shown: boolean): void {
  viewing.value = shown ? which : null
}

/** A folded list that has no row left gives the focus to its head, which only folds it. */
function focusHead(which: List): void {
  root.value?.querySelector<HTMLElement>(`[data-testid="memory-fold-${which}"]`)?.focus()
}

watch(
  () => props.folder,
  () => (viewing.value = null)
)
</script>

<template>
  <div ref="root">
    <!-- Shown whether or not the repository has memory files yet: the sweep is what writes them. -->
    <div
      v-if="view"
      v-show="!viewing"
      class="flex flex-wrap items-baseline justify-between rounded-sm border border-border bg-surface"
      style="gap: 6px 12px; padding: 7px 8px"
      data-testid="memory-sweep-line"
    >
      <!-- The refusal shares the sentence's cell, so what is below does not move. -->
      <span class="grid min-w-0 flex-1 text-text-2" style="flex-basis: 180px; font-size: 12px">
        <span
          class="col-start-1 row-start-1"
          :class="{ invisible: failed }"
          :aria-hidden="failed || undefined"
          :title="view.enabled ? sweepAt : undefined"
          >{{ view.enabled ? sweepText : t('memoryPane.review.off') }}</span
        >
        <span v-if="failed" role="alert" class="col-start-1 row-start-1 text-warning">{{
          t('memoryPane.review.turnFailed')
        }}</span>
      </span>
      <span class="ml-auto flex shrink-0 items-baseline" style="gap: 8px">
        <template v-if="view.enabled">
          <span
            v-if="waitingDays !== null"
            class="whitespace-nowrap tabular-nums text-text-4"
            style="font-size: 10.5px"
            data-testid="memory-sweep-waiting"
            >{{ t('memoryPane.sweep.waiting', waitingDays) }}</span
          >
          <button
            type="button"
            data-act="consolidation-off"
            class="whitespace-nowrap rounded-xs text-accent hover:underline"
            style="font-size: 11px"
            @click="turnOff"
          >
            {{ t('memoryPane.review.turnOff') }}
          </button>
        </template>
        <Button v-else size="xs" variant="ghost" data-act="consolidation-on" @click="turnOn">
          {{ t('memoryPane.review.turnOn') }}
        </Button>
      </span>
      <p
        v-if="view.rollupStuck"
        class="w-full break-words text-warning"
        style="font-size: 12px"
        data-testid="memory-rollup-stuck"
      >
        {{ t('memoryPane.sweep.rollupStuck', { path: view.rollupStuck }) }}
      </p>
    </div>

    <h3
      v-if="waiting"
      v-show="!viewing"
      class="text-eyebrow text-text-4"
      style="margin: 10px 0 4px"
    >
      {{ t('memoryPane.proposed.waiting') }}
    </h3>
    <div ref="waitingList" class="flex flex-col" style="gap: 4px">
      <MemoryProposedLane
        v-show="viewing !== 'kept'"
        part="waiting"
        :folder="folder"
        :list="waitingList"
        @view="showPage('waiting', $event)"
        @spent="emit('spent')"
      />
      <MemoryGlobalLane
        v-show="!viewing"
        part="waiting"
        :worktree-path="worktreePath"
        :list="waitingList"
        @spent="emit('spent')"
      />
    </div>
    <p
      v-if="nothing"
      v-show="!viewing"
      class="text-text-3"
      style="font-size: 12px; margin-top: 10px"
    >
      {{ t('memoryPane.review.nothing') }}
    </p>

    <MemoryChecksLine
      v-if="checks"
      v-show="!viewing"
      :folder="folder"
      :worktree-path="worktreePath"
      :checks="checks"
      @decision="emit('decision', $event)"
    />

    <div style="margin-top: 10px">
      <!-- A page takes the place of every list but the one it was opened from. -->
      <section
        v-for="which in lists"
        v-show="!viewing || (viewing === 'kept' && which === 'applied')"
        :key="which"
      >
        <button
          v-show="!viewing"
          type="button"
          class="flex w-full items-center rounded-xs text-left"
          style="gap: 6px; min-height: 24px; padding: 0 9px"
          :data-testid="`memory-fold-${which}`"
          :aria-expanded="open[which]"
          @click="open[which] = !open[which]"
        >
          <ChevronRight
            :size="12"
            :stroke-width="1.6"
            class="shrink-0 text-text-4 transition-transform"
            :class="{ 'rotate-90': open[which] }"
          />
          <span class="min-w-0 truncate text-text-2" style="font-size: 12px">{{
            t(which === 'applied' ? 'memoryPane.review.appliedHere' : 'memoryPane.review.shared')
          }}</span>
          <span class="shrink-0 tabular-nums text-text-4" style="font-size: 10.5px">{{
            counts[which]
          }}</span>
        </button>
        <div
          v-if="open[which]"
          :ref="(el) => (keptLists[which] = el as HTMLElement | null)"
          style="margin-bottom: 4px"
        >
          <p v-if="!counts[which]" class="text-text-4" style="font-size: 11px; padding-left: 27px">
            {{
              t(
                which === 'applied'
                  ? 'memoryPane.review.appliedEmpty'
                  : 'memoryPane.review.sharedEmpty'
              )
            }}
          </p>
          <MemoryProposedLane
            v-if="which === 'applied'"
            part="kept"
            :folder="folder"
            :list="keptLists.applied"
            @view="showPage('kept', $event)"
            @spent="focusHead('applied')"
          />
          <MemoryGlobalLane
            v-else
            part="kept"
            :worktree-path="worktreePath"
            :list="keptLists.shared"
            @spent="focusHead('shared')"
          />
        </div>
      </section>
    </div>
  </div>
</template>
