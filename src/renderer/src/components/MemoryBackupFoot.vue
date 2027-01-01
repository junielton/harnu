<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ignoreSecondClick, type MemoryRestore } from '../composables/useMemoryRestore'
import type { MemoryScope } from '../../../preload'
import Button from './ui/Button.vue'

/**
 * Save backup, Restore from backup and Clear history (memory safe store S-5, design.md §6 — Memory
 * pane): the history view's foot, and the empty pane's one button. Each goes through the pane's
 * {@link MemoryRestore}, which asks what has to be asked and says how it ended.
 */
const props = withDefaults(
  defineProps<{
    restore: MemoryRestore
    scope: MemoryScope
    acts?: ('save' | 'load' | 'clear')[]
    /** The foot's strip; without it the buttons stand where they are put. */
    strip?: boolean
    /** History has the only copy of something: nothing is cleared. */
    blocked?: boolean
    /** Where the history stands is not read yet. */
    waiting?: boolean
  }>(),
  { acts: () => ['save', 'load', 'clear'], strip: false, blocked: false, waiting: false }
)

const { t } = useI18n()

const running = computed(() => props.restore.running.value?.kind ?? null)
const busy = computed(() => props.restore.running.value !== null || props.waiting)
const off = (act: 'save' | 'load' | 'clear'): boolean =>
  busy.value || (act === 'clear' && props.blocked)

const LABELS = {
  save: ['save', 'saving'],
  load: ['restore', 'restoring'],
  clear: ['clear', 'clearing']
} as const

const title = (act: 'save' | 'load' | 'clear'): string | undefined => {
  if (act === 'save') return t('memoryPane.backup.saveHint')
  return act === 'clear' && props.blocked ? t('memoryPane.backup.clearBlocked') : undefined
}

function press(act: 'save' | 'load' | 'clear', event: MouseEvent): void {
  if (off(act) || !props.restore.press(event)) return
  const { scope } = props
  if (act === 'clear') return void props.restore.run({ kind: 'clear', scope })
  const dialog = act === 'save' ? 'saveDialog' : 'openDialog'
  void props.restore.run({ kind: act, scope, title: t(`memoryPane.backup.${dialog}`) })
}
</script>

<template>
  <div
    class="flex flex-wrap"
    :class="strip ? 'justify-end border-t border-border bg-surface' : 'justify-center'"
    :style="strip ? 'gap: 6px; padding: 6px 8px' : 'gap: 6px'"
    data-testid="memory-backup"
    @click.capture="ignoreSecondClick"
  >
    <slot />
    <!-- Not `disabled`: the reason is its tooltip, and the keyboard reaches it. -->
    <Button
      v-for="act in acts"
      :key="act"
      size="xs"
      variant="ghost"
      :data-act="`backup-${act}`"
      :title="title(act)"
      :class="{ 'opacity-40': off(act) }"
      :aria-disabled="off(act) || undefined"
      @click="press(act, $event)"
    >
      <!-- Both labels share a cell, so the button keeps its width while it works. -->
      <span class="grid">
        <span class="col-start-1 row-start-1" :class="{ invisible: running === act }">{{
          t(`memoryPane.backup.${LABELS[act][0]}`)
        }}</span>
        <span class="col-start-1 row-start-1" :class="{ invisible: running !== act }">{{
          t(`memoryPane.backup.${LABELS[act][1]}`)
        }}</span>
      </span>
    </Button>
  </div>
</template>
