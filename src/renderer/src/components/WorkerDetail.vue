<script setup lang="ts">
/**
 * Automations phase 6, S-7 — the worker detail (design.md §6 "Automations (takeover)" → "Worker
 * detail", PRD §7.12): the strip of its state, the title block, the progress path, What happened,
 * The deal and Its session. It sits inside the takeover's own state (`{ view: 'worker', id }`);
 * the header (back crumb, Open session, Wake now, End it) belongs to `AutomationsView.vue`.
 *
 * The worker itself is the store's, so it moves with every push; its history is read with
 * `workers:get` when the screen opens and whenever the worker changes.
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Check,
  CircleStop,
  Clock,
  CornerDownRight,
  Flag,
  Hand,
  MessageSquare,
  Moon,
  RefreshCw,
  ShieldCheck,
  Target,
  TriangleAlert,
  X,
  Zap
} from '@lucide/vue'
import type { StartupMode, WorkerDetailView } from '../../../preload'
import { useSessionsStore } from '../stores/sessions'
import { useWorkersStore } from '../stores/workers'
import { folderHue } from '../lib/folder-hue'
import {
  cardState,
  dealModel,
  finishIcon,
  happenedDays,
  pathPoints,
  sessionText,
  stripModel,
  workerAllowed,
  type Allowed,
  type HappenedIcon,
  type StripAction,
  type Translate
} from '../lib/workers-view'
import { FINISH_ICON, handedOffBy } from './WorkerCard.vue'
import WorkerPath from './WorkerPath.vue'
import WorkerStatePill from './WorkerStatePill.vue'
import Button from './ui/Button.vue'

const props = defineProps<{
  id: string
  nameOf: (folder: string) => string
  now: number
}>()

const workers = useWorkersStore()
const sessions = useSessionsStore()
const { t, locale } = useI18n()
const tr = t as Translate

const detail = ref<WorkerDetailView | null>(null)
let reading = 0

const worker = computed(() => workers.items.find((w) => w.id === props.id) ?? detail.value)

watch(
  () => [props.id, workers.items.find((w) => w.id === props.id)] as const,
  async ([id]) => {
    const me = ++reading
    const got = await window.api.workersGet(id).catch(() => null)
    if (me === reading && got) detail.value = got
  },
  { immediate: true }
)

const events = computed(() => (detail.value?.id === props.id ? detail.value.events : []))
const hue = computed(() => (worker.value ? folderHue(worker.value.folder) : ''))
const startedBy = computed(() => (worker.value ? handedOffBy(worker.value, t) : null))

const subtitle = computed(() => {
  const w = worker.value
  if (!w) return ''
  const by = startedBy.value
    ? t('automations.worker.handedOff', { name: startedBy.value })
    : t(
        w.origin.by === 'session'
          ? 'automations.worker.startedByAgent'
          : 'automations.worker.startedByYou'
      )
  return [props.nameOf(w.folder), w.branch, by].filter((part) => !!part).join(' · ')
})

const strip = computed(() =>
  worker.value ? stripModel(worker.value, events.value, props.now, tr, locale.value) : null
)
const points = computed(() => (worker.value ? pathPoints(worker.value, tr, locale.value) : []))
const days = computed(() =>
  worker.value
    ? happenedDays(worker.value, events.value, {
        now: props.now,
        t: tr,
        locale: locale.value,
        startedBy: startedBy.value
      })
    : []
)
const deal = computed(() => (worker.value ? dealModel(worker.value, props.now, tr) : null))
/** The mode a session of this folder starts with now, read again at every wake. */
const startup = ref<{ folder: string; mode: StartupMode } | null>(null)
const allowed = computed<Allowed>(() => {
  const w = worker.value
  if (!w) return { text: '' }
  const read = startup.value?.folder === w.folder ? startup.value.mode : null
  return workerAllowed(w, read, tr)
})
let startupReads = 0
watch(
  // Three getters, not one array: every push replaces the worker, which is no reason to read again.
  [() => worker.value?.folder, () => worker.value?.wakeCount, () => worker.value?.state] as const,
  async ([folder]) => {
    const me = ++startupReads
    if (!folder) return
    // What the last read said is not what this one will say, but a warning stays until it lands.
    if (startup.value?.folder !== folder || !allowed.value.warn) startup.value = null
    const mode = await window.api.claudeConfigStartupMode(folder).catch(() => null)
    if (me === startupReads) startup.value = { folder, mode: mode ?? { kind: 'unknown' } }
  },
  { immediate: true }
)
const context = computed(() => {
  const percent = worker.value?.contextPercent
  return percent === undefined ? null : Math.round(Math.min(100, Math.max(0, percent)))
})

const STRIP_BOX = {
  run: 'border-green-line bg-green-soft',
  you: 'border-warning-line bg-warning-soft',
  bad: 'border-red-line bg-red-soft',
  ok: 'border-border bg-sidebar',
  wait: 'border-border bg-sidebar'
} as const
const STRIP_ICON = {
  run: { icon: Zap, ink: 'text-green' },
  you: { icon: Hand, ink: 'text-warning' },
  bad: { icon: TriangleAlert, ink: 'text-red' },
  ok: { icon: Check, ink: 'text-green' },
  wait: { icon: Clock, ink: 'text-text-3' }
} as const

const ACTION_KEY: Record<StripAction, string> = {
  stop: 'automations.worker.stop',
  answer: 'automations.worker.answerInSession',
  extend: 'automations.worker.more',
  tryAgain: 'automations.worker.tryAgain',
  openPr: 'automations.worker.openPr',
  confirmNo: 'automations.needs.confirmNo',
  confirmYes: 'automations.needs.confirmYes'
}

/** These change nothing, so a read-only file does not stop them. */
const LOOKS: readonly StripAction[] = ['answer', 'openPr']

function press(action: StripAction): void {
  const w = worker.value
  if (!w) return
  if (action === 'answer') {
    if (w.sessionId) sessions.activateSession(w.sessionId)
    return
  }
  if (action === 'openPr') {
    if (w.pr) {
      void window.api.shellOpenExternal(`https://github.com/${w.pr.repo}/pull/${w.pr.number}`)
    }
    return
  }
  if (action === 'confirmNo' || action === 'confirmYes') {
    void workers.confirm(w.id, action === 'confirmYes')
    return
  }
  void workers[action](w.id)
}

const HAPPENED: Record<HappenedIcon, { icon: typeof Zap; ink: string }> = {
  woke: { icon: Zap, ink: 'text-warning' },
  done: { icon: Check, ink: 'text-green' },
  slept: { icon: Moon, ink: 'text-text-3' },
  asked: { icon: Hand, ink: 'text-warning' },
  answered: { icon: Hand, ink: 'text-text-3' },
  stopped: { icon: X, ink: 'text-red' },
  start: { icon: CornerDownRight, ink: 'text-text-3' },
  fresh: { icon: RefreshCw, ink: 'text-text-3' }
}
</script>

<template>
  <div
    v-if="worker && deal"
    data-dsqa-part="worker-detail"
    :data-state="cardState(worker)"
    class="flex min-w-0 flex-col gap-4"
    :class="`fh-${hue}`"
  >
    <div
      v-if="strip"
      :role="strip.tone === 'you' ? 'alert' : 'status'"
      data-dsqa-part="strip"
      :data-tone="strip.tone"
      class="flex min-h-11 min-w-0 flex-wrap items-center gap-2.5 rounded-[var(--radius)] border py-[7px] pr-2 pl-3.5 transition-colors duration-[var(--dur-slow)] motion-reduce:transition-none"
      :class="STRIP_BOX[strip.tone]"
    >
      <component
        :is="STRIP_ICON[strip.tone].icon"
        :size="14"
        :stroke-width="1.7"
        class="flex-none"
        :class="STRIP_ICON[strip.tone].ink"
        aria-hidden="true"
      />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="text-[12.5px] leading-[18px] font-medium text-text">{{ strip.title }}</span>
        <span v-if="strip.sub" class="text-[11px] leading-4 text-text-3">{{ strip.sub }}</span>
        <span
          v-if="strip.chips.length > 0"
          class="mt-1 flex min-w-0 flex-wrap items-center gap-1.5"
          :aria-label="$t('automations.worker.readyAnswers')"
        >
          <span class="text-[11px] leading-4 text-text-3">{{
            $t('automations.worker.readyAnswers')
          }}</span>
          <span
            v-for="answer in strip.chips"
            :key="answer"
            data-dsqa-part="ready-answer"
            :title="answer"
            class="inline-flex max-w-full min-w-0 text-[11px] leading-4 text-text-2"
          >
            “<span class="min-w-0 truncate">{{ answer }}</span
            >”
          </span>
        </span>
      </span>
      <span class="flex flex-none items-center gap-1.5">
        <Button
          v-for="(action, i) in strip.actions"
          :key="action"
          :variant="i === strip.actions.length - 1 ? 'soft' : 'ghost'"
          size="xs"
          :data-action="action"
          :disabled="!!workers.readOnly && !LOOKS.includes(action)"
          :title="
            !!workers.readOnly && !LOOKS.includes(action) ? $t('automations.readOnly') : undefined
          "
          @click="press(action)"
        >
          <CircleStop
            v-if="action === 'stop'"
            :size="12"
            :stroke-width="1.7"
            aria-hidden="true"
          />{{ $t(ACTION_KEY[action], { n: worker.pr?.number ?? '' }) }}
        </Button>
      </span>
    </div>

    <div data-dsqa-part="title-block" class="flex min-w-0 items-center gap-3.5">
      <span
        data-dsqa-part="avatar"
        aria-hidden="true"
        class="worker-avatar flex size-11 flex-none items-center justify-center rounded-[var(--radius-lg)]"
      >
        <component :is="FINISH_ICON[finishIcon(worker)]" :size="20" :stroke-width="1.7" />
      </span>
      <div class="flex min-w-0 flex-1 flex-col">
        <h2
          data-dsqa-part="title"
          class="truncate text-[20px] leading-7 font-medium tracking-[-0.015em] text-text"
          :title="worker.goal"
        >
          {{ worker.goal }}
        </h2>
        <p class="truncate text-[12.5px] leading-[18px] text-text-2" :title="subtitle">
          {{ subtitle }}
        </p>
      </div>
      <WorkerStatePill :state="cardState(worker)" />
    </div>

    <section
      data-dsqa-part="progress"
      class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 pt-[18px] pb-3.5"
      :aria-label="$t('automations.worker.progress')"
    >
      <WorkerPath :points="points" size="lg" />
    </section>

    <div data-dsqa-part="columns" class="detail-columns grid items-start gap-4">
      <section
        data-dsqa-part="happened"
        class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 py-3"
        :aria-label="$t('automations.worker.happened')"
      >
        <h3
          class="mb-1 flex min-h-6 items-center text-[13px] leading-[18px] font-semibold text-text"
        >
          {{ $t('automations.worker.happened') }}
        </h3>
        <template v-for="day in days" :key="day.key">
          <div
            data-dsqa-part="day-label"
            class="pt-2.5 pb-1 text-[10.5px] leading-[14px] font-medium tracking-[0.07em] text-text-4 uppercase"
          >
            {{ day.label }}
          </div>
          <div
            v-for="(row, i) in day.rows"
            :key="`${row.at}-${i}`"
            data-dsqa-part="happened-row"
            :data-icon="row.icon"
            class="flex min-h-[34px] min-w-0 items-center gap-2.5"
          >
            <span class="w-10 flex-none font-mono text-[11px] leading-4 text-text-4 tabular-nums">{{
              row.time
            }}</span>
            <component
              :is="HAPPENED[row.icon].icon"
              :size="14"
              :stroke-width="1.7"
              class="flex-none"
              :class="HAPPENED[row.icon].ink"
              aria-hidden="true"
            />
            <span
              class="min-w-0 flex-1 truncate text-[12.5px] leading-[18px] text-text-2"
              :title="row.text"
              >{{ row.text }}</span
            >
          </div>
        </template>
      </section>

      <div class="flex min-w-0 flex-col gap-4">
        <section
          data-dsqa-part="deal"
          class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 py-3"
          :aria-label="$t('automations.worker.deal')"
        >
          <h3
            class="mb-1 flex min-h-6 items-center text-[13px] leading-[18px] font-semibold text-text"
          >
            {{ $t('automations.worker.deal') }}
          </h3>
          <dl class="deal">
            <div class="flex gap-2.5 py-2">
              <Flag :size="14" :stroke-width="1.7" class="kv-icon" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <dt class="kv-caption">{{ $t('automations.worker.endsWhen') }}</dt>
                <dd class="kv-value">{{ deal.ends }}</dd>
              </div>
            </div>
            <div class="flex gap-2.5 py-2">
              <Zap :size="14" :stroke-width="1.7" class="kv-icon" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <dt class="kv-caption">{{ $t('automations.worker.wakesWhen') }}</dt>
                <dd class="kv-value">{{ deal.wakes }}</dd>
                <dd
                  v-if="deal.note"
                  data-dsqa-part="unreadable-note"
                  class="mt-1 text-[11px] leading-4 text-warning"
                >
                  {{ deal.note }}
                </dd>
              </div>
            </div>
            <div class="flex gap-2.5 py-2">
              <Target :size="14" :stroke-width="1.7" class="kv-icon" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <dt class="kv-caption">{{ $t('automations.worker.givesUpAfter') }}</dt>
                <dd class="kv-value">{{ deal.givesUp }}</dd>
                <dd class="mt-1.5">
                  <span aria-hidden="true" class="meter"
                    ><span :style="{ width: `${deal.meter.ratio * 100}%` }"
                  /></span>
                  <span class="mt-1 block text-[11px] leading-4 text-text-3">{{
                    deal.meter.text
                  }}</span>
                </dd>
              </div>
            </div>
            <div class="flex gap-2.5 py-2">
              <ShieldCheck :size="14" :stroke-width="1.7" class="kv-icon" aria-hidden="true" />
              <div class="min-w-0 flex-1">
                <dt class="kv-caption">{{ $t('automations.worker.allowed') }}</dt>
                <dd data-dsqa-part="allowed" class="kv-value">
                  <div
                    v-if="allowed.warn"
                    class="mt-1 rounded-[5px] border border-red-line bg-red-soft px-2.5 py-[9px] text-[11.5px] leading-[17px]"
                  >
                    {{ allowed.text }}
                  </div>
                  <template v-else>{{ allowed.text }}</template>
                  <span v-if="allowed.mode" class="mt-1 block text-[11px] leading-4 text-text-3">{{
                    $t('automations.worker.form.mode', { mode: allowed.mode })
                  }}</span>
                </dd>
              </div>
            </div>
          </dl>
        </section>

        <section
          data-dsqa-part="its-session"
          class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 py-3"
          :aria-label="$t('automations.worker.itsSession')"
        >
          <h3
            class="mb-1 flex min-h-6 items-center text-[13px] leading-[18px] font-semibold text-text"
          >
            {{ $t('automations.worker.itsSession') }}
          </h3>
          <div class="flex gap-2.5 py-2">
            <MessageSquare :size="14" :stroke-width="1.7" class="kv-icon" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <p class="kv-caption">{{ $t('automations.worker.conversation') }}</p>
              <p class="kv-value">{{ sessionText(worker, tr) }}</p>
              <template v-if="context !== null">
                <span aria-hidden="true" class="meter mt-1.5"
                  ><span :style="{ width: `${context}%` }"
                /></span>
                <span class="mt-1 block text-[11px] leading-4 text-text-3">{{
                  $t('automations.worker.context', { p: context })
                }}</span>
              </template>
              <p class="mt-1 text-[11px] leading-4 text-text-3">
                {{ $t('automations.worker.contextHint') }}
              </p>
            </div>
          </div>
        </section>
      </div>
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
.worker-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
.deal > div + div {
  border-top: 1px solid var(--color-border);
}
.kv-icon {
  margin-top: 2px;
  flex: none;
  color: var(--color-text-3);
}
.kv-caption {
  font-size: 11px;
  line-height: 16px;
  color: var(--color-text-3);
}
.kv-value {
  font-size: 12.5px;
  line-height: 18px;
  color: var(--color-text-2);
}
.meter {
  display: block;
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--color-border-2);
}
.meter > span {
  display: block;
  height: 100%;
  background: var(--color-text-3);
}
</style>
