<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { RotateCcw } from '@lucide/vue'
import { useUiStore } from '../stores/ui'
import { useSessionsStore } from '../stores/sessions'
import Dialog from './ui/Dialog.vue'
import Button from './ui/Button.vue'

/**
 * "Rename repo" dialog (T88). Renames a repo-GROUP's header label by persisting a
 * per-group alias (`sessions.setGroupAlias` → localStorage `om2tab.repoAliases`).
 * Clearing the field (or "Reset name") reverts the label to the derived basename. A
 * non-destructive `Dialog` variant — see design.md §6 "Rename repo". Twin of
 * `RenameFolderDialog`, but keyed by the namespaced group key (renderer-only, no `projects.json`).
 */

const ui = useUiStore()
const sessions = useSessionsStore()

const isOpen = computed(() => ui.dialog === 'renameRepo')
const groupKey = computed(() => ui.renameRepoTarget?.groupKey ?? '')
const derivedLabel = computed(() => ui.renameRepoTarget?.derivedLabel ?? '')
/** The current custom alias for this repo, if any (empty = derived label in use). */
const currentAlias = computed<string>(() =>
  groupKey.value ? (sessions.groupAliases[groupKey.value] ?? '') : ''
)
const hasCustomAlias = computed(() => !!currentAlias.value)

const name = ref('')

function save(): void {
  sessions.setGroupAlias(groupKey.value, name.value)
  ui.closeDialog()
}

function reset(): void {
  name.value = ''
  save()
}

function close(): void {
  ui.closeDialog()
}

const nameInputRef = ref<HTMLInputElement | null>(null)

watch(isOpen, (open) => {
  if (open) {
    // Prefill with the current label and select it for type-over.
    name.value = currentAlias.value || derivedLabel.value
    void nextTick(() => nameInputRef.value?.select())
  }
})
</script>

<template>
  <Dialog
    :open="isOpen"
    size="sm"
    :title="$t('renameRepo.title')"
    :subtitle="derivedLabel"
    initial-focus="#rename-repo-name"
    @close="close()"
  >
    <label
      for="rename-repo-name"
      class="text-text-3"
      style="
        display: block;
        font-size: 11px;
        font-weight: 500;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        margin-bottom: 6px;
      "
    >
      {{ $t('renameRepo.nameLabel') }}
    </label>
    <input
      id="rename-repo-name"
      ref="nameInputRef"
      v-model="name"
      class="w-full border border-border bg-bg text-text transition focus:border-accent-line"
      style="border-radius: 5px; padding: 8px 10px; font-size: 13px; outline: none; height: 32px"
      type="text"
      autocomplete="off"
      spellcheck="false"
      @keydown.enter.prevent="save()"
    />
    <p class="text-text-3" style="font-size: 11px; margin-top: 6px">
      {{ $t('renameRepo.resetHint') }}
    </p>

    <template #meta>
      <Button variant="ghost" size="sm" v-if="hasCustomAlias" @click="reset()">
        <RotateCcw :size="12" :stroke-width="1.7" />
        {{ $t('renameRepo.reset') }}
      </Button>
    </template>
    <template #footer>
      <Button variant="ghost" size="sm" @click="close()">
        {{ $t('actions.cancel') }}
      </Button>
      <Button variant="primary" size="sm" @click="save()">
        {{ $t('renameRepo.save') }}
      </Button>
    </template>
  </Dialog>
</template>
