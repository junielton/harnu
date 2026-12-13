<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Plus } from '@lucide/vue'
import type { ClientInfo, ProviderId } from '../../../shared/agent-adapter'
import { capabilityGates } from '../../../shared/capability-gates'
import { missingFeatures } from '../lib/client-choice'
import SegmentedControl from './ui/SegmentedControl.vue'
import ClientMenu from './ClientMenu.vue'

/**
 * "Run with" (T545 D4, design.md §6 "New session dialog"): one chip per enabled client, an
 * experimental one carrying its badge, each chip's hover listing what that client lacks, and a "+"
 * that opens the client menu. The dialog shows it only with two or more enabled clients.
 */

const props = defineProps<{
  /** The clients the operator can run now (enabled ones). */
  enabled: ClientInfo[]
  /** Every client Harnu ships an adapter for, for the client menu. */
  all: ClientInfo[]
}>()
const model = defineModel<ProviderId>({ required: true })
const emit = defineEmits<{ 'menu-open': [] }>()
const { t } = useI18n()

const menuOpen = ref(false)
const plusRef = ref<HTMLElement | null>(null)

function chipTitle(c: ClientInfo): string | undefined {
  if (c.installed === false) return t('clients.notInstalled')
  const missing = c.manifest ? missingFeatures(capabilityGates(c.manifest), t, c.provider) : []
  return missing.length ? t('clients.missing', { list: missing.join(', ') }) : undefined
}

const options = computed(() =>
  props.enabled.map((c) => ({
    value: c.provider,
    label: c.displayName,
    ...(c.experimental ? { badge: t('clients.experimental') } : {}),
    ...(chipTitle(c) ? { title: chipTitle(c) } : {}),
    ...(c.installed === false ? { disabled: true } : {})
  }))
)

const selected = computed<string | number | boolean | undefined>({
  get: () => model.value,
  set: (v) => {
    if (typeof v === 'string') model.value = v
  }
})

function toggleMenu(): void {
  menuOpen.value = !menuOpen.value
  if (menuOpen.value) emit('menu-open')
}

defineExpose({
  /** Close the client menu; true when it was open (the dialog's Esc closes it first). */
  closeMenu(): boolean {
    const was = menuOpen.value
    menuOpen.value = false
    return was
  }
})
</script>

<template>
  <div data-test="client-picker" class="flex flex-col" style="gap: 6px; margin-bottom: 12px">
    <span class="text-[11px] tracking-[0.06em] text-text-3 uppercase">{{
      t('clients.runWith')
    }}</span>
    <div class="relative">
      <SegmentedControl
        v-model="selected"
        :options="options"
        size="sm"
        :aria-label="t('clients.runWith')"
      >
        <template #trailing>
          <button
            ref="plusRef"
            type="button"
            data-test="client-menu-open"
            class="flex shrink-0 items-center justify-center rounded text-text-3 transition hover:bg-surface-2 hover:text-text-2"
            style="width: 26px; height: 26px"
            :title="t('clients.addClient')"
            :aria-label="t('clients.addClient')"
            :aria-expanded="menuOpen"
            @click="toggleMenu()"
          >
            <Plus :size="13" :stroke-width="1.7" />
          </button>
        </template>
      </SegmentedControl>
      <ClientMenu v-if="menuOpen" :clients="all" :anchor="plusRef" @close="menuOpen = false" />
    </div>
  </div>
</template>
