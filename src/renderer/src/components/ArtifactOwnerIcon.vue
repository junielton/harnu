<script setup lang="ts">
/**
 * Who opened the artifact in this pane (design.md §6 "Artifact owner icon"). One component for every artifact pane:
 * one 16px cell, last among the bar's trailing icons, whose colour follows the selected session.
 */
import { computed } from 'vue'
import { Bot, CircleQuestionMark, Layers } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore } from '../stores/sessions'
import { useTabsStore } from '../stores/tabs'
import { agentOpened, ownerState, useSessionLink, type OwnerState } from '../lib/artifact-origin'

const props = defineProps<{
  folder: string
  /** The pane's tab. */
  tabId: string
  /** The browser's connected agent, merged into this icon: the word to announce and what it is doing. */
  agent?: { live: string; detail: string } | null
}>()

const { t } = useI18n()
const sessions = useSessionsStore()
const tabs = useTabsStore()
const link = useSessionLink()

const tab = computed(() => tabs.layoutOf(props.folder).tabs[props.tabId])
const shown = computed(() => !!tab.value && agentOpened(tab.value))
const owner = computed(() => tab.value?.ownerSessionId ?? null)
const state = computed(() => ownerState(owner.value, sessions.selectedId))
const presence = computed(() => (owner.value ? link.presence(owner.value) : null))

const words = computed(() => {
  const id = owner.value
  if (!id) return t('artifactOwner.unknown')
  const name = link.name(id)
  const parts: string[] = []
  if (state.value === 'mine') parts.push(t('artifactOwner.own', { name }))
  else {
    const reachable = link.reachable(id)
    parts.push(t(`artifactOwner.${reachable ? 'other' : 'otherStill'}`, { name }))
    if (presence.value === 'parked') parts.push(t('artifactOwner.parked'))
    else if (presence.value !== 'open') parts.push(t('artifactOwner.closed'))
    if (reachable === false) parts.push(t('artifactOwner.noResume'))
  }
  if (props.agent) {
    parts.push(t('artifactOwner.agentConnected'))
    if (props.agent.detail) parts.push(props.agent.detail)
  }
  return parts.join(' ')
})

/** The agent's own glyph, while it is connected from a process that is up. */
const bot = computed(() => !!props.agent && (state.value === 'mine' || presence.value === 'open'))

const CELL: Record<OwnerState, string> = {
  mine: 'text-artifact-own',
  other: 'text-bg',
  unknown: 'text-artifact-unknown'
}

function go(): void {
  if (owner.value) void link.goTo(owner.value)
}
</script>

<template>
  <template v-if="shown">
    <span v-if="agent" class="sr-only" aria-live="polite" data-testid="artifact-owner-live">{{
      agent.live
    }}</span>
    <component
      :is="owner ? 'button' : 'span'"
      :type="owner ? 'button' : undefined"
      :role="owner ? undefined : 'img'"
      :tabindex="owner ? undefined : 0"
      class="group/owner grid h-4 w-4 shrink-0 place-items-center rounded-xs"
      :class="CELL[state]"
      :title="words"
      :aria-label="words"
      data-testid="artifact-owner"
      :data-state="state"
      @mousedown.stop
      @click="go"
    >
      <span
        class="grid h-3.5 w-3.5 place-items-center outline-offset-1 outline-text"
        :class="[
          CELL[state],
          agent ? 'rounded-full' : 'rounded-xs',
          state === 'other' ? 'bg-warning' : '',
          owner ? 'group-hover/owner:outline-1 group-hover/owner:outline-solid' : ''
        ]"
        data-owner-box
      >
        <Bot
          v-if="bot"
          :size="state === 'other' ? 10 : 12"
          :stroke-width="state === 'other' ? 2.2 : 1.8"
          aria-hidden="true"
        />
        <CircleQuestionMark
          v-else-if="state === 'unknown'"
          :size="12"
          :stroke-width="1.8"
          aria-hidden="true"
        />
        <Layers
          v-else
          :size="state === 'other' ? 10 : 12"
          :stroke-width="state === 'other' ? 2.2 : 1.8"
          aria-hidden="true"
        />
      </span>
    </component>
  </template>
</template>
