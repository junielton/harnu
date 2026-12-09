<script setup lang="ts">
/**
 * The Unmanaged badge (T544, design.md §6 "Badges" → Unmanaged badge). Sits in a folder terminal's
 * sidebar row while a CLI Harnu has no adapter for runs there. A plain label, not a control: its
 * tooltip says what Harnu does not do for that CLI, and a click is the row's click.
 */
</script>

<template>
  <span
    data-unmanaged-badge
    class="inline-flex h-4 shrink-0 items-center rounded-full border border-border bg-surface px-1.5 text-[10px] leading-[14px] font-medium text-text-3"
    :title="$t('unmanaged.tabHint')"
    >{{ $t('unmanaged.badge') }}</span
  >
</template>
