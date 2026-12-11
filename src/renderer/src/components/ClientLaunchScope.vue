<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import SegmentedControl from './ui/SegmentedControl.vue'
import ClientLaunchForm from './ClientLaunchForm.vue'
import { useClientsStore } from '../stores/clients'
import type { ProviderId } from '../../../shared/agent-adapter'
import type { ClientLaunchConfig } from '../../../shared/client-settings'
import { DEFAULT_SESSION_PROVIDER } from '../../../shared/session-id'

/**
 * Whose launch options a Startup screen edits (T545 D5, design.md §6 "Claude Boot", D-6). With
 * one enabled client it renders only its default slot (Claude Code's form, wired by the parent as
 * before). With two or more, a chip row picks the client; another client's form loads and saves
 * its own defaults in `claude-boot.json` under `clients.<id>`, on its own debounce.
 */
const props = defineProps<{
  scope: 'global' | 'folder'
  /** The folder whose defaults are edited (folder scope only). */
  folderPath?: string
}>()

const { t } = useI18n()
const clients = useClientsStore()

const SAVE_DEBOUNCE_MS = 300

const enabled = computed(() => clients.enabledClients)
const showChips = computed(() => enabled.value.length >= 2)
const provider = ref<ProviderId>(DEFAULT_SESSION_PROVIDER)
const isDefault = computed(() => provider.value === DEFAULT_SESSION_PROVIDER)
const clientName = computed(() => clients.infoFor(provider.value)?.displayName ?? provider.value)

const chipOptions = computed(() =>
  [...enabled.value]
    .sort((a, b) =>
      a.provider === DEFAULT_SESSION_PROVIDER ? -1 : b.provider === DEFAULT_SESSION_PROVIDER ? 1 : 0
    )
    .map((c) => ({
      value: c.provider,
      label: c.displayName,
      ...(c.experimental ? { badge: t('clients.experimental') } : {})
    }))
)
const selected = computed<string | number | boolean | undefined>({
  get: () => provider.value,
  set: (v) => {
    if (typeof v === 'string') provider.value = v
  }
})
// A client switched off while chosen: back to the default client's form.
watch(showChips, (show) => {
  if (!show) provider.value = DEFAULT_SESSION_PROVIDER
})

// ── Another client's values ───────────────────────────────────────────────────────────────────
const values = ref<ClientLaunchConfig>({})
const inherited = ref<ClientLaunchConfig>({})
const folderArg = computed(() => (props.scope === 'folder' ? props.folderPath : undefined))

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pending: { provider: ProviderId; folder: string | undefined; cfg: ClientLaunchConfig } | null =
  null
function flush(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = null
  if (pending) void window.api.clientBootSet(pending.provider, pending.folder, pending.cfg)
  pending = null
}

async function load(p: ProviderId): Promise<void> {
  flush()
  if (p === DEFAULT_SESSION_PROVIDER) return
  const [own, above] = await Promise.all([
    window.api.clientBootGet(p, folderArg.value),
    // A folder inherits the client's global defaults; the global scope inherits nothing.
    props.scope === 'folder'
      ? window.api.clientBootGetResolved(p, undefined)
      : Promise.resolve({} as ClientLaunchConfig)
  ])
  if (provider.value !== p) return
  values.value = own
  inherited.value = above
}
watch(provider, (p) => void load(p))
watch(folderArg, () => void load(provider.value))

function onUpdate(v: Record<string, unknown>): void {
  const cfg = v as ClientLaunchConfig
  values.value = cfg
  pending = {
    provider: provider.value,
    folder: folderArg.value,
    cfg: JSON.parse(JSON.stringify(cfg))
  }
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(flush, SAVE_DEBOUNCE_MS)
}
onBeforeUnmount(flush)
</script>

<template>
  <slot v-if="!showChips" />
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
    <slot v-if="isDefault" />
    <template v-else>
      <h3 class="text-text" style="font-size: 13px; font-weight: 600; margin-bottom: 10px">
        {{ t('clientLaunch.optionsHeading', { client: clientName }) }}
      </h3>
      <ClientLaunchForm
        :provider="provider"
        :model-value="values"
        :scope="scope"
        :inherited="inherited"
        @update:model-value="onUpdate"
      />
    </template>
  </div>
</template>
