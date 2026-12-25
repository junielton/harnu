<script lang="ts">
import { ref, watch, type Ref } from 'vue'
import type { NeedsRow } from '../../../preload'
import { useAutomationsStore } from '../stores/automations'
import type { Translate } from '../lib/automations-view'

/** A row's question in the current locale; `n` also picks the plural form. */
export function questionOf(row: NeedsRow, t: Translate): string {
  const n = Number(row.text.params.n)
  return Number.isFinite(n) ? t(row.text.key, row.text.params, n) : t(row.text.key, row.text.params)
}

/**
 * The live region's text: each row that appears while the takeover is open, read out once. What
 * is there when the takeover opens is not news, and a row already announced is never read again
 * (a re-send or a re-order says nothing). The takeover renders it at its root, so the region stays
 * in the page whether or not the section, or the main screen, is drawn.
 */
export function useNeedsAnnouncer(t: Translate): Ref<string> {
  const store = useAutomationsStore()
  const announced = ref('')
  const occurrence = (row: NeedsRow): string => `${row.id}@${row.since}`
  let seen: Set<string> | null = null
  watch(
    () => [store.loaded, store.needs] as const,
    ([loaded, rows]) => {
      if (!loaded) return
      const keys = rows.map(occurrence)
      if (seen === null) {
        seen = new Set(keys)
        return
      }
      const known = seen
      const fresh = rows.filter((r) => !known.has(occurrence(r)))
      seen = new Set(keys)
      if (fresh.length > 0) announced.value = fresh.map((r) => questionOf(r, t)).join('. ')
    },
    { immediate: true }
  )
  return announced
}
</script>

<script setup lang="ts">
/**
 * Automations P4 S-5 — the Needs you section of the Automations takeover (design.md §6
 * "Automations (takeover)" → "Needs you", spec §Needs you, PRD §5.4).
 *
 * The first section, only when it has a row. One card; each row is dot 6 · avatar 24 · the
 * question over its source · the buttons, the one that solves it last and `soft`. At most 4 rows,
 * then "Show {n} more". **No dismiss, ever**: a row leaves when main says its cause is gone.
 *
 * Open and Review are the window's own (the automation's detail, the old watchdogs dialog the
 * takeover mounts); every other button asks main through `automations:needsAct`, Choose folder
 * after the folder picker. The live region that announces a new row is the takeover's
 * ({@link useNeedsAnnouncer}).
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useNow } from '@vueuse/core'
import { Hand, Terminal, Wrench } from '@lucide/vue'
import type { NeedsAction } from '../../../preload'
import { SUBJECT_HUE, sinceAgo, type Subject } from '../lib/automations-view'
import { useBotsStore } from '../stores/bots'
import { SUBJECT_ICON } from './AutomationRow.vue'
import { watchdogReviewRequested } from './WatchdogReviewDialog.vue'
import Button from './ui/Button.vue'

/** Rows shown before "Show {n} more" (design.md "Needs you"). */
const SHOWN = 4

const store = useAutomationsStore()
const bots = useBotsStore()
const { t } = useI18n()
const now = useNow({ interval: 60_000 })

const expanded = ref(false)
const shown = computed(() => (expanded.value ? store.needs : store.needs.slice(0, SHOWN)))
const hidden = computed(() => store.needs.length - shown.value.length)

const readOnlyTip = computed(() => (store.readOnly ? t('automations.readOnly') : undefined))

const question = (row: NeedsRow): string => questionOf(row, t as Translate)

/** Who, where, since when: the projects it stops and how long ago it began. */
function source(row: NeedsRow): string {
  if (row.kind === 'watchdogs') return t('automations.update.why')
  // A bot's suggestions stop nothing: only since when they wait.
  if (row.kind === 'proposals') return sinceAgo(row.since, now.value.getTime(), t as Translate)
  if (row.kind === 'unmigrated') return t('automations.needs.unmigratedWhy')
  // Automations P8: what to install, or why the sandbox does not start.
  if (row.note) return t(row.note.key, row.note.params)
  const n = new Set(row.subjects.flatMap((s) => s.folders)).size
  const ago = sinceAgo(row.since, now.value.getTime(), t as Translate)
  return t('automations.needs.source', { n, ago }, n)
}

/** The subject of the first automation the row stops; the watchdogs offer reads as upkeep. */
function subjectOf(row: NeedsRow): Subject {
  if (row.kind === 'proposals') return 'personal'
  const id = row.subjects[0]?.automationId
  return store.items.find((a) => a.id === id)?.subject ?? 'upkeep'
}

const LABEL: Record<NeedsAction, string> = {
  open: 'automations.needs.open',
  copyCommand: 'automations.needs.copyCommand',
  tryAgain: 'automations.needs.tryAgain',
  chooseFolder: 'automations.needs.chooseFolder',
  removeHere: 'automations.needs.removeHere',
  keep: 'automations.update.keep',
  review: 'automations.needs.review',
  showFile: 'automations.needs.showFile',
  removeUnmigrated: 'automations.needs.remove',
  runAll: 'automations.needs.runAll',
  onlyNewest: 'automations.needs.onlyNewest'
}

async function press(row: NeedsRow, action: NeedsAction): Promise<void> {
  if (store.readOnly) return
  if (action === 'open') {
    const id = row.subjects[0]?.automationId
    if (id) store.open('automation', id)
    return
  }
  if (action === 'review') {
    if (row.kind === 'proposals') {
      // `proposals:<bot id>`: the bot's screen, at its suggestions.
      const id = row.id.slice(row.id.indexOf(':') + 1)
      bots.reviewing = id
      store.open('bot', id)
      return
    }
    // The takeover mounts the dialog and opens it on this request (and on the Your move card's).
    watchdogReviewRequested.value = true
    return
  }
  await store.act(row.id, action)
}
</script>

<template>
  <section
    v-if="store.needs.length > 0"
    data-dsqa-part="section"
    data-section="needs"
    class="flex min-w-0 flex-col gap-2.5"
    :aria-label="$t('automations.needs.title')"
  >
    <div data-dsqa-part="section-header" class="flex h-6 min-w-0 items-center gap-2">
      <Hand :size="14" :stroke-width="1.7" class="flex-none text-text-3" aria-hidden="true" />
      <h2
        data-dsqa-part="section-name"
        class="text-[13px] leading-[18px] font-semibold whitespace-nowrap text-text"
      >
        {{ $t('automations.needs.title') }}
      </h2>
      <span data-dsqa-part="section-count" class="font-mono text-[11px] leading-4 text-text-3">{{
        store.needs.length
      }}</span>
    </div>
    <div
      data-dsqa-part="card"
      class="min-w-0 overflow-hidden rounded-[var(--radius-lg)] border border-border bg-sidebar"
    >
      <div
        v-for="row in shown"
        :key="row.id"
        data-dsqa-part="needs-row"
        :data-row-id="row.id"
        class="needs-row flex min-h-[52px] items-center gap-3 py-2 pr-3 pl-3.5 @max-[760px]:flex-wrap"
      >
        <span
          data-dsqa-part="state-dot"
          aria-hidden="true"
          class="state-dot size-1.5 flex-none rounded-full"
          :class="row.tone === 'red' ? 'bg-red' : 'anim-attention-blink bg-warning'"
        />
        <span
          data-dsqa-part="avatar"
          aria-hidden="true"
          class="needs-avatar flex size-6 flex-none items-center justify-center rounded-[var(--radius-sm)]"
          :class="`fh-${SUBJECT_HUE[subjectOf(row)]}`"
        >
          <component :is="SUBJECT_ICON[subjectOf(row)] ?? Wrench" :size="13" :stroke-width="1.7" />
        </span>
        <span class="needs-text flex min-w-0 flex-1 flex-col">
          <span
            data-dsqa-part="needs-question"
            class="truncate text-[12.5px] leading-[18px] font-medium text-text"
            :title="question(row)"
            >{{ question(row) }}</span
          >
          <span
            data-dsqa-part="needs-source"
            class="truncate text-[11px] leading-4 text-text-3"
            :title="source(row)"
            >{{ source(row) }}</span
          >
        </span>
        <div
          data-dsqa-part="needs-actions"
          class="flex flex-none items-center gap-1.5 @max-[760px]:ml-[54px]"
        >
          <Button
            v-for="(action, i) in row.actions"
            :key="action"
            :variant="i === row.actions.length - 1 ? 'soft' : 'ghost'"
            :data-variant="i === row.actions.length - 1 ? 'soft' : 'ghost'"
            size="xs"
            :data-action="action"
            :disabled="!!store.readOnly || store.acting.has(row.id)"
            :title="readOnlyTip"
            @click="press(row, action)"
          >
            <Terminal
              v-if="action === 'copyCommand'"
              :size="12"
              :stroke-width="1.7"
              aria-hidden="true"
            />{{ $t(LABEL[action]) }}
          </Button>
        </div>
      </div>
      <button
        v-if="hidden > 0"
        type="button"
        data-dsqa-part="needs-more"
        class="needs-more flex h-8 w-full items-center px-3.5 text-left text-[12px] text-text-3 transition-colors hover:text-text"
        @click="expanded = true"
      >
        {{ $t('automations.needs.more', { n: hidden }) }}
      </button>
    </div>
  </section>
</template>

<style scoped>
.needs-row + .needs-row,
.needs-row + .needs-more {
  border-top: 1px solid var(--color-border);
}
.needs-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
.state-dot {
  transition: background-color var(--dur-slow) var(--ease);
}
.needs-more:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
@container (max-width: 760px) {
  .needs-text {
    flex: 1 1 calc(100% - 60px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .state-dot {
    transition: none;
  }
}
</style>
