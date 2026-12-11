<script setup lang="ts">
import ClientLaunchForm from './ClientLaunchForm.vue'
import type { ClaudeBootConfig } from '../../../preload'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/**
 * The default client's launch-options form (design.md §6 — Claude Boot). Since T545 D5 the form is
 * {@link ClientLaunchForm}, fed by the catalog the client declares; this wrapper keeps every caller
 * and the stored `ClaudeBootConfig` shape as they were.
 */
defineProps<{
  modelValue: ClaudeBootConfig
  scope: 'global' | 'folder' | 'session'
  inherited?: ClaudeBootConfig
}>()
const emit = defineEmits<{ (e: 'update:modelValue', value: ClaudeBootConfig): void }>()
</script>

<template>
  <ClientLaunchForm
    :provider="DEFAULT_SESSION_PROVIDER"
    :model-value="modelValue as Record<string, unknown>"
    :scope="scope"
    :inherited="inherited as Record<string, unknown> | undefined"
    @update:model-value="emit('update:modelValue', $event as ClaudeBootConfig)"
  />
</template>
