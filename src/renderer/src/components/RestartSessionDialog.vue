<script setup lang="ts">
import { computed, useId } from 'vue'
import { RotateCcw } from '@lucide/vue'
import { useSessionActions } from '../composables/useSessionActions'
import { useUiStore } from '../stores/ui'
import Dialog from './ui/Dialog.vue'
import Button from './ui/Button.vue'

/**
 * "Restart this session?" (design.md §6 "Session restart"): the question Restart asks when the
 * session is busy. A destructive confirm, so Cancel holds the initial focus; Esc, the scrim and the
 * ✕ mean Cancel. Nothing is stopped until the operator presses Restart.
 */
const ui = useUiStore()
const { restartNow } = useSessionActions()

const open = computed(() => ui.dialog === 'restartSession')
const bodyId = `restart-session-body-${useId()}`

function confirm(): void {
  const sessionId = ui.restartSessionId
  ui.closeDialog()
  if (sessionId) restartNow(sessionId)
}
</script>

<template>
  <Dialog
    :open="open"
    size="sm"
    :title="$t('sessionMenu.restartConfirm.title')"
    :describedby="bodyId"
    initial-focus="[data-test='restart-cancel']"
    data-test="restart-session-dialog"
    @close="ui.closeDialog()"
  >
    <template #icon>
      <RotateCcw :size="14" :stroke-width="1.5" class="shrink-0 text-red" />
    </template>

    <p :id="bodyId" class="text-text-2" style="font-size: 12.5px; line-height: 19px">
      {{ $t('sessionMenu.restartConfirm.body') }}
    </p>

    <template #footer>
      <Button variant="ghost" size="sm" data-test="restart-cancel" @click="ui.closeDialog()">
        {{ $t('sessionMenu.restartConfirm.cancel') }}
      </Button>
      <Button variant="danger" size="sm" data-test="restart-confirm" @click="confirm">
        {{ $t('sessionMenu.restartConfirm.confirm') }}
      </Button>
    </template>
  </Dialog>
</template>
