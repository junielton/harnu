<script setup lang="ts">
/**
 * Settings → Experimental (design §6, T1088): one row per entry of the registry. A feature on
 * trial adds its entry and its i18n keys; nothing changes here.
 */
import { EXPERIMENTS, type ExperimentDef } from '../../../shared/experiments'
import { useExperimentsStore } from '../stores/experiments'
import SettingHint from './ui/SettingHint.vue'
import ToggleSwitch from './ui/ToggleSwitch.vue'

defineProps<{ highlightedAnchor: string | null }>()

const experiments = useExperimentsStore()

const anchor = (e: ExperimentDef): string => `set-experiment-${e.id}`

const hasNumbers = (e: ExperimentDef): boolean =>
  Object.keys(experiments.results[e.id] ?? {}).length > 0
</script>

<template>
  <div>
    <div
      v-for="e in EXPERIMENTS"
      :id="anchor(e)"
      :key="e.id"
      data-test="experiment-row"
      class="flex items-start justify-between"
      :class="highlightedAnchor === anchor(e) ? 'anim-setting-flash' : ''"
      style="gap: 12px; margin-bottom: 16px"
    >
      <div style="flex: 1; min-width: 0">
        <div class="text-text-2" style="font-size: 12px; line-height: 20px">
          {{ $t(e.nameKey) }}
        </div>
        <SettingHint>{{ $t(e.hintKey) }}</SettingHint>
        <div
          v-if="e.resultKey && hasNumbers(e)"
          data-test="experiment-result"
          class="text-text-3 tabular-nums"
          style="font-size: 11px; line-height: 1.5; margin-top: 3px"
        >
          {{ $t(e.resultKey, experiments.results[e.id]) }}
        </div>
      </div>
      <ToggleSwitch
        :model-value="experiments.enabled[e.id] === true"
        :aria-label="$t(e.nameKey)"
        @update:model-value="experiments.set(e.id, $event)"
      />
    </div>
  </div>
</template>
