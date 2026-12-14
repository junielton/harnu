<script setup lang="ts">
import { computed } from 'vue'
import ClientLaunchForm from './ClientLaunchForm.vue'
import type { ClaudeBootConfig } from '../../../preload'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/**
 * The default client's launch-options form (design.md §6 — Claude Boot). Since T545 D5 the form is
 * {@link ClientLaunchForm}, fed by the catalog the client declares; this wrapper keeps every caller
 * and the stored `ClaudeBootConfig` shape as they were.
 */
const props = defineProps<{
  modelValue: ClaudeBootConfig
  scope: 'global' | 'folder' | 'session'
  inherited?: ClaudeBootConfig
}>()
const emit = defineEmits<{ (e: 'update:modelValue', value: ClaudeBootConfig): void }>()

type Values = Record<string, unknown>
const values = computed(() => props.modelValue as Values)
const inheritedValues = computed(() => props.inherited as Values | undefined)
function onUpdate(v: Values): void {
  emit('update:modelValue', v as ClaudeBootConfig)
}
</script>

<template>
  <ClientLaunchForm
    :provider="DEFAULT_SESSION_PROVIDER"
    :model-value="values"
    :scope="scope"
    :inherited="inheritedValues"
    @update:model-value="onUpdate"
  />
</template>
