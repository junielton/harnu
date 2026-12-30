<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Button from './ui/Button.vue'

/**
 * The kept-sessions row of the Memory pane's foot (design.md §6): how many deleted sessions are
 * still searchable, and Forget, which asks once in place. Nothing until a count says something is
 * kept, so the pane never waits for it. Its place is below the scroll body, which gives up the
 * room: nothing above the fold and nothing under the row moves when it arrives or leaves.
 */
const props = defineProps<{ folder: string }>()

const { t } = useI18n()
const textId = useId()
const root = ref<HTMLElement | null>(null)

type Step = 'idle' | 'confirm' | 'busy' | 'failed' | 'partial'
const step = ref<Step>('idle')
const count = ref(0)
/** Raised with each folder shown: an answer asked for under an older one is dropped. */
let shown = 0

watch(
  () => props.folder,
  async (folder) => {
    const mine = ++shown
    count.value = 0
    step.value = 'idle'
    // A count that cannot be read shows no row: the row says only what is known to be kept.
    const answer = await window.api.memoryKeptCount(folder).catch(() => null)
    if (mine === shown && answer?.ok) count.value = answer.count
  },
  { immediate: true }
)

const asking = computed(() => step.value === 'confirm' || step.value === 'busy')

/** The sentences of the current state, one per line. */
const lines = computed<string[]>(() => {
  switch (step.value) {
    case 'confirm':
      return [t('memoryPane.kept.confirm', count.value), t('memoryPane.kept.alsoGone')]
    case 'busy':
      return [t('memoryPane.kept.forgetting')]
    case 'failed':
      return [t('memoryPane.kept.failed')]
    case 'partial':
      return [t('memoryPane.kept.partial')]
    default:
      return [t('memoryPane.kept.row', { count: count.value }, count.value)]
  }
})

/** Draws the step, then puts the focus on the row's button of that name. */
async function go(to: Step, focus: 'ask' | 'no'): Promise<void> {
  step.value = to
  await nextTick()
  root.value?.querySelector<HTMLElement>(`[data-act="${focus}"]`)?.focus()
}

function cancel(): void {
  if (step.value === 'confirm') void go('idle', 'ask')
}

function onEsc(event: KeyboardEvent): void {
  if (!asking.value) return
  event.stopPropagation()
  cancel()
}

async function forget(): Promise<void> {
  if (step.value !== 'confirm') return
  step.value = 'busy'
  const mine = shown
  const answer = await window.api.memoryKeptForget(props.folder).catch(() => null)
  if (mine !== shown) return
  const held = root.value?.contains(document.activeElement) ?? false
  const to: Step | null = !answer?.ok ? 'failed' : answer.count === null ? 'partial' : null
  if (to) {
    if (held) void go(to, 'ask')
    else step.value = to
    return
  }
  const next = held ? neighbour(root.value!) : null
  count.value = 0
  step.value = 'idle'
  await nextTick()
  next?.focus({ preventScroll: true })
}

/**
 * Where the focus goes when the row leaves: the first button after it, else the scroll body above
 * it (what can take the focus without being a control), never a list row the scroll would jump to.
 */
function neighbour(row: Element): HTMLElement | null {
  for (let box: Element | null = row; box; box = box.parentElement) {
    for (let next = box.nextElementSibling; next; next = next.nextElementSibling) {
      const button = next.querySelector('button')
      if (button) return button
    }
    for (let prev = box.previousElementSibling; prev; prev = prev.previousElementSibling) {
      if (prev instanceof HTMLElement && prev.hasAttribute('tabindex')) return prev
    }
  }
  return null
}

// Forget and Cancel appear where the first Forget was: the second click of a double-click on
// that one must press neither.
function dropSecondClick(event: MouseEvent): void {
  if (event.detail > 1) event.stopPropagation()
}
</script>

<template>
  <div
    v-if="count > 0"
    ref="root"
    class="shrink-0 border-t border-border bg-surface"
    style="padding: 6px 8px"
    data-testid="memory-kept"
    :data-step="step"
    @click.capture="dropSecondClick"
    @keydown.esc="onEsc"
  >
    <div class="flex items-end" style="gap: 8px; min-height: 24px">
      <div
        :id="textId"
        class="min-w-0 flex-1 text-text-3"
        style="padding: 4px 0; font-size: 11px; line-height: 1.45"
        aria-live="polite"
      >
        <div v-for="line in lines" :key="line">{{ line }}</div>
      </div>
      <template v-if="asking">
        <Button
          size="xs"
          variant="danger"
          class="aria-disabled:cursor-default aria-disabled:opacity-50"
          data-act="yes"
          :aria-describedby="textId"
          :aria-disabled="step === 'busy' || undefined"
          @click="forget"
        >
          {{ $t('memoryPane.kept.forget') }}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          class="aria-disabled:cursor-default aria-disabled:opacity-50"
          data-act="no"
          :aria-describedby="textId"
          :aria-disabled="step === 'busy' || undefined"
          @click="cancel"
        >
          {{ $t('memoryPane.kept.cancel') }}
        </Button>
      </template>
      <Button
        v-else
        size="xs"
        variant="ghost"
        data-act="ask"
        :title="$t('memoryPane.kept.forgetHint')"
        @click="go('confirm', 'no')"
      >
        {{ $t('memoryPane.kept.forget') }}
      </Button>
    </div>
  </div>
</template>
