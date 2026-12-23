<script setup lang="ts">
/**
 * One question row of Needs you (design.md §6 "Needs you rows", BUG-2): a session that waits on the
 * operator with a question Harnu holds no request for. An amber needs-input dot, the question whole
 * (never clamped), then the owning folder · session summary. The whole row opens the session's tab; a
 * question is answered in the session, so there is no Allow or Deny.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useSessionsStore, type NeedsYouQuestion } from '../stores/sessions'
import NeedsYouRow from './NeedsYouRow.vue'

const props = defineProps<{ question: NeedsYouQuestion }>()

const sessions = useSessionsStore()
const { t } = useI18n()

const text = computed(() => props.question.question || t('approvalInbox.question.fallback'))

function openSession(): void {
  sessions.select(props.question.sessionId)
}
</script>

<template>
  <NeedsYouRow
    data-needs-you-question
    :data-needs-you-row="question.sessionId"
    :text="text"
    text-attr="data-needs-you-question-text"
    :sub="[question.folderAlias, question.sessionSummary].filter(Boolean).join(' · ')"
    :aria-label="
      t('approvalInbox.question.openAria', {
        session: question.sessionSummary || question.folderAlias,
        question: text
      })
    "
    @click="openSession"
  />
</template>
