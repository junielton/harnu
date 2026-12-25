<script setup lang="ts">
/**
 * Automations P4 S-6 — the project detail (design.md §6 "Automations (takeover)" → "Project
 * detail", PRD §7.13). Phase 6 adds its workers above its automations. It sits inside the takeover's own
 * state (`{ view: 'project', id: folder }`); the header (back crumb, **New here**) belongs to
 * `AutomationsView.vue`.
 *
 * The title block (avatar 44 in the folder's colour, the project's name, "{n} automations"),
 * its automations in **one** card (the main screen's rows, ordered the same way), and on the
 * right _What happened here_: the runs of all of them for the last 7 days, read with one
 * `automations:projectRuns` call when the detail opens.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleCheck, Radio, Target, Wrench } from '@lucide/vue'
import type { AutomationRun, AutomationView, WorkerDetailView } from '../../../preload'
import { useAutomationsStore } from '../stores/automations'
import { useWorkersStore } from '../stores/workers'
import { folderWorkers, projectDays, projectEvents, PROJECT_FINISHED_MS } from '../lib/workers-view'
import {
  clockTime,
  dayBarsLabel,
  dayLabel,
  groupAutomations,
  rowCaption,
  isOwnRunSkip,
  runDays,
  runWhat,
  SUBJECT_HUE,
  type Translate
} from '../lib/automations-view'
import { folderHue, folderInitial } from '../lib/folder-hue'
import AutomationRow, { SUBJECT_ICON } from './AutomationRow.vue'
import WorkersSection from './WorkersSection.vue'

const props = defineProps<{
  folder: string
  automations: readonly AutomationView[]
  nameOf: (folder: string) => string
  now: number
}>()
const emit = defineEmits<{ openAutomation: [id: string]; openWorker: [id: string] }>()

const store = useAutomationsStore()
const workers = useWorkersStore()
const { t, locale } = useI18n()
const tr = t as Translate

const name = computed(() => props.nameOf(props.folder))
const hue = computed(() => folderHue(props.folder))
const mine = computed(() => props.automations.filter((a) => a.folders.includes(props.folder)))
const here = computed(() => workers.items.filter((w) => w.folder === props.folder))
const inProgress = computed(() => folderWorkers(workers.items, props.folder).length)
/** "3 workers · 1 automation"; a part only when it has something, but one of them always. */
const counts = computed(() =>
  [
    inProgress.value > 0
      ? t('automations.workers.chip', { n: inProgress.value }, inProgress.value)
      : '',
    mine.value.length > 0 || inProgress.value === 0
      ? t('automations.project.count', { n: mine.value.length }, mine.value.length)
      : ''
  ]
    .filter(Boolean)
    .join(' · ')
)
/** The one card: the main screen's By project card for this folder, without its header. */
const rows = computed(
  () =>
    groupAutomations(mine.value, 'project', props.nameOf, props.now).find(
      (g) => g.folder === props.folder
    )?.rows ?? []
)
const captions = computed(() =>
  rows.value.map((r) => rowCaption(r.automation, 'project', tr, props.nameOf))
)

const barsLabels = computed(() =>
  rows.value.map((r) => dayBarsLabel(r.automation.days, tr, locale.value))
)

const runs = ref<AutomationRun[]>([])
const readAt = ref(Date.now())
let reading = 0

// One call per open: the project's runs of every automation, for 7 days.
watch(
  () => props.folder,
  async (folder) => {
    const me = ++reading
    runs.value = []
    const got = await store.projectRuns(folder).catch(() => [] as AutomationRun[])
    if (me !== reading) return
    runs.value = got
    readAt.value = Date.now()
  },
  { immediate: true }
)

const byId = computed(() => new Map(props.automations.map((a) => [a.id, a])))
/** What each worker here did, read again when one of them changes. */
const histories = ref<WorkerDetailView[]>([])
let readingWorkers = 0
watch(
  () => here.value.map((w) => `${w.id} ${w.activeAt} ${w.state}`).join('\n'),
  async () => {
    const me = ++readingWorkers
    const got = await Promise.all(
      here.value.map((w) => window.api.workersGet(w.id).catch(() => null))
    )
    if (me === readingWorkers)
      histories.value = got.filter((d) => !!d?.events) as WorkerDetailView[]
  },
  { immediate: true }
)

/** Runs of automations that still exist; a deleted one's history is gone with it. */
const days = computed(() =>
  projectDays(
    runDays(runs.value.filter((r) => byId.value.has(r.workerId))),
    projectEvents(histories.value, props.now, tr)
  )
)

const keyOf = (r: AutomationRun): string => `${r.workerId}\u0000${r.startedAt}`
const automationOf = (r: AutomationRun): AutomationView | undefined => byId.value.get(r.workerId)
const iconOf = (a: AutomationView | undefined): typeof Wrench =>
  (a && SUBJECT_ICON[a.subject]) || Wrench
</script>

<template>
  <div data-dsqa-part="project-detail" class="flex min-w-0 flex-col gap-4">
    <div
      data-dsqa-part="title-block"
      class="flex min-w-0 items-center gap-3.5"
      :class="`fh-${hue}`"
    >
      <span
        data-dsqa-part="avatar"
        aria-hidden="true"
        class="title-avatar flex size-11 flex-none items-center justify-center rounded-[var(--radius-lg)] text-[18px] font-bold"
        >{{ folderInitial(name) }}</span
      >
      <div class="flex min-w-0 flex-1 flex-col">
        <h2
          data-dsqa-part="title"
          class="truncate text-[20px] leading-7 font-medium tracking-[-0.015em] text-text"
          :title="folder"
        >
          {{ name }}
        </h2>
        <p class="truncate text-[12.5px] leading-[18px] text-text-2">
          {{ counts }}
        </p>
      </div>
    </div>

    <div data-dsqa-part="columns" class="detail-columns grid items-start gap-4">
      <div class="flex min-w-0 flex-col gap-7">
        <WorkersSection
          v-if="here.length > 0"
          :workers="here"
          :name-of="nameOf"
          :now="now"
          :scope="folder"
          :finished-for="PROJECT_FINISHED_MS"
          :finished-label="$t('automations.workers.finishedEarlier')"
          @open="(id) => emit('openWorker', id)"
        />
        <div
          v-if="rows.length > 0"
          data-dsqa-part="card"
          :data-folder="folder"
          class="min-w-0 overflow-hidden rounded-[var(--radius-lg)] border border-border bg-sidebar"
          :class="`fh-${hue}`"
          :aria-label="$t('automations.title')"
          role="group"
        >
          <AutomationRow
            :rows="rows"
            :captions="captions"
            :bars-labels="barsLabels"
            @open="(id) => emit('openAutomation', id)"
          />
        </div>
      </div>

      <section
        data-dsqa-part="runs"
        class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 py-3"
        :aria-label="$t('automations.project.happened')"
      >
        <h3
          class="mb-1 flex min-h-6 items-center text-[13px] leading-[18px] font-semibold text-text"
        >
          {{ $t('automations.project.happened') }}
        </h3>
        <template v-for="day in days" :key="day.date">
          <div
            data-dsqa-part="day-label"
            class="pt-2.5 pb-1 text-[10.5px] leading-[14px] font-medium tracking-[0.07em] text-text-4 uppercase"
          >
            {{ dayLabel(day, readAt, tr, locale) }}
          </div>
          <template v-for="row in day.rows" :key="'run' in row ? keyOf(row.run) : row.worker.id">
            <div
              v-if="'worker' in row"
              data-dsqa-part="worker-event-row"
              class="flex min-h-[34px] min-w-0 items-center gap-2.5"
            >
              <span
                class="w-10 flex-none font-mono text-[11px] leading-4 text-text-4 tabular-nums"
                >{{ row.worker.time }}</span
              >
              <component
                :is="row.worker.done ? CircleCheck : Target"
                :size="14"
                :stroke-width="1.7"
                class="flex-none"
                :class="row.worker.done ? 'text-green' : 'text-text-3'"
                aria-hidden="true"
              />
              <span
                class="min-w-0 flex-1 truncate text-[12.5px] leading-[18px]"
                :class="row.worker.done ? 'text-text' : 'text-text-2'"
                :title="row.worker.text"
                >{{ row.worker.text }}</span
              >
            </div>
            <div
              v-else
              data-dsqa-part="run-row"
              :data-kind="row.run.status === 'ok' ? 'useful' : 'failed'"
              class="flex min-h-[34px] min-w-0 items-center gap-2.5"
            >
              <span
                data-dsqa-part="run-time"
                class="w-10 flex-none font-mono text-[11px] leading-4 text-text-4 tabular-nums"
                >{{ clockTime(row.run.startedAt) }}</span
              >
              <span
                aria-hidden="true"
                class="mini-avatar flex size-[18px] flex-none items-center justify-center rounded-[var(--radius-xs)]"
                :class="`fh-${SUBJECT_HUE[automationOf(row.run)?.subject ?? 'upkeep']}`"
              >
                <component :is="iconOf(automationOf(row.run))" :size="11" :stroke-width="1.7" />
              </span>
              <span
                data-dsqa-part="run-automation"
                class="w-[84px] flex-none truncate text-[11px] leading-4 text-text-3 @max-[760px]:hidden"
                :title="automationOf(row.run)?.name"
                >{{ automationOf(row.run)?.name }}</span
              >
              <span
                class="min-w-0 flex-1 truncate text-[12.5px] leading-[18px]"
                :class="
                  row.run.status === 'ok'
                    ? 'text-text-2'
                    : isOwnRunSkip(row.run)
                      ? 'text-text-3'
                      : 'text-red'
                "
                :title="
                  isOwnRunSkip(row.run) ? t('automations.detail.ownRunSkip') : runWhat(row.run)
                "
                >{{
                  isOwnRunSkip(row.run) ? t('automations.detail.ownRunSkip') : runWhat(row.run)
                }}</span
              >
            </div>
          </template>
          <div
            v-if="day.quiet > 0"
            data-dsqa-part="quiet-line"
            class="flex min-h-[34px] min-w-0 items-center gap-2.5 text-text-4"
          >
            <span class="w-10 flex-none" />
            <Radio
              :size="13"
              :stroke-width="1.7"
              class="flex-none text-text-3"
              aria-hidden="true"
            />
            <span class="min-w-0 flex-1 truncate text-[11.5px]">{{
              $t('automations.detail.quiet', { n: day.quiet }, day.quiet)
            }}</span>
          </div>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.detail-columns {
  grid-template-columns: minmax(0, 1fr) 340px;
}
@container (max-width: 1000px) {
  .detail-columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
.title-avatar,
.mini-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
</style>
