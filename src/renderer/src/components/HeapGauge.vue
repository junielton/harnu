<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { MemoryStick } from 'lucide-vue-next'
import { useMonitorStore } from '../stores/monitor'
import { useUiStore } from '../stores/ui'
import { useKeybindingsStore } from '../stores/keybindings'
import { heapPercent } from './system-monitor-format'

/**
 * Footer memory gauge (design.md "Heap gauge (footer, T127 S3)"). Since tabs shell S-9 an icon of the footer's
 * right side: the heap status is its colour and the percentage is in its tooltip. The always-on
 * early-warning signal the 2026-07-14 OOM incident needed and didn't have — fed
 * purely by S1's cheap heartbeat (`monitor:heap`, 30s, `v8.getHeapStatistics()`
 * only), so it reads live heap pressure with the System Monitor takeover closed.
 * Grafted into `StatusFooter.vue`'s existing fleet pill; clicking it TOGGLES the
 * takeover (`ui.toggleSystemMonitor()`) — the entry point spec §4 calls out, and
 * the same button closes it again rather than being a one-way door.
 *
 * Until the first heartbeat lands (`monitor.lastHeap` null) the icon stays quiet and its tooltip says it is
 * waiting, so nothing shows a fake 0% and nothing appears later.
 */
const monitor = useMonitorStore()
const ui = useUiStore()
const keybindings = useKeybindingsStore()
const { t } = useI18n()

const heapPct = computed(() => heapPercent(monitor.lastHeap))
const status = computed(() => monitor.lastHeap?.status ?? 'ok')
const label = computed(() =>
  monitor.lastHeap
    ? t('footer.a11yHeapGauge', { pct: Math.round(heapPct.value) })
    : t('footer.heapWaiting')
)
/** The heap status is the icon's colour: red when critical, amber on warning, accent while the monitor is open. */
const toneClass = computed(() => {
  if (status.value === 'critical') return 'text-red'
  if (status.value !== 'ok') return 'text-warning'
  if (ui.systemMonitorOpen) return 'bg-surface-2 text-accent'
  return 'text-text-3 hover:text-text'
})

function onClick(): void {
  ui.toggleSystemMonitor()
}
</script>

<template>
  <!-- Tabs shell S-9: an icon with a tooltip, always there (a quiet tone and "waiting" until the first heartbeat), so
       it never appears later and moves its neighbours. Its colour carries the heap status. -->
  <button
    type="button"
    data-footer-item="memory"
    class="grid h-5 w-6 shrink-0 place-items-center rounded-sm transition-colors hover:bg-surface-2"
    :class="toneClass"
    :aria-label="label"
    :title="keybindings.withChord(label, 'view.systemMonitor')"
    :aria-pressed="ui.systemMonitorOpen"
    @click="onClick"
  >
    <MemoryStick :size="13" :stroke-width="1.7" />
  </button>
</template>
