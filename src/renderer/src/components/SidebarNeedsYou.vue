<script setup lang="ts">
/**
 * The dock's Needs you section (design.md §6 "Bottom dock" and "Needs you rows"): everything that
 * waits on the operator. The parked agent confirms, the open questions (BUG-2:
 * Needs you owns them; the Fleet only links here), one row per repository for the memory proposals
 * that wait (memory U3) and one for the lessons waiting for every project (memory chapter 6). Not
 * rendered while there are none.
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFolderMenuActions } from '../composables/useFolderMenuActions'
import { memoryTargetFolder } from '../composables/useMemoryAnnounce'
import { useSessionsStore } from '../stores/sessions'
import { useLayoutStore } from '../stores/layout'
import { originName, useMemoryStore } from '../stores/memory'
import { PARK_TTL_MS } from '../../../main/mcp/confirm-core'
import SidebarDockSection from './SidebarDockSection.vue'
import McpConfirmRow from './McpConfirmRow.vue'
import NeedsYouQuestionRow from './NeedsYouQuestionRow.vue'
import NeedsYouRow from './NeedsYouRow.vue'

const sessions = useSessionsStore()
const layout = useLayoutStore()
const memory = useMemoryStore()
const actions = useFolderMenuActions()
const { t } = useI18n()

// Parked confirms are fail-CLOSED, so they lead the queue.
const confirms = computed(() => sessions.parkedConfirmList)
const questions = computed(() => sessions.needsYouQuestionList)
const proposals = computed(() => memory.waiting)
// Oldest first, as main lists them.
const lessons = computed(() => memory.globalList?.pending ?? [])

// This component is always mounted (only its section hides), so it keeps the rows current.
let unsubscribe: unknown[] = []
onMounted(() => {
  void memory.loadWaiting()
  void memory.loadGlobal()
  unsubscribe = [
    window.api.onMemoryProposalsChanged?.(() => void memory.loadWaiting()),
    window.api.onMemoryGlobalChanged?.(() => void memory.loadGlobal())
  ]
})
onUnmounted(() => {
  for (const off of unsubscribe) if (typeof off === 'function') off()
})

/** The folder's Memory pane, on "review", wherever the operator is. */
function openReview(folder: string): void {
  memory.proposedAsked = folder
  actions.run.projectMemory(folder)
}

/** A proposals row also selects its repository's folder. */
function openProposals(folder: string): void {
  if (folder !== sessions.activeFolderPath) sessions.selectFolder(folder)
  openReview(folder)
}

/** The last click on the lessons row found no folder to open the pane on. */
const nowhere = ref(false)
// With another list of folders the sentence may no longer be true.
watch(
  () => sessions.folders.length,
  () => (nowhere.value = false)
)

/** Lessons belong to no repository: the selected folder's pane, else the first pinned one's. */
async function openLessons(): Promise<void> {
  const folder = await memoryTargetFolder()
  nowhere.value = !folder
  if (folder) openReview(folder)
}

const lessonsSub = computed(() => {
  if (nowhere.value) return t('approvalInbox.memory.noFolder')
  const [oldest] = lessons.value
  return oldest
    ? t('approvalInbox.memory.lessonsFrom', { folder: originName(oldest.originLabel, t) })
    : ''
})

/** When the oldest item arrived. A confirm carries only its deadline, `PARK_TTL_MS` later. */
const oldestAt = computed(() =>
  Math.min(
    ...[
      ...confirms.value.map((c) => c.deadline - PARK_TTL_MS),
      ...questions.value.map((q) => q.since),
      ...proposals.value.map((r) => r.since),
      ...lessons.value.map((l) => Date.parse(l.proposedAt))
      // A damaged date would turn the whole age into no number.
    ].filter(Number.isFinite)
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
      <NeedsYouRow
        v-if="lessons.length"
        data-needs-you-lessons
        :text="$t('approvalInbox.memory.lessons', lessons.length)"
        :sub="lessonsSub"
        :aria-label="$t('approvalInbox.memory.openLessons')"
        @click="openLessons"
      />
    </div>
  </SidebarDockSection>
</template>
