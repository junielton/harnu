<script setup lang="ts">
/**
 * The dock's Needs you section (design.md §6 "Bottom dock" and "Needs you rows"): everything that
 * waits on the operator. The parked agent confirms, the open questions (BUG-2:
 * Needs you owns them; the Fleet only links here) and, one row per repository, the memory proposals
 * that wait (memory U3). Not rendered while there are none.
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useSessionsStore } from '../stores/sessions'
import { useLayoutStore } from '../stores/layout'
import { useHelpersStore } from '../stores/helpers'
import { useMemoryStore } from '../stores/memory'
import { PARK_TTL_MS } from '../../../main/mcp/confirm-core'
import SidebarDockSection from './SidebarDockSection.vue'
import McpConfirmRow from './McpConfirmRow.vue'
import NeedsYouQuestionRow from './NeedsYouQuestionRow.vue'
import NeedsYouRow from './NeedsYouRow.vue'

const sessions = useSessionsStore()
const layout = useLayoutStore()
const helpers = useHelpersStore()
const memory = useMemoryStore()

// Parked confirms are fail-CLOSED, so they lead the queue.
const confirms = computed(() => sessions.parkedConfirmList)
const questions = computed(() => sessions.needsYouQuestionList)
const proposals = computed(() => memory.waiting)

// This component is always mounted (only its section hides), so it keeps the rows current.
let unsubscribe: (() => void) | undefined
onMounted(() => {
  void memory.loadWaiting()
  unsubscribe = window.api.onMemoryProposalsChanged?.(() => void memory.loadWaiting())
})
onUnmounted(() => unsubscribe?.())

/** Selects the repository's folder and opens its Memory pane on "Proposed". */
function openProposals(folder: string): void {
  if (folder !== sessions.activeFolderPath) sessions.selectFolder(folder)
  memory.proposedAsked = folder
  helpers.addMemoryHelper(folder, folder)
}

/** When the oldest item arrived. A confirm carries only its deadline, `PARK_TTL_MS` later. */
const oldestAt = computed(() =>
  Math.min(
    ...confirms.value.map((c) => c.deadline - PARK_TTL_MS),
    ...questions.value.map((q) => q.since),
    ...proposals.value.map((r) => r.since)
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
      <NeedsYouQuestionRow v-for="q in questions" :key="q.sessionId" :question="q" />
      <NeedsYouRow
        v-for="r in proposals"
        :key="r.folder"
        data-needs-you-memory
        :text="$t('approvalInbox.memory.text', r.count)"
        :sub="r.alias"
        :aria-label="$t('approvalInbox.memory.open', { alias: r.alias })"
        @click="openProposals(r.folder)"
      />
    </div>
  </SidebarDockSection>
</template>
