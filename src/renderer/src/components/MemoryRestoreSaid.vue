<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronRight, X } from '@lucide/vue'
import { historyWhen, ignoreSecondClick, type MemoryRestore } from '../composables/useMemoryRestore'
import {
  backupSaid,
  FINAL,
  isBackupRequest,
  NONE,
  notFollowedText,
  whyText as why,
  type Said
} from '../lib/memory-history-said'
import type {
  AcceptRemovalResult,
  LeftWhy,
  RestoreMemoryResult,
  RestorePageResult,
  Written
} from '../../../preload'
import Button from './ui/Button.vue'
import Dialog from './ui/Dialog.vue'
import MemoryRowCell from './MemoryRowCell.vue'

/**
 * What a restore, a backup or Clear history asks before it writes, and how it ended (memory safe
 * store S-4 and S-5, design.md §6 — Memory pane). It stands in the pane's foot: saying it there moves no row. Every refusal has its
 * words and, where pressing again can help, its button.
 */
const props = defineProps<{ restore: MemoryRestore }>()
/** A button pressed here goes with what it did: the pane takes the keyboard. */
const emit = defineEmits<{ spent: [] }>()

const { t, locale } = useI18n()

// ---- The question ---------------------------------------------------------------

const open = computed(() => props.restore.ask.value)

const question = computed(() => {
  const asked = open.value
  if (!asked) return null
  const { request, answer, again } = asked
  const changed = again ? [t('memoryPane.history.confirm.changed')] : []
  const worded = (would: { path: string; what: string }[]): string[] =>
    would.map((w) => t(`memoryPane.history.confirm.${w.what}`, { page: w.path }))
  if (request.kind === 'clear' && 'versions' in answer) {
    const whose = 'global' in request.scope ? 'titleGlobal' : 'titleProject'
    const count = answer.versions
    const when = historyWhen(answer.since, locale.value, t)
    const { apart, unreadable } = answer
    return {
      title: t(`memoryPane.backup.confirm.${whose}`),
      run: t('memoryPane.backup.confirm.run'),
      danger: true,
      lines: [
        ...changed,
        t('memoryPane.backup.confirm.body'),
        t('memoryPane.backup.confirm.lost', { count, when }, count),
        ...(unreadable
          ? [t('memoryPane.backup.confirm.unreadable', { count: unreadable }, unreadable)]
          : []),
        ...(apart ? [t('memoryPane.backup.confirm.apart', { ...apart }, apart.count)] : [])
      ],
      would: []
    }
  }
  if (request.kind === 'load' && 'would' in answer) {
    return {
      title: t('memoryPane.history.confirm.titleCheck'),
      run: t('memoryPane.history.confirm.run'),
      danger: false,
      lines: [
        ...changed,
        t('memoryPane.backup.confirm.otherProject'),
        t('memoryPane.backup.confirm.joins')
      ],
      would: answer.would.map((w) => w.path)
    }
  }
  if (answer.why !== 'undo' && !('source' in answer)) return null
  const version =
    request.kind === 'page'
      ? t('memoryPane.history.confirm.version', {
          page: request.page,
          when: historyWhen(request.at, locale.value, t)
        })
      : ''
  if (answer.why === 'undo') {
    return {
      title: t('memoryPane.history.confirm.titleUndo'),
      run: t('memoryPane.history.confirm.undo'),
      danger: false,
      lines: [version],
      would: []
    }
  }
  const unsure = !answer.source.projectKnown || answer.source.setAside !== null
  const older = 'newest' in answer && !answer.newest
  const project =
    answer.source.checkout
      ?.replace(/[/\\]+$/, '')
      .split(/[/\\]/)
      .pop() ?? ''
  const lines = changed
  if (unsure) lines.push(t('memoryPane.history.confirm.otherProject', { project }))
  if ('linesLost' in answer && request.kind === 'page') {
    lines.push(
      version,
      answer.linesLost > 0
        ? t(
            'memoryPane.history.confirm.body',
            { count: answer.linesLost, page: request.page },
            answer.linesLost
          )
        : t('memoryPane.history.confirm.nothing', { page: request.page })
    )
  }
  return {
    title: t(`memoryPane.history.confirm.${older ? 'title' : 'titleCheck'}`),
    run: t('memoryPane.history.confirm.run'),
    danger: false,
    lines,
    would: 'would' in answer ? worded(answer.would) : []
  }
})

// ---- How it ended ---------------------------------------------------------------

const whyText = (code: string, page: string): string => why(t, code, page)

function writtenLines(written: Written[]): Pick<Said, 'came' | 'pages'> {
  const came = written.filter((w) => !!w.broughtBack)
  return {
    came: came.map((w) => {
      const key = w.path === 'decisions.md' ? 'decisions' : 'entries'
      const count = w.broughtBack!
      return `${w.path}: ${t(`memoryPane.history.cameBack.${key}`, { count }, count)}`
    }),
    pages: written.filter((w) => !w.broughtBack).map((w) => w.path)
  }
}

const outcome = computed<Said | null>(() => {
  const last = props.restore.said.value
  if (!last) return null
  const { request } = last
  if (isBackupRequest(request)) return backupSaid(t, request.kind, last.answer)
  // What is left is a restore's answer, or an Accept removal's.
  const answer = last.answer as RestoreMemoryResult | RestorePageResult | AcceptRemovalResult | null
  const failure = (line: string, retry = true): Said => ({
    ...NONE,
    failed: true,
    lines: [line],
    retry
  })
  const done = (line: string): Said => ({ ...NONE, failed: false, lines: [line] })
  const page = request.kind === 'page' ? request.page : ''

  if (!answer) {
    const key = request.kind === 'accept' ? 'acceptRemovalFailed' : 'restoreFailed'
    return failure(t(`memoryPane.history.${key}`))
  }
  if (!answer.ok) {
    if (answer.why === 'confirm') {
      return request.kind === 'accept'
        ? failure(t('memoryPane.history.acceptChanged'), false)
        : null
    }
    const said = failure(
      answer.why === 'not-followed'
        ? notFollowedText(t, answer.link, answer.unchecked)
        : // The core answers this one only before it has written any page.
          answer.why === 'write-failed'
          ? t('memoryPane.history.nothingWritten')
          : whyText(answer.why, page),
      !FINAL.includes(answer.why)
    )
    if (answer.why === 'not-followed' && answer.written?.length) {
      Object.assign(said, writtenLines(answer.written))
      said.lines.push(t('memoryPane.history.writtenBefore'))
    }
    return said
  }
  if ('outcome' in answer) {
    if (answer.outcome === 'committed' || answer.outcome === 'unchanged') {
      return done(t('memoryPane.history.accepted'))
    }
    return failure(
      answer.outcome === 'busy' || answer.outcome === 'off'
        ? whyText(answer.outcome === 'off' ? 'no-git' : 'busy', page)
        : t(
            `memoryPane.history.${answer.outcome === 'missing' ? 'acceptMissing' : 'acceptRemovalFailed'}`
          )
    )
  }
  if (!Array.isArray(answer.written)) {
    return done(
      answer.written
        ? t('memoryPane.history.restored', { page })
        : t('memoryPane.history.restoredNone')
    )
  }
  const { written } = answer
  const left = 'left' in answer ? answer.left : []
  // A page with too many versions was written: it is named, not counted as left.
  const kept = left.filter((l) => l.why !== 'too-many-versions').length
  const lines = written.length
    ? [t('memoryPane.history.restoredAll', { count: written.length }, written.length)]
    : kept
      ? []
      : [t('memoryPane.history.restoredNone')]
  return {
    ...writtenLines(written),
    failed: left.length > 0,
    lines,
    leftHead: kept ? t('memoryPane.history.leftSome', { count: kept }, kept) : '',
    left: left.map((l: { path: string; why: LeftWhy }) => whyText(l.why, l.path)),
    retry: kept > 0
  }
})

/** What a screen reader is told when nothing failed; a failure is its own alert. */
const spoken = computed(() => {
  const said = outcome.value
  return said && !said.failed ? [...said.lines, ...said.came].join(' ') : ''
})

/** The pages without a count are folded away when there are many. */
const FOLD_OVER = 3
const shown = ref(false)
watch(
  () => props.restore.said.value,
  () => (shown.value = false)
)

function confirm(event: MouseEvent): void {
  if (props.restore.press(event)) void props.restore.confirm()
}

function again(event: MouseEvent): void {
  const last = props.restore.said.value
  if (!last || !props.restore.press(event)) return
  void props.restore.run(last.request)
  emit('spent')
}

function dismiss(): void {
  props.restore.dismiss()
  emit('spent')
}
</script>

<template>
  <!-- There before it speaks, so that what lands in it is heard. -->
  <p class="sr-only" role="status" data-testid="memory-restore-live">{{ spoken }}</p>
  <div
    v-if="outcome"
    class="flex items-start border-t border-border bg-surface"
    style="gap: 8px; padding: 6px 8px"
    data-testid="memory-restore-said"
    :role="outcome.failed ? 'alert' : undefined"
    @click.capture="ignoreSecondClick"
  >
    <div
      class="scrollable min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]"
      style="max-height: 180px; font-size: 11px; line-height: 16px; padding: 4px 0"
    >
      <p
        v-for="line in outcome.lines"
        :key="line"
        :class="outcome.failed ? 'text-warning' : 'text-text-2'"
      >
        {{ line }}
      </p>
      <p v-for="line in outcome.came" :key="line" class="text-text-3">{{ line }}</p>
      <button
        v-if="outcome.pages.length > FOLD_OVER"
        type="button"
        class="flex items-center rounded-xs text-text-3 hover:text-text"
        style="gap: 4px"
        :aria-expanded="shown"
        data-act="pages"
        @click="shown = !shown"
      >
        <ChevronRight
          :size="12"
          :stroke-width="1.6"
          class="shrink-0 transition-transform"
          :class="{ 'rotate-90': shown }"
        />
        {{ t('memoryPane.history.showPages', { count: outcome.pages.length }) }}
      </button>
      <template v-if="shown || outcome.pages.length <= FOLD_OVER">
        <p v-for="path in outcome.pages" :key="path" class="font-mono text-text-4">{{ path }}</p>
      </template>
      <p v-if="outcome.leftHead" class="text-warning" style="margin-top: 4px">
        {{ outcome.leftHead }}
      </p>
      <p v-for="line in outcome.left" :key="line" class="text-text-2">{{ line }}</p>
      <div v-if="outcome.retry" style="margin-top: 4px">
        <Button size="xs" variant="ghost" data-act="try-again" @click="again">
          {{ t('memoryPane.history.tryAgain') }}
        </Button>
      </div>
    </div>
    <span class="flex shrink-0 items-center" style="height: 24px">
      <MemoryRowCell :label="t('memoryPane.history.dismiss')" @click="dismiss">
        <X :size="12" :stroke-width="1.6" />
      </MemoryRowCell>
    </span>
  </div>

  <Dialog
    :open="!!question"
    size="sm"
    :title="question?.title"
    data-testid="memory-restore-ask"
    initial-focus="[data-act='cancel']"
    @close="restore.cancel()"
  >
    <div v-if="question" class="text-text-2" style="font-size: 12.5px; line-height: 1.5">
      <p v-for="line in question.lines" :key="line" class="[overflow-wrap:anywhere]">{{ line }}</p>
      <template v-if="question.would.length">
        <p style="margin-top: 8px">{{ t('memoryPane.history.confirm.would') }}</p>
        <ul class="text-text-3" style="margin-top: 4px; font-size: 11.5px">
          <li v-for="line in question.would" :key="line" class="[overflow-wrap:anywhere]">
            {{ line }}
          </li>
        </ul>
      </template>
    </div>
    <template #footer>
      <span class="contents" @click.capture="ignoreSecondClick">
        <Button variant="ghost" data-act="cancel" @click="restore.cancel()">
          {{ t('memoryPane.history.confirm.cancel') }}
        </Button>
        <Button
          :variant="question?.danger ? 'danger' : 'primary'"
          data-act="confirm"
          @click="confirm"
        >
          {{ question?.run }}
        </Button>
      </span>
    </template>
  </Dialog>
</template>
