<script lang="ts">
import { h, render, type Directive } from 'vue'
import { GitPullRequest, NotebookPen, Radar, Wrench } from '@lucide/vue'
import type { Subject } from '../lib/automations-view'

/** Each subject's icon (design.md "Automations section"), shared with `AutomationGroup.vue`. */
export const SUBJECT_ICON: Record<Subject, typeof GitPullRequest> = {
  prs: GitPullRequest,
  upkeep: Wrench,
  alerts: Radar,
  personal: NotebookPen
}

const rowIcons = new Map<Subject, SVGElement>()

/**
 * The row avatar's icon, 13 px at stroke 1.7: the lucide icon rendered once per subject, then
 * cloned. A row is drawn once per project, and a lucide component per row was a sixth of the
 * open's time (AC-12). The clone keeps the icon's shapes and `viewBox`; its size, stroke and fill
 * come from `.automation-row-avatar > svg` below, so each copy carries 1 attribute instead of 11.
 */
const vSubjectIcon: Directive<HTMLElement, Subject> = {
  mounted(el, { value }) {
    el.replaceChildren(subjectIcon(value))
  },
  updated(el, { value, oldValue }) {
    if (value !== oldValue) el.replaceChildren(subjectIcon(value))
  }
}

function subjectIcon(subject: Subject): Node {
  let svg = rowIcons.get(subject)
  if (!svg) {
    const host = document.createElement('div')
    render(h(SUBJECT_ICON[subject] ?? Wrench, { size: 13, 'stroke-width': 1.7 }), host)
    svg = host.firstElementChild!.cloneNode(true) as SVGElement
    render(null, host)
    for (const name of svg.getAttributeNames()) if (name !== 'viewBox') svg.removeAttribute(name)
    rowIcons.set(subject, svg)
  }
  return svg.cloneNode(true)
}
</script>

<script setup lang="ts">
/**
 * The automation rows of one card (design.md §6 "Automations (takeover)" → "Row"). Each row is 48
 * high, the whole row one button that opens the automation: avatar 24 with the subject's icon ·
 * the name (one line, ellipsis, the full name in its tooltip; a bot's routine has the bot's avatar after it) over "{when} · {where}" (or, in
 * the warning colour, "Skill not found: /name" when the prompt names a skill that did not stage, or why a
 * bot's routine does not run or which worker it waits for) · the
 * 14-day bars · a 58 px right slot. An off row sits at 55%, everything except the word.
 *
 * One instance draws every row of a card, not one per row: 50 automations make about 100 rows,
 * and a component instance per row was a sixth of the open's time (AC-12).
 */
import type { AutomationRowModel, Translate } from '../lib/automations-view'
import { useI18n } from 'vue-i18n'
import { heldOf, type Held } from '../lib/bots-view'
import { folderInitial } from '../lib/folder-hue'
import { useBotsStore } from '../stores/bots'
import { vBars } from './ui/DayBars.vue'

const { t } = useI18n()

defineProps<{
  rows: AutomationRowModel[]
  /** Each row's caption, in `rows` order. */
  captions: string[]
  /** stp-12: which captions say "Skill not found: /name", drawn in the warning colour. */
  warns?: boolean[]
  /** Each row's bars label (`dayBarsLabel`), in `rows` order. */
  barsLabels: string[]
}>()
defineEmits<{ open: [id: string] }>()

/** Automations P8: the bot this routine belongs to, while that bot is there. */
const ownerOf = (row: AutomationRowModel): { name: string; hue: string } | undefined =>
  row.automation.ownerBot ? useBotsStore().owners.get(row.automation.ownerBot) : undefined

/** Automations P8: why this routine of a bot does not start, or which worker it waits for. */
const heldRow = (row: AutomationRowModel): Held | undefined =>
  row.automation.ownerBot ? heldOf(row.automation, t as Translate, row.folder) : undefined

function tone(row: AutomationRowModel): 'green' | 'red' | undefined {
  return row.slot.kind === 'running' ? 'green' : row.slot.kind === 'paused' ? 'red' : undefined
}
</script>

<template>
  <button
    v-for="(row, i) in rows"
    :key="row.key"
    type="button"
    data-dsqa-part="automation-row"
    :data-off="row.off ? '' : undefined"
    :data-automation-id="row.automation.id"
    class="automation-row flex h-12 w-full min-w-0 items-center gap-2.5 px-3.5 text-left transition-colors hover:bg-surface/45"
    :class="`fh-${row.hue}`"
    @click="$emit('open', row.automation.id)"
  >
    <span
      v-subject-icon="row.automation.subject"
      data-dsqa-part="avatar"
      aria-hidden="true"
      class="automation-row-avatar flex size-6 flex-none items-center justify-center rounded-[var(--radius-sm)]"
      :class="{ 'opacity-55': row.off }"
    />
    <span class="flex min-w-0 flex-1 flex-col" :class="{ 'opacity-55': row.off }">
      <span v-if="ownerOf(row)" class="flex min-w-0 items-center gap-1.5">
        <span
          data-dsqa-part="automation-name"
          class="truncate text-[12.5px] leading-[18px] font-medium text-text"
          :title="row.automation.name"
          >{{ row.automation.name }}</span
        >
        <span
          role="img"
          data-dsqa-part="owner"
          class="automation-row-owner"
          :class="`fh-${ownerOf(row)!.hue}`"
          :title="$t('automations.ownedBy', { bot: ownerOf(row)!.name })"
          :aria-label="$t('automations.ownedBy', { bot: ownerOf(row)!.name })"
          >{{ folderInitial(ownerOf(row)!.name) }}</span
        >
      </span>
      <span
        v-else
        data-dsqa-part="automation-name"
        class="truncate text-[12.5px] leading-[18px] font-medium text-text"
        :title="row.automation.name"
        >{{ row.automation.name }}</span
      >
      <span
        v-if="heldRow(row)"
        data-dsqa-part="automation-caption"
        :data-warn="heldRow(row)!.warn ? '' : undefined"
        class="truncate text-[11px] leading-4"
        :class="heldRow(row)!.warn ? 'text-warning' : 'text-text-3'"
        :title="heldRow(row)!.text"
        >{{ heldRow(row)!.text }}</span
      >
      <span
        v-else-if="warns?.[i]"
        data-dsqa-part="automation-caption"
        data-warn=""
        class="truncate text-[11px] leading-4 text-warning"
        :title="captions[i]"
        >{{ captions[i] }}</span
      >
      <span
        v-else
        data-dsqa-part="automation-caption"
        class="truncate text-[11px] leading-4 text-text-3"
        >{{ captions[i] }}</span
      >
    </span>
    <span
      v-bars="{ days: row.automation.days, size: 'sm' }"
      role="img"
      :aria-label="barsLabels[i]"
      data-dsqa-part="day-bars"
      data-size="sm"
      class="day-bars day-bars-sm"
      :class="{ 'opacity-55': row.off }"
    />
    <span
      data-dsqa-part="right-slot"
      :data-slot="row.slot.kind"
      :data-tone="tone(row)"
      class="flex w-[58px] flex-none items-center justify-end gap-1.5 text-[11px] leading-4 whitespace-nowrap"
      :class="{
        'text-green': row.slot.kind === 'running',
        'text-red': row.slot.kind === 'paused',
        'text-text-4': row.slot.kind === 'off' || row.slot.kind === 'ago',
        'font-mono tabular-nums': row.slot.kind === 'ago'
      }"
    >
      <template v-if="row.slot.kind === 'running'">
        <span
          aria-hidden="true"
          class="anim-pulse-halo size-1.5 flex-none rounded-full bg-green"
        />{{ $t('automations.state.running') }}
      </template>
      <template v-else-if="row.slot.kind === 'paused'">
        <span aria-hidden="true" class="size-1.5 flex-none rounded-full bg-red" />{{
          $t('automations.state.paused')
        }}
      </template>
      <template v-else-if="row.slot.kind === 'off'">{{ $t('automations.state.off') }}</template>
      <template v-else-if="row.slot.kind === 'ago'">{{ row.slot.text }}</template>
    </span>
  </button>
</template>

<!-- Not scoped: a scoped attribute on each of a row's elements was 870 attributes per open (AC-12).
     Every rule is under an `automation-row` class. -->
<style>
.automation-row + .automation-row {
  border-top: 1px solid var(--color-border);
}
.automation-row-avatar {
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
}
.automation-row-owner {
  display: flex;
  width: 18px;
  height: 18px;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
  font-size: 10px;
  font-weight: 700;
}
.automation-row-avatar > svg {
  width: 13px;
  height: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
</style>
