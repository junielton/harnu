<script setup lang="ts">
/**
 * Automations P4 S-6 — the automation detail (design.md §6 "Automations (takeover)" →
 * "Automation detail", PRD §7.11). It sits inside the takeover's own state (`{ view, id }`); the
 * header (back crumb, Run now, Edit, delete, the switch) belongs to `AutomationsView.vue`.
 *
 * The strip shows only when the automation is off or paused: the same cause as its Needs you
 * row, and that row's solving action as its one button (**Turn on** when it is only off). The
 * title block, then two columns: _What it did_ (a run in progress first, with **Stop**; the
 * useful and failed runs one per row; one quiet line a day; one row open at a time) and, on the
 * right, _The rule_ (`describeRule`, whose When is `describeAutomation`'s) and _In {n} projects_.
 *
 * _What it did_ reads the automation's run file when the detail opens, and again when main
 * pushes a change to this automation (a run ended). The main screen never does (R-13).
 */
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  Bell,
  ChevronDown,
  ChevronRight,
  CirclePause,
  Clock,
  Cpu,
  Funnel,
  Radio,
  Shield,
  Sparkle,
  TriangleAlert,
  Wrench,
  Zap
} from '@lucide/vue'
import type { AutomationRun, AutomationView } from '../../../preload'
import { useAutomationsStore } from '../stores/automations'
import { waitsHeld } from '../lib/bots-view'
import {
  clockTime,
  dayLabel,
  describeRule,
  detailStrip,
  doText,
  lastRunAt,
  pausedIn,
  isOwnRunSkip,
  runDays,
  runWhat,
  SUBJECT_HUE,
  type RuleLine,
  type Translate,
  formatDuration
} from '../lib/automations-view'
import { folderHue, folderInitial } from '../lib/folder-hue'
import { SUBJECT_ICON } from './AutomationRow.vue'
import DayBars from './ui/DayBars.vue'
import Button from './ui/Button.vue'
import MarkdownRenderer from './MarkdownRenderer.vue'

const props = defineProps<{
  automation: AutomationView
  nameOf: (folder: string) => string
}>()

const store = useAutomationsStore()
const { t, locale } = useI18n()
const tr = t as Translate

const runs = ref<AutomationRun[]>([])
/** When the runs were read: today and yesterday are counted from it. */
const readAt = ref(Date.now())
/** The one open run row, by its start time and project. */
const openKey = ref<string | null>(null)

let reading = 0
async function readRuns(id: string): Promise<void> {
  const mine = ++reading
  const got = await store.automationRuns(id).catch(() => [] as AutomationRun[])
  if (mine !== reading) return
  runs.value = got
  readAt.value = Date.now()
}

// A push replaces the automation object: a run may have ended, so read its runs again.
watch(
  () => props.automation,
  (a, prev) => {
    if (a.id !== prev?.id) openKey.value = null
    void readRuns(a.id)
  },
  { immediate: true }
)

const icon = computed(() => SUBJECT_ICON[props.automation.subject] ?? Wrench)
const hue = computed(() => SUBJECT_HUE[props.automation.subject] ?? 'cyan')
const what = computed(() => doText(props.automation).split('\n')[0] ?? '')
const readOnlyTip = computed(() => (store.readOnly ? t('automations.readOnly') : undefined))

// ── The strip ─────────────────────────────────────────────────────────────────────────────────
const strip = computed(() => detailStrip(props.automation, store.needs))

/** A date the operator reads: the weekday within a week, else the day and month. */
function shortDate(ms: number): string {
  const week = 6 * 24 * 60 * 60 * 1000
  return readAt.value - ms < week
    ? new Date(ms).toLocaleDateString(locale.value, { weekday: 'long' })
    : new Date(ms).toLocaleDateString(locale.value, { day: 'numeric', month: 'short' })
}

/**
 * The off strip's fact: "Off since {date}", from when it was turned off (`offAt`). One turned off
 * before the stamp existed dates from its last run (it has not run since); with no run, "Off".
 */
const offFact = computed(() => {
  const since = props.automation.offAt ?? lastRunAt(props.automation, runs.value)
  return since === undefined
    ? t('automations.state.off')
    : t('automations.detail.offSince', { date: shortDate(since) })
})

const busy = ref(false)
async function onStrip(): Promise<void> {
  const s = strip.value
  if (!s || busy.value) return
  busy.value = true
  try {
    if (s.kind === 'off') await store.setEnabled(props.automation.id, true)
    else await store.needsAct(s.row, s.action)
  } finally {
    busy.value = false
  }
}

// ── What it did ───────────────────────────────────────────────────────────────────────────────
const running = computed(() =>
  props.automation.projects
    .filter((p) => p.running)
    .map((p) => p.folder)
    .sort((x, y) => props.nameOf(x).localeCompare(props.nameOf(y)))
)
/** Automations P8: the projects where this routine of a bot waits for a worker's turn. */
const waiting = computed(() =>
  props.automation.projects.flatMap((p) => {
    const held = waitsHeld(props.automation, tr, p.folder)
    return held ? [{ folder: p.folder, ...held }] : []
  })
)
const days = computed(() => runDays(runs.value))

const keyOf = (r: AutomationRun): string => `${r.startedAt}\u0000${r.folder ?? ''}`

/** A run's project: the one it names, or the automation's only one. */
function runFolder(r: AutomationRun): string | undefined {
  return (
    r.folder ?? (props.automation.folders.length === 1 ? props.automation.folders[0] : undefined)
  )
}

/** A row's sentence: the run's own, or (T90) the own-run skip's. */
const rowText = (r: AutomationRun): string =>
  isOwnRunSkip(r) ? t('automations.detail.ownRunSkip') : runWhat(r)
const rowClass = (r: AutomationRun): string =>
  r.status === 'ok' ? 'text-text-2' : isOwnRunSkip(r) ? 'text-text-3' : 'text-red'

function toggle(r: AutomationRun): void {
  const key = keyOf(r)
  openKey.value = openKey.value === key ? null : key
}

/**
 * Why it ran, the model and how long: the open row's last line. An event run says its stored
 * trigger line (R-6: ids, enum values and short shas only, never a title) and how many events joined
 * it; a clock run says when it ran.
 */
function meta(r: AutomationRun): string {
  const time = clockTime(r.startedAt)
  const joined = r.trigger?.also?.length ?? 0
  const why = r.trigger?.line
    ? [
        t('automations.detail.ranOnEvent', { line: r.trigger.line, time }),
        ...(joined > 0 ? [t('automations.detail.joined', { n: joined }, joined)] : [])
      ]
    : [t('automations.detail.ranOnClock', { time })]
  return [...why, props.automation.model, formatDuration(r.durationMs)].join(' · ')
}

// ── The rule and the projects ───────────────────────────────────────────────────────────────
const RULE_ICON: Record<RuleLine['key'], typeof Zap> = {
  when: Zap,
  onlyIf: Funnel,
  do: Sparkle,
  allowed: Shield,
  tells: Bell,
  runsOn: Cpu
}
const ruleLines = computed(() => describeRule(props.automation, tr))

const projects = computed(() =>
  [...props.automation.projects]
    .map((p) => ({
      folder: p.folder,
      name: props.nameOf(p.folder),
      paused: pausedIn(props.automation, p.folder),
      week: p.usefulThisWeek ?? 0
    }))
    .sort((x, y) => x.name.localeCompare(y.name))
)
</script>

<template>
  <div data-dsqa-part="automation-detail" class="flex min-w-0 flex-col gap-4">
    <div
      v-if="strip"
      role="status"
      data-dsqa-part="strip"
      :data-kind="strip.kind"
      class="flex min-h-11 items-center gap-2.5 rounded-[var(--radius)] border py-[7px] pr-2 pl-3.5"
      :class="strip.kind === 'paused' ? 'border-red-line bg-red-soft' : 'border-border bg-sidebar'"
    >
      <TriangleAlert
        v-if="strip.kind === 'paused'"
        :size="14"
        :stroke-width="1.7"
        class="flex-none text-red"
        aria-hidden="true"
      />
      <CirclePause
        v-else
        :size="14"
        :stroke-width="1.7"
        class="flex-none text-text-3"
        aria-hidden="true"
      />
      <!-- One line, the fact then what to do, as the mockup's strip (min 44): it wraps only when narrow. -->
      <div class="min-w-0 flex-1 text-[12.5px] leading-[18px]">
        <template v-if="strip.kind === 'off'">
          <span class="font-semibold text-text">{{ offFact }}</span>
        </template>
        <template v-else-if="strip.row.kind === 'signin'">
          <span class="font-semibold text-text">{{
            $t('automations.detail.signInStrip', { service: strip.row.text.params.service })
          }}</span>
          {{ ' ' }}<span class="text-text-2">{{ $t('automations.detail.signInStripHint') }}</span>
        </template>
        <span v-else class="font-semibold text-text">{{
          $t(strip.row.text.key, strip.row.text.params)
        }}</span>
      </div>
      <Button
        variant="soft"
        size="xs"
        :data-action="strip.kind === 'off' ? 'turn-on' : strip.action"
        :disabled="!!store.readOnly || busy"
        :title="readOnlyTip"
        @click="onStrip"
        >{{
          strip.kind === 'off'
            ? $t('automations.detail.turnOn')
            : $t(`automations.needs.${strip.action}`)
        }}</Button
      >
    </div>

    <div
      data-dsqa-part="title-block"
      class="flex min-w-0 items-center gap-3.5"
      :class="`fh-${hue}`"
    >
      <span
        data-dsqa-part="avatar"
        aria-hidden="true"
        class="title-avatar flex size-11 flex-none items-center justify-center rounded-[var(--radius-lg)]"
      >
        <component :is="icon" :size="20" :stroke-width="1.7" />
      </span>
      <div class="flex min-w-0 flex-1 flex-col">
        <h2
          data-dsqa-part="title"
          class="truncate text-[20px] leading-7 font-medium tracking-[-0.015em] text-text"
          :title="automation.name"
        >
          {{ automation.name }}
        </h2>
        <p class="truncate text-[12.5px] leading-[18px] text-text-2" :title="what">{{ what }}</p>
      </div>
      <div class="flex flex-none flex-col items-end @max-[760px]:hidden">
        <span
          data-dsqa-part="figure"
          class="font-mono text-[22px] leading-7 font-semibold tracking-[-0.02em] text-text tabular-nums"
          >{{ automation.usefulThisWeek }}</span
        >
        <span class="text-[11px] leading-4 text-text-3">{{
          $t('automations.detail.usefulWeek', automation.usefulThisWeek)
        }}</span>
      </div>
      <DayBars :days="automation.days" size="lg" :hue="hue" class="detail-bars" />
    </div>

    <div data-dsqa-part="columns" class="detail-columns grid items-start gap-4">
      <section
        data-dsqa-part="runs"
        class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 py-3"
        :aria-label="$t('automations.detail.didTitle')"
      >
        <h3
          class="mb-1 flex min-h-6 items-center text-[13px] leading-[18px] font-semibold text-text"
        >
          {{ $t('automations.detail.didTitle') }}
        </h3>
        <div
          v-for="folder in running"
          :key="`running:${folder}`"
          data-dsqa-part="running-row"
          class="flex min-h-[34px] min-w-0 items-center gap-2.5"
        >
          <span class="flex w-10 flex-none items-center" aria-hidden="true">
            <span class="anim-pulse-halo size-1.5 rounded-full bg-green" />
          </span>
          <span
            aria-hidden="true"
            class="mini-avatar flex size-[18px] flex-none items-center justify-center rounded-[var(--radius-xs)] text-[10px] font-bold"
            :class="`fh-${folderHue(folder)}`"
            >{{ folderInitial(nameOf(folder)) }}</span
          >
          <span
            class="w-[84px] flex-none truncate text-[11px] leading-4 text-text-3 @max-[760px]:hidden"
            >{{ nameOf(folder) }}</span
          >
          <span class="min-w-0 flex-1 truncate text-[12.5px] leading-[18px] text-green">{{
            $t('automations.state.running')
          }}</span>
          <Button
            variant="ghost"
            size="xs"
            data-action="stop"
            @click="store.stopRun(automation.id, folder)"
            >{{ $t('automations.detail.stop') }}</Button
          >
        </div>
        <div
          v-for="w in waiting"
          :key="`waiting:${w.folder}`"
          data-dsqa-part="waiting-row"
          class="flex min-h-[34px] min-w-0 items-center gap-2.5 py-1"
        >
          <span class="flex w-10 flex-none items-center" aria-hidden="true">
            <Clock :size="13" :stroke-width="1.7" class="text-text-3" />
          </span>
          <span
            aria-hidden="true"
            class="mini-avatar flex size-[18px] flex-none items-center justify-center rounded-[var(--radius-xs)] text-[10px] font-bold"
            :class="`fh-${folderHue(w.folder)}`"
            >{{ folderInitial(nameOf(w.folder)) }}</span
          >
          <span
            class="w-[84px] flex-none truncate text-[11px] leading-4 text-text-3 @max-[760px]:hidden"
            >{{ nameOf(w.folder) }}</span
          >
          <span
            class="min-w-0 flex-1 text-[12.5px] leading-[18px] [overflow-wrap:anywhere]"
            :class="w.warn ? 'text-warning' : 'text-text-3'"
            >{{ w.text }}</span
          >
        </div>
        <template v-for="day in days" :key="day.date">
          <div
            data-dsqa-part="day-label"
            class="pt-2.5 pb-1 text-[10.5px] leading-[14px] font-medium tracking-[0.07em] text-text-4 uppercase"
          >
            {{ dayLabel(day, readAt, tr, locale) }}
          </div>
          <template v-for="r in day.rows" :key="keyOf(r)">
            <button
              type="button"
              data-dsqa-part="run-row"
              :data-kind="r.status === 'ok' ? 'useful' : isOwnRunSkip(r) ? 'own-run' : 'failed'"
              :aria-expanded="openKey === keyOf(r) ? 'true' : 'false'"
              class="run-row flex min-h-[34px] w-full min-w-0 items-center gap-2.5 text-left"
              @click="toggle(r)"
            >
              <span
                data-dsqa-part="run-time"
                class="w-10 flex-none font-mono text-[11px] leading-4 text-text-4 tabular-nums"
                >{{ clockTime(r.startedAt) }}</span
              >
              <span
                aria-hidden="true"
                class="mini-avatar flex size-[18px] flex-none items-center justify-center rounded-[var(--radius-xs)] text-[10px] font-bold"
                :class="`fh-${folderHue(runFolder(r) ?? '')}`"
                >{{ folderInitial(runFolder(r) ? nameOf(runFolder(r)!) : '') }}</span
              >
              <span
                data-dsqa-part="run-project"
                class="w-[84px] flex-none truncate text-[11px] leading-4 text-text-3 @max-[760px]:hidden"
                >{{ runFolder(r) ? nameOf(runFolder(r)!) : '' }}</span
              >
              <span
                class="run-what min-w-0 flex-1 truncate text-[12.5px] leading-[18px]"
                :class="rowClass(r)"
                :title="rowText(r)"
                >{{ rowText(r) }}</span
              >
              <component
                :is="openKey === keyOf(r) ? ChevronDown : ChevronRight"
                :size="13"
                :stroke-width="1.7"
                class="flex-none text-text-4"
                aria-hidden="true"
              />
            </button>
            <div
              v-if="openKey === keyOf(r)"
              data-dsqa-part="run-result"
              class="mt-0.5 mb-2 ml-[50px] flex flex-col gap-1.5 rounded-[var(--radius)] bg-surface px-3 py-2.5 text-[12.5px] leading-[18px] text-text-2"
            >
              <div
                v-if="r.result.trim()"
                data-dsqa-part="run-result-text"
                class="result-prose scrollable max-h-[220px] overflow-auto"
              >
                <MarkdownRenderer :source="r.result" />
              </div>
              <span data-dsqa-part="run-meta" class="text-[11px] leading-4 text-text-3">{{
                meta(r)
              }}</span>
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

      <aside data-dsqa-part="side-column" class="flex min-w-0 flex-col gap-4">
        <section
          data-dsqa-part="rule"
          class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 py-3"
          :aria-label="$t('automations.detail.rule')"
        >
          <h3
            class="mb-1 flex min-h-6 items-center text-[13px] leading-[18px] font-semibold text-text"
          >
            {{ $t('automations.detail.rule') }}
          </h3>
          <div
            v-for="line in ruleLines"
            :key="line.key"
            data-dsqa-part="rule-pair"
            :data-rule="line.key"
            class="rule-pair flex min-w-0 items-start gap-2.5 py-2"
          >
            <component
              :is="RULE_ICON[line.key]"
              :size="14"
              :stroke-width="1.7"
              class="mt-px flex-none text-text-3"
              aria-hidden="true"
            />
            <div class="flex min-w-0 flex-1 flex-col">
              <span data-dsqa-part="rule-label" class="text-[11px] leading-4 text-text-3">{{
                line.label
              }}</span>
              <span
                data-dsqa-part="rule-text"
                class="text-[12.5px] leading-[18px] [overflow-wrap:anywhere] text-text"
                :class="{ 'line-clamp-3': line.key === 'do' }"
                :title="line.key === 'do' ? line.text : undefined"
                >{{ line.text }}</span
              >
            </div>
          </div>
        </section>

        <section
          data-dsqa-part="in-projects"
          class="min-w-0 rounded-[var(--radius-lg)] border border-border bg-sidebar px-3.5 py-3"
        >
          <h3
            class="mb-1 flex min-h-6 items-center text-[13px] leading-[18px] font-semibold text-text"
          >
            {{ $t('automations.detail.inProjects', { n: projects.length }, projects.length) }}
          </h3>
          <div
            v-for="p in projects"
            :key="p.folder"
            data-dsqa-part="project-row"
            class="flex min-h-[34px] min-w-0 items-center gap-2.5"
          >
            <span
              aria-hidden="true"
              class="mini-avatar flex size-[18px] flex-none items-center justify-center rounded-[var(--radius-xs)] text-[10px] font-bold"
              :class="`fh-${folderHue(p.folder)}`"
              >{{ folderInitial(p.name) }}</span
            >
            <span
              data-dsqa-part="project-name"
              class="min-w-0 flex-1 truncate text-[12.5px] leading-[18px] text-text"
              :title="p.folder"
              >{{ p.name }}</span
            >
            <span
              data-dsqa-part="project-state"
              class="flex-none text-[11px] leading-4"
              :class="p.paused ? 'text-red' : 'text-text-3'"
              >{{
                p.paused
                  ? $t('automations.state.paused')
                  : $t('automations.detail.thisWeek', { n: p.week })
              }}</span
            >
          </div>
        </section>
      </aside>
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
/* The large bars leave at 760 and below. A Tailwind `hidden` loses to DayBars' own unlayered
   `display: flex`, so the rule lives here, one class stronger. */
@container (max-width: 760px) {
  .detail-bars.day-bars {
    display: none;
  }
}
.title-avatar,
.mini-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
.rule-pair + .rule-pair {
  border-top: 1px solid var(--color-border);
}
.run-row[data-kind='useful']:hover .run-what {
  color: var(--color-text);
}
.run-row:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm);
}
.result-prose :deep(p) {
  white-space: pre-wrap;
}
</style>
