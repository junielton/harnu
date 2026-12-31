<script setup lang="ts">
/**
 * A bot on the main screen (design.md §6 "Bots"): its avatar, its name over the last thing it did and where it
 * lives, its day track, and Talk. The whole card opens the bot, Talk does not. For the keyboard the card is its
 * name's button, then Talk.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessageCircle } from '@lucide/vue'
import type { BotRow } from '../../../preload'
import { clockTime, type Translate } from '../lib/automations-view'
import { blockedText, dayTrack, nextAt, placeOf, usefulAge, waitsHeld } from '../lib/bots-view'
import { folderHue, folderInitial } from '../lib/folder-hue'
import { useAutomationsStore } from '../stores/automations'
import Button from './ui/Button.vue'
import FinishPath from './ui/FinishPath.vue'

const props = defineProps<{
  row: BotRow
  /** A project's name. */
  nameOf: (folder: string) => string
  /** A routine's name. */
  routineName: (automationId: string) => string
  now: number
}>()
defineEmits<{ open: []; talk: [] }>()

const { t } = useI18n()
const translate = t as Translate

const blocked = computed(() => blockedText(props.row, translate))
const line = computed(() => blocked.value || props.row.lastUseful?.line)
const age = computed(() => (blocked.value ? '' : usefulAge(props.row, props.now, translate)))
/** A routine of it waits for a worker's turn: said in place of the next time. */
const waiting = computed(() =>
  useAutomationsStore()
    .items.filter((a) => a.ownerBot === props.row.bot.id)
    .map((a) => waitsHeld(a, translate)?.text)
    .find(Boolean)
)
const caption = computed(() => {
  const place = placeOf(props.row, props.nameOf)
  if (props.row.blocked) return place
  const at = nextAt(props.row)
  const where =
    waiting.value ??
    (at === undefined ? undefined : t('automations.bots.nextAt', { time: clockTime(at) }))
  return where === undefined ? place : t('automations.rule.row', { when: place, where })
})
const track = computed(() =>
  dayTrack(props.row.today, props.routineName, translate, !!props.row.blocked)
)
</script>

<template>
  <article
    data-dsqa-part="bot-card"
    :data-bot-id="row.bot.id"
    :data-blocked="blocked ? '' : undefined"
    class="bot-card"
    :class="`fh-${folderHue(row.bot.folder)}`"
    @click="$emit('open')"
  >
    <span class="bot-avatar" data-dsqa-part="bot-avatar" aria-hidden="true">{{
      folderInitial(row.bot.name)
    }}</span>
    <div class="flex min-w-0 flex-col">
      <button
        type="button"
        data-action="open-bot"
        data-dsqa-part="bot-name"
        class="no-default-ring block max-w-full outline-none truncate self-start text-left text-[13px] leading-[18px] font-semibold text-text"
        :title="row.bot.name"
      >
        {{ row.bot.name }}
      </button>
      <span v-if="line" class="flex min-w-0 items-baseline gap-1.5">
        <span
          data-dsqa-part="bot-line"
          :data-warn="blocked ? '' : undefined"
          class="min-w-0 text-[12.5px] leading-[18px]"
          :class="blocked ? 'text-warning [overflow-wrap:anywhere]' : 'truncate text-text-2'"
          :title="line"
          >{{ line }}</span
        >
        <span
          v-if="age"
          data-dsqa-part="bot-line-age"
          class="flex-none text-[11px] leading-4 text-text-3"
          >{{ age }}</span
        >
      </span>
      <span
        data-dsqa-part="bot-caption"
        class="truncate text-[11px] leading-4 text-text-3"
        :title="row.path"
        >{{ caption }}</span
      >
    </div>
    <div class="bot-day" data-dsqa-part="bot-day">
      <FinishPath
        v-if="row.today.length > 0"
        :points="track.points"
        :earlier="track.earlier"
        :earlier-label="$t('automations.bots.earlier', { n: track.earlier })"
        :more="track.more"
        :more-label="$t('automations.bots.more', { n: track.more })"
        :label="$t('automations.detail.today')"
      />
      <p v-else class="text-center text-[11px] leading-4 text-text-3">
        {{ $t('automations.bot.nothingToday') }}
      </p>
    </div>
    <Button
      variant="soft"
      size="sm"
      data-action="talk"
      class="bot-talk"
      @click.stop="$emit('talk')"
    >
      <MessageCircle :size="13" :stroke-width="1.7" aria-hidden="true" />{{
        $t('automations.bots.talk')
      }}
    </Button>
  </article>
</template>

<style scoped>
.bot-card {
  display: grid;
  min-width: 0;
  min-height: 82px;
  align-items: center;
  grid-template-columns: 44px minmax(0, 1fr) 360px auto;
  column-gap: 16px;
  padding: 14px 16px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-sidebar);
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease);
}
.bot-card:hover {
  border-color: var(--color-border-2);
}
.bot-card[data-blocked] {
  border-color: var(--color-warning-line);
}
.bot-card:has([data-action='open-bot']:focus-visible) {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.bot-avatar {
  display: flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: color-mix(in srgb, var(--fh) 18%, transparent);
  color: var(--fh);
  font-size: 18px;
  font-weight: 700;
}
@container (max-width: 1000px) {
  .bot-card {
    grid-template-columns: 44px minmax(0, 1fr) auto;
    row-gap: 14px;
  }
  .bot-day {
    grid-column: 1 / -1;
    grid-row: 2;
  }
}
</style>
