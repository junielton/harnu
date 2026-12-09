<script setup lang="ts">
/**
 * The list behind the sidebar's agent-panes badge (design.md §6 "Agent-panes badge"): every tab the agent opened
 * that the operator has not seen, newest first — title, checkout, age. A row jumps to its tab like the badge's left
 * click. It is anchored under the badge, takes the keyboard on its first row and hands it back to the badge on Esc.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { FileText } from '@lucide/vue'

export interface AgentPaneRow {
  tabId: string
  folder: string
  title: string
  branch: string
  /** Epoch ms of the "new" mark. */
  at: number
}

const props = defineProps<{ rows: AgentPaneRow[]; anchor: HTMLElement }>()
/** `close` is Esc (the badge takes the keyboard back); `dismiss` is a press elsewhere (the press keeps its own focus). */
const emit = defineEmits<{ pick: [row: AgentPaneRow]; close: []; dismiss: [] }>()

const { t } = useI18n()
const root = ref<HTMLElement | null>(null)
const WIDTH = 300
const GAP = 6
const EDGE = 8

/** Under the badge, its right edge flush with the badge's and never past the window's edges. */
const place = computed(() => {
  const box = props.anchor.getBoundingClientRect()
  const left = Math.max(EDGE, Math.min(box.right + GAP - WIDTH, window.innerWidth - WIDTH - EDGE))
  return { top: `${box.bottom + GAP}px`, left: `${left}px`, width: `${WIDTH}px` }
})

const openedAt = Date.now()

function age(at: number): string {
  const sec = Math.max(0, Math.floor((openedAt - at) / 1000))
  if (sec < 5) return t('sidebar.agentPanes.ageNow')
  if (sec < 60) return t('sidebar.agentPanes.ageSeconds', { n: sec })
  const min = Math.floor(sec / 60)
  if (min < 60) return t('sidebar.agentPanes.ageMinutes', { n: min })
  const hr = Math.floor(min / 60)
  if (hr < 24) return t('sidebar.agentPanes.ageHours', { n: hr })
  return t('sidebar.agentPanes.ageDays', { n: Math.floor(hr / 24) })
}

function items(): HTMLElement[] {
  return Array.from(root.value?.querySelectorAll<HTMLElement>('[data-agent-pane-row]') ?? [])
}

function move(by: number): void {
  const all = items()
  if (!all.length) return
  const at = all.indexOf(document.activeElement as HTMLElement)
  all[(at + by + all.length) % all.length]?.focus()
}

function onKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    move(1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    move(-1)
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    const all = items()
    all[event.key === 'Home' ? 0 : all.length - 1]?.focus()
  }
}

/** A press anywhere else closes the list; the badge's own presses are its toggle's business. */
function onOutside(event: PointerEvent): void {
  const target = event.target as Node | null
  if (!target || root.value?.contains(target) || props.anchor.contains(target)) return
  emit('dismiss')
}

onMounted(() => {
  document.addEventListener('pointerdown', onOutside, true)
  void nextTick(() => items()[0]?.focus())
})
onBeforeUnmount(() => document.removeEventListener('pointerdown', onOutside, true))
</script>

<template>
  <Teleport to="body">
    <div
      ref="root"
      role="menu"
      data-agent-pane-list
      :aria-label="$t('sidebar.agentPanes.listLabel')"
      class="anim-fade-in-scale fixed z-50 rounded-lg border border-border-2 bg-surface-2 p-1 shadow-pop"
      :style="place"
      @keydown="onKey"
    >
      <div
        class="flex justify-between px-2 pt-1 pb-1 text-[10px] font-medium tracking-[0.06em] text-text-3 uppercase"
      >
        <span>{{ $t('sidebar.agentPanes.listTitle') }}</span>
        <span class="tabular-nums">{{ rows.length }}</span>
      </div>
      <button
        v-for="row in rows"
        :key="row.tabId"
        type="button"
        role="menuitem"
        data-agent-pane-row
        :data-tab-id="row.tabId"
        class="flex h-7 w-full cursor-pointer items-center gap-[7px] rounded-sm px-2 text-left text-[12px] text-text hover:bg-accent-soft focus-visible:bg-accent-soft focus-visible:outline-none"
        :title="`${$t('sidebar.agentPanes.target', { title: row.title, branch: row.branch })} · ${age(row.at)}`"
        @click="emit('pick', row)"
      >
        <FileText :size="13" :stroke-width="1.6" class="shrink-0 text-text-3" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate">{{ row.title }}</span>
        <span class="w-[92px] shrink-0 truncate text-right text-[11px] text-text-3">{{
          row.branch
        }}</span>
        <span class="w-12 shrink-0 text-right text-[11px] text-text-3 tabular-nums">{{
          age(row.at)
        }}</span>
      </button>
      <div class="mt-[3px] border-t border-border px-2 pt-[5px] pb-[3px] text-[10px] text-text-3">
        {{ $t('sidebar.agentPanes.listFoot') }}
      </div>
    </div>
  </Teleport>
</template>
