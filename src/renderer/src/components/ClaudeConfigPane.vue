<script setup lang="ts">
import { computed, ref } from 'vue'
import ClientConfigPane from './ClientConfigPane.vue'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/**
 * "Claude config" Settings tab (design.md §6). Since T545 D5 the pane is {@link ClientConfigPane},
 * fed by the config descriptor the default client declares; this wrapper keeps the Settings dialog's
 * footer contract (dirty, saving, save, discard) as it was.
 */
const inner = ref<InstanceType<typeof ClientConfigPane> | null>(null)
const dirty = computed(() => !!inner.value?.dirty)
const saving = computed(() => !!inner.value?.saving)
function save(): Promise<void> {
  return inner.value?.save() ?? Promise.resolve()
}
function discard(): void {
  inner.value?.discard()
}
defineExpose({ dirty, saving, save, discard })
</script>

<template>
  <ClientConfigPane ref="inner" :provider="DEFAULT_SESSION_PROVIDER" />
</template>
