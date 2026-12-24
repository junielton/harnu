<script setup lang="ts">
/**
 * Automations phase 6, S-7 — the Workers section (design.md §6 "Automations (takeover)" → "Workers
 * section", PRD §7.7, §7.16), on the main screen and on a project's detail: the card grid, its
 * empty line and the finished fold.
 *
 * The order is held while the pointer is over the grid, and a job that just finished stays among
 * the cards until the store lets it go.
 */
import { computed, ref } from 'vue'
import { ChevronDown, ChevronRight, Moon, Plus, Target } from '@lucide/vue'
import type { WorkerView } from '../../../preload'
import { useWorkersStore } from '../stores/workers'
import { finishedSince, overviewCards } from '../lib/workers-view'
import WorkerCard from './WorkerCard.vue'
import Button from './ui/Button.vue'

const props = defineProps<{
  workers: readonly WorkerView[]
  nameOf: (folder: string) => string
  now: number
  /** How far back the finished fold reaches. */
  finishedFor: number
  /** The fold's words: "Finished this week" on the main screen. */
  finishedLabel: string
  /** Whose "Show all" and fold these are: the main screen's, or a project's. */
  scope: string
  /** Say so when no job is in progress (the main screen). */
  showEmpty?: boolean
}>()
const emit = defineEmits<{ open: [id: string] }>()

const store = useWorkersStore()

// Made once here: a computed must not write to the store.
const fold = store.fold(props.scope)
/** The ids in the order they were drawn when the pointer came over the grid. */
const held = ref<readonly string[] | null>(null)

const overview = computed(() =>
  overviewCards(props.workers, {
    now: props.now,
    lingering: store.lingering,
    before: store.before,
    held: held.value,
    showAll: fold.showAll
  })
)
const finished = computed(() =>
  finishedSince(props.workers, props.now - props.finishedFor, store.lingering)
)
const inProgress = computed(() => props.workers.filter((w) => w.state !== 'finished').length)

function hold(): void {
  held.value = overview.value.order
}
function release(): void {
  held.value = null
}
</script>

<template>
  <section
    data-dsqa-part="section"
    data-section="workers"
    class="flex min-w-0 flex-col gap-2.5"
    :aria-label="$t('automations.workers.title')"
  >
    <div data-dsqa-part="section-header" class="flex h-6 min-w-0 items-center gap-2">
      <Target :size="14" :stroke-width="1.7" class="flex-none text-text-3" aria-hidden="true" />
      <h2
        data-dsqa-part="section-name"
        class="text-[13px] leading-[18px] font-semibold whitespace-nowrap text-text"
      >
        {{ $t('automations.workers.title') }}
      </h2>
      <span data-dsqa-part="section-count" class="font-mono text-[11px] leading-4 text-text-3">{{
        inProgress
      }}</span>
      <span
        data-dsqa-part="section-definition"
        class="min-w-0 truncate text-[11px] leading-4 text-text-3 @max-[760px]:hidden"
        >{{ $t('automations.workers.def') }}</span
      >
    </div>

    <div
      v-if="overview.total > 0"
      data-dsqa-part="worker-grid"
      class="worker-grid grid gap-3"
      @pointerenter="hold"
      @pointerleave="release"
    >
      <WorkerCard
        v-for="worker in overview.cards"
        :key="worker.id"
        :worker="worker"
        :name-of="nameOf"
        :now="now"
        @open="(id) => emit('open', id)"
      />
    </div>
    <div
      v-else-if="showEmpty"
      data-dsqa-part="workers-empty"
      class="flex min-h-14 items-center gap-3 rounded-[var(--radius-lg)] border border-dashed border-border px-3.5 text-[12.5px] text-text-3"
    >
      <Moon :size="14" :stroke-width="1.7" class="flex-none" aria-hidden="true" />
      <span class="min-w-0 flex-1">{{ $t('automations.workers.none') }}</span>
      <Button
        variant="soft"
        size="xs"
        data-action="new-worker"
        :disabled="!!store.readOnly"
        :title="store.readOnly ? $t('automations.readOnly') : undefined"
        @click="store.openNew()"
      >
        <Plus :size="12" :stroke-width="1.7" aria-hidden="true" />{{ $t('automations.worker.new') }}
      </Button>
    </div>
    <button
      v-if="overview.hidden > 0"
      type="button"
      data-dsqa-part="workers-more"
      class="section-fold flex h-8 w-full items-center px-0.5 text-left text-[12px] text-text-3 transition-colors hover:text-text"
      @click="fold.showAll = true"
    >
      {{ $t('automations.workers.showAll', { n: overview.total }) }}
    </button>

    <template v-if="finished.length > 0">
      <button
        type="button"
        data-dsqa-part="finished-fold"
        class="section-fold flex h-8 w-full items-center gap-2 px-0.5 text-left text-[12px] text-text-3 transition-colors hover:text-text"
        :aria-expanded="fold.finishedOpen"
        @click="fold.finishedOpen = !fold.finishedOpen"
      >
        <component
          :is="fold.finishedOpen ? ChevronDown : ChevronRight"
          :size="13"
          :stroke-width="1.7"
          class="flex-none"
          aria-hidden="true"
        />
        {{ finishedLabel }}
        <span class="font-mono text-[11px] leading-4">{{ finished.length }}</span>
      </button>
      <div
        v-if="fold.finishedOpen"
        data-dsqa-part="finished-card"
        class="finished-card min-w-0 overflow-hidden rounded-[var(--radius-lg)] border border-border bg-sidebar"
      >
        <WorkerCard
          v-for="worker in finished"
          :key="worker.id"
          variant="row"
          :worker="worker"
          :name-of="nameOf"
          :now="now"
          @open="(id) => emit('open', id)"
        />
      </div>
    </template>
  </section>
</template>

<style scoped>
.worker-grid {
  grid-template-columns: repeat(auto-fill, minmax(min(340px, 100%), 1fr));
}
.finished-card > * + * {
  border-top: 1px solid var(--color-border);
}
.section-fold:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: -2px;
}
</style>
