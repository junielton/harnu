<script setup lang="ts">
/**
 * One Approval Inbox row (design.md §6 "Needs you rows", T545 stp-18 and F2): a tool call held for
 * the operator, by a session's hook or by the client itself. An amber needs-input dot, the tool call
 * (a technical string, never i18n), the client · folder · session summary, and Allow / Deny under
 * them, whichever of the two the client takes. **Allow appears only once the whole call is visible**
 * (BUG-25): a call the line shows in part offers Show full call first, and one Harnu cannot read never
 * offers it. Clicking the body opens the session's tab (the inspection escape hatch). All copy via `$t`; colors are tokens only (`bg-green-soft`/`text-green`,
 * `bg-red-soft`/`text-red`).
 */
import { computed, nextTick, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { Check, X } from '@lucide/vue'
import { useCompanionStore } from '../stores/companion'
import { useSessionsStore } from '../stores/sessions'
import { useClientsStore } from '../stores/clients'
import { fileText, isOwnFolder, toolSummary } from '../../../main/approval-parse'
import { fromCrlf, visiblePath, visibleText } from '../../../shared/visible-text'
import type { PendingApprovalWire } from '../../../preload'

type EnrichedApproval = PendingApprovalWire & { folderAlias: string; sessionSummary: string }

const props = defineProps<{ approval: EnrichedApproval }>()

const sessions = useSessionsStore()
const companion = useCompanionStore()
const clients = useClientsStore()
const { t } = useI18n()

/** The client that asked, by its display name (`Copilot CLI`), else its id. */
const clientName = computed(
  () => clients.infoFor(props.approval.provider)?.displayName || props.approval.provider
)

/** The quiet line under the call: client · folder · session, and "outside Harnu" when it applies. */
const contextLine = computed(() =>
  [
    clientName.value,
    visibleText(props.approval.folderAlias),
    visibleText(props.approval.sessionSummary),
    outside.value ? t('approvalInbox.row.outside') : ''
  ]
    .filter(Boolean)
    .join(' · ')
)

/**
 * The call being approved, uncut. The wire's `summary` stops at 48 characters, so it is rebuilt from
 * the full tool input with the same pure function the main process uses, with no length limit.
 */
const command = computed(
  () =>
    toolSummary(
      props.approval.toolName,
      props.approval.toolInput ?? {},
      Number.POSITIVE_INFINITY
    ) ||
    props.approval.summary ||
    t('approvalInbox.unknownCall')
)

/** Words and the whitespace between them, in order: each word is drawn as a box of its own. */
const commandParts = computed(() => command.value.split(/(\s+)/).filter(Boolean))

/** T389 P4W3: the session was not started by Harnu (a corroborated outside binding). */
const outside = computed(() => {
  const st = companion.stateFor(props.approval.sessionId)
  return st?.state === 'live' && st.outside === true
})

const unreadable = computed(() => props.approval.view === 'unreadable')
const partial = computed(() => props.approval.view === 'part')
const open = ref(false)
const fullId = useId()

/**
 * The line that names the folder the call runs in, for a client that says which one its session runs in
 * (T545 F5). It is the only place that does, open or closed. Null for a call with no folder of its own.
 */
const folderLine = computed(() => {
  const { sessionCwd, cwd, toolInput } = props.approval
  if (sessionCwd === undefined || !Object.hasOwn(toolInput ?? {}, 'cwd')) return null
  if (!cwd) return { own: false, text: t('approvalInbox.noFolder', { client: clientName.value }) }
  const own = isOwnFolder(cwd, sessionCwd)
  const text = t(`approvalInbox.${own ? 'folder' : 'otherFolder'}`, { folder: visiblePath(cwd) })
  return { own, text }
})

/** The access the call asks for beyond its session's (BUG-37), one line each. */
const accessLines = computed(() => {
  const { access } = props.approval
  if (!Array.isArray(access)) return []
  return access.map((a) =>
    a.kind === 'network'
      ? t('approvalInbox.access.network')
      : t(`approvalInbox.access.${a.kind}`, { path: visiblePath(a.path) })
  )
})
const accessUnreadable = computed(() => props.approval.access === 'unreadable')

/**
 * Every argument, but the folder when {@link folderLine} names it. Name and value as they are drawn; `crlf`
 * says that every line of a file's text ends in CRLF, which its value then no longer shows.
 */
const args = computed(() =>
  Object.entries(props.approval.toolInput ?? {})
    .filter(([name]) => name !== 'cwd' || folderLine.value === null)
    .map(([name, value]) => {
      const kind = fileText(props.approval.toolName, name)
      const plain = kind && fromCrlf(value, kind === 'diff')
      return {
        name: visiblePath(name),
        value: visibleText(plain ?? value),
        crlf: typeof plain === 'string'
      }
    })
)

/**
 * Open or close the full call. It answers nothing. The second click of a double click is ignored, and
 * a capped section scrolls by what the row gained, so the button keeps its place under the pointer (an
 * uncapped one grows upward and needs no help).
 */
async function toggleFull(e: MouseEvent): Promise<void> {
  if (e.detail > 1) return
  const button = e.currentTarget as HTMLElement
  const before = button.getBoundingClientRect().top
  open.value = !open.value
  await nextTick()
  const scroller = button.closest('[data-dock-body]')
  if (scroller) scroller.scrollTop += button.getBoundingClientRect().top - before
}

/**
 * The answers this row offers: both, unless the client named which it takes. Allow also waits for the
 * whole call to be on screen, and a wire that does not say so gets none.
 */
const canAllow = computed(
  () =>
    (props.approval.view === 'whole' || (partial.value && open.value)) &&
    (props.approval.answers?.includes('allow') ?? true)
)
const canDeny = computed(() => props.approval.answers?.includes('deny') ?? true)

/**
 * Allow, Deny; a partial row reads Deny, Allow. It already shows Deny beside the toggle, so an Allow
 * placed before it would take Deny's box when the row opens (design.md §6 "Needs you rows").
 */
const answerOrder = computed(() =>
  partial.value ? (['deny', 'allow'] as const) : (['allow', 'deny'] as const)
)

/**
 * One gesture answers one row: an answered row leaves at once, and the second click of a double click
 * lands on the next one. A key press has `detail` 0.
 */
function respond(e: MouseEvent, decision: 'allow' | 'deny'): void {
  if (e.detail > 1) return
  void sessions.resolveApproval(props.approval.requestId, decision)
}
function openSession(): void {
  // T83 S0: nothing to close any more — the rail is a column, so jumping to the
  // session leaves the queue right where it was, still visible beside it.
  sessions.select(props.approval.sessionId)
}
</script>

<template>
  <!-- The command takes its own line(s) and is never cut; Allow and Deny sit under it at every width,
       so no sidebar width can hide part of what a click approves. `overflow-anchor: none`: the scroll
       correction in `toggleFull` is the only one. -->
  <div
    :data-needs-you-row="approval.sessionId"
    class="flex items-start border-b border-border"
    style="gap: 10px; padding: 10px 16px; overflow-anchor: none"
  >
    <span
      class="shrink-0 rounded-full bg-warning"
      style="width: 7px; height: 7px; margin-top: 5px"
    />
    <div class="flex min-w-0 flex-1 flex-col" style="gap: 6px">
      <button
        type="button"
        class="flex w-full min-w-0 flex-col items-start text-left"
        style="gap: 2px"
        :aria-label="$t('approvalInbox.openSessionAria', { tool: command })"
        @click="openSession"
      >
        <!-- `pre-wrap` keeps the template's own whitespace, so the tags below touch. A word is an
             inline block: a line breaks between words, never after a flag's hyphens. -->
        <span
          data-approval-command
          class="w-full whitespace-pre-wrap font-mono text-text [overflow-wrap:anywhere]"
          style="font-size: 12.5px; line-height: 1.4"
          ><template v-for="(part, i) in commandParts" :key="i"
            ><span v-if="part.trim()" data-command-word class="inline-block max-w-full">{{
              part
            }}</span
            ><template v-else>{{ part }}</template></template
          ></span
        >
        <span
          v-if="contextLine"
          data-approval-context
          class="max-w-full line-clamp-2 text-text-4"
          style="font-size: 11px; line-height: 1.4"
          >{{ contextLine }}</span
        >
      </button>
      <p
        v-if="folderLine"
        data-approval-folder
        class="[overflow-wrap:anywhere]"
        :class="folderLine.own ? 'text-text-3' : 'text-warning'"
        style="font-size: 11px; line-height: 1.4"
      >
        {{ folderLine.text }}
      </p>
      <p
        v-if="accessUnreadable"
        data-approval-access
        class="text-warning"
        style="font-size: 11px; line-height: 1.4"
      >
        {{ $t('approvalInbox.access.unreadable', { client: clientName }) }}
      </p>
      <ul
        v-else-if="accessLines.length > 0"
        data-approval-access
        class="flex flex-col text-warning"
        style="gap: 1px; font-size: 11px; line-height: 1.4"
      >
        <li v-for="(line, i) in accessLines" :key="i" class="[overflow-wrap:anywhere]">
          {{ line }}
        </li>
      </ul>
      <p
        v-if="approval.mayLeaveSandbox"
        data-approval-sandbox
        class="text-text-3"
        style="font-size: 11px; line-height: 1.4"
      >
        {{ $t('approvalInbox.mayLeaveSandbox', { client: clientName }) }}
      </p>
      <p
        v-if="approval.lastsTurn"
        data-approval-turn
        class="text-text-3"
        style="font-size: 11px; line-height: 1.4"
      >
        {{ $t('approvalInbox.lastsTurn', { client: clientName }) }}
      </p>
      <p
        v-if="approval.reason"
        data-approval-reason
        class="text-text-3 [overflow-wrap:anywhere]"
        style="font-size: 11px; line-height: 1.4"
      >
        {{
          $t('approvalInbox.reason', { client: clientName, reason: visibleText(approval.reason) })
        }}
      </p>
      <p
        v-if="unreadable && !accessUnreadable"
        data-approval-unreadable
        class="text-text-3"
        style="font-size: 11px; line-height: 1.4"
      >
        {{ $t('approvalInbox.unreadable') }}
      </p>
      <dl v-if="open" :id="fullId" data-approval-full class="flex flex-col" style="gap: 6px">
        <div
          v-for="{ name, value, crlf } in args"
          :key="name"
          class="flex min-w-0 flex-col"
          style="gap: 1px"
        >
          <dt class="font-mono text-text-4 [overflow-wrap:anywhere]" style="font-size: 11px">
            {{ name }}
          </dt>
          <dd v-if="crlf" data-approval-crlf class="text-text-4" style="font-size: 11px">
            {{ $t('approvalInbox.crlf') }}
          </dd>
          <dd
            v-if="value !== ''"
            class="whitespace-pre-wrap font-mono text-text [overflow-wrap:anywhere]"
            style="font-size: 12px; line-height: 1.4"
          >
            {{ value }}
          </dd>
          <dd v-else class="italic text-text-4" style="font-size: 12px; line-height: 1.4">
            {{ $t('approvalInbox.emptyValue') }}
          </dd>
        </div>
      </dl>
      <!-- A partial row wraps upward, so the toggle, first in line, stays on the bottom line at the
           left, and Deny comes next: no answer can take either one's place when the row opens. -->
      <div
        v-if="partial || canAllow || canDeny"
        data-approval-actions
        class="flex"
        :class="partial ? 'flex-wrap-reverse' : 'flex-wrap'"
        style="gap: 6px"
      >
        <button
          v-if="partial"
          type="button"
          data-approval-toggle
          class="grid max-w-full items-center bg-surface-2 text-left text-text transition hover:opacity-80"
          style="padding: 5px 10px; font-size: 12px; border-radius: 5px"
          :aria-expanded="open"
          :aria-controls="open ? fullId : undefined"
          @click="toggleFull"
        >
          <!-- Both labels share one cell, so the button is the same size in both states. -->
          <span class="col-start-1 row-start-1" :class="open && 'invisible'">{{
            $t('approvalInbox.showFull')
          }}</span>
          <span class="col-start-1 row-start-1" :class="!open && 'invisible'">{{
            $t('approvalInbox.hideFull')
          }}</span>
        </button>
        <template v-for="answer in answerOrder" :key="answer">
          <button
            v-if="answer === 'allow' && canAllow"
            type="button"
            class="inline-flex items-center bg-green-soft text-green transition hover:opacity-80"
            style="gap: 5px; padding: 5px 10px; font-size: 12px; border-radius: 5px"
            :aria-label="
              $t('approvalInbox.allowAria', {
                tool: command,
                folder: visibleText(approval.folderAlias)
              })
            "
            @click="respond($event, 'allow')"
          >
            <Check :size="13" :stroke-width="2" />{{ $t('approvalInbox.allow') }}
          </button>
          <button
            v-else-if="answer === 'deny' && canDeny"
            type="button"
            class="inline-flex items-center bg-red-soft text-red transition hover:opacity-80"
            style="gap: 5px; padding: 5px 10px; font-size: 12px; border-radius: 5px"
            :aria-label="
              $t('approvalInbox.denyAria', {
                tool: command,
                folder: visibleText(approval.folderAlias)
              })
            "
            @click="respond($event, 'deny')"
          >
            <X :size="13" :stroke-width="2" />{{ $t('approvalInbox.deny') }}
          </button>
        </template>
      </div>
    </div>
  </div>
</template>
