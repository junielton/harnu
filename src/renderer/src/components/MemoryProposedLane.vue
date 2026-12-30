<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ArrowLeft, FileText, Undo2 } from '@lucide/vue'
import { useMemoryStore } from '../stores/memory'
import MarkdownRenderer from './MarkdownRenderer.vue'
import MemoryRow from './MemoryRow.vue'
import MemoryRowBody from './MemoryRowBody.vue'
import MemoryRowButton from './MemoryRowButton.vue'
import MemoryRowCell from './MemoryRowCell.vue'
import type { LaneRow } from '../../../preload'
import { comparedBody, normalizedTitle } from '../../../shared/memory-duplicate'

/**
 * This project's proposals in the "review" tab (memory U3, design.md §6 — Memory pane): either the
 * ones that wait for the operator or the applied ones they can still take back. A row's text was
 * written by a model from transcripts, so it is only ever interpolated: never markdown, never HTML.
 * The one rendered view is a page of the memory, opened on a click.
 */
const props = defineProps<{
  folder: string
  part: 'waiting' | 'kept'
  /** The element that holds the whole list this lane is a part of: where the focus goes on. */
  list?: HTMLElement | null
}>()
const emit = defineEmits<{
  /** A row was answered and the list has none left to go to. */
  spent: []
  /** A page is shown in the place of the rows, or no longer is. */
  view: [shown: boolean]
}>()

const { t, te } = useI18n()
const memory = useMemoryStore()

type Section = 'parked' | 'applied'

const section = computed<Section>(() => (props.part === 'waiting' ? 'parked' : 'applied'))
const rows = computed<LaneRow[]>(() => memory.lane(props.folder)?.[section.value] ?? [])
/** The part of the log main cannot use: said in the lane's place, never "nothing waits". */
const unreadable = computed(() =>
  props.part === 'waiting' ? memory.lane(props.folder)?.unreadable : undefined
)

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
// The waiting half is always in the tab: it reads, and follows the changes, for both.
onMounted(() => {
  if (props.part === 'kept') return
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

/** The rows of the whole list, this lane's and any other's, as they stand on screen. */
function listed(): HTMLElement[] {
  const all = (props.list ?? root.value)?.querySelectorAll<HTMLElement>('[data-proposal]')
  return [...(all ?? [])]
}
const ids = (): string[] => listed().map((el) => el.dataset.proposal!)

/** The row's toggle, or the row itself where it has none: never a button that answers. */
function focusRow(id: string | undefined): void {
  void nextTick(() => {
    const row = id ? listed().find((el) => el.dataset.proposal === id) : undefined
    if (!row) return emit('spent')
    ;(row.querySelector<HTMLElement>('button[data-act="toggle"]') ?? row).focus()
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
  await nextTick()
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

watch(
  () => view.value !== null,
  (shown) => emit('view', shown)
)
// A lane that goes while it shows a page gives the others back.
onBeforeUnmount(() => view.value && emit('view', false))

function back(): void {
  const was = view.value
  view.value = null
  if (was) focusIn(was.id, `[data-act="${was.opener}"]`)
}

const replacesKey = (section: Section, row: LaneRow): string =>
  section === 'applied' ? 'replaces' : row.weak ? 'mayReplace' : 'wouldReplace'

/** An edit of a duplicate that is no longer the same page, so that accept writes it. */
function differs(row: LaneRow): boolean {
  const edited = editing.value?.id === row.id ? editing.value : null
  // The two rules of a duplicate, which leave out what nobody sees, as an accept does.
  return (
    !!edited &&
    (normalizedTitle(edited.title) !== normalizedTitle(row.title) ||
      comparedBody(edited.body) !== comparedBody(row.body))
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
  <div ref="root" class="outline-none empty:hidden" tabindex="-1">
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
      <ul v-if="rows.length" style="display: flex; flex-direction: column; gap: 4px">
        <MemoryRow
          v-for="row in rows"
          :key="row.id"
          :data-proposal="row.id"
          :title="row.title"
          :kind="$t(`memoryPane.proposed.kind.${row.kind}`)"
          :open="opened.has(row.id)"
          @toggle="toggle(row.id)"
        >
          <template v-if="section === 'applied'" #cells>
            <MemoryRowCell
              data-act="open"
              :label="$t('memoryPane.proposed.openPage')"
              @click="openPage(row, 'open', row.page!, row.title)"
            >
              <FileText :size="12" :stroke-width="1.6" />
            </MemoryRowCell>
            <MemoryRowCell
              v-if="!row.replacedBy"
              data-act="revert"
              danger
              :label="$t('memoryPane.proposed.revert')"
              :disabled="busy"
              @click="revert(row)"
            >
              <Undo2 :size="12" :stroke-width="1.6" />
            </MemoryRowCell>
            <span v-else class="size-4" />
          </template>

          <p
            v-if="section === 'parked'"
            class="text-text-4"
            style="font-size: 11px; margin-top: 3px"
          >
            {{ $t('memoryPane.review.thisProject') }}
          </p>
          <p
            v-if="row.replaces"
            class="text-text-4 [overflow-wrap:anywhere]"
            style="font-size: 11px; margin-top: 3px"
          >
            {{
              $t(`memoryPane.proposed.${replacesKey(section, row)}`, {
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
            v-if="section === 'parked'"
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
            <MemoryRowBody v-if="editing?.id !== row.id" :text="row.body" />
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
            v-if="section === 'parked'"
            class="flex flex-wrap items-center"
            style="gap: 6px; margin-top: 6px"
          >
            <template v-if="canAccept(row)">
              <template v-if="row.weak">
                <MemoryRowButton
                  data-act="replace"
                  tone="accent"
                  :disabled="busy"
                  @click="accept(row)"
                >
                  {{ $t('memoryPane.proposed.replace') }}
                </MemoryRowButton>
                <MemoryRowButton data-act="keep-both" :disabled="busy" @click="accept(row, true)">
                  {{ $t('memoryPane.proposed.keepBoth') }}
                </MemoryRowButton>
              </template>
              <MemoryRowButton
                v-else
                data-act="accept"
                tone="accent"
                :disabled="busy"
                @click="accept(row)"
              >
                {{ $t('memoryPane.proposed.accept') }}
              </MemoryRowButton>
            </template>
            <MemoryRowButton v-if="editing?.id !== row.id" data-act="edit" @click="edit(row)">
              {{ $t('memoryPane.proposed.edit') }}
            </MemoryRowButton>
            <MemoryRowButton v-else data-act="cancel" @click="cancel(row)">
              {{ $t('memoryPane.proposed.cancel') }}
            </MemoryRowButton>
            <MemoryRowButton data-act="reject" tone="danger" :disabled="busy" @click="reject(row)">
              {{ $t('memoryPane.proposed.reject') }}
            </MemoryRowButton>
          </div>
        </MemoryRow>
      </ul>
    </template>
  </div>
</template>
