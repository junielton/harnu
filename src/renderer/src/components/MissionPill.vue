<script setup lang="ts">
/**
 * The mission pill (T370; Missions v4 S-17, S-35; tabs shell S-10 — design.md §6 "Mission dropdown" → "Mission
 * pill"). It sits in the focused session's tab, after the title, when that session is in a mission: the compact
 * "done/total" of the server's numbers, then a warning glyph and the count of what waits for the operator, or a check
 * when the mission is ready to close. The full label ("4/21 · 3 for you") is its tooltip and accessible name.
 *
 * It keeps one width while its text changes (the tab around it is fixed, and the pill never shrinks): with a long
 * title, the title is cut, not the pill, and it never pushes the close button. A session in no mission draws no pill;
 * the dropdown still opens from its tab through `view.missionProgress` (`lib/mission-anchor.ts`).
 *
 * A click flips `ui.popovers.missionProgress`, the flag the keyboard action and the store's `openMissionDropdown`
 * flip too; the dropdown, mounted once in `App.vue`, hangs under the pill.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { AlertTriangle, Check } from 'lucide-vue-next'
import { missionNumbers, missionPillText } from '../lib/mission-pane-view'
import { useMissionsStore } from '../stores/missions'
import { useUiStore } from '../stores/ui'
import { useKeybindingsStore } from '../stores/keybindings'

const props = defineProps<{ sessionId: string }>()

const { t } = useI18n()
const missions = useMissionsStore()
const ui = useUiStore()
const keybindings = useKeybindingsStore()
missions.ensureStarted()

/** The mission this session is in, as the view channel answered it (a v3 file read as v4 included), or `null`. */
const v4 = computed(() => missions.v4MissionForSession(props.sessionId))
const numbers = computed(() => (v4.value ? missionNumbers(v4.value.detail) : null))
const label = computed(() => (v4.value ? missionPillText(t, v4.value.detail) : ''))
const title = computed(() =>
  v4.value ? t('missionPane.pill.title', { title: v4.value.detail.title, label: label.value }) : ''
)
const open = computed(() => ui.popovers.missionProgress)
</script>

<template>
  <button
    v-if="v4 && numbers"
    type="button"
    class="flex h-[18px] shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-border-2 px-[7px] text-eyebrow tabular-nums text-text-2 transition-colors duration-(--dur-fast) ease-(--ease) hover:bg-surface-2 hover:text-text"
    :class="open ? 'bg-surface-2 text-text' : ''"
    :title="keybindings.withChord(title, 'view.missionProgress')"
    :aria-label="title"
    aria-haspopup="dialog"
    :aria-expanded="open"
    data-mission-pill
    :data-dsqa="`tab-pill--${numbers.readyToClose ? 'ready' : numbers.forYou > 0 ? 'waiting' : 'quiet'}`"
    @mousedown.stop.prevent
    @dblclick.stop
    @click.stop="ui.togglePopover('missionProgress')"
  >
    <span data-test="mission-pill-label">{{ numbers.done }}/{{ numbers.total }}</span>
    <template v-if="numbers.readyToClose">
      <Check :size="10" :stroke-width="1.8" class="shrink-0 text-green" />
    </template>
    <template v-else-if="numbers.forYou > 0">
      <AlertTriangle :size="10" :stroke-width="1.8" class="shrink-0 text-warning" />
      <span>{{ numbers.forYou }}</span>
    </template>
  </button>
</template>
