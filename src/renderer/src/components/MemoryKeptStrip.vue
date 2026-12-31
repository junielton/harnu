<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Button from './ui/Button.vue'

/**
 * The kept-sessions row of the Memory pane's foot (design.md §6): of how many sessions deleted
 * text is still searchable, and Forget, which asks once in place. Nothing until a count says
 * something is kept, so the pane never waits for it. Its place is below the scroll body, which gives up the
 * room: nothing above the fold and nothing under the row moves when it arrives or leaves. A Forget
 * that erased everything leaves its word in the row for a moment before the row goes.
 */
const props = defineProps<{ folder: string }>()

const { t } = useI18n()
const textId = useId()
const root = ref<HTMLElement | null>(null)

/** `slow` is a Forget still unanswered after {@link SLOW_MS}: the person may leave the question. */
type Step =
  'idle' | 'confirm' | 'busy' | 'slow' | 'failed' | 'promptsLeft' | 'commandsLeft' | 'partial'
const SLOW_MS = 30_000
/** How long the row says that it is done. */
const DONE_MS = 4_000
const step = ref<Step>('idle')
const count = ref(0)
/** The row was closed over a Forget that goes on. */
const left = ref(false)
/** A Forget erased everything: no row is there to say it, the live region does. */
const done = ref(false)
/** The row is saying so: what it held stays unseen, so that nothing moves. */
const word = ref(false)
let wordTimer: ReturnType<typeof setTimeout> | undefined
/** Raised with each folder shown: an answer asked for under an older one is dropped. */
let shown = 0

watch(
  () => props.folder,
  async (folder) => {
    const mine = ++shown
    count.value = 0
    step.value = 'idle'
    left.value = false
    done.value = false
    word.value = false
    clearTimeout(wordTimer)
    // A count that cannot be read shows no row: the row says only what is known to be kept.
    const answer = await window.api.memoryKeptCount(folder).catch(() => null)
    if (mine !== shown || !answer?.ok) return
    if (answer.count === 'forgetting') await waitOut(folder, mine)
    else count.value = answer.count
  },
  { immediate: true }
)

const asking = computed(() => ['confirm', 'busy', 'slow'].includes(step.value))

/** The sentences of the current state, one per line. */
const lines = computed<string[]>(() => {
  switch (step.value) {
    case 'confirm':
      return [t('memoryPane.kept.confirm', count.value)]
    case 'busy':
      return [t('memoryPane.kept.forgetting')]
    case 'slow':
      return [t('memoryPane.kept.slow')]
    case 'failed':
    case 'promptsLeft':
    case 'commandsLeft':
    case 'partial':
      return [t(`memoryPane.kept.${step.value}`)]
    default:
      return [t('memoryPane.kept.row', { count: count.value }, count.value)]
  }
})

// The question is read with the focused button that it describes, and the count is not news: the
// region says what becomes of a Forget.
const announcement = computed(() => {
  if (done.value) return t('memoryPane.kept.done')
  return ['idle', 'confirm'].includes(step.value) ? '' : lines.value.join(' ')
})

/** Draws the step, then puts the focus on the row's button of that name. */
async function go(to: Step, focus: 'ask' | 'no'): Promise<void> {
  step.value = to
  await nextTick()
  root.value?.querySelector<HTMLElement>(`[data-act="${focus}"]`)?.focus()
}

/** A Forget met still running when the folder is shown: the row says so until it ends. */
async function waitOut(folder: string, mine: number): Promise<void> {
  step.value = 'slow'
  const answer = await window.api.memoryKeptCount(folder, true).catch(() => null)
  if (mine !== shown) return
  const kept = answer?.ok && typeof answer.count === 'number' ? answer.count : 0
  if (!kept) {
    // A number that cannot be read takes the row away too, and claims nothing.
    if (answer?.ok) await finish()
    else await removeRow(() => (step.value = 'idle'))
    return
  }
  const held = root.value?.contains(document.activeElement) ?? false
  count.value = kept
  left.value = false
  if (held) await go('idle', 'ask')
  else step.value = 'idle'
}

/** Takes the row, or what it holds, off the screen; the focus it held goes to {@link neighbour}. */
async function removeRow(change: () => void): Promise<void> {
  const held = root.value?.contains(document.activeElement) ?? false
  const next = held ? neighbour(root.value!) : null
  change()
  await nextTick()
  next?.focus({ preventScroll: true })
}

/** Everything is erased: a row on the screen says it for {@link DONE_MS}, then goes. */
async function finish(): Promise<void> {
  done.value = true
  const leave = (): void => {
    word.value = false
    count.value = 0
    step.value = 'idle'
  }
  if (left.value) return leave()
  // The buttons go out of reach at once, and so does the focus.
  await removeRow(() => (word.value = true))
  wordTimer = setTimeout(leave, DONE_MS)
}

onBeforeUnmount(() => clearTimeout(wordTimer))

function cancel(): void {
  if (word.value) return
  if (step.value === 'confirm') void go('idle', 'ask')
  // Leaving stops nothing, and the step stays: no second Forget is started beside the first.
  else if (step.value === 'slow') void removeRow(() => (left.value = true))
}

function onEsc(event: KeyboardEvent): void {
  if (!asking.value) return
  event.stopPropagation()
  cancel()
}

/**
 * Which of the two a Forget left, as main's error names it (`prompt-index.ts`): each of the two is
 * erased whatever happens to the other. Both, or an error that names neither, is plain `failed`.
 */
function leftBy(error: string): Step {
  const prompts = error.includes('the typed prompts could not be erased')
  const commands = error.includes('the command log could not be erased')
  if (prompts === commands) return 'failed'
  return prompts ? 'promptsLeft' : 'commandsLeft'
}

async function forget(): Promise<void> {
  if (step.value !== 'confirm') return
  step.value = 'busy'
  const mine = shown
  const slow = setTimeout(() => {
    if (mine === shown && step.value === 'busy') step.value = 'slow'
  }, SLOW_MS)
  let error = ''
  const answer = await window.api.memoryKeptForget(props.folder).catch((thrown) => {
    error = String(thrown)
    return null
  })
  clearTimeout(slow)
  if (mine !== shown) return
  const to: Step | null = !answer?.ok ? leftBy(error) : answer.count === null ? 'partial' : null
  if (!to) return finish()
  // A row that was closed comes back to say it, and takes no focus.
  const held = root.value?.contains(document.activeElement) ?? false
  left.value = false
  if (held) void go(to, 'ask')
  else step.value = to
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
  <span class="sr-only" aria-live="polite">{{ announcement }}</span>
  <div
    v-if="(count > 0 || step === 'slow') && !left"
    ref="root"
    class="relative shrink-0 border-t border-border bg-surface"
    style="padding: 6px 8px"
    data-testid="memory-kept"
    :data-step="step"
    @click.capture="dropSecondClick"
    @keydown.esc="onEsc"
  >
    <!-- The live region above says it to a screen reader. -->
    <div
      v-if="word"
      class="absolute text-text-3"
      style="top: 6px; left: 8px; padding: 4px 0; font-size: 11px; line-height: 1.45"
      data-testid="memory-kept-done"
      aria-hidden="true"
    >
      {{ $t('memoryPane.kept.done') }}
    </div>
    <div
      class="flex items-end"
      :class="{ invisible: word }"
      style="gap: 8px; min-height: 24px"
      data-testid="memory-kept-ask"
    >
      <div
        :id="textId"
        class="min-w-0 flex-1 text-text-3"
        style="padding: 4px 0; font-size: 11px; line-height: 1.45"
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
          :aria-disabled="step !== 'confirm' || undefined"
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
          <!-- One cell holds this word and, unseen, the other: the button is as wide as the
               wider of the two, so the one beside it stays where it is. -->
          <span class="inline-grid justify-items-center">
            <span class="col-start-1 row-start-1">
              {{ $t(step === 'slow' ? 'memoryPane.kept.close' : 'memoryPane.kept.cancel') }}
            </span>
            <span
              class="invisible col-start-1 row-start-1 after:content-[attr(data-room)]"
              aria-hidden="true"
              :data-room="$t(step === 'slow' ? 'memoryPane.kept.cancel' : 'memoryPane.kept.close')"
            />
          </span>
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
