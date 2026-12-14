<script setup lang="ts">
/**
 * Automations P4 S-7, P5 S-6 — the trigger list (design.md §6 "Trigger list"): what can start an
 * automation, opened over the dialog's form under "Add another".
 *
 * Two columns, as the mockup's `automation.html` draws them: Time, Sessions, Missions and board and
 * Files on the left, GitHub on the right with "GitHub is checked every minute." under it. While a
 * project is not on GitHub (`githubBlocked` holds the reason), the GitHub items are disabled, with
 * the reason as their tooltip and in place of that caption (PRD §10). It owns its own Esc
 * (`data-esc-owner`), so Esc closes the list first and the dialog only on the next press.
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  CalendarClock,
  FileText,
  GitPullRequest,
  Milestone,
  Repeat,
  SquareTerminal
} from '@lucide/vue'
import { TRIGGER_GROUPS, type TriggerGroup } from '../lib/automation-form'
import type { AutomationTrigger } from '../lib/automations-view'

const props = defineProps<{ githubBlocked?: string | null }>()
const emit = defineEmits<{ pick: [trigger: AutomationTrigger]; close: [] }>()

const { t } = useI18n()
const listRef = ref<HTMLElement | null>(null)

const GROUP_ICON: Record<TriggerGroup['id'], typeof Repeat> = {
  time: Repeat,
  sessions: SquareTerminal,
  board: Milestone,
  files: FileText,
  github: GitPullRequest
}

const iconOf = (group: TriggerGroup, trigger: AutomationTrigger): typeof Repeat =>
  trigger.kind === 'times' ? CalendarClock : GROUP_ICON[group.id]

const columns = computed(() => [0, 1].map((c) => TRIGGER_GROUPS.filter((g) => g.column === c)))

const blocked = (group: TriggerGroup): boolean => group.id === 'github' && !!props.githubBlocked

function onPick(group: TriggerGroup, trigger: AutomationTrigger): void {
  if (blocked(group)) return
  emit('pick', structuredClone({ ...trigger }))
}

onMounted(() => {
  void nextTick(() => listRef.value?.querySelector<HTMLElement>('button')?.focus())
})

function move(e: KeyboardEvent, step: number): void {
  const buttons = [...(listRef.value?.querySelectorAll<HTMLElement>('button') ?? [])]
  const i = buttons.indexOf(e.target as HTMLElement)
  buttons[(i + step + buttons.length) % buttons.length]?.focus()
}

const EYEBROW =
  'px-2 pt-1 pb-0.5 text-[10.5px] leading-[14px] font-medium tracking-[0.07em] text-text-4 uppercase'
</script>

<template>
  <div
    ref="listRef"
    data-dsqa-part="trigger-picker"
    data-esc-owner
    role="menu"
    :aria-label="t('automations.trigger.label')"
    class="anim-fade-in grid grid-cols-2 gap-1 rounded border border-border bg-sidebar p-1 shadow-pop"
    @keydown.esc.stop.prevent="emit('close')"
    @keydown.down.prevent="move($event, 1)"
    @keydown.up.prevent="move($event, -1)"
  >
    <div v-for="(groups, c) in columns" :key="c" class="flex min-w-0 flex-col">
      <template v-for="group in groups" :key="group.id">
        <div data-test="trigger-group" :class="EYEBROW">{{ t(group.label) }}</div>
        <button
          v-for="item in group.items"
          :key="item.label"
          type="button"
          role="menuitem"
          :aria-disabled="blocked(group) ? 'true' : undefined"
          :title="blocked(group) ? (githubBlocked ?? undefined) : undefined"
          class="flex h-7 w-full items-center gap-2 rounded px-2 text-left text-[12.5px] transition-colors duration-(--dur-fast) ease-(--ease) focus-visible:bg-surface-2 focus-visible:outline-none"
          :class="
            blocked(group)
              ? 'cursor-default text-text-disabled'
              : 'text-text-2 hover:bg-surface-2 hover:text-text'
          "
          @click="onPick(group, item.trigger)"
        >
          <component
            :is="iconOf(group, item.trigger)"
            :size="13"
            :stroke-width="1.7"
            class="flex-none"
            :class="blocked(group) ? 'text-text-disabled' : 'text-text-3'"
            aria-hidden="true"
          />
          <span class="min-w-0 truncate">{{ t(item.label) }}</span>
        </button>
        <p
          v-if="group.id === 'github'"
          data-test="github-caption"
          class="px-2 pt-1.5 pb-0.5 text-[11px] leading-4 text-text-3"
        >
          {{ githubBlocked || t('automations.trigger.githubCaption') }}
        </p>
      </template>
    </div>
  </div>
</template>
