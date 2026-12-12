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
 * the name (one line, ellipsis, the full name in its tooltip) over "{when} · {where}" (or, in
 * the warning colour, "Skill not found: /name" when the prompt names a skill that did not stage) · the
 * 14-day bars · a 58 px right slot. An off row sits at 55%, everything except the word.
 *
 * One instance draws every row of a card, not one per row: 50 automations make about 100 rows,
 * and a component instance per row was a sixth of the open's time (AC-12).
 */
import type { AutomationRowModel } from '../lib/automations-view'
import { Bot } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { clientIconTitle } from '../lib/client-choice'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'
import { useClientsStore } from '../stores/clients'
import { vBars } from './ui/DayBars.vue'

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

const { t } = useI18n()

/**
 * T545 D6: the client icon's title (§6 "Client icon", "{client} · Experimental") for an automation
 * on a client other than Claude Code, which ends its name line with that icon; null on the default
 * client, whose row is unchanged.
 */
function clientLabel(row: AutomationRowModel): string | null {
  const provider = row.automation.provider
  // The clients store is read only for such a row: a Claude Code row stays as cheap as before.
  if (provider === undefined || provider === DEFAULT_SESSION_PROVIDER) return null
  return clientIconTitle(provider, useClientsStore().infoFor(provider), t)
}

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
      <span class="flex min-w-0 items-center gap-1.5">
        <span
          data-dsqa-part="automation-name"
          class="truncate text-[12.5px] leading-[18px] font-medium text-text"
          :title="row.automation.name"
          >{{ row.automation.name }}</span
        >
        <Bot
          v-if="clientLabel(row)"
          data-dsqa-part="client-icon"
          :size="10"
          :stroke-width="1.6"
          class="flex-none text-text-4"
          :title="clientLabel(row)!"
          :aria-label="clientLabel(row)!"
          role="img"
        />
      </span>
      <span
        v-if="warns?.[i]"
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
