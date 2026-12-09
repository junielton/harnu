<script lang="ts">
import { ref } from 'vue'

/**
 * Set by the Your move card's Review: the Scheduler takeover opens the dialog when it sees it, and
 * clears it. A module ref, because the card asks before the takeover is mounted.
 */
export const watchdogReviewRequested = ref(false)
</script>

<script setup lang="ts">
import { computed, nextTick, useId, watch } from 'vue'
import Dialog from './ui/Dialog.vue'
import type { WatchdogRow } from '../../../preload'

/**
 * Old watchdogs review (design.md §6 "Old watchdogs review dialog", Automations phase 2 S-5).
 *
 * Lists every Scheduler worker that runs the delivery watchdog, every row ticked. Remove deletes
 * exactly the ticked ones (main refuses any id that is not an old watchdog); Keep them removes
 * nothing. Both answer the one Your move offer. Esc, the scrim and the ✕ only close the dialog.
 */
const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const rows = ref<WatchdogRow[] | null>(null)
const ticked = ref<Set<string>>(new Set())
const busy = ref(false)
const failed = ref(false)
// The rows could not be read: nothing to decide on, so only Close is left.
const loadFailed = ref(false)
const introId = `watchdog-review-intro-${useId()}`
const rowsEl = ref<HTMLElement | null>(null)

async function load(): Promise<void> {
  rows.value = null
  failed.value = false
  loadFailed.value = false
  try {
    const list = await window.api.schedulerWatchdogRows()
    rows.value = list
    ticked.value = new Set(list.map((r) => r.id))
    // The rows arrive after the dialog opened, so its own initial focus fell back to the ✕: move it
    // to the first checkbox, never to Remove.
    await nextTick()
    rowsEl.value?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus()
  } catch {
    rows.value = []
    ticked.value = new Set()
    loadFailed.value = true
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) void load()
  },
  { immediate: true }
)

const tickedCount = computed(() => ticked.value.size)

function toggle(id: string, on: boolean): void {
  const next = new Set(ticked.value)
  if (on) next.add(id)
  else next.delete(id)
  ticked.value = next
}

const baseName = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder

async function act(run: () => Promise<unknown>): Promise<void> {
  if (busy.value) return
  busy.value = true
  failed.value = false
  try {
    await run()
    emit('close')
  } catch {
    failed.value = true
  } finally {
    busy.value = false
  }
}

const remove = (): Promise<void> =>
  act(() => window.api.schedulerWatchdogsRemove([...ticked.value]))
const keep = (): Promise<void> => act(() => window.api.schedulerWatchdogsKeep())
</script>

<template>
  <Dialog
    :open="open"
    size="md"
    :title="$t('automations.review.title')"
    :describedby="introId"
    initial-focus="[data-test='watchdog-row-check']"
    data-test="watchdog-review-dialog"
    data-dsqa-part="dialog"
    @close="emit('close')"
  >
    <p :id="introId" class="text-text-2" style="font-size: 12.5px; line-height: 19px">
      {{ $t('automations.review.intro', { n: rows?.length ?? 0 }, rows?.length ?? 0) }}
    </p>

    <p
      v-if="rows === null"
      class="text-text-3"
      style="font-size: 12px; margin-top: 10px"
      data-test="watchdog-review-loading"
    >
      {{ $t('automations.review.loading') }}
    </p>
    <div v-else ref="rowsEl" class="flex flex-col" style="gap: 4px; margin-top: 10px">
      <label
        v-for="r in rows"
        :key="r.id"
        class="flex cursor-pointer items-start rounded-sm border border-border bg-surface-2"
        style="padding: 7px 10px; gap: 8px"
        data-test="watchdog-row"
        data-dsqa-part="tick-row"
      >
        <input
          type="checkbox"
          :checked="ticked.has(r.id)"
          :aria-label="r.name"
          style="accent-color: var(--color-accent); margin-top: 3px"
          data-test="watchdog-row-check"
          @change="toggle(r.id, ($event.target as HTMLInputElement).checked)"
        />
        <span class="flex min-w-0 flex-1 flex-col" style="gap: 2px">
          <span class="truncate font-medium text-text" style="font-size: 12.5px">{{ r.name }}</span>
          <span class="flex min-w-0 items-baseline text-text-4" style="font-size: 11px; gap: 4px">
            <!-- Only the folder name gives way: cadence, runs and the mission state always show. -->
            <span class="min-w-0 truncate font-mono" :title="r.folder">{{
              baseName(r.folder)
            }}</span>
            <span class="shrink-0 whitespace-nowrap">
              · {{ $t('automations.review.every', { n: r.everyMinutes }) }} ·
              {{ $t('automations.review.runs', { n: r.runsLast7Days }, r.runsLast7Days) }}
              <template v-if="r.openMission === true">
                ·
                <span class="text-text-3">{{ $t('automations.review.missionOpen') }}</span>
              </template>
              <template v-else-if="r.openMission === false">
                · {{ $t('automations.review.missionsClosed') }}
              </template>
            </span>
          </span>
        </span>
      </label>
    </div>

    <p
      v-if="failed || loadFailed"
      class="bg-red-soft text-red"
      style="font-size: 12px; padding: 7px 10px; margin-top: 10px; border-radius: var(--radius-sm)"
      role="alert"
      data-test="watchdog-review-failed"
    >
      {{ $t('automations.review.failed') }}
    </p>

    <template #footer>
      <button
        type="button"
        class="border border-border bg-transparent text-text-2 transition hover:text-text"
        style="
          padding: 7px 14px;
          font-size: 12.5px;
          font-weight: 500;
          border-radius: var(--radius-sm);
          height: 28px;
        "
        :disabled="busy || loadFailed"
        data-test="watchdog-review-keep"
        @click="keep"
      >
        {{ $t('automations.update.keep') }}
      </button>
      <button
        type="button"
        class="border border-red/35 bg-red-soft text-red transition disabled:opacity-50"
        style="
          padding: 7px 14px;
          font-size: 12.5px;
          font-weight: 500;
          border-radius: var(--radius-sm);
          height: 28px;
        "
        :disabled="busy || loadFailed || tickedCount === 0"
        data-test="watchdog-review-remove"
        @click="remove"
      >
        {{ $t('automations.update.remove', { n: tickedCount }) }}
      </button>
    </template>
  </Dialog>
</template>
