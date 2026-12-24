<script setup lang="ts">
/**
 * One card of the Automations section (design.md §6 "Automations (takeover)" → "Automations
 * section"). By project: a 3 px stripe in the folder's colour, a tinted 44 px header (avatar ·
 * name · "{n} on" or "off" · chevron) that opens the project. By subject: the subject's icon in
 * its colour · name · "{n} useful runs this week". The rows follow.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronRight, Target } from '@lucide/vue'
import type { AutomationGroupModel, Grouping, Translate } from '../lib/automations-view'
import { dayBarsLabel, rowCaption, skillsNotFoundOf } from '../lib/automations-view'
import { folderInitial } from '../lib/folder-hue'
import AutomationRow, { SUBJECT_ICON } from './AutomationRow.vue'

const props = defineProps<{
  group: AutomationGroupModel
  grouping: Grouping
  nameOf: (folder: string) => string
  /** By project: the workers in progress in this folder. */
  workerCount?: number
}>()
const emit = defineEmits<{ openAutomation: [id: string]; openProject: [folder: string] }>()

const { t, locale } = useI18n()

const label = computed(() =>
  props.group.kind === 'subject' && props.group.subject
    ? t(`automations.subject.${props.group.subject}`)
    : props.group.name
)
const subjectIcon = computed(() => (props.group.subject ? SUBJECT_ICON[props.group.subject] : null))
/** Each row's missing skills (stp-12): when any, the caption says so instead, as a warning. */
const missing = computed(() =>
  props.group.rows.map((r) => skillsNotFoundOf(r.automation, r.folder))
)
const captions = computed(() =>
  props.group.rows.map((r, i) =>
    missing.value[i].length > 0
      ? t('automations.list.skillNotFound', {
          name: missing.value[i].map((n) => `/${n}`).join(', ')
        })
      : rowCaption(r.automation, props.grouping, t as Translate, props.nameOf, locale.value)
  )
)
const warns = computed(() => missing.value.map((m) => m.length > 0))
const barsLabels = computed(() =>
  props.group.rows.map((r) => dayBarsLabel(r.automation.days, t as Translate, locale.value))
)
</script>

<template>
  <section
    data-dsqa-part="card"
    :data-group-kind="group.kind"
    :data-subject="group.subject"
    :data-folder="group.folder"
    class="relative min-w-0 overflow-hidden rounded-[var(--radius-lg)] border border-border bg-sidebar"
    :class="`fh-${group.hue}`"
    :aria-label="label"
  >
    <button
      v-if="group.kind === 'project'"
      type="button"
      data-dsqa-part="project-header"
      class="automation-card-header relative flex h-11 w-full items-center gap-2.5 border-border px-3.5 text-left"
      :class="{ 'border-b': group.rows.length > 0 }"
      @click="emit('openProject', group.folder ?? '')"
    >
      <span
        data-dsqa-part="avatar"
        aria-hidden="true"
        class="automation-card-avatar flex size-6 flex-none items-center justify-center rounded-[var(--radius-sm)] text-[11px] leading-none font-bold"
        >{{ folderInitial(group.name) }}</span
      >
      <span class="min-w-0 truncate text-[13px] leading-[18px] font-semibold text-text">{{
        group.name
      }}</span>
      <span class="flex-1" />
      <span
        v-if="workerCount"
        data-dsqa-part="worker-chip"
        class="inline-flex h-5 flex-none items-center gap-[5px] rounded-[var(--radius-sm)] bg-surface-2 px-[7px] text-[11px] leading-4 whitespace-nowrap text-text-2"
      >
        <Target :size="11" :stroke-width="1.7" aria-hidden="true" />{{
          $t('automations.workers.chip', { n: workerCount }, workerCount ?? 0)
        }}
      </span>
      <span v-if="group.rows.length > 0" class="flex-none text-[11px] leading-4 text-text-3">{{
        group.onCount > 0
          ? $t('automations.list.on', { n: group.onCount })
          : $t('automations.list.allOff')
      }}</span>
      <ChevronRight
        :size="13"
        :stroke-width="1.7"
        class="flex-none text-text-4"
        aria-hidden="true"
      />
    </button>
    <div
      v-else
      data-dsqa-part="group-header"
      class="flex h-11 w-full items-center gap-2.5 border-b border-border px-3.5"
    >
      <component
        :is="subjectIcon"
        v-if="subjectIcon"
        data-dsqa-part="subject-icon"
        :size="14"
        :stroke-width="1.7"
        class="automation-subject-icon flex-none"
        aria-hidden="true"
      />
      <span class="min-w-0 truncate text-[13px] leading-[18px] font-semibold text-text">{{
        label
      }}</span>
      <span class="flex-1" />
      <span class="flex-none text-[11px] leading-4 text-text-3">{{
        $t('automations.list.useful', { n: group.usefulThisWeek }, group.usefulThisWeek)
      }}</span>
    </div>
    <AutomationRow
      :rows="group.rows"
      :captions="captions"
      :warns="warns"
      :bars-labels="barsLabels"
      @open="(id) => emit('openAutomation', id)"
    />
  </section>
</template>

<!-- Not scoped (AC-12: no scoped attribute on each element); every rule is under an
     `automation-` class. -->
<style>
.automation-card-header {
  background: color-mix(in srgb, var(--fh) 7%, var(--color-surface));
}
.automation-card-header::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  width: 3px;
  height: 44px;
  background: var(--fh);
}
.automation-card-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
.automation-subject-icon {
  color: var(--fh);
}
</style>
