<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ClientConfigPane from './ClientConfigPane.vue'
import SegmentedControl from './ui/SegmentedControl.vue'
import { useClientsStore } from '../stores/clients'
import { configurableClients } from '../lib/client-choice'
import type { ProviderId } from '../../../shared/agent-adapter'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/**
 * The config Settings tab (design.md §6). Since T545 D5 the pane is {@link ClientConfigPane}, fed by
 * the config descriptor a client declares. With one such client this is the "Claude config" tab as
 * before; with two or more, a chip row picks whose file the pane edits. This wrapper keeps the
 * Settings dialog's footer contract (dirty, saving, save, discard) for whichever pane is shown.
 */
const { t } = useI18n()
const clients = useClientsStore()

/** Enabled clients that declare a config file, the default client first. */
const configurable = computed(() => configurableClients(clients.enabledClients))
const showChips = computed(() => configurable.value.length >= 2)
const provider = ref<ProviderId>(DEFAULT_SESSION_PROVIDER)
watch(showChips, (show) => {
  if (!show) provider.value = DEFAULT_SESSION_PROVIDER
})
const inner = ref<InstanceType<typeof ClientConfigPane> | null>(null)
const dirty = computed(() => !!inner.value?.dirty)

/** The pane is keyed by client, so a switch would drop its unsaved edits: while it holds some, the
 *  other chips are locked until the edits are saved or discarded. */
const chipOptions = computed(() =>
  configurable.value.map((c) => ({
    value: c.provider,
    label: c.displayName,
    ...(c.experimental ? { badge: t('clients.experimental') } : {}),
    ...(dirty.value && c.provider !== provider.value
      ? { disabled: true, title: t('clientConfig.saveFirst') }
      : {})
  }))
)
const selected = computed<string | number | boolean | undefined>({
  get: () => provider.value,
  set: (v) => {
    if (typeof v === 'string' && !dirty.value) provider.value = v
  }
})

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
  <ClientConfigPane v-if="!showChips" ref="inner" :provider="DEFAULT_SESSION_PROVIDER" />
  <div v-else class="flex flex-col">
    <div data-test="client-chips" class="flex flex-col" style="gap: 6px; margin-bottom: 14px">
      <span class="text-[11px] tracking-[0.06em] text-text-3 uppercase">{{
        t('clientLaunch.chooseClient')
      }}</span>
      <SegmentedControl
        v-model="selected"
        :options="chipOptions"
        size="sm"
        :aria-label="t('clientLaunch.chooseClient')"
      />
    </div>
    <ClientConfigPane :key="provider" ref="inner" :provider="provider" />
  </div>
</template>
