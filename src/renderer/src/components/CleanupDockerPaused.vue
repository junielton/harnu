<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, Copy } from 'lucide-vue-next'
import { pausedRows } from '../lib/docker-card-view'
import { ageParts } from '../lib/docker-card-format'
import { useUiStore } from '../stores/ui'
import type { PausedStack } from '../../../main/containers/containers-wire'

/**
 * "Paused stacks" block of the Docker card (design.md, U3.7): how many stacks Cleanup brought down,
 * the newest three with the time since the pause, and a button that copies each one's
 * `compose up -d` command (spec C5: the restore command IS the way back). While the first cycle is
 * report-only it counts what the plan would pause instead.
 */
const props = defineProps<{
  paused: readonly PausedStack[]
  now: number
  /** Report-only first cycle: the number of pauses the plan holds, or null when not reporting. */
  wouldPause: number | null
}>()
const { t } = useI18n()

const view = computed(() => pausedRows(props.paused, props.now))

/** The row whose command was just copied; its icon reads "Copied" for two seconds. */
const copiedName = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null
async function copy(row: { name: string; restoreCommand: string }): Promise<void> {
  try {
    await navigator.clipboard.writeText(row.restoreCommand)
  } catch {
    // The command is not on the card, so a silent failure would leave nothing to paste.
    useUiStore().pushToast({ kind: 'danger', title: t('cleanup.gc.docker.paused.copyFailed') })
    return
  }
  copiedName.value = row.name
  if (copiedTimer) clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => (copiedName.value = null), 2000)
}

onBeforeUnmount(() => {
  if (copiedTimer) clearTimeout(copiedTimer)
})

const age = (ms: number): string => {
  const a = ageParts(ms)
  return t(`cleanup.gc.docker.age.${a.unit}`, { n: a.n })
}
</script>

<template>
  <div
    class="flex flex-col gap-1 rounded-xs border border-border bg-surface-2 px-3 py-2"
    data-testid="docker-paused"
  >
    <span class="text-ui font-medium text-text">{{ t('cleanup.gc.docker.paused.title') }}</span>
    <div
      v-if="wouldPause !== null"
      class="text-ui tabular-nums text-text-3"
      data-testid="docker-paused-count"
    >
      {{ t('cleanup.gc.docker.paused.would', { n: wouldPause }) }}
    </div>
    <div v-else-if="view.total === 0" class="text-ui text-text-3" data-testid="docker-paused-count">
      {{ t('cleanup.gc.docker.paused.none') }}
    </div>
    <div v-else class="text-ui tabular-nums text-text" data-testid="docker-paused-count">
      {{ t('cleanup.gc.docker.paused.count', view.total, { named: { n: view.total } }) }}
    </div>

    <ul v-if="view.rows.length > 0" class="flex flex-col">
      <li
        v-for="row in view.rows"
        :key="row.name"
        class="flex items-center gap-2 border-t border-border py-1 first:border-t-0"
        data-testid="docker-paused-row"
      >
        <span class="min-w-0 flex-1 truncate font-mono text-caption text-text" :title="row.name">{{
          row.name
        }}</span>
        <span class="text-caption tabular-nums text-text-4">{{
          t('cleanup.gc.docker.paused.idle', { age: age(row.ageMs) })
        }}</span>
        <button
          type="button"
          class="flex size-5.5 shrink-0 items-center justify-center rounded-sm text-text-3 transition hover:bg-surface hover:text-text"
          :title="
            copiedName === row.name
              ? t('cleanup.gc.docker.paused.copied')
              : t('cleanup.gc.docker.paused.copy', { name: row.name })
          "
          :aria-label="
            copiedName === row.name
              ? t('cleanup.gc.docker.paused.copied')
              : t('cleanup.gc.docker.paused.copy', { name: row.name })
          "
          data-testid="docker-paused-copy"
          @click="copy(row)"
        >
          <Check
            v-if="copiedName === row.name"
            :size="12"
            :stroke-width="1.7"
            class="text-green"
            aria-hidden="true"
          />
          <Copy v-else :size="12" :stroke-width="1.7" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <div v-if="view.more > 0" class="text-caption text-text-4" data-testid="docker-paused-more">
      {{ t('cleanup.gc.docker.paused.more', { n: view.more }) }}
    </div>
    <div class="text-caption leading-4 text-text-3">{{ t('cleanup.gc.docker.paused.note') }}</div>
  </div>
</template>
