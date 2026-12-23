<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeft, ChevronRight, FileText, Undo2 } from '@lucide/vue'
import { useMemoryStore } from '../stores/memory'
import MarkdownRenderer from './MarkdownRenderer.vue'
import type { LaneRow } from '../../../preload'

/**
 * The lane of the Memory pane's "Proposed" tab (memory U3, design.md §6 — Memory pane): the
 * proposals that wait for the operator, then the applied ones they can still take back. A row's
 * text was written by a model from transcripts, so it is only ever interpolated: never markdown,
 * never HTML. The one rendered view is a page of the memory, opened on a click.
 */
const props = defineProps<{ folder: string }>()

const { t, te } = useI18n()
const memory = useMemoryStore()

type Section = 'parked' | 'applied'

const sections = computed<{ key: Section; rows: LaneRow[] }[]>(() => {
  const lane = memory.lane(props.folder)
  return [
    { key: 'parked' as const, rows: lane?.parked ?? [] },
    { key: 'applied' as const, rows: lane?.applied ?? [] }
  ].filter((s) => s.rows.length > 0)
})
/** The part of the log main cannot use: said in the lane's place, never "nothing waits". */
const unreadable = computed(() => memory.lane(props.folder)?.unreadable)
const empty = computed(
  () => memory.lane(props.folder) !== null && !unreadable.value && sections.value.length === 0
)
const ids = (): string[] => sections.value.flatMap((s) => s.rows.map((r) => r.id))

const root = ref<HTMLElement | null>(null)
const opened = ref<Set<string>>(new Set())
const editing = ref<{ id: string; title: string; body: string } | null>(null)
const notice = ref('')
const busy = ref(false)
const view = ref<{
  id: string
  opener: 'open' | 'evidence'
  title: string
  content: string
} | null>(null)

function load(): Promise<void[]> {
  return Promise.all([memory.loadLane(props.folder), memory.loadConsolidation(props.folder)])
}

let unsubscribe: (() => void) | undefined
onMounted(() => {
  void load()
  unsubscribe = window.api.onMemoryProposalsChanged?.(() => void load())
})
onUnmounted(() => unsubscribe?.())
watch(
  () => props.folder,
  () => {
    opened.value = new Set()
    editing.value = null
    view.value = null
    notice.value = ''
    void load()
  }
)

function toggle(id: string): void {
  const next = new Set(opened.value)
  if (!next.delete(id)) next.add(id)
  opened.value = next
}

function focusRow(id: string | undefined): void {
  void nextTick(() => {
    const el = id
      ? root.value?.querySelector<HTMLElement>(`[data-proposal="${id}"] [data-act="toggle"]`)
      : null
    ;(el ?? root.value)?.focus()
  })
}

/** Runs one action on a row, then puts the focus where the operator goes on from. */
async function answer(
  row: LaneRow,
  run: () => Promise<{ ok: boolean; code?: string; file?: string }>
): Promise<void> {
  if (busy.value) return
  busy.value = true
  const order = ids()
  const at = order.indexOf(row.id)
  // The rows after it first, then the ones before it, nearest first.
  const near = [...order.slice(at + 1), ...order.slice(0, at).reverse()]
  const res = await run().catch(() => ({ ok: false, code: 'FAILED', file: undefined }))
  await load()
  busy.value = false
  if (res.ok) {
    notice.value = ''
    // An edit under way on another row is the operator's: it stays.
    if (editing.value?.id === row.id) editing.value = null
    focusRow(near.find((id) => ids().includes(id)))
    return
  }
  const key = `memoryPane.proposed.refused.${res.code}`
  notice.value = res.file
    ? t('memoryPane.proposed.refused.FILE', { file: res.file })
    : t(te(key) ? key : 'memoryPane.proposed.refused.FAILED')
  focusRow(ids().includes(row.id) ? row.id : near.find((id) => ids().includes(id)))
}

function accept(row: LaneRow, keepBoth = false): Promise<void> {
  const edit = editing.value?.id === row.id ? editing.value : null
  return answer(row, () =>
    window.api.memoryProposalAccept({
      folder: props.folder,
      id: row.id,
      replaces: row.replaces?.id ?? null,
      ...(row.replaces?.seen !== undefined ? { seen: row.replaces.seen } : {}),
      ...(edit ? { edit: { title: edit.title, body: edit.body } } : {}),
      ...(keepBoth ? { keepBoth: true } : {})
    })
  )
}
const reject = (row: LaneRow): Promise<void> =>
  answer(row, () => window.api.memoryProposalReject(props.folder, row.id))
const revert = (row: LaneRow): Promise<void> =>
  answer(row, () => window.api.memoryProposalRevert(props.folder, row.id))

/** A button that changes what its row shows is gone with it: the focus has to be put somewhere. */
function focusIn(id: string, selector: string): void {
  void nextTick(() =>
    root.value?.querySelector<HTMLElement>(`[data-proposal="${id}"] ${selector}`)?.focus()
  )
}

function edit(row: LaneRow): void {
  editing.value = { id: row.id, title: row.title, body: row.body }
  opened.value = new Set([...opened.value, row.id])
  focusIn(row.id, 'input')
}

function cancel(row: LaneRow): void {
  editing.value = null
  focusIn(row.id, '[data-act="edit"]')
}

const nameOf = (digest: string): string => digest.slice(digest.indexOf('/') + 1)

async function openPage(
  row: LaneRow,
  opener: 'open' | 'evidence',
  page: string,
  title: string
): Promise<void> {
  const res = await window.api.memoryPageRead(props.folder, page).catch(() => null)
  if (!res?.ok) {
    notice.value = t('memoryPane.proposed.pageGone')
    return
  }
  notice.value = ''
  view.value = {
    id: row.id,
    opener,
    title,
    content: res.content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '')
  }
  void nextTick(() => root.value?.querySelector<HTMLElement>('[data-act="back"]')?.focus())
}

function back(): void {
  const was = view.value
  view.value = null
  if (was) focusIn(was.id, `[data-act="${was.opener}"]`)
}

const replacesKey = (section: Section, row: LaneRow): string =>
  section === 'applied' ? 'replaces' : row.weak ? 'mayReplace' : 'wouldReplace'

/** A title and a text as the main process compares them when it looks for a duplicate. */
const plainTitle = (title: string): string =>
  title
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\p{P}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
const plainBody = (body: string): string =>
  body
    .split(/\r\n?|\n/)
    .filter((line) => !/^\s*> (?:provenance|entry):/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()

/** An edit of a duplicate that is no longer the same page, so that accept writes it. */
function differs(row: LaneRow): boolean {
  const edited = editing.value?.id === row.id ? editing.value : null
  return (
    !!edited &&
    (plainTitle(edited.title) !== plainTitle(row.title) ||
      plainBody(edited.body) !== plainBody(row.body))
  )
}

/** What the buttons of a parked row will do. */
function effectOf(row: LaneRow): string {
  // A duplicate says one thing at a time, and this one takes the place of "edit it first".
  if (row.duplicate) return differs(row) ? t('memoryPane.proposed.effect.beside') : ''
  // A line of `decisions.md` is marked, not retired: it stays in its file.
  const entry = row.replaces?.entry ? 'Entry' : ''
  if (row.weak) return t(`memoryPane.proposed.effect.weak${entry}`)
  return t(`memoryPane.proposed.effect.${row.replaces ? `acceptReplacing${entry}` : 'accept'}`)
}
const reasonText = (reason: string): string => t(`memoryPane.proposed.reason.${reason}`)

/** Why a parked row waits and, for a weak match under another reason, why it is weak too. */
function whyOf(row: LaneRow): string {
  if (row.duplicate) return differs(row) ? '' : t('memoryPane.proposed.duplicate')
  const reason = row.reason ?? 'approval-on'
  // Judged days later, the page a reason speaks about may no longer be there.
  const gone = !row.replaces && (reason === 'weak-match' || reason === 'supersedes-human-or-agent')
  if (gone) return t('memoryPane.proposed.targetGone')
  return row.weak && reason !== 'weak-match'
    ? `${reasonText(reason)} ${reasonText('weak-match')}`
    : reasonText(reason)
}

const canAccept = (row: LaneRow): boolean => !row.duplicate || editing.value?.id === row.id
</script>

<template>
  <div ref="root" class="outline-none" tabindex="-1" style="margin-top: 10px">
    <p v-if="notice" role="status" class="text-warning" style="font-size: 12px; margin-bottom: 8px">
      {{ notice }}
    </p>

    <div v-if="view" data-testid="memory-page-view">
      <button
        type="button"
        data-act="back"
        class="flex items-center rounded-xs text-text-3 transition-colors hover:text-text"
        style="gap: 4px; font-size: 11.5px; margin-bottom: 8px"
        @click="back"
      >
        <ArrowLeft :size="12" :stroke-width="1.6" />
        {{ $t('memoryPane.proposed.back') }}
      </button>
      <div
        class="text-text [overflow-wrap:anywhere]"
        style="font-size: 13px; font-weight: 600; margin-bottom: 8px"
      >
        {{ view.title }}
      </div>
      <MarkdownRenderer :source="view.content" />
    </div>

    <template v-else>
      <p
        v-if="unreadable"
        class="text-warning [overflow-wrap:anywhere]"
        style="font-size: 12px; line-height: 1.45"
      >
        {{ $t('memoryPane.proposed.unreadable', { file: unreadable }) }}
      </p>
      <p v-if="empty" class="text-text-3" style="font-size: 12px">
        {{ $t('memoryPane.proposed.empty') }}
      </p>
      <section v-for="section in sections" :key="section.key" style="margin-bottom: 10px">
        <h3 class="text-eyebrow text-text-4" style="margin-bottom: 4px">
          {{ $t(`memoryPane.proposed.${section.key === 'parked' ? 'waiting' : 'applied'}`) }}
        </h3>
        <ul style="display: flex; flex-direction: column; gap: 4px">
          <li
            v-for="row in section.rows"
            :key="row.id"
            :data-proposal="row.id"
            class="rounded-sm border border-border"
            style="padding: 7px 8px"
          >
            <div class="flex items-center" style="gap: 8px">
              <button
                type="button"
                data-act="toggle"
                class="flex min-w-0 flex-1 items-center rounded-xs text-left"
                style="gap: 6px"
                :aria-expanded="opened.has(row.id)"
                :title="row.title"
                @click="toggle(row.id)"
              >
                <ChevronRight
                  :size="12"
                  :stroke-width="1.6"
                  class="shrink-0 text-text-4 transition-transform"
                  :class="{ 'rotate-90': opened.has(row.id) }"
                />
                <span class="min-w-0 flex-1 truncate text-text" style="font-size: 12px">{{
                  row.title
                }}</span>
                <span
                  class="shrink-0 rounded-xs border border-border bg-surface px-1.5 py-px text-eyebrow text-text-3"
                  >{{ $t(`memoryPane.proposed.kind.${row.kind}`) }}</span
                >
              </button>
              <span v-if="section.key === 'applied'" class="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-act="open"
                  class="flex size-4 items-center justify-center rounded-xs text-text-3 transition-colors hover:text-text"
                  :title="$t('memoryPane.proposed.openPage')"
                  :aria-label="$t('memoryPane.proposed.openPage')"
                  @click="openPage(row, 'open', row.page!, row.title)"
                >
                  <FileText :size="12" :stroke-width="1.6" />
                </button>
                <button
                  v-if="!row.replacedBy"
                  type="button"
                  data-act="revert"
                  class="flex size-4 items-center justify-center rounded-xs text-text-3 transition-colors hover:text-red"
                  :title="$t('memoryPane.proposed.revert')"
                  :aria-label="$t('memoryPane.proposed.revert')"
                  :disabled="busy"
                  @click="revert(row)"
                >
                  <Undo2 :size="12" :stroke-width="1.6" />
                </button>
                <span v-else class="size-4" />
              </span>
            </div>

            <div style="padding-left: 18px">
              <p
                v-if="row.replaces"
                class="text-text-4 [overflow-wrap:anywhere]"
                style="font-size: 11px; margin-top: 3px"
              >
                {{
                  $t(`memoryPane.proposed.${replacesKey(section.key, row)}`, {
                    title: row.replaces.title
                  })
                }}
              </p>
              <p
                v-if="row.replacedBy"
                class="text-text-4 [overflow-wrap:anywhere]"
                style="font-size: 11px; margin-top: 3px"
              >
                {{ $t('memoryPane.proposed.replacedBy', { title: row.replacedBy.title }) }}
              </p>
              <p
                v-if="section.key === 'parked'"
                class="text-text-3"
                style="font-size: 11.5px; line-height: 1.45; margin-top: 4px"
              >
                {{ whyOf(row) }} {{ effectOf(row) }}
              </p>

              <div
                v-if="editing?.id === row.id"
                class="flex flex-col"
                style="gap: 6px; margin-top: 6px"
              >
                <input
                  v-model="editing.title"
                  class="w-full rounded-sm border border-border bg-bg text-text"
                  style="font-size: 12px; padding: 4px 6px"
                  :aria-label="$t('memoryPane.proposed.titleLabel')"
                />
                <textarea
                  v-model="editing.body"
                  rows="5"
                  class="w-full resize-y rounded-sm border border-border bg-bg text-text-2"
                  style="font-size: 11.5px; line-height: 1.45; padding: 4px 6px"
                  :aria-label="$t('memoryPane.proposed.bodyLabel')"
                />
              </div>

              <template v-if="opened.has(row.id)">
                <p
                  v-if="editing?.id !== row.id"
                  class="whitespace-pre-wrap text-text-2 [overflow-wrap:anywhere]"
                  style="font-size: 11.5px; line-height: 1.5; margin-top: 6px"
                  v-text="row.body"
                />
                <button
                  v-if="!row.digestMissing"
                  type="button"
                  data-act="evidence"
                  class="rounded-xs text-left text-text-3 underline-offset-2 transition-colors hover:text-text hover:underline"
                  style="font-size: 11px; margin-top: 4px"
                  @click="openPage(row, 'evidence', row.digest, nameOf(row.digest))"
                >
                  {{ $t('memoryPane.proposed.source', { name: nameOf(row.digest) }) }}
                </button>
                <p v-else class="text-text-4" style="font-size: 11px; margin-top: 4px">
                  {{ $t('memoryPane.proposed.source', { name: nameOf(row.digest) }) }} ·
                  {{ $t('memoryPane.proposed.digestMissing') }}
                </p>
              </template>

              <div
                v-if="section.key === 'parked'"
                class="flex flex-wrap items-center"
                style="gap: 6px; margin-top: 6px"
              >
                <template v-if="canAccept(row)">
                  <template v-if="row.weak">
                    <button
                      type="button"
                      data-act="replace"
                      class="rounded-sm bg-accent text-accent-ink transition hover:opacity-90"
                      style="font-size: 11.5px; padding: 3px 8px"
                      :disabled="busy"
                      @click="accept(row)"
                    >
                      {{ $t('memoryPane.proposed.replace') }}
                    </button>
                    <button
                      type="button"
                      data-act="keep-both"
                      class="rounded-sm border border-border text-text-2 transition hover:bg-surface-2 hover:text-text"
                      style="font-size: 11.5px; padding: 2px 8px"
                      :disabled="busy"
                      @click="accept(row, true)"
                    >
                      {{ $t('memoryPane.proposed.keepBoth') }}
                    </button>
                  </template>
                  <button
                    v-else
                    type="button"
                    data-act="accept"
                    class="rounded-sm bg-accent text-accent-ink transition hover:opacity-90"
                    style="font-size: 11.5px; padding: 3px 8px"
                    :disabled="busy"
                    @click="accept(row)"
                  >
                    {{ $t('memoryPane.proposed.accept') }}
                  </button>
                </template>
                <button
                  v-if="editing?.id !== row.id"
                  type="button"
                  data-act="edit"
                  class="rounded-sm border border-border text-text-2 transition hover:bg-surface-2 hover:text-text"
                  style="font-size: 11.5px; padding: 2px 8px"
                  @click="edit(row)"
                >
                  {{ $t('memoryPane.proposed.edit') }}
                </button>
                <button
                  v-else
                  type="button"
                  data-act="cancel"
                  class="rounded-sm border border-border text-text-2 transition hover:bg-surface-2 hover:text-text"
                  style="font-size: 11.5px; padding: 2px 8px"
                  @click="cancel(row)"
                >
                  {{ $t('memoryPane.proposed.cancel') }}
                </button>
                <button
                  type="button"
                  data-act="reject"
                  class="rounded-sm border border-border text-red transition hover:bg-red-soft"
                  style="font-size: 11.5px; padding: 2px 8px"
                  :disabled="busy"
                  @click="reject(row)"
                >
                  {{ $t('memoryPane.proposed.reject') }}
                </button>
              </div>
            </div>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
