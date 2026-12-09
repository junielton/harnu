<script setup lang="ts">
import { UNMANAGED_DISCUSSION_URL } from '../lib/unmanaged-clients'

/**
 * The Unmanaged badge (T544, design.md §6 "Badges" → Unmanaged badge). Sits in a folder terminal's
 * sidebar row while a CLI Harnu has no adapter for runs there. It is a span inside the row's
 * button, so a click opens the public discussion and stops there: the row is not selected.
 */
defineProps<{
  /** The CLI's display name ("Codex"), for the hint. */
  client: string
}>()

function openDiscussion(e: Event): void {
  e.stopPropagation()
  e.preventDefault()
  void window.api.shellOpenExternal(UNMANAGED_DISCUSSION_URL)
}
</script>

<template>
  <span
    data-unmanaged-badge
    role="button"
    tabindex="-1"
    class="inline-flex h-4 shrink-0 cursor-pointer items-center rounded-full border border-border bg-surface px-1.5 text-[10px] leading-[14px] font-medium text-text-3 hover:text-text-2"
    :title="$t('unmanaged.badgeHint', { client })"
    :aria-label="$t('unmanaged.badgeHint', { client })"
    @click="openDiscussion"
    >{{ $t('unmanaged.badge') }}</span
  >
</template>
