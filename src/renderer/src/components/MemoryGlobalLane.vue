<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Archive, FileText } from '@lucide/vue'
import { useHelpersStore } from '../stores/helpers'
import { useUiStore } from '../stores/ui'
import { useMemoryStore } from '../stores/memory'
import MemoryRow from './MemoryRow.vue'
import MemoryRowBody from './MemoryRowBody.vue'
import MemoryRowButton from './MemoryRowButton.vue'
import MemoryRowCell from './MemoryRowCell.vue'
import type { GlobalList } from '../stores/memory'

/**
 * The lessons for every project in the "review" tab (memory U4, design.md §6 — Memory pane): either
 * what waits for the operator before it reaches every project, or what already did. A row's text was
 * written in one project by a model, so it is only ever interpolated.
 */
const props = defineProps<{
  worktreePath: string
  part: 'waiting' | 'kept'
  /** The element that holds the whole list this lane is a part of: where the focus goes on. */
  list?: HTMLElement | null
}>()
const emit = defineEmits<{
  /** A row was answered and the list has none left to go to. */
  spent: []
}>()

type Refusal = { ok: false; error: string; kinds?: string[]; where?: string[] }
type Answer = { ok: true } | Refusal

const { t, te } = useI18n()
const helpers = useHelpersStore()
const ui = useUiStore()
const memory = useMemoryStore()

const listed = computed(() => memory.globalList)
const pending = computed(() => (props.part === 'waiting' ? (listed.value?.pending ?? []) : []))
const accepted = computed(() => (props.part === 'kept' ? (listed.value?.accepted ?? []) : []))
/** What the last answer left to say, and the row it is about; no row once the row is gone. */
const said = ref<{ key: string | null; text: string } | null>(null)
const busy = ref(false)
const root = ref<HTMLElement | null>(null)

const keys = (): string[] => [
  ...(listed.value?.pending.map((p) => p.id) ?? []),
  ...(listed.value?.accepted.map((a) => a.page) ?? [])
]

const load = (): Promise<void> => memory.loadGlobal()

let unsubscribe: (() => void) | undefined
// The waiting half is always in the tab: it reads, and follows the changes, for both.
onMounted(() => {
  if (props.part === 'kept') return
  void load()
  unsubscribe = window.api.onMemoryGlobalChanged?.(() => void load())
})
onUnmounted(() => unsubscribe?.())

/** A file of the global memory as the operator knows it: from `~`. */
const fromHome = (file: string): string => {
  const inside = file.split(/[\\/]\.harnu[\\/]global[\\/]/)[1]
  return inside ? `~/.harnu/global/${inside.replace(/\\/g, '/')}` : file
}

const originOf = (label: string): string =>
  label === 'another repo' ? t('memoryPane.global.anotherRepo') : label

function refusalText(res: Omit<Refusal, 'ok'>): string {
  const key = `memoryPane.global.refused.${res.error}`
  const listOf = (scope: string, values: string[] = []): string =>
    values.map((v) => t(`memoryPane.global.${scope}.${v}`)).join(', ')
  return t(te(key) ? key : 'memoryPane.global.refused.FAILED', {
    kinds: listOf('privacyKind', res.kinds),
    where: listOf('privacyField', res.where)
  })
}

/** The rows of the whole list, this lane's and any other's, as they stand on screen. */
function rowsShown(): HTMLElement[] {
  const all = (props.list ?? root.value)?.querySelectorAll<HTMLElement>('[data-proposal]')
  return [...(all ?? [])]
}

/**
 * The next row itself, never one of its buttons: a key still held down would answer it. A row of
 * this project's has a toggle that only folds it, so the focus goes there.
 */
function focusAfter(key: string | undefined): void {
  void nextTick(() => {
    const row = key ? rowsShown().find((el) => el.dataset.proposal === key) : undefined
    if (!row) return emit('spent')
    ;(row.querySelector<HTMLElement>('button[data-act="toggle"]') ?? row).focus()
  })
}

/** Says `text` in the row it is about, and brings it into view if the list is scrolled. */
function sayInRow(key: string, text: string): void {
  said.value = { key, text }
  focusAfter(key)
  void nextTick(() =>
    root.value?.querySelector('[data-testid="memory-row-said"]')?.scrollIntoView?.({
      block: 'nearest'
    })
  )
}

/** Runs one action on a row, says what happened, then puts the focus where the operator goes on. */
async function answer<T extends Answer>(
  key: string,
  run: () => Promise<T>,
  toast: (res: Extract<T, { ok: true }>) => { title: string; file: string; left?: string }
): Promise<void> {
  if (busy.value) return
  busy.value = true
  said.value = null
  // The next row of the same list, else the one before it.
  const order = rowsShown().map((el) => el.dataset.proposal!)
  const at = order.indexOf(key)
  const near = [...order.slice(at + 1), ...order.slice(0, at).reverse()]
  const res = await run().catch(() => null)
  await load()
  busy.value = false
  await nextTick()
  const still = keys()
  const shown = rowsShown().map((el) => el.dataset.proposal!)
  const next = near.find((k) => shown.includes(k))
  if (res?.ok) {
    const { title, file, left } = toast(res as Extract<T, { ok: true }>)
    ui.pushToast({ kind: 'success', title, description: fromHome(file) })
    if (left && still.includes(key)) sayInRow(key, left)
    else focusAfter(next)
    return
  }
  const text = refusalText(res ?? { error: 'FAILED' })
  if (still.includes(key)) return sayInRow(key, text)
  said.value = { key: null, text }
  focusAfter(next)
}

const accept = ({ id, version }: GlobalList['pending'][number]): Promise<void> =>
  answer(
    id,
    () => window.api.memoryGlobalAccept(id, version),
    (res) => ({
      title: t('memoryPane.global.toast.accepted'),
      file: `~/.harnu/global/${res.data.page.slice('global/'.length)}.md`,
      ...(res.data.uncleared ? { left: t('memoryPane.global.uncleared') } : {})
    })
  )
const reject = (id: string): Promise<void> =>
  answer(
    id,
    () => window.api.memoryGlobalReject(id),
    (res) => ({ title: t('memoryPane.global.toast.rejected'), file: res.data.file })
  )
const retire = (page: string): Promise<void> =>
  answer(
    page,
    () => window.api.memoryGlobalRetire(page),
    (res) => ({ title: t('memoryPane.global.toast.retired'), file: res.data.file })
  )

/** A held key repeats; one answer is one press. */
function once(event: KeyboardEvent): void {
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
}

function openPage(file: string): void {
  helpers.addMarkdownHelper(props.worktreePath, file, props.worktreePath)
}

/** Where an accepted proposal would live: the id every other project reads it by. */
const pageOf = (kind: string, slug: string): string =>
  `global/${kind === 'rule' ? 'rules' : 'gotchas'}/${slug}`
</script>

<template>
  <div ref="root" class="outline-none empty:hidden" tabindex="-1">
    <p
      v-if="said && !said.key"
      role="status"
      class="text-warning"
      style="font-size: 12px; margin-bottom: 8px"
    >
      {{ said.text }}
    </p>
    <p
      v-if="part === 'waiting' && memory.globalFailed"
      class="text-warning"
      style="font-size: 12px"
    >
      {{ $t('memoryPane.global.unreadable') }}
    </p>

    <ul v-if="pending.length" style="display: flex; flex-direction: column; gap: 4px">
      <MemoryRow
        v-for="row in pending"
        :key="row.id"
        :data-proposal="row.id"
        tabindex="-1"
        :aria-label="row.title"
        :title="row.title"
        :kind="$t(`memoryPane.proposed.kind.${row.kind}`)"
        :collapsible="false"
      >
        <p class="text-text-4 [overflow-wrap:anywhere]" style="font-size: 11px; margin-top: 3px">
          {{
            $t('memoryPane.review.everyProject', {
              folder: originOf(row.originLabel),
              page: pageOf(row.kind, row.slug)
            })
          }}
        </p>
        <p
          v-if="row.note"
          class="text-text-3 [overflow-wrap:anywhere]"
          style="font-size: 11.5px; line-height: 1.45; margin-top: 4px"
        >
          {{ $t('memoryPane.global.note', { note: row.note }) }}
        </p>
        <p
          v-if="row.tainted"
          class="text-warning"
          style="font-size: 11.5px; line-height: 1.45; margin-top: 4px"
        >
          {{ $t('memoryPane.proposed.reason.tainted') }}
        </p>
        <MemoryRowBody :text="row.body" />
        <div class="flex flex-wrap items-center" style="gap: 6px; margin-top: 6px">
          <MemoryRowButton
            data-act="accept"
            tone="accent"
            :aria-disabled="busy || undefined"
            @keydown="once"
            @click="accept(row)"
          >
            {{ $t('memoryPane.global.accept') }}
          </MemoryRowButton>
          <MemoryRowButton
            data-act="reject"
            tone="danger"
            :aria-disabled="busy || undefined"
            @keydown="once"
            @click="reject(row.id)"
          >
            {{ $t('memoryPane.global.reject') }}
          </MemoryRowButton>
        </div>
        <p
          v-if="said?.key === row.id"
          role="alert"
          data-testid="memory-row-said"
          class="text-warning [overflow-wrap:anywhere]"
          style="font-size: 12px; line-height: 1.45; margin-top: 6px"
        >
          {{ said.text }}
        </p>
      </MemoryRow>
    </ul>

    <ul v-if="accepted.length" style="display: flex; flex-direction: column; gap: 4px">
      <MemoryRow
        v-for="row in accepted"
        :key="row.page"
        :data-proposal="row.page"
        tabindex="-1"
        :aria-label="row.title"
        :title="row.title"
        :kind="$t(`memoryPane.proposed.kind.${row.kind}`)"
        :collapsible="false"
        clip
      >
        <template #cells>
          <MemoryRowCell
            data-act="open"
            :label="$t('memoryPane.global.openPage')"
            @click="openPage(row.file)"
          >
            <FileText :size="12" :stroke-width="1.6" />
          </MemoryRowCell>
          <MemoryRowCell
            data-act="retire"
            danger
            :label="$t('memoryPane.global.retire')"
            :aria-disabled="busy || undefined"
            @keydown="once"
            @click="retire(row.page)"
          >
            <Archive :size="12" :stroke-width="1.6" />
          </MemoryRowCell>
        </template>
        <p class="text-text-4 [overflow-wrap:anywhere]" style="font-size: 11px; margin-top: 3px">
          {{ $t('memoryPane.global.from', { folder: originOf(row.originLabel) }) }}
        </p>
        <p
          v-if="said?.key === row.page"
          role="alert"
          data-testid="memory-row-said"
          class="text-warning [overflow-wrap:anywhere]"
          style="font-size: 12px; line-height: 1.45; margin-top: 4px"
        >
          {{ said.text }}
        </p>
      </MemoryRow>
    </ul>
  </div>
</template>
