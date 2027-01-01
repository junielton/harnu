<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { X } from '@lucide/vue'
import Button from './ui/Button.vue'
import { useMemoryImportStore } from '../stores/memory-import'
import { useMemoryStore } from '../stores/memory'
import type { MemoryImportState } from '../../../preload'

/**
 * The foot of the Memory pane (design.md §6 — Memory pane, "Import strip"): one line, the button
 * and, while the import is still offered, a close button; once pressed, what the import would do,
 * its progress and its result. Below the scroll body, so nothing above it moves as it changes.
 */
const props = defineProps<{
  folder: string
  /** The pane above shows a "Turn on" for the summaries, so the strip shows none. */
  turnOnOffered?: boolean
  /** The offer was closed in this pane: its cell stays, so no button slides under the pointer. */
  heldCell?: boolean
}>()
const emit = defineEmits<{ imported: []; closed: [] }>()

const { t } = useI18n()
const imports = useMemoryImportStore()
const memory = useMemoryStore()

const state = computed<MemoryImportState>(() => imports.peek(props.folder) ?? { phase: 'idle' })
function close(): void {
  imports.closeOffer(props.folder)
  emit('closed')
}

onMounted(() => void imports.send(props.folder, 'state'))
watch(
  () => props.folder,
  (folder) => void imports.send(folder, 'state')
)
// The pages are on disk by the end of a run: the timeline above has to show them.
watch(
  () => state.value.phase,
  (phase, before) => {
    if (phase === 'done' && before === 'running') emit('imported')
  }
)

/** The sessions left out, each reason with its count. */
function leftOut(skipped: Extract<MemoryImportState, { phase: 'nothing' }>['skipped']): string {
  const list = Object.entries(skipped)
    .map(([why, count]) => t(`memoryPane.import.skip.${why}`, { count }, count))
    .join(', ')
  return list ? t('memoryPane.import.leftOut', { list }) : ''
}

/** The same words the pane uses above the hot note, naming the file. */
const unreadable = (file = 'session-digests.json'): string =>
  t('memoryPane.injection.digestsUnreadable', { file })

/** The sentences of the current state, one per line. */
const lines = computed<string[]>(() => {
  const s = state.value
  const out: string[] = []
  switch (s.phase) {
    case 'idle':
      // Not said once a run or a count left nothing waiting: it would not be true.
      out.push(s.complete ? '' : t('memoryPane.import.offer'))
      break
    case 'scanning':
      out.push(
        s.total
          ? t('memoryPane.import.countingOf', { done: s.done, total: s.total })
          : t('memoryPane.import.counting')
      )
      break
    case 'off':
      out.push(t('memoryPane.import.off'))
      break
    case 'nothing':
      out.push(t('memoryPane.import.nothing'), leftOut(s.skipped))
      break
    case 'ready':
      out.push(
        t('memoryPane.import.ready', { count: s.count, from: s.from, to: s.to }, s.count),
        t('memoryPane.import.local'),
        s.gone ? t('memoryPane.import.gone', { count: s.gone }, s.gone) : '',
        s.beforeOn ? t('memoryPane.import.beforeOn', { count: s.beforeOn }, s.beforeOn) : '',
        leftOut(s.skipped)
      )
      break
    case 'running':
      out.push(t('memoryPane.import.writing', { done: s.done, total: s.total }))
      break
    case 'done':
      out.push(
        !s.stopped
          ? ''
          : s.stopped === 'switch-unreadable'
            ? unreadable(s.file)
            : t(`memoryPane.import.stopped.${s.stopped}`),
        t('memoryPane.import.written', { count: s.counts.written }, s.counts.written),
        s.counts.failed
          ? t('memoryPane.import.failed', { count: s.counts.failed }, s.counts.failed)
          : '',
        leftOut(s.counts.skipped)
      )
      break
    case 'error':
      out.push(
        s.reason === 'switch-unreadable'
          ? unreadable(s.file)
          : t(`memoryPane.import.error.${s.reason}`)
      )
      break
  }
  return out.filter(Boolean)
})

const progress = computed<number | null>(() => {
  const s = state.value
  if (s.phase !== 'running' && s.phase !== 'scanning') return null
  return s.total ? (s.done / s.total) * 100 : null
})

/**
 * What a screen reader is told: the sentences of each answer, and for the count and the run one
 * line that holds still, not one per session. Nothing before the operator presses the button.
 */
const announcement = computed<string>(() => {
  const s = state.value
  if (s.phase === 'idle') return ''
  if (s.phase === 'scanning') return t('memoryPane.import.counting')
  if (s.phase === 'running') {
    return t('memoryPane.import.writingStarted', { total: s.total }, s.total)
  }
  return lines.value.join(' ')
})

// A change of state replaces the buttons, and keyboard focus that was here must not fall to the
// page. It lands on the last button, the one that writes nothing.
const root = ref<HTMLElement | null>(null)
watch(
  () => state.value.phase,
  async () => {
    if (!root.value?.contains(document.activeElement)) return
    await nextTick()
    Array.from(root.value?.querySelectorAll('button') ?? [])
      .at(-1)
      ?.focus()
  }
)

const send = (action: 'scan' | 'start' | 'stop' | 'dismiss'): void =>
  void imports.send(props.folder, action)

// Import and Cancel appear where "Import older sessions" was: the second click of a double-click
// on that one must press neither, so none of the strip's buttons takes it.
function dropSecondClick(event: MouseEvent): void {
  if (event.detail > 1) event.stopPropagation()
}

// Main's "off" answer outlives the switch: with the summaries on again, whoever turned them on,
// it counts again.
const stale = computed(
  () => state.value.phase === 'off' && memory.peekSessionDigests(props.folder) === true
)
watch(
  stale,
  async (now) => {
    // Read again first: a copy behind main's would count, be told "off", and count again.
    if (now && (await memory.loadSessionDigests(props.folder))) send('scan')
  },
  { immediate: true }
)

async function turnOn(): Promise<void> {
  await memory.setSessionDigestsEnabled(props.folder, true)
  // Once on, the watch above counts; a switch file that cannot be read still has to be said.
  if (memory.digestsUnreadable) send('scan')
}
</script>

<template>
  <div
    ref="root"
    class="shrink-0 border-t border-border bg-surface"
    style="padding: 6px 8px"
    data-testid="memory-import"
    :data-phase="state.phase"
    @click.capture="dropSecondClick"
  >
    <span class="sr-only" aria-live="polite">{{ announcement }}</span>
    <div
      v-if="progress !== null"
      class="overflow-hidden rounded-xs bg-surface-2"
      style="height: 3px; margin-bottom: 4px"
      role="progressbar"
      :aria-label="$t('memoryPane.import.open')"
      :aria-valuenow="Math.round(progress)"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <div class="h-full bg-accent" :style="{ width: `${progress}%` }" />
    </div>
    <div class="flex items-end" style="gap: 8px; min-height: 24px">
      <div
        class="min-w-0 flex-1 text-text-3"
        style="padding: 4px 0; font-size: 11px; line-height: 1.45"
      >
        <div v-for="line in lines" :key="line">{{ line }}</div>
      </div>
      <template v-if="state.phase === 'idle'">
        <Button size="xs" variant="ghost" @click="send('scan')">
          {{ $t('memoryPane.import.open') }}
        </Button>
        <!-- A 16px cell, centred on the 24px button beside it. -->
        <button
          v-if="imports.offered(folder)"
          type="button"
          class="mb-1 flex size-4 shrink-0 items-center justify-center rounded-xs text-text-3 transition-colors hover:bg-surface-2 hover:text-text"
          :title="$t('memoryPane.import.dismiss')"
          :aria-label="$t('memoryPane.import.dismiss')"
          @click="close"
        >
          <X :size="12" :stroke-width="1.6" />
        </button>
        <span v-else-if="heldCell" class="size-4 shrink-0" aria-hidden="true" />
      </template>
      <template v-else-if="state.phase === 'ready'">
        <Button size="xs" variant="primary" @click="send('start')">
          {{ $t('memoryPane.import.run') }}
        </Button>
        <Button size="xs" variant="ghost" @click="send('dismiss')">
          {{ $t('memoryPane.import.cancel') }}
        </Button>
      </template>
      <Button v-else-if="state.phase === 'running'" size="xs" variant="ghost" @click="send('stop')">
        {{ $t('memoryPane.import.stop') }}
      </Button>
      <Button
        v-else-if="state.phase === 'scanning'"
        size="xs"
        variant="ghost"
        @click="send('stop')"
      >
        {{ $t('memoryPane.import.cancel') }}
      </Button>
      <template v-else>
        <Button
          v-if="state.phase === 'off' && !turnOnOffered"
          size="xs"
          variant="soft"
          @click="turnOn"
        >
          {{ $t('memoryPane.import.turnOn') }}
        </Button>
        <Button size="xs" variant="ghost" @click="send('dismiss')">
          {{ $t('memoryPane.import.close') }}
        </Button>
      </template>
    </div>
  </div>
</template>
