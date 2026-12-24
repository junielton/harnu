<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Folder, Session, SessionAgent } from '../stores/sessions'
import { useSessionsStore } from '../stores/sessions'
import { useSettingsStore } from '../stores/settings'
import { sessionTitle } from '../lib/session-label'
import { agentRowLabel, agentRowPlan, agentTypeChip } from '../lib/agent-rows'
import { useHoverPreview } from '../composables/useHoverPreview'
import { useContextMenu } from '../composables/useContextMenu'
import { useMissionsStore, type ChipModel } from '../stores/missions'
import SidebarMissionDetail from './SidebarMissionDetail.vue'
import SessionStatusDot from './SessionStatusDot.vue'
import { relativeTime } from '../composables/useRelativeTime'
import { rowGlyph, terminalGlyph, type RowGlyph } from './session-dot'
import { failureBadge, type FailureBadge } from './failure-badge'
import { humanizeDuration } from './usage-format'
import { shouldConfirmTeammateSelect } from './teammate-grouping'
import { densityMetrics } from './sidebar-density'
import UnmanagedBadge from './UnmanagedBadge.vue'
import SidebarTrayCell from './SidebarTrayCell.vue'
import TagChip from './TagChip.vue'
import { useColourTagsStore } from '../stores/colour-tags'
import { terminalView } from '../lib/unmanaged-clients'
import {
  Bot,
  ChevronRight,
  CornerDownRight,
  Crown,
  SquareTerminal,
  TriangleAlert,
  Users,
  X
} from '@lucide/vue'

/**
 * The rows of one checkout: its sessions, agents, teammates and terminals. The
 * tree draws the rows that name a folder and folds this list (`SidebarTreeFolder`).
 */
const props = defineProps<{
  folder: Folder
}>()

const sessions = useSessionsStore()
const tags = useColourTagsStore()
const settings = useSettingsStore()
const hoverPreview = useHoverPreview()
const contextMenu = useContextMenu()
const { t } = useI18n()

function onSessionContext(e: MouseEvent, sessionId: string): void {
  contextMenu.open(e, sessionId)
}

/**
 * Display label for a session row: the shared `sessionTitle` (BUG-78 — a
 * teammate's agent name in every zone it renders in, the fork / "New session"
 * placeholders, then summary → Haiku title → first prompt), "Untitled" when a
 * real session has no name yet.
 */
function labelFor(s: Session): string {
  return sessionTitle(s, sessions.allSessions, t) || t('session.unnamed')
}

/**
 * The row's glyph, from the same decision its tab reads (`rowGlyph`). `activityOf` resolves working/stuck/idle from
 * the canonical `resolveActivity` (reading `sessions.nowTick` so the dot ages into `stuck` on the clock tick), the
 * SAME source the Fleet board reads, so dot and board agree by construction.
 */
function statusDot(s: Session): RowGlyph {
  return rowGlyph(s, sessions)
}

function isArchived(s: Session): boolean {
  return sessions.isArchived(s.sessionId)
}

// StopFailure reason badge (stopfailure-badges spec §4.6). Pure failureBadge maps
// the reason; the row renders the i18n label + a reset countdown when present.
function fBadge(s: Session): FailureBadge | null {
  return failureBadge(s.failureReason, s.resetsAt, Date.now())
}
function fBadgeLabel(s: Session): string {
  const b = fBadge(s)
  if (!b) return ''
  const base = t(b.labelKey)
  return b.countdownMs != null
    ? `${base} · ${t('session.failure.resetsIn', { time: humanizeDuration(b.countdownMs) })}`
    : base
}

const sessionRows = computed(() => sessions.sidebarSessionRows(props.folder))

/** A leader row's teammates (empty when it doesn't lead a team). */
function teammatesOf(sessionId: string): Session[] {
  return sessionRows.value.teammatesByLeader.get(sessionId) ?? []
}

function isTeammatesExpanded(leaderSessionId: string): boolean {
  return sessions.isTeammatesExpanded(leaderSessionId)
}

function toggleTeammatesExpanded(leaderSessionId: string): void {
  sessions.toggleTeammatesExpanded(leaderSessionId)
}

function teammatesToggleLabel(expanded: boolean, n: number): string {
  return expanded ? t('sidebar.teammates.hide') : t('sidebar.teammates.show', { n })
}

// Folder terminals (plain shells) — rendered in their own "Terminals" sub-group
// below the sessions, keeping the operator's division between Claude sessions
// and shells. Excluded from `sessionList` by the store.
const terminalList = computed(() => sessions.terminalsForFolder(props.folder))

/** A folder terminal's label and tooltip: "Terminal N", or "Codex · N" while Unmanaged (T544). */
function terminalViewOf(term: Session, index: number): { label: string; tooltip: string } {
  return terminalView({ client: sessions.unmanagedClientOf(term.sessionId), n: index + 1, t })
}

// Density preset (design.md §4 "Row density" / §6 "Row anatomy & indentation").
// Scales row heights, the session-row gap, and the left indent.
const metrics = computed(() =>
  densityMetrics(sessions.sidebarDensity, settings.sidebarDeeperIndent)
)
const rowLabelPaddingLeft = computed(() => metrics.value.sessionIndent + 12 + metrics.value.gap)

function sessionFocused(sessionId: string): boolean {
  const c = sessions.keyboardCursor
  return !!c && c.kind === 'session' && c.id === sessionId
}

/**
 * Reveal class for a session row's trailing stat chips (T118). Same rule as the
 * relative-time span (visible on the selected row) plus the keyboard cursor;
 * `force` pins a chip that carries active state or a signal (teammates group
 * expanded, context % ≥ 80).
 */
function chipRevealClass(s: Session, force = false): string {
  return force || sessions.selectedId === s.sessionId || sessionFocused(s.sessionId)
    ? 'opacity-100'
    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
}

const missions = useMissionsStore()
missions.ensureStarted()

// Missions v4 S-23: the chip reads the v4 view (the pill's own text and tone) for the session that leads
// the mission, whether the record is a v4 one or a v3 file read through the record store.
function missionOf(s: Session): ChipModel | null {
  return missions.chipFor(s.sessionId)
}

const displayRows = computed(() =>
  sessionRows.value.rows.map(({ session }) => ({ session, mission: missionOf(session) }))
)

/** Where "Show {n} workers" sits: before the first worker row, else after the last row. */
const workersFoldAt = computed(() => {
  const at = displayRows.value.findIndex((r) => sessions.isWorkerSession(r.session.sessionId))
  return at < 0 ? displayRows.value.length : at
})
/** The rows drawn, with the fold in its place: `null` is the fold. */
const rowsWithFold = computed(() => {
  const rows: ((typeof displayRows.value)[number] | null)[] = [...displayRows.value]
  if (sessionRows.value.workerCount > 0) rows.splice(workersFoldAt.value, 0, null)
  return rows
})

function missionChipLabel(m: ChipModel): string {
  return t(m.needsYou ? 'mission.sidebarChipNeedsYou' : 'mission.sidebarChip', {
    headline: m.text
  })
}

function agentsOf(s: Session): SessionAgent[] {
  return s.agents ?? []
}

// Trailing-chips overlay (design.md §6 "Trailing chips overlay the label"). The
// cluster is absolutely positioned so it reserves no horizontal column; these
// helpers decide when to render it and when its scrim (which masks the label
// tail so a chip reads cleanly over it) is revealed.
function hasTrailingChips(s: Session): boolean {
  return !!fBadge(s) || agentsOf(s).length > 0 || teammatesOf(s.sessionId).length > 0
}

/** Chips that render regardless of hover — their scrim must always show. */
function hasAlwaysOnChip(s: Session): boolean {
  return !!fBadge(s) || sessions.isAgentsExpanded(s.sessionId) || isTeammatesExpanded(s.sessionId)
}

/** Reveal class for the trailing scrim — matches "any chip is visible". */
function trailingScrimClass(s: Session): string {
  return sessions.selectedId === s.sessionId || sessionFocused(s.sessionId) || hasAlwaysOnChip(s)
    ? 'opacity-100'
    : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
}

function agentLabel(a: SessionAgent): string {
  return agentRowLabel(a, t('agent.subagentLabel'))
}

/** Rows under a session: running agents, one "N done" fold row, then done ones if open. */
function agentRowsOf(s: Session): ReturnType<typeof agentRowPlan<SessionAgent>> {
  return agentRowPlan(agentsOf(s), sessions.isAgentsDoneExpanded(s.sessionId))
}

function lastSession(s: Session): boolean {
  return !terminalList.value.length && rowsWithFold.value.at(-1)?.session.sessionId === s.sessionId
}

function hasExpandedTeammates(s: Session): boolean {
  return isTeammatesExpanded(s.sessionId) && teammatesOf(s.sessionId).length > 0
}

function agentOrigin(a: SessionAgent): string {
  return a.skill || a.plugin || ''
}

/**
 * Select a teammate row — a real session, same action as any session row, but
 * gated when it's currently `working` (T99): the team lead may be driving
 * it right now, and a local
 * `claude --resume` would be a second writer on the same JSONL.
 */
function onSelectTeammate(session: Session): void {
  const activity = sessions.activityOf(session, sessions.nowTick)
  if (shouldConfirmTeammateSelect(activity)) {
    if (!window.confirm(t('sidebar.teammates.workingGuard'))) return
  }
  sessions.select(session.sessionId)
}
</script>

<template>
  <div>
    <template v-for="row in rowsWithFold" :key="row ? row.session.sessionId : 'workers-fold'">
      <button
        v-if="!row"
        type="button"
        data-test="workers-fold"
        data-row-bar="session"
        data-dsqa="sidebar-workers-fold"
        class="agent-row relative flex w-full items-center text-left text-text-3 transition sidebar-tree-guide"
        :data-guide-last="(!terminalList.length && rowsWithFold.at(-1) === null) || undefined"
        :aria-expanded="sessionRows.workersOpen"
        :style="{
          height: `${metrics.childRowHeight}px`,
          paddingLeft: `${metrics.sessionIndent}px`,
          paddingRight: '12px',
          gap: `${metrics.gap}px`,
          fontSize: '11.5px'
        }"
        @click="sessions.toggleRevealWorkers(folder.path)"
      >
        <ChevronRight
          :size="11"
          :stroke-width="1.8"
          class="shrink-0 text-text-4 transition-transform"
          :style="{
            transform: sessionRows.workersOpen ? 'rotate(90deg)' : 'rotate(0deg)',
            transitionDuration: 'var(--dur)',
            transitionTimingFunction: 'var(--ease)'
          }"
          aria-hidden="true"
        />
        <span class="flex-1 truncate leading-[14px]">{{
          sessionRows.workersOpen
            ? $t('sidebar.workers.hide')
            : $t('sidebar.workers.show', { n: sessionRows.workerCount }, sessionRows.workerCount)
        }}</span>
      </button>
      <template v-else v-for="{ session: s, mission } in [row]" :key="s.sessionId">
        <button
          data-session-row
          data-row-bar="session"
          data-dsqa-part="session-row"
          class="sidebar-row sidebar-row-cv group relative flex w-full cursor-pointer items-center text-left text-text-2 transition sidebar-tree-guide"
          :data-guide-last="
            (lastSession(s) &&
              !hasExpandedTeammates(s) &&
              !(agentsOf(s).length && sessions.isAgentsExpanded(s.sessionId))) ||
            undefined
          "
          :data-session-id="s.sessionId"
          :data-sidebar-row="`session:${s.sessionId}`"
          :data-focused="sessionFocused(s.sessionId) ? 'true' : null"
          :data-selected="sessions.selectedId === s.sessionId ? 'true' : null"
          :style="{
            height: `${metrics.sessionRowHeight}px`,
            width: '100%',
            margin: '0',
            paddingLeft: `${metrics.sessionIndent}px`,
            paddingRight: '12px',
            gap: `${metrics.gap}px`,
            fontSize: '12.5px'
          }"
          @click="sessions.select(s.sessionId)"
          @mousedown.right.prevent
          @contextmenu="(e) => onSessionContext(e, s.sessionId)"
          @mouseenter="
            (e) =>
              hoverPreview.enter(
                s.sessionId,
                (e.currentTarget as HTMLElement).getBoundingClientRect()
              )
          "
          @mouseleave="hoverPreview.leave()"
        >
          <SessionStatusDot :glyph="statusDot(s)" />

          <span class="relative min-w-0 flex-1 self-stretch flex items-center">
            <span
              class="truncate"
              :class="(isArchived(s) || !s.resumable || s.hibernated) && 'opacity-[.62]'"
              >{{ labelFor(s) }}</span
            >
            <!-- A real space, so the title and the overlaid mission text never read as one word. -->
            {{ ' ' }}
            <SidebarMissionDetail
              v-if="mission && !mission.owed && !hasTrailingChips(s)"
              :chip="mission"
              class="right-0"
            />
            <!-- Trailing chips overlay (design.md §6 "Trailing chips overlay
               the label"). Absolutely positioned so it reserves NO horizontal
               column — the label spans the full row and truncates beneath it.
               A short left-fading scrim masks the label tail so a chip reads
               cleanly over it. `pointer-events: none` on the cluster; only the
               interactive teammate toggle re-enables them. -->
            <span
              v-if="hasTrailingChips(s)"
              class="sidebar-trailing"
              :style="{ gap: `${metrics.gap}px` }"
            >
              <span
                class="sidebar-trailing-scrim transition-opacity"
                :class="trailingScrimClass(s)"
                aria-hidden="true"
              />

              <!-- StopFailure reason badge (stopfailure-badges spec §4.6) -->
              <span
                v-if="fBadge(s)"
                class="relative shrink-0 truncate tabular-nums"
                :class="fBadge(s)!.variant === 'red' ? 'text-red' : 'text-warning'"
                style="font-size: 10px; max-width: 150px"
                :title="fBadgeLabel(s)"
                >{{ fBadgeLabel(s) }}</span
              >

              <span
                v-if="agentsOf(s).length"
                class="relative flex shrink-0 items-center text-text-4 transition-opacity"
                :class="chipRevealClass(s, sessions.isAgentsExpanded(s.sessionId))"
                style="font-size: 10.5px; gap: 2px; pointer-events: auto"
                role="button"
                tabindex="0"
                :aria-label="$t('agent.toggle')"
                :aria-expanded="sessions.isAgentsExpanded(s.sessionId)"
                :title="$t('agent.count', { n: agentsOf(s).length })"
                @click.stop="sessions.toggleAgents(s.sessionId)"
                @keydown.enter.stop.prevent="sessions.toggleAgents(s.sessionId)"
                @keydown.space.stop.prevent="sessions.toggleAgents(s.sessionId)"
              >
                <Bot :size="11" :stroke-width="1.6" />
                <span class="tabular-nums">{{ agentsOf(s).length }}</span>
              </span>

              <!-- Teammate-group chip (T99): click to expand/collapse the nested
                 teammate rows below this lead's row. Hover-only while collapsed;
                 pinned visible while expanded — it is the collapse control (T118). -->
              <span
                v-if="teammatesOf(s.sessionId).length"
                role="button"
                tabindex="0"
                class="relative flex shrink-0 cursor-pointer items-center transition"
                style="gap: 2px; font-size: 10.5px; pointer-events: auto"
                :class="[
                  isTeammatesExpanded(s.sessionId)
                    ? 'text-accent'
                    : 'text-text-4 hover:text-text-2',
                  chipRevealClass(s, isTeammatesExpanded(s.sessionId))
                ]"
                :aria-expanded="isTeammatesExpanded(s.sessionId)"
                :title="
                  teammatesToggleLabel(
                    isTeammatesExpanded(s.sessionId),
                    teammatesOf(s.sessionId).length
                  )
                "
                :aria-label="
                  teammatesToggleLabel(
                    isTeammatesExpanded(s.sessionId),
                    teammatesOf(s.sessionId).length
                  )
                "
                @click.stop="toggleTeammatesExpanded(s.sessionId)"
                @keydown.enter.stop.prevent="toggleTeammatesExpanded(s.sessionId)"
                @keydown.space.stop.prevent="toggleTeammatesExpanded(s.sessionId)"
              >
                <Users :size="11" :stroke-width="1.6" />
                <span class="tabular-nums">{{ teammatesOf(s.sessionId).length }}</span>
              </span>

              <SidebarMissionDetail v-if="mission" :chip="mission" beside class="right-full" />
            </span>
          </span>

          <span
            v-if="mission"
            class="flex shrink-0 items-center gap-[3px] self-stretch text-[10.5px] text-warning tabular-nums"
            :class="mission.owed ? 'relative' : 'absolute right-0'"
            :title="missionChipLabel(mission)"
            :aria-label="missionChipLabel(mission)"
            data-dsqa="sidebar-mission-chip"
            :data-tone="mission.tone"
          >
            <template v-if="mission.owed">
              <TriangleAlert :size="11" :stroke-width="1.7" aria-hidden="true" />
              <!-- Half a pixel down: puts the 10.5px digits on the title's baseline. -->
              <span data-mission-count class="relative top-[0.5px]">{{ mission.owed }}</span>
              <SidebarMissionDetail v-if="!hasTrailingChips(s)" :chip="mission" class="right-0" />
            </template>
          </span>
          <span class="flex shrink-0 items-center gap-1">
            <!-- design.md §6 "Worker rows (sidebar)". -->
            <span
              v-if="sessions.isWorkerSession(s.sessionId)"
              data-worker-badge
              class="h-4 shrink-0 rounded-full border border-border bg-surface px-1.5 text-[10px] leading-[14px] font-medium text-text-3"
              >{{ $t('sidebar.workers.badge') }}</span
            >
            <SidebarTrayCell v-if="tags.get('session', s.sessionId)" data-row-tag>
              <TagChip :colour="tags.get('session', s.sessionId)!" />
            </SidebarTrayCell>
            <span
              data-icon-slot
              data-dsqa-part="session-trailing-icon"
              class="flex h-3.5 w-3.5 shrink-0 items-center justify-center"
            >
              <Crown
                v-if="sessions.isSessionOrchestratorOn(s.sessionId)"
                :size="12"
                :stroke-width="1.6"
                class="text-warning opacity-85"
                :aria-label="$t('sidebar.orchestratorBadge')"
                :title="$t('sidebar.orchestratorBadge')"
              />
            </span>
          </span>
        </button>

        <!-- Nested agents (issue #9) -->
        <div
          v-if="agentsOf(s).length"
          class="sidebar-disclosure"
          :data-open="sessions.isAgentsExpanded(s.sessionId)"
          :inert="!sessions.isAgentsExpanded(s.sessionId)"
        >
          <div class="sidebar-disclosure-content">
            <template
              v-for="(agentRow, index) in agentRowsOf(s)"
              :key="agentRow.kind === 'fold' ? 'fold' : agentRow.agent.agentId"
            >
              <button
                v-if="agentRow.kind === 'fold'"
                type="button"
                data-row-bar="session"
                class="agent-row relative flex w-full items-center text-left text-text-3 transition sidebar-tree-guide"
                data-dsqa="sidebar-agents-done-fold"
                :data-guide-last="
                  (lastSession(s) &&
                    !hasExpandedTeammates(s) &&
                    index === agentRowsOf(s).length - 1) ||
                  undefined
                "
                :aria-expanded="agentRow.expanded"
                :style="{
                  height: `${metrics.childRowHeight}px`,
                  paddingLeft: `${metrics.childIndent}px`,
                  paddingRight: '12px',
                  gap: `${metrics.gap}px`,
                  fontSize: '11.5px'
                }"
                @click.stop="sessions.toggleAgentsDone(s.sessionId)"
              >
                <ChevronRight
                  :size="11"
                  :stroke-width="1.8"
                  class="shrink-0 text-text-4 transition-transform"
                  :style="{
                    transform: agentRow.expanded ? 'rotate(90deg)' : 'rotate(0deg)',
                    transitionDuration: 'var(--dur)',
                    transitionTimingFunction: 'var(--ease)'
                  }"
                  aria-hidden="true"
                />
                <span class="flex-1 truncate leading-[14px]">{{
                  $t('agent.doneFold', { n: agentRow.count })
                }}</span>
              </button>
              <div
                v-else
                data-row-bar="session"
                class="agent-row relative flex w-full items-center text-left text-text-2 transition sidebar-tree-guide"
                :data-guide-last="
                  (lastSession(s) &&
                    !hasExpandedTeammates(s) &&
                    index === agentRowsOf(s).length - 1) ||
                  undefined
                "
                :style="{
                  height: `${metrics.childRowHeight}px`,
                  paddingLeft: `${metrics.childIndent}px`,
                  paddingRight: '12px',
                  gap: `${metrics.gap}px`,
                  fontSize: '11.5px'
                }"
                :title="agentRow.agent.task || agentLabel(agentRow.agent)"
              >
                <CornerDownRight :size="11" :stroke-width="1.6" class="shrink-0 text-text-4" />
                <Bot :size="12" :stroke-width="1.6" class="shrink-0 text-text-3" />
                <!-- The title gives way first: it takes the spare room, and the type and skill keep
                   their width until it is down to 48px. They shrink 1000 times faster than it, so
                   it only goes below that when they have nothing left. -->
                <!-- The three font sizes in this row share one baseline: the smaller ones sit lower. -->
                <span class="shrink grow basis-12 truncate leading-[14px]">{{
                  agentLabel(agentRow.agent)
                }}</span>
                <span
                  v-if="agentTypeChip(agentRow.agent)"
                  class="relative top-[0.5px] shrink-[1000] truncate font-mono leading-[14px] text-text-4"
                  style="font-size: 10px; max-width: 72px; min-width: 0"
                  data-dsqa="sidebar-agent-type-chip"
                  :title="agentTypeChip(agentRow.agent)"
                  >{{ agentTypeChip(agentRow.agent) }}</span
                >
                <span
                  v-if="agentOrigin(agentRow.agent)"
                  class="relative top-[0.5px] shrink-[1000] truncate font-mono leading-[14px] text-text-4"
                  style="font-size: 10px; max-width: 120px; min-width: 0"
                  :title="agentOrigin(agentRow.agent)"
                  >{{ agentOrigin(agentRow.agent) }}</span
                >
                <span
                  v-if="agentRow.agent.status === 'running'"
                  class="flex shrink-0 items-center text-green"
                  style="gap: 5px"
                >
                  <SessionStatusDot glyph="working" :slot-size="6" aria-hidden="true" />
                  <span class="relative top-[0.5px]" style="font-size: 10.5px">{{
                    $t('agent.statusRunning')
                  }}</span>
                </span>
              </div>
            </template>
          </div>
        </div>

        <!-- Nested teammates (T99): collapsed by default, expand via the chip
             above. Real, selectable sessions — see "Teammate group" (design.md). -->
        <div
          v-if="teammatesOf(s.sessionId).length && isTeammatesExpanded(s.sessionId)"
          class="flex flex-col"
        >
          <button
            v-for="(tm, index) in teammatesOf(s.sessionId)"
            :key="tm.sessionId"
            data-teammate-row
            data-row-bar="session"
            :data-session-id="tm.sessionId"
            :data-sidebar-row="`session:${tm.sessionId}`"
            :data-focused="sessionFocused(tm.sessionId) ? 'true' : undefined"
            :data-selected="sessions.selectedId === tm.sessionId ? 'true' : null"
            :data-guide-last="
              (lastSession(s) && index === teammatesOf(s.sessionId).length - 1) || undefined
            "
            class="sidebar-row group relative flex w-full cursor-pointer items-center text-left text-text-2 transition sidebar-tree-guide"
            :style="{
              height: `${metrics.childRowHeight}px`,
              paddingLeft: `${metrics.childIndent}px`,
              paddingRight: '12px',
              gap: `${metrics.gap}px`,
              fontSize: '11.5px'
            }"
            @click="onSelectTeammate(tm)"
            @mousedown.right.prevent
            @contextmenu="(e) => onSessionContext(e, tm.sessionId)"
          >
            <CornerDownRight :size="11" :stroke-width="1.6" class="shrink-0 text-text-4" />
            <SessionStatusDot :glyph="statusDot(tm)" :slot-size="13" />
            <span class="flex-1 truncate leading-[14px]">{{ labelFor(tm) }}</span>
            <span class="flex shrink-0 items-center gap-1">
              <SidebarTrayCell v-if="tags.get('session', tm.sessionId)" data-row-tag>
                <TagChip :colour="tags.get('session', tm.sessionId)!" />
              </SidebarTrayCell>
              <span class="tabular-nums text-text-4" style="font-size: 10.5px">{{
                relativeTime(tm.modified)
              }}</span>
            </span>
          </button>
        </div>
      </template>
    </template>

    <!-- Terminals sub-group (plain shells bound to the folder cwd) -->
    <template v-if="terminalList.length">
      <!-- Eyebrow label — reuses the Section-label typography (design.md §6) -->
      <div
        class="relative flex items-center text-text-4 uppercase sidebar-tree-guide"
        :style="{
          height: `${metrics.eyebrowHeight}px`,
          margin: '0',
          paddingLeft: `${rowLabelPaddingLeft}px`,
          paddingRight: '12px',
          gap: `${metrics.gap}px`,
          fontSize: '10.5px',
          fontWeight: 500,
          letterSpacing: '0.06em'
        }"
      >
        <span>{{ $t('sidebar.terminals') }}</span>
      </div>

      <button
        v-for="(term, idx) in terminalList"
        :key="term.sessionId"
        data-terminal-row
        data-row-bar="session"
        :data-guide-last="idx === terminalList.length - 1 || undefined"
        :data-session-id="term.sessionId"
        :data-sidebar-row="`session:${term.sessionId}`"
        :data-focused="sessionFocused(term.sessionId) ? 'true' : null"
        :data-selected="sessions.selectedId === term.sessionId ? 'true' : null"
        class="sidebar-row group relative flex w-full cursor-pointer items-center text-left text-text-2 transition sidebar-tree-guide"
        :style="{
          height: `${metrics.terminalRowHeight}px`,
          width: '100%',
          margin: '0',
          paddingLeft: `${metrics.sessionIndent}px`,
          paddingRight: '12px',
          gap: `${metrics.gap}px`,
          fontSize: '12.5px'
        }"
        @click="sessions.select(term.sessionId)"
      >
        <!-- T544: an Unmanaged terminal's state is unknown (design.md §6 Badges). -->
        <SessionStatusDot
          v-if="terminalGlyph(term, sessions) === 'unknown'"
          glyph="unknown"
          unknown-test-id="terminal-dot-unknown"
        />
        <span v-else class="flex size-3 shrink-0 items-center justify-center">
          <SquareTerminal
            :size="12"
            :stroke-width="1.6"
            :class="sessions.selectedId === term.sessionId ? 'text-text-2' : 'text-text-4'"
          />
        </span>
        <span class="flex-1 truncate" :title="terminalViewOf(term, idx).tooltip">{{
          terminalViewOf(term, idx).label
        }}</span>
        <UnmanagedBadge v-if="sessions.unmanagedClientOf(term.sessionId) !== undefined" />

        <span data-icon-slot class="flex w-3.5 shrink-0 items-center justify-center">
          <!-- Close affordance (hover / selected) -->
          <span
            role="button"
            tabindex="-1"
            class="flex shrink-0 items-center justify-center rounded text-text-4 transition hover:bg-surface-2 hover:text-text"
            :class="
              sessions.selectedId === term.sessionId
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100'
            "
            style="width: 18px; height: 18px"
            :aria-label="$t('sidebar.closeTerminal')"
            :title="$t('sidebar.closeTerminal')"
            @click.stop="sessions.closeFolderTerminal(term.sessionId)"
          >
            <X :size="12" :stroke-width="1.8" />
          </span>
        </span>
      </button>
    </template>
  </div>
</template>
