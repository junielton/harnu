<script setup lang="ts">
/**
 * The body of one open Your move card in Return here (design.md §6 "RETURN HERE in Your move mode
 * Live"): the context, one meta line (kind · what it blocks), the buttons and the two exits. The
 * row above it (the session row or the card's ask row) belongs to `YourMoveSession.vue`.
 *
 * Everything the judge or a session wrote (`context`, `blocks`, option labels) is shown with text
 * interpolation only, never `v-html`. There is deliberately no × here: a card leaves when the
 * operator deals with it (a button, Not for me, Already handled) or when its source resolves, and
 * opening the session leaves it where it is.
 *
 * `gone`: the card already left the queue while the panel holds it in place (spec AC-14). It keeps
 * the exact `height` it had, dims its text and shows `receipt` where its buttons were.
 *
 * The buttons are `tabindex="-1"`: the panel is one tab stop and the arrows reach them
 * (`SidebarReturnZone.vue`).
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check } from '@lucide/vue'
import type { CardView } from '../../../main/your-move/core'
import { buttonsFor, safeHttpUrl, type CardAction, type CardButton } from '../lib/your-move-view'
import { useMissionsStore } from '../stores/missions'
import { useSessionsStore } from '../stores/sessions'
import { useYourMoveStore } from '../stores/your-move'
import { useUiStore } from '../stores/ui'
import { useAutomationsStore } from '../stores/automations'
import { watchdogReviewRequested } from './WatchdogReviewDialog.vue'

const props = defineProps<{
  card: CardView
  gone?: boolean
  receipt?: string
  /** The body's exact height when it went: unrounded, so a held card never grows a fraction. */
  height?: number
}>()
const emit = defineEmits<{ dealt: [hadFocus: boolean] }>()

const { t } = useI18n()
const sessions = useSessionsStore()
const yourMove = useYourMoveStore()
const root = ref<HTMLElement | null>(null)

const buttons = computed(() => buttonsFor(props.card))
/** The old watchdogs offer belongs to no session: it shows why, and has no exits but its own. */
const isWatchdogOffer = computed(() => props.card.source === 'watchdogs')

/** The watchdogs offer says why it is asking: it has no session context of its own. */
const context = computed(
  () => props.card.context ?? (isWatchdogOffer.value ? t('automations.update.why') : '')
)

/** `Decide · Blocks: the retry worker`: the kind moved here from the old badge. */
const meta = computed(() =>
  [
    t(`yourMove.kind.${props.card.kind}`),
    props.card.blocks ? t('yourMove.card.blocks', { what: props.card.blocks }) : ''
  ]
    .filter(Boolean)
    .join(' · ')
)

const deliveryFailure = computed(() => {
  const d = props.card.delivery
  if (d?.state !== 'failed') return ''
  const keys = {
    'wake-timeout': 'wakeTimeout',
    'process-gone': 'processGone',
    'not-confirmed': 'notConfirmed',
    refused: 'refused'
  } as const
  return t(`yourMove.delivery.${keys[d.failure ?? 'refused']}`)
})

/** Not for me / Already handled could not be saved: say so and keep the card for a retry. */
const exitFailed = ref(false)
const exiting = ref(false)
async function leave(label: 'not-for-me' | 'already-handled'): Promise<void> {
  if (exiting.value) return
  const hadFocus = root.value?.contains(document.activeElement) ?? false
  exiting.value = true
  exitFailed.value = false
  try {
    const saved = await yourMove.exit(props.card.id, label)
    exitFailed.value = !saved
    if (saved) emit('dealt', hadFocus)
  } finally {
    exiting.value = false
  }
}

const buttonLabel = (b: CardButton): string => b.label ?? t(b.labelKey ?? '')

async function run(action: CardAction): Promise<void> {
  switch (action.type) {
    case 'answer':
      await yourMove.answer(props.card, action.request)
      return
    case 'open-session':
    case 'looks-wrong':
      // Something's wrong needs detail, so it is the session that takes it.
      sessions.activateSession(props.card.sessionId)
      return
    case 'open-link': {
      const url = safeHttpUrl(action.url)
      if (url) void window.api.shellOpenExternal(url)
      return
    }
    case 'keep-watchdogs': {
      // A Keep that could not be saved leaves the card, and says so like a failed exit. A saved
      // one deals with it, so the focus moves on like after an exit (spec AC-16).
      const hadFocus = root.value?.contains(document.activeElement) ?? false
      const saved = await window.api.schedulerWatchdogsKeep().then(
        () => true,
        () => false
      )
      exitFailed.value = !saved
      if (saved) emit('dealt', hadFocus)
      return
    }
    case 'review-watchdogs':
      // The dialog lives over the Scheduler takeover: open the takeover, then ask for the dialog.
      watchdogReviewRequested.value = true
      useUiStore().openScheduler()
      return
    case 'needs-act': {
      // A worker's question or approval is answered in its session (Automations P6).
      if (action.needs.action === 'answer' || action.needs.action === 'reviewPrompt') {
        if (action.needs.sessionId) sessions.activateSession(action.needs.sessionId)
        return
      }
      // The same call as the row's button: Choose folder asks for the folder first, and a
      // cancelled pick does nothing. A refused or failed act says so like a failed exit. Remove's
      // confirm lives in the Automations takeover, so the takeover opens first (stp-12 delta 1).
      if (action.needs.action === 'removeUnmigrated') useUiStore().openScheduler()
      const res = await useAutomationsStore().act(action.needs.rowId, action.needs.action)
      exitFailed.value = res !== null && !res.ok
      return
    }
    case 'open-mission': {
      sessions.activateSession(props.card.sessionId)
      // Every record lives in the dropdown under its leader's session tab (Mission dropdown S-7): open the
      // session, then the dropdown, on the mission the card names (a leader of several would otherwise land on
      // its default one).
      useMissionsStore().openMissionDropdown(action.missionId)
      return
    }
  }
}
</script>

<template>
  <div
    ref="root"
    class="ym-body"
    :class="gone && 'ym-done'"
    :style="gone && height !== undefined ? { height: `${height}px` } : undefined"
    :data-card-id="card.id"
    data-testid="your-move-card"
  >
    <p v-if="context" class="ym-cx" data-testid="your-move-context">{{ context }}</p>
    <p class="ym-mt">{{ meta }}</p>

    <div class="ym-bt">
      <span v-if="gone" class="ym-rcpt" role="status">
        <Check :size="12" :stroke-width="1.8" class="shrink-0 text-green" aria-hidden="true" />
        <span class="min-w-0 truncate">{{ receipt }}</span>
      </span>
      <template v-else>
        <button
          v-for="b in buttons"
          :key="b.id"
          type="button"
          tabindex="-1"
          data-ym-action
          class="ym-btn"
          :class="b.recommended && 'ym-rec'"
          @click="run(b.action)"
        >
          {{ buttonLabel(b)
          }}<span v-if="b.recommended" class="ym-rc">
            · {{ $t('yourMove.buttons.recommended') }}</span
          >
        </button>
      </template>
    </div>

    <p v-if="deliveryFailure && !gone" class="ym-err" data-testid="your-move-delivery">
      {{ deliveryFailure }}
    </p>

    <!-- The old watchdogs offer has no exits but its own two buttons. -->
    <div v-if="!isWatchdogOffer" class="ym-ex">
      <template v-if="!gone">
        <button type="button" tabindex="-1" data-ym-action @click="leave('not-for-me')">
          {{ $t('yourMove.exits.notForMe') }}
        </button>
        <button type="button" tabindex="-1" data-ym-action @click="leave('already-handled')">
          {{ $t('yourMove.exits.alreadyHandled') }}
        </button>
      </template>
    </div>
    <p v-if="exitFailed && !gone" class="ym-err" role="alert" data-testid="your-move-exit-error">
      {{ $t('yourMove.exits.failed') }}
    </p>
  </div>
</template>
