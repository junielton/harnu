<script setup lang="ts">
import { computed } from 'vue'
import { KanbanSquare, PanelRight, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { Toast } from '../stores/ui'
import { resolveActionLabel } from '../lib/toast-action-label'
import CardMoveArt from './CardMoveArt.vue'
import Button from './ui/Button.vue'

/**
 * A single toast card — pure presentational component. Anatomy per
 * `design.md §6` reuse: `bg-surface` body, `border-border-2` 1px ring, 7px
 * radius, `var(--shadow-pop)`, with a 2px left border in the kind color
 * (`info`/`success`/`warning`/`danger`). Its motion belongs to the parent `<ToastStack>`.
 *
 * Lifecycle is owned by `useUiStore.pushToast`, NOT this component:
 *  - the auto-dismiss timer lives in the store;
 *  - the component just renders + emits `dismiss` (X click) or `action`
 *    (action button click).
 *
 * `aria-live` is on the parent `<ToastStack>`, not here — each individual
 * toast is visual chrome; the stack as a region announces new entries
 * politely to screen readers (see `ToastStack.vue`).
 */

const props = defineProps<{ toast: Toast }>()

const emit = defineEmits<{
  (e: 'dismiss', id: string): void
  /** `artAction` is the index in `toast.artActions`; absent for the toast's own `action`. */
  (e: 'action', id: string, artAction?: number): void
}>()

const { t, te } = useI18n()

/**
 * Kind → 2px left-border accent. Falls back to `border-l-accent` for unknown
 * values so a future enum addition fails closed (visible, just neutral)
 * rather than producing an invisible toast. All borders are token-backed
 * — no raw hex.
 * Left-side utilities only: `border-border-2` colours all four sides and would win over `border-*`.
 */
const kindBorderClass = computed<string>(() => {
  switch (props.toast.kind) {
    case 'success':
      return 'border-l-2 border-l-green'
    case 'warning':
      return 'border-l-2 border-l-warning'
    case 'danger':
      return 'border-l-2 border-l-red'
    case 'info':
    default:
      return 'border-l-2 border-l-accent'
  }
})

/**
 * Resolve the action label. The caller can pass either a localization key
 * under `toast.actions.*` (e.g. `'toast.actions.restartNow'`) or a literal
 * label string (e.g. the already-translated copy) — see
 * `lib/toast-action-label.ts` for the shared probe-and-fallback logic
 * (`ActivityBell.vue` uses the same helper for the persisted history rows).
 */
const actionLabel = computed<string>(() => resolveActionLabel(t, te, props.toast.action?.label))

/**
 * The whole card is an actionable hit-target when the toast carries an `action` and did not opt out
 * with `cardClick: false`. Otherwise it stays a passive `role="status"` card —
 * no pointer cursor, no keyboard affordance. We compute this once so the
 * template's role / tabindex / cursor / handlers all key off the same flag.
 */
const isActionable = computed<boolean>(
  () => Boolean(props.toast.action) && props.toast.cardClick !== false
)

/**
 * Accessible name for the actionable card. Prefer the action label (e.g.
 * "Open"), falling back to the toast title so the card always announces
 * something meaningful when focused.
 */
const cardAriaLabel = computed<string>(() => actionLabel.value || props.toast.title)

/**
 * T874: a toast with `art` (design.md §6 Toast, "Status-change art") has a fixed 340px width,
 * so a batch growing its title in place never resizes the art or shifts the stack, and the art
 * spans the card between the paddings (centred), under the title row.
 */
const hasArt = computed<boolean>(() => Boolean(props.toast.art))
const ART_ICONS = { card: PanelRight, board: KanbanSquare }
const artButtons = computed(() =>
  (props.toast.artActions ?? []).map((a) => ({
    label: resolveActionLabel(t, te, a.label),
    variant: a.variant ?? 'ghost',
    icon: a.icon ? ART_ICONS[a.icon] : null
  }))
)

function onDismissClick(): void {
  emit('dismiss', props.toast.id)
}

function onActionClick(): void {
  emit('action', props.toast.id)
}

/** Whole-card click → fire the action (only wired when `isActionable`). */
function onCardClick(): void {
  if (!isActionable.value) return
  emit('action', props.toast.id)
}

/**
 * Keyboard activation for the actionable card. Enter and Space both fire the
 * action; Space additionally calls `preventDefault()` so it doesn't scroll
 * the page.
 */
function onCardKeydown(event: KeyboardEvent): void {
  if (!isActionable.value) return
  if (event.key === 'Enter') {
    emit('action', props.toast.id)
  } else if (event.key === ' ' || event.key === 'Spacebar') {
    event.preventDefault()
    emit('action', props.toast.id)
  }
}
</script>

<template>
  <div
    class="flex items-start bg-surface border border-border-2"
    :class="[kindBorderClass, isActionable ? 'cursor-pointer' : '']"
    :style="hasArt ? { width: '340px' } : undefined"
    style="
      min-width: 280px;
      max-width: 380px;
      padding: 12px 14px;
      border-radius: 7px;
      box-shadow: var(--shadow-pop);
      gap: 10px;
    "
    :role="isActionable ? 'button' : 'status'"
    :tabindex="isActionable ? 0 : undefined"
    :aria-label="isActionable ? cardAriaLabel : undefined"
    @click="onCardClick"
    @keydown="onCardKeydown"
  >
    <!-- Body: title + optional description. Takes remaining width. -->
    <div v-if="hasArt" class="flex min-w-0 flex-1 flex-col" style="gap: 8px">
      <div class="flex items-start" style="gap: 10px">
        <div
          class="min-w-0 flex-1 text-text"
          style="font-size: 13px; font-weight: 500; line-height: 1.4"
        >
          {{ toast.title }}
        </div>
        <button
          type="button"
          class="shrink-0 text-text-3 transition hover:text-text"
          :title="$t('toast.dismiss')"
          :aria-label="$t('toast.dismiss')"
          style="padding: 0; line-height: 0; margin-top: 3px"
          @click.stop="onDismissClick"
        >
          <X :size="12" :stroke-width="1.6" />
        </button>
      </div>
      <div class="border-t border-border" />
      <CardMoveArt :backward="Boolean(toast.artBackward)" :create="toast.art === 'card-create'" />
      <!-- Two one-line rows, so a batch growing in place never changes the card's height. -->
      <div v-if="toast.description" class="flex min-w-0 flex-col" style="gap: 2px">
        <div class="truncate text-text-2" style="font-size: 12px; line-height: 1.5">
          {{ toast.description }}
        </div>
        <div
          v-if="toast.artMeta"
          class="truncate text-text-3"
          style="font-size: 12px; line-height: 1.5"
        >
          {{ toast.artMeta }}
        </div>
      </div>
      <div v-if="artButtons.length" class="flex justify-end" style="gap: 8px">
        <Button
          v-for="(button, i) in artButtons"
          :key="button.label"
          :variant="button.variant"
          size="xs"
          @click.stop="emit('action', toast.id, i)"
        >
          <component
            :is="button.icon"
            v-if="button.icon"
            :size="12"
            :stroke-width="1.6"
            aria-hidden="true"
          />
          {{ button.label }}
        </Button>
      </div>
    </div>
    <div v-else class="flex min-w-0 flex-1 flex-col" style="gap: 4px">
      <div class="text-text" style="font-size: 13px; font-weight: 500; line-height: 1.4">
        {{ toast.title }}
      </div>
      <div v-if="toast.description" class="text-text-3" style="font-size: 12px; line-height: 1.5">
        {{ toast.description }}
      </div>
    </div>

    <!--
      Trailing column: optional action button + close button, exactly as tall as the title's first
      line so all three share one centre. The hit areas overflow it evenly into the card's padding.
    -->
    <div
      v-if="!hasArt"
      class="flex shrink-0 items-center"
      style="height: calc(13px * 1.4); gap: 8px"
    >
      <button
        v-if="toast.action"
        type="button"
        class="whitespace-nowrap text-accent transition hover:underline"
        style="
          font-size: 12px;
          font-weight: 500;
          line-height: 1.4;
          height: 24px;
          padding: 0 4px;
          margin: 1px -4px 0;
        "
        @click.stop="onActionClick"
      >
        {{ actionLabel }}
      </button>
      <button
        type="button"
        class="flex shrink-0 items-center justify-center text-text-3 transition hover:text-text"
        :title="$t('toast.dismiss')"
        :aria-label="$t('toast.dismiss')"
        style="width: 20px; height: 20px; padding: 0; margin: 0 -4px"
        @click.stop="onDismissClick"
      >
        <X :size="12" :stroke-width="1.6" />
      </button>
    </div>
  </div>
</template>
