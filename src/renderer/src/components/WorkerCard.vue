<script lang="ts">
import { Flag, FlaskConical, GitPullRequest, Milestone, SquareKanban } from '@lucide/vue'
import type { WorkerView } from '../../../preload'
import { sessionTitle } from '../lib/session-label'
import type { FinishIcon } from '../lib/workers-view'
import { useSessionsStore } from '../stores/sessions'

/** The avatar's icon says how the job ends (design.md "Worker card and progress path"). */
export const FINISH_ICON: Record<FinishIcon, typeof Flag> = {
  pr: GitPullRequest,
  checks: FlaskConical,
  step: Milestone,
  card: SquareKanban,
  confirm: Flag
}

/** The name of the session that handed it off, when Harnu still knows that session. */
export function handedOffBy(w: WorkerView, t: (key: string) => string): string | null {
  const id = w.sourceSessionId ?? (w.origin.by === 'session' ? w.origin.sessionId : undefined)
  if (!id) return null
  const sessions = useSessionsStore()
  const session = sessions.findSessionById(id)
  if (!session) return null
  return sessionTitle(session, sessions.allSessions, t as never) || null
}
</script>

<script setup lang="ts">
/**
 * Automations phase 6, S-7 — one worker (design.md §6 "Worker card and progress path", PRD §7.7):
 * the 192 px card, or with `variant="row"` its line in "Finished this week". The whole thing is one
 * Tab stop and Enter opens it.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, CornerDownRight, X } from '@lucide/vue'
import { folderHue, folderInitial } from '../lib/folder-hue'
import {
  cardState,
  finishedDay,
  finishIcon,
  footerText,
  nowLine,
  pathPoints,
  resultOf,
  whereLine,
  type Translate
} from '../lib/workers-view'
import WorkerPath from './WorkerPath.vue'
import WorkerStatePill from './WorkerStatePill.vue'

const props = withDefaults(
  defineProps<{
    worker: WorkerView
    nameOf: (folder: string) => string
    now: number
    variant?: 'card' | 'row'
  }>(),
  { variant: 'card' }
)
const emit = defineEmits<{ open: [id: string] }>()

const { t, locale } = useI18n()
const tr = t as Translate

const state = computed(() => cardState(props.worker))
const hue = computed(() => folderHue(props.worker.folder))
const project = computed(() => props.nameOf(props.worker.folder))
const where = computed(() => whereLine(props.worker, project.value))
const points = computed(() => pathPoints(props.worker, tr, locale.value))
const line = computed(() => nowLine(props.worker, tr, props.now))
const footer = computed(() => footerText(props.worker, props.now, tr))
const result = computed(() => resultOf(props.worker, tr))
const starter = computed(() =>
  props.worker.origin.by === 'session'
    ? (handedOffBy(props.worker, t) ?? t('automations.workers.aSession'))
    : t('automations.workers.you')
)
const finishedOn = computed(() =>
  finishedDay(props.worker.ended?.at ?? props.now, props.now, tr, locale.value)
)

const open = (): void => emit('open', props.worker.id)
</script>

<template>
  <button
    v-if="variant === 'row'"
    type="button"
    data-dsqa-part="finished-row"
    :data-worker-id="worker.id"
    class="worker-row flex h-10 w-full min-w-0 items-center gap-2.5 px-3.5 text-left hover:bg-surface"
    :class="`fh-${hue}`"
    @click="open"
  >
    <Check
      v-if="result.done"
      :size="13"
      :stroke-width="2"
      class="flex-none text-green"
      aria-hidden="true"
    />
    <X v-else :size="13" :stroke-width="2" class="flex-none text-text-4" aria-hidden="true" />
    <span
      aria-hidden="true"
      class="worker-avatar flex size-[18px] flex-none items-center justify-center rounded-[var(--radius-xs)] text-[10px] leading-none font-bold"
      >{{ folderInitial(project) }}</span
    >
    <span
      class="min-w-0 flex-1 truncate text-[12.5px] leading-[18px] font-medium text-text"
      :title="worker.goal"
      >{{ worker.goal }}</span
    >
    <span class="flex-none text-[11px] leading-4 text-text-3 @max-[760px]:hidden">{{
      result.text
    }}</span>
    <span class="w-[62px] flex-none text-right font-mono text-[11px] leading-4 text-text-4">{{
      finishedOn
    }}</span>
  </button>

  <div
    v-else
    role="button"
    tabindex="0"
    data-dsqa-part="worker-card"
    :data-worker-id="worker.id"
    :data-state="state"
    class="worker-card relative flex h-48 min-w-0 cursor-pointer flex-col gap-3 overflow-hidden rounded-[var(--radius-lg)] border bg-sidebar px-3.5 pt-3.5 pb-2.5 text-left"
    :class="[
      `fh-${hue}`,
      state === 'needs-you'
        ? 'border-warning-line'
        : state === 'stopped'
          ? 'border-red-line'
          : 'border-border hover:border-border-2'
    ]"
    @click="open"
    @keydown.enter.prevent="open"
    @keydown.space.prevent="open"
  >
    <span class="flex min-w-0 items-center gap-2.5">
      <span
        data-dsqa-part="avatar"
        aria-hidden="true"
        class="worker-avatar flex size-[30px] flex-none items-center justify-center rounded-[var(--radius)]"
      >
        <component :is="FINISH_ICON[finishIcon(worker)]" :size="16" :stroke-width="1.7" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col">
        <span
          data-dsqa-part="goal"
          class="truncate text-[13px] leading-[18px] font-semibold text-text"
          :title="worker.goal"
          >{{ worker.goal }}</span
        >
        <span class="truncate text-[11px] leading-4 text-text-3" :title="where">{{ where }}</span>
      </span>
      <WorkerStatePill :state="state" />
    </span>
    <WorkerPath :points="points" />
    <p
      data-dsqa-part="now-line"
      class="line-clamp-2 h-9 flex-none text-[12.5px] leading-[18px]"
      :class="line.strong ? 'font-medium text-text' : 'text-text-2'"
      :title="line.text"
    >
      {{ line.text }}
    </p>
    <span
      data-dsqa-part="card-footer"
      class="mt-auto flex h-7 min-w-0 flex-none items-end gap-[7px] border-t border-border text-[11px] leading-4 text-text-3"
    >
      <span class="min-w-0 truncate">{{ footer }}</span>
      <span class="flex-1" />
      <CornerDownRight
        :size="11"
        :stroke-width="1.7"
        class="mb-[2.5px] flex-none"
        aria-hidden="true"
      />
      <span class="max-w-[40%] truncate" :title="starter">{{ starter }}</span>
    </span>
  </div>
</template>

<style scoped>
/* The 3 px stripe in the folder's colour. */
.worker-card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto 0;
  height: 3px;
  background: var(--fh);
}
.worker-card {
  transition:
    border-color var(--dur-slow) var(--ease),
    background var(--dur) var(--ease);
}
.worker-card:hover {
  background: color-mix(in srgb, var(--color-surface) 35%, var(--color-sidebar));
}
.worker-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
@media (prefers-reduced-motion: reduce) {
  .worker-card {
    transition: none;
  }
}
</style>
