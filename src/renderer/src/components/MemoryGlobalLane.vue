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
type Answer = { ok: true } | { ok: false; error: string; kinds?: string[] }

const { t, te } = useI18n()
const helpers = useHelpersStore()
const ui = useUiStore()

const listed = ref<Listed | null>(null)
const failed = ref(false)
const notice = ref('')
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
    notice.value = ''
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

function refusalText(res: { error: string; kinds?: string[] }): string {
  const key = `memoryPane.global.refused.${res.error}`
  const kinds = (res.kinds ?? []).map((k) => t(`memoryPane.global.privacyKind.${k}`)).join(', ')
  return t(te(key) ? key : 'memoryPane.global.refused.FAILED', { kinds })
}

function focusRow(key: string | undefined): void {
  void nextTick(() => {
    const el = key
      ? root.value?.querySelector<HTMLElement>(`[data-proposal="${key}"] button`)
      : null
    ;(el ?? root.value)?.focus()
  })
}

/** Runs one action on a row, says what happened, then puts the focus where the operator goes on. */
async function answer<T extends Answer>(
  key: string,
  run: () => Promise<T>,
  said: (res: Extract<T, { ok: true }>) => { title: string; file: string }
): Promise<void> {
  if (busy.value) return
  busy.value = true
  const order = keys()
  const at = order.indexOf(key)
  const near = [...order.slice(at + 1), ...order.slice(0, at).reverse()]
  const res = await run().catch(() => null)
  await load()
  busy.value = false
  if (res?.ok) {
    notice.value = ''
    const { title, file } = said(res as Extract<T, { ok: true }>)
    ui.pushToast({ kind: 'success', title, description: fromHome(file) })
    focusRow(near.find((k) => keys().includes(k)))
    return
  }
  notice.value = refusalText(res ?? { error: 'FAILED' })
  focusRow(keys().includes(key) ? key : near.find((k) => keys().includes(k)))
}

const accept = (id: string): Promise<void> =>
  answer(
    id,
    () => window.api.memoryGlobalAccept(id),
    (res) => ({
      title: t('memoryPane.global.toast.accepted'),
      file: `~/.harnu/global/${res.data.page.slice('global/'.length)}.md`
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

function openPage(file: string): void {
  helpers.addMarkdownHelper(props.worktreePath, file, props.worktreePath)
}

/** Where an accepted proposal would live: the id every other project reads it by. */
const pageOf = (kind: string, slug: string): string =>
  `global/${kind === 'rule' ? 'rules' : 'gotchas'}/${slug}`
</script>

<template>
  <div ref="root" class="outline-none" tabindex="-1">
    <p v-if="notice" role="status" class="text-warning" style="font-size: 12px; margin-bottom: 8px">
      {{ notice }}
    </p>
    <p v-if="failed" class="text-warning" style="font-size: 12px">
      {{ $t('memoryPane.global.unreadable') }}
    </p>
    <p v-else-if="empty" class="text-text-3" style="font-size: 12px; line-height: 1.45">
      {{ $t('memoryPane.global.empty') }}
    </p>

    <section v-if="listed?.pending.length" style="margin-bottom: 10px">
      <h3 class="text-eyebrow text-text-4" style="margin-bottom: 4px">
        {{ $t('memoryPane.global.waiting') }}
      </h3>
      <ul style="display: flex; flex-direction: column; gap: 4px">
        <MemoryRow
          v-for="row in listed.pending"
          :key="row.id"
          :data-proposal="row.id"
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
          <MemoryRowBody :text="row.body" />
          <div class="flex flex-wrap items-center" style="gap: 6px; margin-top: 6px">
            <MemoryRowButton
              data-act="accept"
              tone="accent"
              :disabled="busy"
              @click="accept(row.id)"
            >
              {{ $t('memoryPane.global.accept') }}
            </MemoryRowButton>
            <MemoryRowButton
              data-act="reject"
              tone="danger"
              :disabled="busy"
              @click="reject(row.id)"
            >
              {{ $t('memoryPane.global.reject') }}
            </MemoryRowButton>
          </div>
        </MemoryRow>
      </ul>
    </section>

    <section v-if="listed?.accepted.length">
      <h3 class="text-eyebrow text-text-4" style="margin-bottom: 4px">
        {{ $t('memoryPane.global.accepted') }}
      </h3>
      <ul style="display: flex; flex-direction: column; gap: 4px">
        <MemoryRow
          v-for="row in listed.accepted"
          :key="row.page"
          :data-proposal="row.page"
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
              :disabled="busy"
              @click="retire(row.page)"
            >
              <Archive :size="12" :stroke-width="1.6" />
            </MemoryRowCell>
          </template>
          <p class="text-text-4 [overflow-wrap:anywhere]" style="font-size: 11px; margin-top: 3px">
            {{ $t('memoryPane.global.from', { folder: originOf(row.originLabel) }) }}
          </p>
        </MemoryRow>
      </ul>
    </section>
  </div>
</template>
