<script setup lang="ts">
/**
 * The dock's Needs you section (design.md §6 "Bottom dock" and "Needs you rows"): every session that
 * waits on the operator. The parked agent confirms, the held Copilot and Antigravity approvals (T545
 * stp-18) and the open questions (BUG-2:
 * Needs you owns them; the Fleet only links here). Not rendered while there are none.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useSessionsStore } from '../stores/sessions'
import { useLayoutStore } from '../stores/layout'
import { PARK_TTL_MS } from '../../../main/mcp/confirm-core'
import SidebarDockSection from './SidebarDockSection.vue'
import McpConfirmRow from './McpConfirmRow.vue'
import ApprovalRow from './ApprovalRow.vue'
import NeedsYouQuestionRow from './NeedsYouQuestionRow.vue'

const sessions = useSessionsStore()
const layout = useLayoutStore()

// Parked confirms are fail-CLOSED, so they lead the queue; approvals expire in seconds, so they come
// next; questions wait for as long as it takes.
const confirms = computed(() => sessions.parkedConfirmList)
const approvals = computed(() => sessions.pendingApprovalList)
const questions = computed(() => sessions.needsYouQuestionList)

/** When the oldest item arrived. A confirm carries only its deadline, `PARK_TTL_MS` later. */
const oldestAt = computed(() =>
  Math.min(
    ...confirms.value.map((c) => c.deadline - PARK_TTL_MS),
    ...approvals.value.map((a) => a.createdAtMs),
    ...questions.value.map((q) => q.since)
  )
)

// The Fleet's "Open in Needs you": once the section is open, scroll the session's row into view, flash
// it once (design.md §7 "Jump flash") and give it the focus.
const listEl = ref<HTMLElement | null>(null)
watch(
  () => layout.needsYouReveal,
  async (req) => {
    if (!req) return
    await nextTick()
    const row = [
      ...(listEl.value?.querySelectorAll<HTMLElement>('[data-needs-you-row]') ?? [])
    ].find((el) => el.dataset.needsYouRow === req.sessionId)
    if (!row) return
    row.scrollIntoView?.({ block: 'nearest' })
    row.classList.remove('anim-jump-flash')
    void row.offsetWidth // restart the flash when the same row is asked for again
    row.classList.add('anim-jump-flash')
    row.addEventListener('animationend', () => row.classList.remove('anim-jump-flash'), {
      once: true
    })
    const target = row.matches('button') ? row : row.querySelector<HTMLElement>('button')
    target?.focus({ preventScroll: true })
  },
  { flush: 'post' }
)
</script>

<template>
  <SidebarDockSection
    dock="needs-you"
    island="sidebar-needs-you"
    :label="$t('approvalInbox.sections.needsYou')"
    :count="sessions.inboxCount"
    :oldest-at="oldestAt"
    :open="layout.needsYouOpen"
    @toggle="layout.needsYouOpen = !layout.needsYouOpen"
    @fold="layout.needsYouOpen = false"
  >
    <!-- The last row drops its rule: the next section draws its own top one. -->
    <div ref="listEl" class="[&>*:last-child]:border-b-0">
      <McpConfirmRow v-for="c in confirms" :key="c.id" :confirm="c" />
      <ApprovalRow v-for="a in approvals" :key="a.requestId" :approval="a" />
      <NeedsYouQuestionRow v-for="q in questions" :key="q.sessionId" :question="q" />
    </div>
  </SidebarDockSection>
</template>
