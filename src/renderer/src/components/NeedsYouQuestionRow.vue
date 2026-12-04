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

const props = defineProps<{ question: NeedsYouQuestion }>()

const sessions = useSessionsStore()
const { t } = useI18n()

const text = computed(() => props.question.question || t('approvalInbox.question.fallback'))

function openSession(): void {
  sessions.select(props.question.sessionId)
}
</script>

<template>
  <button
    type="button"
    data-needs-you-question
    :data-needs-you-row="question.sessionId"
    class="flex w-full items-start border-b border-border text-left transition hover:bg-surface-2"
    style="gap: 10px; padding: 10px 16px"
    :aria-label="
      t('approvalInbox.question.openAria', {
        session: question.sessionSummary || question.folderAlias,
        question: text
      })
    "
    @click="openSession"
  >
    <span
      class="shrink-0 rounded-full bg-warning"
      style="width: 7px; height: 7px; margin-top: 5px"
    />
    <span class="flex min-w-0 flex-1 flex-col" style="gap: 2px">
      <span
        data-needs-you-question-text
        class="w-full whitespace-pre-wrap text-text [overflow-wrap:anywhere]"
        style="font-size: 12.5px; line-height: 1.4"
        >{{ text }}</span
      >
      <span
        v-if="question.folderAlias || question.sessionSummary"
        class="max-w-full line-clamp-2 text-text-4"
        style="font-size: 11px; line-height: 1.4"
      >
        <template v-if="question.folderAlias">{{ question.folderAlias }}</template>
        <template v-if="question.folderAlias && question.sessionSummary"> · </template>
        <template v-if="question.sessionSummary">{{ question.sessionSummary }}</template>
      </span>
    </span>
  </button>
</template>
