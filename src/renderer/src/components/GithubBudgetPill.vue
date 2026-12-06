<script setup lang="ts">
/**
 * Footer GitHub budget pill + popover (T611 U2, design.md §6 — GitHub budget pill; mockup
 * `b--own-pill`).
 *
 * Since tabs shell S-9 an icon of the footer's right side, after Cleanup: the GitHub glyph, with how many
 * calls are left in the TIGHTER bucket (D-2) in its tooltip. Warning-toned while Harnu is slowing down,
 * red once the limit is spent (the tooltip says when it resets). While the budget is `unavailable` (no
 * `gh`, not signed in, or no answer yet) it stays quiet and opens Settings → GitHub API. Click opens the
 * popover (`ui.popovers.githubBudget`, one of the footer popovers).
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { onClickOutside, onKeyStroke, useNow } from '@vueuse/core'
import { Github } from '../lib/brand-icons'
import { useNativeOverlay } from '../composables/useNativeOverlay'
import { useGithubBudgetStore } from '../stores/github-budget'
import { useUiStore } from '../stores/ui'
import GithubBudgetPopover from './GithubBudgetPopover.vue'
import {
  formatCountdown,
  formatCount,
  minutesUntil,
  pillToneClass
} from '../lib/github-budget-view'

const { t, locale } = useI18n()
const store = useGithubBudgetStore()
const ui = useUiStore()
const now = useNow({ interval: 30_000 })

onMounted(() => void store.init())

const ready = computed(() => store.ready)
const visible = computed(() => ready.value !== null)
const open = computed(() => ui.popovers.githubBudget)

const left = computed(() => {
  const r = ready.value
  return r ? formatCount(r.tighterView.bucket.remaining, String(locale.value)) : ''
})
const countdown = computed(() => {
  const ms = store.resetAtMs
  return ms === null ? '' : formatCountdown(minutesUntil(ms, now.value.getTime()))
})
const aria = computed(() => {
  if (!visible.value) return t('footer.githubUnavailable')
  if (store.state === 'exhausted') {
    return t('footer.githubExhausted', { n: left.value, countdown: countdown.value })
  }
  return t(store.state === 'low' ? 'githubBudget.pill.a11yLow' : 'githubBudget.pill.a11y', {
    n: left.value
  })
})

// Footer popover plumbing, same as the fleet and status popovers: the anchor is reported while the
// button renders, outside-click and Esc close, and the open layer joins the native-overlay freeze.
watch(visible, (v) => ui.setPopoverAnchor('githubBudget', v), { immediate: true })
onBeforeUnmount(() => ui.setPopoverAnchor('githubBudget', false))
const rootRef = ref<HTMLElement | null>(null)
const popoverEl = ref<HTMLElement | null>(null)
useNativeOverlay('footer-github-budget-popover', popoverEl)
onClickOutside(rootRef, () => ui.closePopover('githubBudget'))
onKeyStroke('Escape', () => ui.closePopover('githubBudget'))

// Open = read the freshest numbers, not the 60 s-old poll.
watch(open, (o) => {
  if (o) void store.refresh()
})

function openDetails(): void {
  ui.closePopover('githubBudget')
  ui.openSettings('githubApi')
}
</script>

<template>
  <!-- Tabs shell S-9: an icon of the footer's right side, always there. Its colour is the budget's state, the calls
       left are in its tooltip. While the budget is not known it stays quiet and opens Settings → GitHub API. -->
  <div ref="rootRef" class="relative" data-footer-item="github">
    <button
      type="button"
      data-dsqa="github-footer-pill"
      data-dsqa-part="gh-pill"
      :data-state="visible ? store.state : 'unavailable'"
      class="grid h-5 w-6 shrink-0 place-items-center rounded-sm transition-colors"
      :class="[
        visible ? pillToneClass(store.state) : 'text-text-4 hover:bg-surface-2 hover:text-text',
        open ? 'bg-surface-2' : ''
      ]"
      :aria-label="aria"
      :title="aria"
      :aria-expanded="visible ? open : undefined"
      @click="visible ? ui.togglePopover('githubBudget') : ui.openSettings('githubApi')"
    >
      <Github :size="13" :stroke-width="1.7" />
    </button>
    <div
      v-if="open && visible"
      ref="popoverEl"
      data-dsqa-part="gh-popover"
      class="anim-fade-in-scale absolute bottom-full right-0 z-50 mb-1.5 w-[320px] rounded-lg border border-border-2 bg-surface-2 p-2 shadow-pop"
    >
      <GithubBudgetPopover @details="openDetails" />
    </div>
  </div>
</template>
