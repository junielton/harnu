<script lang="ts">
/**
 * Should the Pasted-images pill bump? Exported (and pure) so the trigger
 * condition is testable without mounting the whole footer.
 *
 * The rule is deliberately narrower than "the count changed": it fires only
 * when the count went UP for the session **already on screen**. A session
 * switch (`uuid` change) is not news even if the new session has more images,
 * and 0→1 is already covered by the pill's own hide-when-zero fade-in — so
 * neither bumps. Every real increment while looking at the same session
 * (1→2, 2→3, …) does.
 *
 * Biased toward silence on purpose: the caller only records `lastUuid`/
 * `lastCount` when the COUNT changes, so switching between two sessions that
 * happen to hold the same number of images swallows exactly one bump in the new
 * session. That's the safe side of the trade — the alternative (also recording
 * on a uuid change) would bump falsely on every switch into a session with more
 * images, since the count lands one tick after the uuid does.
 */
export function shouldBumpImagePill(args: {
  uuid: string | null
  count: number
  lastUuid: string | null
  lastCount: number
}): boolean {
  return args.uuid === args.lastUuid && args.count > args.lastCount && args.lastCount > 0
}
</script>

<script setup lang="ts">
/**
 * Footer / status bar (design.md §6 — Footer / status bar).
 *
 * Full-width bottom bar. LEFT = the focused session (tabs shell S-9: `sessions.selectedSession`, the session tab
 * focused last in the folder on screen, also while a file, a terminal, a browser or a view has the focus): its
 * telemetry (model · context · branch · effort · cost · lines + near-/compact), the orchestrator and provider badges
 * beside the model, the restart notice, pasted images and links. RIGHT = icons with tooltips in the spec's order
 * (pinned by tests/status-footer-focus.test.ts): Fleet, Claude status, memory, Automations, Cleanup, GitHub, Usage, the Activity bell in the
 * corner. The Automations pill is the one item that writes its state as words. Every right-hand icon is always rendered, so none appears later and moves its neighbours; the left side
 * shrinks and never pushes them. Presentational only: reads the existing stores — no IPC, no token cost.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import { useNativeOverlay } from '../composables/useNativeOverlay'
import { useI18n } from 'vue-i18n'
import { onClickOutside, onKeyStroke, useNow } from '@vueuse/core'
import {
  Coins,
  Cpu,
  Gauge,
  GitBranch,
  Zap,
  DollarSign,
  Image,
  Link,
  ExternalLink,
  Recycle,
  Workflow,
  RotateCw,
  Layers,
  ChartColumn,
  Crown,
  Server
} from '@lucide/vue'
import { useUsageStore } from '../stores/usage'
import { useSessionsStore } from '../stores/sessions'
import { useClientsStore } from '../stores/clients'
import { sessionTitle } from '../lib/session-label'
import { useClaudeStatusStore } from '../stores/claude-status'
import { useReaperStore } from '../stores/reaper'
import { useAutomationsStore } from '../stores/automations'
import { useContainersStore } from '../stores/containers'
import { useGcStore } from '../stores/gc'
import { useStatuslineHealStore } from '../stores/statusline-heal'
import { useUiStore } from '../stores/ui'
import { useKeybindingsStore } from '../stores/keybindings'
import { useSessionImages } from '../composables/useSessionImages'
import { useSessionLinks, type LinksScope } from '../composables/useSessionLinks'
import UsagePanel from './UsagePanel.vue'
import ClaudeStatusPanel from './ClaudeStatusPanel.vue'
import FooterImagePopover from './FooterImagePopover.vue'
import FooterLinksPopover from './FooterLinksPopover.vue'
import ImageLightbox from './ImageLightbox.vue'
import HeapGauge from './HeapGauge.vue'
import GithubBudgetPill from './GithubBudgetPill.vue'
import FleetPanel from './FleetPanel.vue'
import ActivityBell from './ActivityBell.vue'
import { useSessionProviderName } from '../lib/session-provider'
import {
  FLEET_LIST_STATES,
  fleetCounts,
  fleetIconState,
  type FleetListState
} from '../lib/fleet-list'
import { severityDotClass, severityLabelKey } from './claude-status-format'
import {
  fitFooterChips,
  footerExpectsTelemetry,
  footerSessionChips,
  type FooterChip,
  type FooterChipKey
} from './footer-format'
import { footerContextClass, footerPctClass, humanizeDuration } from './usage-format'
import { formatBytes } from './system-monitor-format'

const { t, locale } = useI18n()
const usage = useUsageStore()
const sessions = useSessionsStore()
const status = useClaudeStatusStore()
const reaper = useReaperStore()
const automations = useAutomationsStore()
const containers = useContainersStore()
const gc = useGcStore()
const ui = useUiStore()
const keybindings = useKeybindingsStore()
const statuslineHeal = useStatuslineHealStore()

// Cleanup footer pill (T443, design.md "Workspace GC — unified Cleanup / Footer pill"): ONE pill
// replaces the old Cleanup and Containers pills and is fed by the Workspace GC store, so the footer
// needs it live even when the takeover has never been opened; `gc.init()` is idempotent.
//
// The Reaper and Containers stores are still initialised here, because their `init()` also
// subscribes the quiet Activity-bell alerts (new harvestable items, new zombie stacks) that must
// fire while the takeovers are closed. Only their footer pills are gone.
//
// Automations footer pill (P4 S-5, design.md "Automations footer pill") — same reasoning: the
// footer needs the running count and the Needs you rows live even when the takeover has never been
// opened, so it holds the Automations store for the whole session. The store counts its holders,
// so the takeover's own init and dispose leave the pill's subscription in place.
onMounted(() => {
  reaper.init()
  void automations.init().catch(() => {})
  void containers.init()
  void gc.init()
  // The Activity notice for a statusLine self-heal must fire whatever view is open (BUG-196).
  statuslineHeal.init()
})

/** The single Cleanup pill's content; null when there is nothing to reclaim, nothing running and nothing failed. */
const cleanupPill = computed(() => {
  const pill = gc.pill
  if (pill.kind === 'running') {
    return {
      kind: 'running' as const,
      text: t('cleanup.gc.footer.running', { done: pill.done, total: pill.total }),
      aria: t('cleanup.gc.footer.a11yRunning', { done: pill.done, total: pill.total })
    }
  }
  if (pill.kind === 'attention') {
    return {
      kind: 'attention' as const,
      text: t('cleanup.gc.footer.attention', pill.count, { named: { n: pill.count } }),
      aria: t('cleanup.gc.footer.a11yAttention', pill.count, { named: { n: pill.count } })
    }
  }
  if (gc.reclaimableBytes <= 0) return null
  const size = formatBytes(gc.reclaimableBytes)
  return {
    kind: 'idle' as const,
    text: size,
    aria: t('cleanup.gc.footer.a11yIdle', { size })
  }
})

/**
 * What a screen reader hears: only a CHANGE of pill state is announced (design.md: "one
 * announcement per finished item"), so the live region holds the last announced text and is
 * updated when the running count or the state moves, never on a mere size refresh.
 */
const cleanupAnnouncement = ref('')
watch(
  () => {
    const p = gc.pill
    return p.kind === 'running'
      ? `running:${p.done}/${p.total}`
      : p.kind === 'attention'
        ? `attention:${p.count}`
        : 'idle'
  },
  () => {
    cleanupAnnouncement.value = cleanupPill.value?.aria ?? ''
  }
)
/** The Cleanup icon's tooltip and colour (tabs shell S-9: an icon, always there). */
const cleanupLabel = computed(() => cleanupPill.value?.aria ?? t('footer.cleanupQuiet'))
const cleanupToneClass = computed(() => {
  if (ui.cleanupOpen) return 'bg-surface-2 text-accent'
  const kind = cleanupPill.value?.kind
  if (kind === 'running') return 'text-accent'
  if (kind === 'attention') return 'text-warning'
  // Something to reclaim: full ink, so it reads apart from a quiet icon without hovering (the pill showed its size).
  if (kind === 'idle') return 'text-text'
  return 'text-text-3 hover:text-text'
})
/**
 * The Automations pill (design.md "Automations footer pill"): one variant at a time, and Needs you
 * wins over running. The counts are the Needs you rows and the automations with a run in progress.
 */
const automationsPill = computed(() => {
  const needYou = automations.needs.length
  if (needYou > 0) {
    return {
      kind: 'needs' as const,
      text: t('footer.automations.needYou', { n: needYou }, needYou)
    }
  }
  const running = automations.running.length
  if (running > 0) {
    return { kind: 'running' as const, text: t('footer.automations.running', { n: running }) }
  }
  return { kind: 'quiet' as const, text: t('automations.title') }
})
const automationsLabel = computed(() => t('footer.automations.open'))
/**
 * The pill's accessible name. An `aria-label` replaces the visible text, so beyond quiet it carries
 * the state ("Open Automations, 2 running"); the tooltip stays the plain action.
 */
const automationsAriaLabel = computed(() =>
  automationsPill.value.kind === 'quiet'
    ? automationsLabel.value
    : t('footer.automations.openState', { state: automationsPill.value.text })
)

// Tick once a minute so the fleet-chip countdowns stay live-ish — same
// granularity UsagePanel's "resets in X" lines use, no second timer. Declared before the
// footer state below, which reads it inside an immediate watcher (BUG-196).
const now = useNow({ interval: 60_000 })
// T545 D2: the selected row's client decides which usage chips exist.
const clients = useClientsStore()
const sess = computed(() => sessions.selectedSession)
// Correlate by the Session object, not the raw id: a still-synthetic new session
// has telemetry keyed by the real Claude uuid, so a fallback-by-cwd inside
// `telemetryForSession` surfaces the footer chips before the synth→real migration
// (BUG-8 — otherwise the footer is empty until the first turn).
//
// BUG-196: the left cluster never goes silently blank. `footerState` is the live record, else the
// last-known one (dimmed, aged), else what the transcript holds; the 24 h TTL is judged against the
// minute clock below, so a record that ages out while the app runs turns dimmed instead of staying
// "live".
const footerState = computed(() => usage.footerStateFor(sess.value, now.value.getTime()))
const tele = computed(() => (footerState.value.kind === 'none' ? null : footerState.value.tele))
const dimmed = computed(() => footerState.value.kind === 'stale')
const gates = computed(() => (sess.value ? clients.gatesForSession(sess.value) : undefined))
const chips = computed(() => footerSessionChips(tele.value, sess.value, gates.value))
// Why the chips are dimmed (or absent): a one-word label after them, with a sentence as tooltip.
// A synthetic session is about to receive its first blob, so no reason is shown for it.
const reason = computed<{ label: string; aria: string } | null>(() => {
  const st = footerState.value
  // T545 D2: a client with no status line never sends a blob, so "no data yet" would never clear.
  if (!footerExpectsTelemetry(gates.value)) return null
  if (st.kind === 'stale') {
    return st.reason === 'expired'
      ? { label: t('footer.reasonExpired'), aria: t('footer.a11yReasonExpired') }
      : { label: t('footer.reasonNone'), aria: t('footer.a11yReasonNone') }
  }
  if (st.kind === 'none' && sessions.selectedId && !sess.value?.synthetic) {
    return { label: t('footer.reasonNone'), aria: t('footer.a11yReasonEmpty') }
  }
  return null
})
const ageSuffix = computed(() => {
  const st = footerState.value
  return st.kind === 'stale' ? t('footer.lastSeen', { age: humanizeDuration(st.ageMs) }) : ''
})
// With no record at all, ask main for what the transcript holds (once a minute at most).
watch(
  () => [sess.value?.sessionId, footerState.value.kind] as const,
  () => {
    if (footerState.value.kind === 'none' && footerExpectsTelemetry(gates.value))
      void usage.ensureTranscriptFallback(sess.value)
  },
  { immediate: true }
)
// A live session that answered but whose telemetry did not follow: offer the restart.
const silent = computed(
  () =>
    !!sess.value &&
    sessions.isSessionLive(sess.value.sessionId) &&
    usage.isSessionSilent(sess.value, now.value.getTime())
)
function restartSilentSession(): void {
  if (sess.value) sessions.reloadSession(sess.value.sessionId)
}
/** Muted fallback label when a session is selected but has no telemetry yet. */
const fallbackLabel = computed(
  () =>
    (sess.value && sessionTitle(sess.value, sessions.allSessions, t)) || t('session.newPlaceholder')
)

// Orchestrator and provider badges (tabs shell S-9, from the Topbar): beside the model, only when they apply.
const isOrchestrator = computed<boolean>(() => {
  const id = sess.value?.sessionId
  return id ? sessions.isSessionOrchestratorOn(id) : false
})
const providerName = useSessionProviderName(() => sess.value)
/** The left items in order: the model chip, the badges' slot, the other chips (the badges show with no telemetry too). */
type LeftItem = { key: 'badges' } | { key: FooterChipKey; chip: FooterChip }
const leftItems = computed<LeftItem[]>(() => {
  const items: LeftItem[] = chips.value.map((chip) => ({ key: chip.key, chip }))
  const at = items.findIndex((item) => item.key === 'model') + 1
  items.splice(at, 0, { key: 'badges' })
  return items
})

const ICONS: Partial<Record<FooterChipKey, Component>> = {
  model: Cpu,
  context: Gauge,
  tokens: Coins,
  branch: GitBranch,
  effort: Zap,
  cost: DollarSign
}
const TABULAR: ReadonlySet<FooterChipKey> = new Set(['context', 'tokens', 'cost', 'lines'])
const MONO: Partial<Record<FooterChipKey, boolean>> = { branch: true }

function chipClass(key: FooterChipKey): string {
  // The footer is a HUD — it reads brighter than the sidebar chips by design.
  // Every chip sits at the model tone (`text-text-2`); context only diverges to
  // a signal color near the window's ceiling: `--warning` from 80%, `--red`
  // from 95% (`footerContextClass`).
  // Last-known values read quiet and carry no alarm color: a stale percentage must not raise one.
  if (dimmed.value) return 'text-text-4'
  if (key === 'context') return footerContextClass(tele.value?.contextPercent ?? 0)
  return 'text-text-2'
}
function chipAria(chip: FooterChip): string {
  const base = chipAriaBase(chip)
  return ageSuffix.value ? `${base} · ${ageSuffix.value}` : base
}
function chipAriaBase(chip: FooterChip): string {
  switch (chip.key) {
    case 'model':
      return t('footer.a11yModel', { model: chip.value })
    case 'context':
      return t('footer.a11yContext', { pct: tele.value?.contextPercent ?? 0 })
    case 'tokens':
      return t('footer.a11yTokens', {
        tokens: (tele.value?.turnTokens ?? 0).toLocaleString(locale.value)
      })
    case 'branch':
      return t('footer.a11yBranch', { branch: chip.value })
    case 'effort':
      return t('footer.a11yEffort', { level: chip.value })
    case 'cost':
      return t('footer.a11yCost', { cost: chip.value })
    case 'lines':
      return t('footer.a11yLines', {
        added: tele.value?.linesAdded ?? 0,
        removed: tele.value?.linesRemoved ?? 0
      })
  }
}

// ── Fleet (right) ──────────────────────────────────────────────────────────
const rl = computed(() => usage.rateLimits)
const fiveHourPct = computed(() => rl.value?.fiveHour?.usedPercent ?? null)
const sevenDayPct = computed(() => rl.value?.sevenDay?.usedPercent ?? null)
/** The Usage icon turns accent, then red, near a window's ceiling (the 80/95 breakpoints of `footerPctClass`). */
const usageToneClass = computed(() => {
  const pct = Math.max(fiveHourPct.value ?? 0, sevenDayPct.value ?? 0)
  const tone = footerPctClass(pct)
  return tone === 'text-text-2' ? 'text-text-3 hover:text-text' : tone
})

// Fleet popover: the full UsagePanel meters (5h/7d + countdown). Closes on
// click-outside (the ref wraps button + popover, so inner clicks are ignored)
// and on Esc. The three footer popovers' open flags live in the ui store
// (T486 U4a) so their keybindings can open them and the App's Esc binding can
// see them; each anchor is reported while its button renders.
const popoverOpen = computed(() => ui.popovers.usagePanel)
// The three footer popovers open UPWARD over the helper stack, so each registers with the native-overlay
// freeze: a browser pane under one freezes instead of drawing over it (spec §2.4).
const fleetPopoverEl = ref<HTMLElement | null>(null)
useNativeOverlay('footer-fleet-popover', fleetPopoverEl)
const fleetRef = ref<HTMLElement | null>(null)
onClickOutside(fleetRef, () => ui.closePopover('usagePanel'))
onKeyStroke('Escape', () => ui.closePopover('usagePanel'))
// Hovering the Usage icon opens the same panel a click opens, with the hover-card timings of
// design.md §3.9: a short delay so a mouse crossing the footer opens nothing, and a grace on leave
// so the cursor can cross the gap into the panel. A panel opened by hover closes when the mouse
// leaves; a click on the icon pins it open until a click outside or Esc.
const USAGE_HOVER_OPEN_MS = 400
const USAGE_HOVER_CLOSE_MS = 200
let usageOpenTimer: ReturnType<typeof setTimeout> | null = null
let usageCloseTimer: ReturnType<typeof setTimeout> | null = null
const usageOpenedByHover = ref(false)
function clearUsageTimers(): void {
  if (usageOpenTimer) clearTimeout(usageOpenTimer)
  if (usageCloseTimer) clearTimeout(usageCloseTimer)
  usageOpenTimer = usageCloseTimer = null
}
function onUsageEnter(): void {
  clearUsageTimers()
  if (popoverOpen.value) return
  usageOpenTimer = setTimeout(() => {
    usageOpenTimer = null
    if (ui.openPopover('usagePanel')) usageOpenedByHover.value = true
  }, USAGE_HOVER_OPEN_MS)
}
function onUsageLeave(): void {
  clearUsageTimers()
  if (!popoverOpen.value || !usageOpenedByHover.value) return
  usageCloseTimer = setTimeout(() => {
    usageCloseTimer = null
    if (usageOpenedByHover.value) ui.closePopover('usagePanel')
  }, USAGE_HOVER_CLOSE_MS)
}
function onUsageClick(): void {
  clearUsageTimers()
  // A click on a panel the hover opened keeps it open instead of closing it under the cursor.
  if (popoverOpen.value && usageOpenedByHover.value) usageOpenedByHover.value = false
  else ui.togglePopover('usagePanel')
}
watch(popoverOpen, (open) => {
  if (!open) usageOpenedByHover.value = false
})
onBeforeUnmount(clearUsageTimers)
// The Usage icon is always there (tabs shell S-9); with no figures its popover says so.
ui.setPopoverAnchor('usagePanel', true)

// ── Fleet icon (design.md §6 "Fleet icon and panel") ─────────────────────────
// No number: the colour of the first state of the fixed order that has a session, and the counts in
// words in the tooltip. Both read the unfiltered list; the panel's filter never changes them.
const FLEET_ICON_CLASS: Record<FleetListState, string> = {
  'needs-input': 'text-warning',
  errored: 'text-red',
  stuck: 'text-red',
  working: 'text-green',
  done: 'text-text-3 hover:text-text'
}
const FLEET_COUNT_KEY: Record<FleetListState, string> = {
  'needs-input': 'fleet.count.needsInput',
  errored: 'fleet.count.errored',
  stuck: 'fleet.count.stuck',
  working: 'fleet.count.working',
  done: 'fleet.count.done'
}
const fleetIconClass = computed(() => {
  const state = fleetIconState(sessions.fleetEntries)
  return state ? FLEET_ICON_CLASS[state] : 'text-text-3 hover:text-text'
})
const fleetIconLabel = computed(() => {
  const counts = fleetCounts(sessions.fleetEntries)
  const words = FLEET_LIST_STATES.filter((s) => counts[s] > 0).map((s) =>
    t(FLEET_COUNT_KEY[s], counts[s], { named: { n: counts[s] } })
  )
  return words.length ? t('fleet.icon.label', { counts: words.join(', ') }) : t('fleet.icon.quiet')
})

// ── Claude service status (issue #17) ───────────────────────────────────────
// Always-visible health dot left of the fleet block; click → the status panel
// popover. A clicked OS alert bumps `openSignal`, which opens the panel here.
const statusDotClass = computed(() => severityDotClass(status.severity))
const statusLabel = computed(() => t(severityLabelKey(status.severity)))
const statusOpen = computed(() => ui.popovers.claudeStatus)
const statusPopoverEl = ref<HTMLElement | null>(null)
useNativeOverlay('footer-status-popover', statusPopoverEl)
const statusRef = ref<HTMLElement | null>(null)
ui.setPopoverAnchor('claudeStatus', true)
onClickOutside(statusRef, () => ui.closePopover('claudeStatus'))
onKeyStroke('Escape', () => ui.closePopover('claudeStatus'))
watch(
  () => status.openSignal,
  () => ui.openPopover('claudeStatus')
)

// ── Pasted-images gallery (footer pill + popover) ────────────────────────────
// The active session's real transcript UUID, or null for a synthetic/unselected
// session — `~/.claude/image-cache/<uuid>/` is keyed by that same UUID. A null
// uuid → count 0 → the pill hides (hide-when-zero, design.md §6).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const imagesUuid = computed<string | null>(() => {
  const s = sessions.selectedSession
  return s && !s.synthetic && UUID_RE.test(s.sessionId) ? s.sessionId : null
})
// Re-attach needs a live PTY; this also gates the background poll (only a
// running session can receive a new paste, so dormant sessions don't poll).
const canReattach = computed(
  () => !!sessions.selectedId && sessions.isSessionLive(sessions.selectedId)
)
const {
  count: imageCount,
  entries: imageEntries,
  refresh: refreshImages,
  loadThumbs: loadImageThumbs,
  clearThumbs: clearImageThumbs
} = useSessionImages(imagesUuid, canReattach)
const imageFolderAlias = computed(() => sessions.selectedPath?.folder ?? '')

// ── Links shelf (footer pill + popover, T617) ────────────────────────────────
// Same gating as the images pill: the active session's real uuid, hide-when-zero. The count is
// read from the transcript in main (user + assistant text only, no network) and follows it live.
const linksScope = ref<LinksScope>('session')
const linksPopoverOpen = computed(() => ui.popovers.links)
// The Folder scope's lookup key. Only resolved while the popover is open, so a closed popover costs
// nothing and an open one always starts from a fresh read.
const linksFolderPath = computed<string | null>(() => {
  const id = sessions.selectedId
  if (!linksPopoverOpen.value || !id) return null
  return sessions.folders.find((f) => f.sessions.some((s) => s.sessionId === id))?.path ?? null
})
const {
  count: linkCount,
  entries: linkEntries,
  folderGroups: linkFolderGroups,
  folderCount: linkFolderCount,
  refresh: refreshLinks,
  refreshFolder: refreshLinkFolder
} = useSessionLinks(imagesUuid, {
  active: canReattach,
  folderPath: linksFolderPath,
  folderWanted: computed(() => linksPopoverOpen.value && linksScope.value === 'folder'),
  isHidden: (id) => sessions.isArchived(id)
})
const linksPopoverEl = ref<HTMLElement | null>(null)
useNativeOverlay('footer-links-popover', linksPopoverEl)
const linksRef = ref<HTMLElement | null>(null)
// The pill hides at zero links, and the popover hangs off it.
watch(linkCount, (n) => ui.setPopoverAnchor('links', n > 0), { immediate: true })
onClickOutside(linksRef, () => ui.closePopover('links'))
onKeyStroke('Escape', () => ui.closePopover('links'))
// Every open re-reads (the list may have grown since the last poll) and starts on the Session scope;
// the Folder scope reads its own list the moment it is chosen.
watch(linksPopoverOpen, (open) => {
  if (!open) return
  linksScope.value = 'session'
  void refreshLinks()
})
watch(linksScope, (scope) => {
  if (scope === 'folder' && linksPopoverOpen.value) void refreshLinkFolder()
})

const imagesPopoverOpen = computed(() => ui.popovers.pastedImages)
const imagesPopoverEl = ref<HTMLElement | null>(null)
useNativeOverlay('footer-images-popover', imagesPopoverEl)
const imagesRef = ref<HTMLElement | null>(null)
// The pill hides at zero images, and the popover hangs off it.
watch(imageCount, (n) => ui.setPopoverAnchor('pastedImages', n > 0), { immediate: true })
// The lightbox's index lives in the ui store next to the popover flags (T486
// U4a) — `anyPopoverOpen` covers it. It has a single entry point (a tile in
// `FooterImagePopover`), and closing the popover ends it. It is still outside
// the floating-surface mutex (design.md §6 — Floating surfaces).
const lightboxIndex = computed(() => ui.imageLightboxIndex)
// While the lightbox is open it OWNS Esc and outside-clicks: it's teleported to
// `body`, so every click inside it (prev/next, the filmstrip) reads as "outside"
// to the footer — without this guard those clicks would close the popover and
// `clearThumbs()` the very data-URLs the lightbox is displaying.
onClickOutside(imagesRef, () => {
  if (lightboxIndex.value === null) ui.closePopover('pastedImages')
})
onKeyStroke('Escape', () => {
  if (lightboxIndex.value === null) ui.closePopover('pastedImages')
})
// Every open (the pill's click or `view.pastedImages`) re-lists, then fills the
// thumbnails (v1 lists on open — no live watcher). Every close (toggle, Esc,
// click-outside, the pill hiding) frees the loaded base64 — a big gallery is
// tens of MB not worth keeping resident.
watch(imagesPopoverOpen, async (open) => {
  if (!open) {
    clearImageThumbs()
    return
  }
  await refreshImages()
  await loadImageThumbs()
})

// The footer unmounting takes all three anchors (and so any open popover) with it.
onBeforeUnmount(() => {
  ui.setPopoverAnchor('usagePanel', false)
  ui.setPopoverAnchor('claudeStatus', false)
  ui.setPopoverAnchor('pastedImages', false)
  ui.setPopoverAnchor('links', false)
})

/**
 * Tabs shell S-9: a chip of the left side is shown whole or not at all. When the left side runs out of room, the
 * least useful chips go first and the model last (`FOOTER_DROP_ORDER`). A chip's width is measured while it is shown
 * and remembered while it is hidden, so it comes back once there is room for it again.
 */
const leftEl = ref<HTMLElement | null>(null)
const silentEl = ref<HTMLElement | null>(null)
const hiddenChips = ref<Set<string>>(new Set())
const chipWidths = new Map<string, number>()
const CHIP_GAP = 12
function fitChips(): void {
  const left = leftEl.value
  if (!left) return
  const els = [...left.querySelectorAll<HTMLElement>('[data-footer-chip]')]
  let unmeasured = false
  for (const el of els) {
    const key = el.dataset.footerChip!
    if (el.style.display !== 'none') chipWidths.set(key, el.offsetWidth)
    else if (!chipWidths.has(key)) unmeasured = true
  }
  const silent = silentEl.value ? silentEl.value.offsetWidth + CHIP_GAP : 0
  const items = els.map((el) => ({
    key: el.dataset.footerChip!,
    width: chipWidths.get(el.dataset.footerChip!) ?? 0
  }))
  const next = fitFooterChips(items, left.clientWidth - silent, CHIP_GAP)
  const same =
    next.size === hiddenChips.value.size && [...next].every((k) => hiddenChips.value.has(k))
  // A chip that comes back was sized from when it was last shown; its value may have grown since. Measure it once it
  // is drawn and fit again (a second pass uses its real width, so it settles).
  const returning = [...hiddenChips.value].some((k) => !next.has(k))
  if (!same) hiddenChips.value = next
  if (returning) void nextTick(fitChips)
  // A chip that never showed has no width yet: show it once so it is measured.
  if (unmeasured) {
    hiddenChips.value = new Set()
    void nextTick(fitChips)
  }
}
watch(
  () => [chips.value, isOrchestrator.value, providerName.value, reason.value],
  () => void nextTick(fitChips),
  { deep: true }
)
let leftObserver: ResizeObserver | null = null
onMounted(() => {
  void nextTick(fitChips)
  window.addEventListener('resize', fitChips)
  if (typeof ResizeObserver !== 'undefined' && leftEl.value) {
    leftObserver = new ResizeObserver(() => fitChips())
    leftObserver.observe(leftEl.value)
  }
})
onBeforeUnmount(() => {
  window.removeEventListener('resize', fitChips)
  leftObserver?.disconnect()
})

/** One clean exit out of the whole image flow: lightbox AND popover behind it. */
function closeImageFlow(): void {
  ui.closePopover('pastedImages')
}

// Pill "pop" when a genuinely new screenshot lands (design.md §7 — "Pasted-images
// pill bump"). `setTimeout` outlives the 300ms animation so the class is removed
// only after it finished, and a re-add on the next increment restarts it.
const pillBump = ref(false)
let lastBumpUuid: string | null = null
let lastBumpCount = 0
let bumpTimer: ReturnType<typeof setTimeout> | null = null
watch(imageCount, (count) => {
  const uuid = imagesUuid.value
  if (shouldBumpImagePill({ uuid, count, lastUuid: lastBumpUuid, lastCount: lastBumpCount })) {
    pillBump.value = true
    if (bumpTimer) clearTimeout(bumpTimer)
    bumpTimer = setTimeout(() => (pillBump.value = false), 320)
  }
  lastBumpUuid = uuid
  lastBumpCount = count
})
onBeforeUnmount(() => {
  if (bumpTimer) clearTimeout(bumpTimer)
})

// The pasted-images and plan-usage popovers close each other when one opens —
// the footer mutex lives in `ui.openPopover`.

// T47 P6 S2: "Open full dashboard" link at the foot of the fleet popover —
// closes the popover and takes over the main pane with the Usage Dashboard.
function openFullDashboard(): void {
  ui.closePopover('usagePanel')
  ui.openUsageDashboard()
}
</script>

<template>
  <footer
    data-dsqa="status-footer"
    class="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-sidebar pl-2.5 pr-1.5 text-[11px] text-text-2"
  >
    <!-- Left: the focused session. It shrinks (the chips clip) and never pushes the icons on the right. -->
    <div ref="leftEl" data-footer-left class="flex min-w-0 flex-1 items-center gap-3">
      <div class="flex min-w-0 items-center gap-3 overflow-hidden">
        <!-- No telemetry: the session's name (or that none is focused) stands where the model would be. -->
        <span v-if="!chips.length && sessions.selectedId" class="truncate text-text-4">{{
          fallbackLabel
        }}</span>
        <span v-else-if="!chips.length" class="truncate text-text-4">{{
          t('footer.noSession')
        }}</span>
        <!-- The model first, then the orchestrator and provider badges (tabs shell S-9: beside the model, only when
             they apply, also before the session sent any telemetry), then the other chips. -->
        <template v-for="item in leftItems" :key="item.key">
          <template v-if="item.key === 'badges'">
            <span
              v-if="isOrchestrator"
              v-show="!hiddenChips.has('orchestrator')"
              data-footer-badge="orchestrator"
              data-footer-chip="orchestrator"
              class="flex h-4 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-accent px-1.5 text-accent"
              :title="t('footer.orchestratorBadgeTitle')"
              :aria-label="t('footer.orchestratorBadgeTitle')"
            >
              <Crown :size="10" :stroke-width="1.8" class="shrink-0" />
              {{ t('footer.orchestratorBadge') }}
            </span>
            <span
              v-if="providerName"
              v-show="!hiddenChips.has('provider')"
              data-footer-badge="provider"
              data-footer-chip="provider"
              class="flex h-4 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm border border-warning px-1.5 text-warning"
              :title="t('footer.providerBadgeTitle', { name: providerName })"
              :aria-label="t('footer.providerBadgeTitle', { name: providerName })"
            >
              <Server :size="10" :stroke-width="1.8" class="shrink-0" />
              <span class="truncate">{{ providerName }}</span>
            </span>
          </template>
          <span
            v-else
            v-show="!hiddenChips.has(item.chip.key)"
            :data-footer-chip="item.chip.key"
            class="flex shrink-0 items-center gap-1 whitespace-nowrap"
            :class="[chipClass(item.chip.key), MONO[item.chip.key] ? 'font-mono' : '']"
            :aria-label="chipAria(item.chip)"
            :title="chipAria(item.chip)"
          >
            <component
              :is="ICONS[item.chip.key]"
              v-if="ICONS[item.chip.key]"
              :size="12"
              :stroke-width="1.6"
              class="shrink-0"
            />
            <span :class="TABULAR.has(item.chip.key) ? 'tabular-nums' : ''">{{
              item.chip.value
            }}</span>
          </span>
        </template>
        <!-- BUG-196: why the chips are dimmed or absent (design.md §6 — Last-known state) -->
        <span
          v-if="reason"
          v-show="!hiddenChips.has('reason')"
          data-footer-chip="reason"
          class="shrink-0 whitespace-nowrap text-text-4"
          data-testid="footer-telemetry-reason"
          :aria-label="reason.aria"
          :title="reason.aria"
          >{{ reason.label }}</span
        >
      </div>
      <!-- BUG-196: a live session that answered but sent no telemetry — restart it -->
      <button
        v-if="silent"
        ref="silentEl"
        type="button"
        data-testid="footer-silent-hint"
        class="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-1.5 text-warning transition-colors hover:bg-surface-2"
        :aria-label="t('footer.a11ySilentHint')"
        :title="t('footer.a11ySilentHint')"
        @click="restartSilentSession"
      >
        <RotateCw :size="12" :stroke-width="1.6" class="shrink-0" />
        <span>{{ t('footer.silentHint') }}</span>
      </button>

      <!-- Pasted-images pill (hide-when-zero) -->
      <div v-if="imageCount > 0" ref="imagesRef" class="relative shrink-0">
        <button
          type="button"
          class="flex items-center gap-1 rounded border px-1 transition-colors"
          :class="[
            imagesPopoverOpen
              ? 'border-accent-line bg-accent-soft text-accent'
              : 'border-border bg-surface-2 text-text-2 hover:border-border-2 hover:text-text',
            pillBump ? 'anim-pill-bump' : ''
          ]"
          :aria-label="t('images.pillAria', { count: imageCount })"
          :title="
            keybindings.withChord(t('images.pillAria', { count: imageCount }), 'view.pastedImages')
          "
          :aria-expanded="imagesPopoverOpen"
          @click="ui.togglePopover('pastedImages')"
        >
          <Image :size="12" :stroke-width="1.6" class="shrink-0" />
          <span class="tabular-nums">{{ imageCount }}</span>
        </button>
        <div
          v-if="imagesPopoverOpen"
          ref="imagesPopoverEl"
          class="anim-fade-in-scale absolute bottom-full left-0 z-50 mb-1.5 w-[320px] rounded-lg border border-border-2 bg-surface-2 shadow-pop"
        >
          <FooterImagePopover
            :entries="imageEntries"
            :uuid="imagesUuid ?? ''"
            :folder-alias="imageFolderAlias"
            :count="imageCount"
            :can-reattach="canReattach"
            @open-lightbox="ui.openImageLightbox($event)"
          />
        </div>
      </div>

      <!-- Links pill (hide-when-zero) — immediately right of the images pill -->
      <div v-if="linkCount > 0" ref="linksRef" class="relative shrink-0">
        <button
          type="button"
          class="flex items-center gap-1 rounded border px-1 transition-colors"
          :class="
            linksPopoverOpen
              ? 'border-accent-line bg-accent-soft text-accent'
              : 'border-border bg-surface-2 text-text-2 hover:border-border-2 hover:text-text'
          "
          :aria-label="t('links.pillAria', { count: linkCount })"
          :title="t('links.pillAria', { count: linkCount })"
          :aria-expanded="linksPopoverOpen"
          data-testid="footer-links-pill"
          @click="ui.togglePopover('links')"
        >
          <Link :size="12" :stroke-width="1.6" class="shrink-0" />
          <span class="tabular-nums">{{ linkCount }}</span>
        </button>
        <div
          v-if="linksPopoverOpen"
          ref="linksPopoverEl"
          class="anim-fade-in-scale absolute bottom-full left-0 z-50 mb-1.5 w-[400px] rounded-lg border border-border-2 bg-surface-2 shadow-pop"
        >
          <FooterLinksPopover
            v-model:scope="linksScope"
            :entries="linkEntries"
            :groups="linkFolderGroups"
            :folder-alias="imageFolderAlias"
            :count="linkCount"
            :folder-count="linkFolderCount"
            :uuid="imagesUuid ?? ''"
            :can-reference="canReattach"
            @referenced="ui.closePopover('links')"
          />
        </div>
      </div>
    </div>

    <!-- Image lightbox (z-60, teleported to body) — opened from a popover tile -->
    <ImageLightbox
      v-if="lightboxIndex !== null"
      :entries="imageEntries"
      :index="lightboxIndex"
      :uuid="imagesUuid ?? ''"
      :folder-alias="imageFolderAlias"
      :can-reattach="canReattach"
      @close="closeImageFlow"
      @update:index="ui.openImageLightbox($event)"
      @reattached="closeImageFlow"
    />

    <!-- Right: icons with tooltips in the spec's order (tests/status-footer-focus.test.ts), the Activity bell in the corner. Each is
         a 24×20 button, always there; its state is its colour, its words are its tooltip. -->
    <div class="ml-auto flex shrink-0 items-center gap-0.5">
      <!-- Fleet icon — opens the floating Fleet panel; the session count it replaced is gone -->
      <button
        type="button"
        data-fleet-icon
        data-footer-item="fleet"
        data-dsqa-part="fleet-entry"
        class="grid h-5 w-6 shrink-0 place-items-center rounded-sm transition-colors hover:bg-surface-2"
        :class="[fleetIconClass, ui.fleetPanelOpen ? 'bg-surface-2' : '']"
        :title="fleetIconLabel"
        :aria-label="fleetIconLabel"
        :aria-expanded="ui.fleetPanelOpen"
        @click="ui.toggleFleetPanel()"
      >
        <Layers :size="13" :stroke-width="1.7" />
      </button>
      <FleetPanel v-if="ui.fleetPanelOpen" />

      <!-- Claude service status — the health dot is the icon; click opens its panel -->
      <div ref="statusRef" class="relative" data-footer-item="claude-status">
        <button
          type="button"
          class="grid h-5 w-6 shrink-0 place-items-center rounded-sm transition-colors hover:bg-surface-2"
          :class="statusOpen ? 'bg-surface-2' : ''"
          :aria-label="t('claudeStatus.a11yDot', { status: statusLabel })"
          :title="
            keybindings.withChord(
              t('claudeStatus.a11yDot', { status: statusLabel }),
              'view.claudeStatus'
            )
          "
          :aria-expanded="statusOpen"
          @click="ui.togglePopover('claudeStatus')"
        >
          <span
            class="shrink-0 rounded-full"
            :class="statusDotClass"
            style="width: 8px; height: 8px"
          />
        </button>
        <div
          v-if="statusOpen"
          ref="statusPopoverEl"
          class="anim-fade-in-scale absolute bottom-full right-0 z-50 mb-1.5 w-[300px] rounded-lg border border-border-2 bg-surface-2 shadow-pop"
        >
          <ClaudeStatusPanel />
        </div>
      </div>

      <!-- Memory gauge (T127 S3) — the heap status is its colour; opens the System Monitor -->
      <HeapGauge />

      <!-- Automations (P4 S-5) — the one pill that writes its state: quiet, {n} running, {n} need you;
           toggles the takeover. Its slot keeps the internal id `scheduler` (view id, keybinding). -->
      <button
        type="button"
        data-dsqa="automations-footer-pill"
        data-footer-item="scheduler"
        :data-state="automationsPill.kind"
        class="flex h-5 shrink-0 items-center gap-1.5 rounded-sm px-[7px] text-[11px] leading-4 whitespace-nowrap transition-colors hover:bg-surface-2"
        :class="
          ui.schedulerOpen
            ? 'bg-surface-2 text-accent'
            : automationsPill.kind === 'needs'
              ? 'text-warning'
              : automationsPill.kind === 'running'
                ? 'text-green'
                : 'text-text-4 hover:text-text'
        "
        :aria-label="automationsAriaLabel"
        :title="keybindings.withChord(automationsLabel, 'view.scheduler')"
        :aria-pressed="ui.schedulerOpen"
        @click="ui.toggleScheduler()"
      >
        <span
          v-if="automationsPill.kind !== 'quiet'"
          data-dsqa-part="pill-dot"
          aria-hidden="true"
          class="size-1.5 flex-none rounded-full"
          :class="
            automationsPill.kind === 'needs'
              ? 'anim-attention-blink bg-warning'
              : 'anim-pulse-halo bg-green'
          "
        />
        <Workflow v-else :size="11" :stroke-width="1.7" aria-hidden="true" />
        <span>{{ automationsPill.text }}</span>
      </button>

      <!-- Cleanup (T443) — ONE icon for Workspace GC: accent while cleaning, amber when items need review; the
           reclaimable size, the progress or the count are in its tooltip -->
      <button
        type="button"
        data-dsqa="cleanup-footer-pill"
        data-footer-item="cleanup"
        :data-state="cleanupPill?.kind ?? 'quiet'"
        class="relative grid h-5 w-6 shrink-0 place-items-center rounded-sm transition-colors hover:bg-surface-2"
        :class="cleanupToneClass"
        :aria-label="cleanupLabel"
        :title="keybindings.withChord(cleanupLabel, 'view.cleanup')"
        :aria-pressed="ui.cleanupOpen"
        @click="ui.toggleCleanup()"
      >
        <Recycle :size="13" :stroke-width="1.7" />
        <!-- While cleaning, the pill's accent dot, over the icon's corner: it takes no room, so nothing moves. -->
        <span
          v-if="cleanupPill?.kind === 'running'"
          data-cleanup-dot
          class="absolute top-0.5 right-0.5 h-1.5 w-1.5 rounded-full bg-accent"
          style="box-shadow: 0 0 0 1.5px var(--color-bg)"
          aria-hidden="true"
        />
      </button>
      <span class="sr-only" aria-live="polite" data-testid="cleanup-footer-live">{{
        cleanupAnnouncement
      }}</span>

      <!-- GitHub budget (T611) — owns its popover -->
      <GithubBudgetPill />

      <!-- Usage — the plan windows and the cost in the tooltip; click opens the meters -->
      <div
        ref="fleetRef"
        class="relative"
        data-footer-item="usage"
        @mouseenter="onUsageEnter"
        @mouseleave="onUsageLeave"
      >
        <!-- No tooltip: hovering opens the panel itself, which says more than one would. -->
        <button
          type="button"
          data-dsqa="usage-footer-icon"
          data-tooltip="off"
          class="grid h-5 w-6 shrink-0 place-items-center rounded-sm transition-colors hover:bg-surface-2"
          :class="[usageToneClass, popoverOpen ? 'bg-surface-2' : '']"
          :aria-label="t('footer.usageLabel')"
          :aria-expanded="popoverOpen"
          @click="onUsageClick"
        >
          <ChartColumn :size="13" :stroke-width="1.7" />
        </button>
        <div
          v-if="popoverOpen"
          ref="fleetPopoverEl"
          class="anim-fade-in-scale absolute bottom-full right-0 z-50 mb-1.5 w-[280px] rounded-lg border border-border-2 bg-surface-2 p-2 shadow-pop"
        >
          <UsagePanel />
          <button
            type="button"
            class="mt-1 flex w-full items-center justify-end gap-1 rounded px-1 py-1 text-[11px] text-accent transition-colors hover:bg-surface"
            @click="openFullDashboard"
          >
            {{ t('footer.openFullDashboard') }}
            <ExternalLink :size="12" :stroke-width="1.8" />
          </button>
        </div>
      </div>

      <!-- Activity bell (T152) — the right corner (tabs shell S-9, from the Topbar) -->
      <ActivityBell />
    </div>
  </footer>
</template>
