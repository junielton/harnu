<script setup lang="ts">
import { computed, onBeforeUnmount, ref, type ComponentPublicInstance } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  CircleCheck,
  CircleHelp,
  Container,
  Database,
  Folder,
  GitBranch,
  PackageMinus,
  Recycle,
  Trash2,
  TriangleAlert,
  X,
  type LucideIcon
} from '@lucide/vue'
import Button from './ui/Button.vue'
import { formatBytes } from './system-monitor-format'
import { useFocusTrap } from '../composables/useFocusTrap'
import type { GcOpinion } from '../../../main/gc/gc-wire'
import { dialogBreakdown, type DialogRow, type RefusedRow, type RemovalChip } from '../lib/gc-model'
import { removalKey } from './cleanup-gc-copy'
import BotInsideWarning from './BotInsideWarning.vue'
import CleanupOpinionChip from './CleanupOpinionChip.vue'
import { reasonKey } from './cleanup-gc-copy'

/**
 * The one confirm of the Cleanup screen (design.md "Workspace GC — unified Cleanup / Bulk-clean and
 * remove-selected dialog"). `ready` is the hero's bulk clean over proven ready; `review` is
 * Remove selected over Needs review items, which can include code that exists nowhere else but an archive
 * ref — so its confirm is Danger and its warning is stronger.
 *
 * It lists what the operator is about to remove and nothing else: the parent builds `rows` once,
 * at open, from the same model it later builds the `gc:clean` payload from, so what is read is what
 * is sent. Focus starts on Cancel — never on the confirm — and Enter only activates what has focus.
 */
const props = withDefaults(
  defineProps<{
    rows: DialogRow[]
    /** Items main would refuse, left out of `rows`, the count and the request: listed apart, with why. */
    refused?: RefusedRow[]
    mode: 'ready' | 'review'
    /** The facts behind the open dialog moved since it opened: confirm stays disabled until it is reopened. */
    stale?: boolean
    /** The remote facts are still being asked (the box shows "Checking…" instead of nothing). */
    remoteChecking?: boolean
    /** The advisor's verdict on a row, when it was asked. Shown with its evidence; never decides. */
    opinionOf?: (id: string) => GcOpinion | null
  }>(),
  { stale: false, refused: () => [], remoteChecking: false }
)
const emit = defineEmits<{ confirm: [opts: { deleteRemote: boolean }]; cancel: [] }>()
const { t, te } = useI18n()

const count = computed(() => props.rows.length)
const totalBytes = computed(() => props.rows.reduce((a, r) => a + r.bytes, 0))
const hasVolumeRow = computed(() => props.rows.some((r) => r.kind === 'volume'))
/** One line saying what the whole clean does; a part that is zero is left out (volumes only for orphan rows). */
const breakdown = computed(() => {
  const b = dialogBreakdown(props.rows)
  const parts: string[] = []
  if (b.stacks > 0)
    parts.push(t('cleanup.gc.confirm.breakdown.stacks', b.stacks, { named: { n: b.stacks } }))
  if (b.deps > 0)
    parts.push(t('cleanup.gc.confirm.breakdown.deps', b.deps, { named: { n: b.deps } }))
  if (b.worktrees > 0)
    parts.push(
      t('cleanup.gc.confirm.breakdown.worktrees', b.worktrees, { named: { n: b.worktrees } })
    )
  if (b.volumes > 0)
    parts.push(t('cleanup.gc.confirm.breakdown.volumes', b.volumes, { named: { n: b.volumes } }))
  return parts.join(' · ')
})
const totalText = computed(() =>
  t(props.mode === 'ready' ? 'cleanup.gc.confirm.totalReady' : 'cleanup.gc.confirm.totalSelected', {
    n: count.value,
    size: formatBytes(totalBytes.value)
  })
)
/** "Also delete the branch on the remote" (AC-D5): offered only when a row qualifies, off by default. */
const remoteRows = computed(() =>
  props.rows.filter((r) => r.kind === 'worktree' && r.remoteEligible === true)
)
const deleteRemote = ref(false)

const riskCount = computed(() => props.rows.filter((r) => r.risk).length)
/** A worktree's volumes are never removed with it (they become orphan volumes, reviewed one by one). */
const hasWorktreeRow = computed(() => props.rows.some((r) => r.kind === 'worktree'))
/** Names shown per row; the rest read "and N more", the whole list on hover. */
const UNTRACKED_SHOWN = 10
const untrackedTotal = computed(() =>
  props.rows.reduce((a, r) => a + (r.untracked?.length ?? 0), 0)
)

function untrackedText(row: DialogRow): string {
  const all = row.untracked ?? []
  const n = all.length
  if (n <= UNTRACKED_SHOWN) {
    return t('cleanup.gc.confirm.untracked', n, { named: { n, names: all.join(', ') } })
  }
  return t('cleanup.gc.confirm.untrackedMore', n, {
    named: { n, names: all.slice(0, UNTRACKED_SHOWN).join(', '), more: n - UNTRACKED_SHOWN }
  })
}

/** Detached worktrees have no branch: their commit is kept under refs/archive/detached/… instead. */
const detachedCount = computed(() => props.rows.filter((r) => !!r.detachedAt).length)

const title = computed(() => {
  if (props.mode === 'ready') {
    return t('cleanup.gc.confirm.titleReady', count.value, { named: { n: count.value } })
  }
  const key = hasVolumeRow.value ? 'titleItems' : 'titleWorktrees'
  return t(`cleanup.gc.confirm.${key}`, count.value, { named: { n: count.value } })
})
const confirmLabel = computed(() => {
  if (props.mode === 'ready') {
    return t('cleanup.gc.confirm.confirmReady', count.value, { named: { n: count.value } })
  }
  const key = hasVolumeRow.value ? 'confirmItems' : 'confirmWorktrees'
  return t(`cleanup.gc.confirm.${key}`, count.value, { named: { n: count.value } })
})

/** The engine's reason code, translated; its English sentence is the fallback for a code we lack. */
function reasonText(row: DialogRow): string {
  if (!row.reasonCode) return ''
  // The same code → key map as the panel and the list (the codes are hyphenated, the keys are not).
  const key = reasonKey(row.reasonCode)
  return te(key) ? t(key) : (row.reasonDetail ?? '')
}

function refusedTitle(row: RefusedRow): string {
  return row.kind === 'volume'
    ? t('cleanup.gc.confirm.volumeRow', { name: row.name })
    : row.repo
      ? t('cleanup.gc.confirm.worktreeRow', { repo: row.repo, name: row.name })
      : row.name
}

function rowTitle(row: DialogRow): string {
  return row.kind === 'volume'
    ? t('cleanup.gc.confirm.volumeRow', { name: row.name })
    : row.repo
      ? t('cleanup.gc.confirm.worktreeRow', { repo: row.repo, name: row.name })
      : row.name
}

function rowSub(row: DialogRow): string {
  if (row.kind === 'volume') {
    return row.project
      ? t('cleanup.gc.confirm.volumeProject', { project: row.project })
      : t('cleanup.gc.confirm.noWorktree')
  }
  if (row.detachedAt) return t('cleanup.gc.confirm.detachedSub', { sha: row.detachedAt })
  return row.branch ? t('cleanup.gc.confirm.branchSub', { branch: row.branch }) : ''
}

const CHIP_ICON: Record<RemovalChip, LucideIcon> = {
  stack: Container,
  volume: Database,
  deps: PackageMinus,
  checkout: Folder,
  branch: GitBranch
}

const CHIP_CLASS: Record<RemovalChip, string> = {
  stack: 'border-border bg-surface text-text-3',
  volume: 'border-warning-line bg-warning-soft text-warning',
  deps: 'border-border bg-surface text-text-3',
  checkout: 'border-border bg-surface text-text-3',
  branch: 'border-border bg-surface text-text-3'
}

// ---- focus, keyboard ---------------------------------------------------------------------------
const dialogRef = ref<HTMLElement | null>(null)
const cancelEl = ref<HTMLElement | null>(null)
function setCancel(c: Element | ComponentPublicInstance | null): void {
  cancelEl.value = c ? ((c as ComponentPublicInstance).$el ?? (c as Element)) : null
}
useFocusTrap({ active: computed(() => true), containerRef: dialogRef, initialFocusRef: cancelEl })

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    // Esc closes the dialog only, never the takeover behind it.
    e.stopPropagation()
    emit('cancel')
  }
}
window.addEventListener('keydown', onKeydown, true)
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true))

function onBackdropMousedown(e: MouseEvent): void {
  if (e.target === e.currentTarget) emit('cancel')
}
</script>

<template>
  <Teleport to="body">
    <div
      class="anim-overlay-fade app-no-drag fixed inset-0 flex items-start justify-center overflow-y-auto pt-18"
      style="background: rgba(0, 0, 0, 0.55); z-index: 60"
      role="presentation"
      @mousedown="onBackdropMousedown"
    >
      <div
        ref="dialogRef"
        class="anim-fade-in-scale flex max-h-(--dialog-max-h) w-(--gc-dialog-w) flex-col rounded-lg border border-border-2 bg-surface text-text shadow-pop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cleanup-bulk-dialog-title"
        data-testid="bulk-dialog"
        :data-mode="mode"
        @mousedown.stop
      >
        <div class="shrink-0">
          <div class="flex items-start gap-3 px-5 pb-2 pt-4">
            <div class="min-w-0 flex-1">
              <div id="cleanup-bulk-dialog-title" class="text-subtitle font-medium text-text">
                {{ title }}
              </div>
              <p class="m-0 mt-0.5 text-ui text-text-2">
                {{
                  mode === 'ready'
                    ? t('cleanup.gc.confirm.subtitleReady')
                    : t('cleanup.gc.confirm.subtitleReview')
                }}
              </p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              :aria-label="t('cleanup.gc.confirm.close')"
              :title="t('cleanup.gc.confirm.close')"
              data-testid="bulk-close"
              @click="emit('cancel')"
            >
              <X :size="14" :stroke-width="1.7" />
            </Button>
          </div>
          <div class="px-5 pb-3 text-caption tabular-nums text-text-3" data-testid="bulk-breakdown">
            {{ breakdown }}
          </div>
        </div>

        <div class="scrollable min-h-0 flex-1 overflow-y-auto pb-3 pr-1" data-testid="bulk-body">
          <div
            class="mx-5 flex flex-col gap-1.5"
            tabindex="0"
            role="list"
            :aria-label="t('cleanup.gc.confirm.listLabel')"
            data-testid="bulk-list"
          >
            <div
              v-for="row in rows"
              :key="row.id"
              role="listitem"
              class="grid shrink-0 grid-cols-[20px_1fr_64px] items-start gap-3 rounded-sm border bg-surface-2 px-2.5 py-2"
              :class="row.risk ? 'border-warning-line' : 'border-border'"
              data-testid="bulk-row"
              :data-risk="row.risk ? 'true' : 'false'"
            >
              <span
                class="mt-px inline-flex"
                :class="row.risk || mode === 'review' ? 'text-warning' : 'text-green'"
              >
                <TriangleAlert
                  v-if="row.risk"
                  :size="14"
                  :stroke-width="1.6"
                  :aria-label="t('cleanup.gc.confirm.riskMarker')"
                  role="img"
                />
                <CircleHelp
                  v-else-if="mode === 'review'"
                  :size="14"
                  :stroke-width="1.6"
                  aria-hidden="true"
                />
                <CircleCheck v-else :size="14" :stroke-width="1.6" aria-hidden="true" />
              </span>
              <span class="flex min-w-0 flex-col gap-0.5">
                <span class="truncate font-mono text-ui text-text" data-testid="bulk-row-title">{{
                  rowTitle(row)
                }}</span>
                <span
                  v-if="rowSub(row)"
                  class="truncate font-mono text-caption text-text-4"
                  data-testid="bulk-row-sub"
                  >{{ rowSub(row) }}</span
                >
                <template v-if="mode === 'review' && row.reasonCode">
                  <span class="text-caption leading-4 text-text-3" data-testid="bulk-reason">{{
                    reasonText(row)
                  }}</span>
                  <span
                    v-if="row.reasonDetail && row.reasonDetail !== reasonText(row)"
                    class="truncate font-mono text-caption text-text-4"
                    >{{ row.reasonDetail }}</span
                  >
                </template>
                <CleanupOpinionChip
                  v-if="mode === 'review' && opinionOf?.(row.id)"
                  :opinion="opinionOf(row.id)"
                  :pending="false"
                  show-evidence
                />
                <span
                  v-if="row.untracked?.length"
                  class="break-words text-caption leading-4 text-text-3"
                  :title="row.untracked.join('\n')"
                  data-testid="bulk-untracked"
                  >{{ untrackedText(row) }}</span
                >
                <span class="mt-1 flex flex-wrap gap-1">
                  <span
                    v-for="chip in row.chips"
                    :key="chip"
                    class="inline-flex items-center gap-0.75 rounded-xs border px-1.5 py-px text-eyebrow"
                    :class="CHIP_CLASS[chip]"
                    :data-chip="chip"
                    :title="t(`cleanup.gc.chip.title.${chip}`)"
                    ><component
                      :is="CHIP_ICON[chip]"
                      :size="10"
                      :stroke-width="1.8"
                      aria-hidden="true"
                    />{{ t(`cleanup.gc.chip.${chip}`) }}</span
                  >
                </span>
              </span>
              <span class="text-right text-ui leading-4 tabular-nums text-text">{{
                formatBytes(row.bytes)
              }}</span>
            </div>
          </div>

          <section
            v-if="refused.length > 0"
            class="mx-5 mt-3 flex flex-col gap-1.5 rounded-sm border border-border bg-bg px-3 py-2.5"
            data-testid="bulk-refused"
          >
            <div class="flex items-baseline gap-2">
              <span class="eyebrow text-text-3" data-testid="bulk-refused-title">{{
                t('cleanup.gc.confirm.refusedTitle', { n: refused.length })
              }}</span>
              <span class="text-caption text-text-4">{{ t('cleanup.gc.confirm.refusedSub') }}</span>
            </div>
            <ul class="m-0 flex list-none flex-col gap-1.5 p-0">
              <li
                v-for="row in refused"
                :key="row.id"
                class="flex flex-col gap-0.5"
                data-testid="bulk-refused-row"
                :data-refusal="row.refusal"
              >
                <span class="truncate font-mono text-ui text-text-2">{{ refusedTitle(row) }}</span>
                <span
                  class="text-caption leading-4 text-text-3"
                  data-testid="bulk-refused-reason"
                  >{{ t(removalKey(row.refusal)) }}</span
                >
                <code
                  v-if="row.hint"
                  class="select-all break-all font-mono text-caption text-text-2"
                  data-testid="bulk-refused-hint"
                  >{{ row.hint }}</code
                >
              </li>
            </ul>
          </section>

          <div
            class="mx-5 mt-3 flex items-start gap-2.5 rounded-sm border border-warning-line bg-warning-soft px-3 py-2.5"
            data-testid="bulk-warning"
          >
            <TriangleAlert
              :size="14"
              :stroke-width="1.6"
              class="mt-0.5 shrink-0 text-warning"
              aria-hidden="true"
            />
            <div class="min-w-0 text-ui text-text-2">
              <BotInsideWarning
                :bots="rows.flatMap((r) => r.bots ?? [])"
                :unread="rows.some((r) => r.botsUnread)"
              />
              <p v-if="mode === 'review' && riskCount > 0" class="m-0 mb-1" data-testid="bulk-risk">
                <b class="font-semibold text-warning">{{
                  t('cleanup.gc.confirm.warnRisk', riskCount, { named: { n: riskCount } })
                }}</b>
              </p>
              <p
                v-if="mode === 'review' && detachedCount > 0"
                class="m-0 mb-1"
                data-testid="bulk-detached"
              >
                <b class="font-semibold text-warning">{{
                  t('cleanup.gc.confirm.warnDetached', detachedCount, {
                    named: { n: detachedCount }
                  })
                }}</b>
              </p>
              <p v-if="untrackedTotal > 0" class="m-0 mb-1" data-testid="bulk-untracked-total">
                {{
                  t('cleanup.gc.confirm.untrackedTotal', untrackedTotal, {
                    named: { n: untrackedTotal }
                  })
                }}
              </p>
              <p class="m-0">
                <b
                  v-if="hasVolumeRow"
                  class="font-semibold text-warning"
                  data-testid="bulk-volumes-lost"
                  >{{ t('cleanup.gc.confirm.warnVolumesLost') }}</b
                >
                <template v-if="hasVolumeRow">{{ ' ' }}</template>
                <span v-if="hasWorktreeRow" data-testid="bulk-volumes-kept">{{
                  t('cleanup.gc.confirm.warnVolumesKept')
                }}</span>
                <template v-if="hasWorktreeRow"
                  >{{ ' ' }}{{ t('cleanup.gc.confirm.warnRecover') }}</template
                >
              </p>
            </div>
          </div>

          <p
            v-if="remoteChecking && remoteRows.length === 0"
            class="mx-5 mt-3 text-caption text-text-3"
            role="status"
            data-testid="bulk-remote-checking"
          >
            {{ t('cleanup.gc.confirm.remote.checking') }}
          </p>
          <label
            v-if="remoteRows.length > 0"
            class="mx-5 mt-3 flex cursor-pointer items-start gap-2.5"
            data-testid="bulk-remote-label"
          >
            <input
              v-model="deleteRemote"
              type="checkbox"
              class="mt-0.5 h-4 w-4 shrink-0 cursor-pointer"
              data-testid="bulk-remote-delete"
            />
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="inline-flex items-center gap-1.5 text-ui text-text">
                <GitBranch :size="12" :stroke-width="1.7" class="shrink-0" aria-hidden="true" />
                {{ t('cleanup.gc.confirm.remote.label') }}
              </span>
              <span class="text-caption leading-4 text-text-3">{{
                t('cleanup.gc.confirm.remote.hint')
              }}</span>
              <span
                v-if="remoteRows.length < rows.length"
                class="text-caption leading-4 text-text-3"
                data-testid="bulk-remote-count"
                >{{
                  t('cleanup.gc.confirm.remote.some', { n: remoteRows.length, total: rows.length })
                }}</span
              >
            </span>
          </label>
        </div>

        <!-- Outside the scrolling body: it explains why Remove is disabled, so it must never scroll out of sight. -->
        <p
          v-if="stale"
          class="mx-5 mb-3 flex shrink-0 items-start gap-2 text-ui text-warning"
          role="alert"
          data-testid="bulk-stale"
        >
          <TriangleAlert
            :size="14"
            :stroke-width="1.6"
            class="mt-0.5 shrink-0"
            aria-hidden="true"
          />
          {{ t('cleanup.gc.confirm.changed') }}
        </p>

        <div class="flex shrink-0 items-center gap-2 border-t border-border px-5 py-3">
          <span
            class="mr-auto text-ui font-medium tabular-nums text-text"
            data-testid="bulk-total"
            >{{ totalText }}</span
          >
          <Button
            :ref="setCancel"
            variant="ghost"
            data-testid="bulk-cancel"
            @click="emit('cancel')"
          >
            {{ t('cleanup.gc.confirm.cancel') }}
          </Button>
          <Button
            :variant="mode === 'ready' ? 'success' : 'danger'"
            :disabled="stale"
            data-testid="bulk-confirm"
            @click="
              !stale && emit('confirm', { deleteRemote: remoteRows.length > 0 && deleteRemote })
            "
          >
            <Recycle v-if="mode === 'ready'" :size="14" :stroke-width="1.6" class="shrink-0" />
            <Trash2 v-else :size="14" :stroke-width="1.6" class="shrink-0" />
            {{ confirmLabel }}
          </Button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
