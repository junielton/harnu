<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Archive, FileText } from '@lucide/vue'
import { useHelpersStore } from '../stores/helpers'
import { useUiStore } from '../stores/ui'
import MemoryRow from './MemoryRow.vue'
import MemoryRowBody from './MemoryRowBody.vue'
import MemoryRowButton from './MemoryRowButton.vue'
import MemoryRowCell from './MemoryRowCell.vue'
import type { GlobalListResult } from '../../../preload'

/**
 * The Memory pane's "global" tab (memory U4, design.md §6 — Memory pane): what waits for the
 * operator before it reaches every project, then what already did. A row's text was written in one
 * project by a model, so it is only ever interpolated.
 */
const props = defineProps<{ worktreePath: string; revision?: number }>()

type Listed = Extract<GlobalListResult, { ok: true }>['data']
type Refusal = { ok: false; error: string; kinds?: string[]; where?: string[] }
type Answer = { ok: true } | Refusal

const { t, te } = useI18n()
const helpers = useHelpersStore()
const ui = useUiStore()

const listed = ref<Listed | null>(null)
const failed = ref(false)
/** What the last answer left to say, and the row it is about; no row once the row is gone. */
const said = ref<{ key: string | null; text: string } | null>(null)
const busy = ref(false)
const root = ref<HTMLElement | null>(null)

const empty = computed(
  () => !!listed.value && !listed.value.pending.length && !listed.value.accepted.length
)
const keys = (): string[] => [
  ...(listed.value?.pending.map((p) => p.id) ?? []),
  ...(listed.value?.accepted.map((a) => a.page) ?? [])
]

async function load(): Promise<void> {
  const res = await window.api.memoryGlobalList().catch(() => null)
  failed.value = !res?.ok
  if (res?.ok) listed.value = res.data
}

let unsubscribe: (() => void) | undefined
onMounted(() => {
  void load()
  unsubscribe = window.api.onMemoryGlobalChanged?.(() => void load())
})
onUnmounted(() => unsubscribe?.())
watch(
  () => props.revision,
  () => {
    said.value = null
    void load()
  }
)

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

/**
 * The next row itself, never one of its buttons: a key still held down would answer it. With no row
 * left there, the heading of a list, else the lane.
 */
function focusAfter(key: string | undefined): void {
  void nextTick(() => {
    const row = key ? root.value?.querySelector<HTMLElement>(`[data-proposal="${key}"]`) : null
    ;(row ?? root.value?.querySelector<HTMLElement>('h3') ?? root.value)?.focus()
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
  const ids = listed.value?.pending.map((p) => p.id) ?? []
  const order = ids.includes(key) ? ids : (listed.value?.accepted.map((a) => a.page) ?? [])
  const at = order.indexOf(key)
  const near = [...order.slice(at + 1), ...order.slice(0, at).reverse()]
  const res = await run().catch(() => null)
  await load()
  busy.value = false
  const still = keys()
  const next = near.find((k) => still.includes(k))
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

const accept = ({ id, version }: Listed['pending'][number]): Promise<void> =>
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
  <div ref="root" class="outline-none" tabindex="-1">
    <p
      v-if="said && !said.key"
      role="status"
      class="text-warning"
      style="font-size: 12px; margin-bottom: 8px"
    >
      {{ said.text }}
    </p>
    <p v-if="failed" class="text-warning" style="font-size: 12px">
      {{ $t('memoryPane.global.unreadable') }}
    </p>
    <p v-else-if="empty" class="text-text-3" style="font-size: 12px; line-height: 1.45">
      {{ $t('memoryPane.global.empty') }}
    </p>

    <section v-if="listed?.pending.length" style="margin-bottom: 10px">
      <h3 class="text-eyebrow text-text-4" tabindex="-1" style="margin-bottom: 4px">
        {{ $t('memoryPane.global.waiting') }}
      </h3>
      <ul style="display: flex; flex-direction: column; gap: 4px">
        <MemoryRow
          v-for="row in listed.pending"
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
              $t('memoryPane.global.pendingFacts', {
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
    </section>

    <section v-if="listed?.accepted.length">
      <h3 class="text-eyebrow text-text-4" tabindex="-1" style="margin-bottom: 4px">
        {{ $t('memoryPane.global.accepted') }}
      </h3>
      <ul style="display: flex; flex-direction: column; gap: 4px">
        <MemoryRow
          v-for="row in listed.accepted"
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
    </section>
  </div>
</template>
