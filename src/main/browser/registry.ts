/**
 * Browser pane registry, pure core (T564 U1, spec §2.1, §2.2, §6): paneId → record, plus the bookkeeping that
 * the ACKs of write verbs report (`othersWrote`, `operatorInteracted`, the `send_terminal` convention).
 *
 * The record is main's own view of a pane. The live page facts (URL, title, loading) are NOT stored here: the
 * view host owns the `webContents` and answers for them, so a stale copy can never disagree with the page.
 * No electron, no clock of its own (ADR-0001).
 */
import type { BrowserPartition } from './guest-prefs'
import type { BrowserOpenedBy } from './access'
import type { EmulationRecord } from '../../shared/browser-emulation'
import type { DiscardState } from './lifecycle'
import { ensureTabs, type TabRecord } from './tabs'

/** Agent-opened panes per folder (spec §10.1, decision 28). Enforced in the verb, not here. */
export const MAX_AGENT_PANES_PER_FOLDER = 4

export interface BrowserPaneRecord {
  paneId: string
  /** The folder whose helper stack shows this pane (the gate anchor for every verb). */
  folder: string
  name: string
  openedBy: BrowserOpenedBy
  /** Fixed at creation (spec §3.4); no verb argument selects it. */
  partition: BrowserPartition
  /** Attribution only, never authority (ADR-0020 D-3). */
  ownerSessionId: string | null
  createdAt: number
  lastActiveAt: number
  /** Hosts this pane has shown, for the "opened by agent" flag. */
  seenHosts: Set<string>
  /** The "opened by agent · host" flag (spec §3.2), or `null`. */
  flagged: { host: string } | null
  /**
   * The device-emulation record (T572, spec §9.2): the one truth the operator's picker and the agent's
   * `browser_emulate` both write and the view host applies. Absent or empty = no emulation.
   */
  emulation?: EmulationRecord
  /**
   * The pane's tabs, in order (browser-tabs S-2, ADR-0026): each owns one view, kept by the view host. Optional on
   * the record a caller builds, so the code that opens a pane need not know about tabs: `add` gives a record without
   * any one tab, and the registry only ever hands back a {@link TabbedPaneRecord}.
   */
  tabs?: TabRecord[]
  /** The tab the pane shows (its view is the only one attached). */
  activeTabId?: string
  /** Epoch ms the operator last focused the pane's header, address bar or page; `null`/absent = never. */
  lastFocusedAt?: number | null
  /**
   * Set while the ACTIVE tab is DISCARDED (T574, spec §10.1): its page and view are gone, this is what comes back.
   * `null`/absent = live. Mirrors `tabs[activeTabId].discarded` (see `tabs.ts`); a tab keeps its own state.
   */
  discarded?: DiscardState | null
  /**
   * The folder-relative page file this pane was opened on (T569 U2): the dedupe key of a page pane. The pane's
   * CLASS is always read off the live URL, never off this field.
   */
  pagePath?: string | null
  /**
   * The directory `pagePath` is relative to and the page is served from, when it is not `folder` (artifacts
   * S-3): another checkout, or a snapshot's `files/`. Only Harnu sets it; no verb takes it.
   */
  pageRoot?: string | null
  /** The operator's per-pane "Allow network" switch (spec §4.3). Off by default; NO verb sets it. */
  allowNetwork?: boolean
}

/** A pane record as the registry keeps it: it always has its tabs and an active one. */
export type TabbedPaneRecord = BrowserPaneRecord & { tabs: TabRecord[]; activeTabId: string }

/** A write in flight: what the ACK needs to say about concurrent activity. */
export interface WriteToken {
  paneId: string
  id: number
  startedAt: number
}

export interface WriteReport {
  /** Another write started or finished on this pane during the call. */
  othersWrote: boolean
  /** The operator used the pane (typed, clicked, navigated) during the call. */
  operatorInteracted: boolean
}

export interface BrowserRegistry {
  /** The agent-pane cap per folder ({@link MAX_AGENT_PANES_PER_FOLDER}), for callers that must not import this module's value. */
  readonly maxAgentPanes: number
  add(rec: BrowserPaneRecord): void
  get(paneId: string): TabbedPaneRecord | undefined
  remove(paneId: string): boolean
  list(): TabbedPaneRecord[]
  /**
   * Agent-opened panes in `folder`, oldest first (the `PANE_LIMIT` nextActions list them). A pane the operator
   * DISCONNECTED the agent from is not counted and not offered for reuse: the agent can neither use nor close it, so
   * four of them would otherwise cap the folder for good.
   */
  agentPanesIn(folder: string): TabbedPaneRecord[]
  /** Tell the registry which panes are disconnected (the access state owns that). */
  setDisconnectedProbe(probe: (paneId: string) => boolean): void
  touch(paneId: string): void
  /** The operator did something in the pane. */
  noteOperatorInteraction(paneId: string): void
  /**
   * A verb (read or write) is running on a tab of the pane, so that tab must not be discarded under it (spec §10.1).
   * Counted per tab; a call that names none counts on the pane's active tab.
   */
  beginVerb(paneId: string, tabId?: string): () => void
  /** Verbs running on `tabId`, or on the whole pane without one. */
  verbsInFlight(paneId: string, tabId?: string): number
  /** When the operator last used the pane, or `null`. */
  operatorInteractionAt(paneId: string): number | null
  beginWrite(paneId: string): WriteToken
  endWrite(token: WriteToken): WriteReport
  /** A page pane in `folder` showing `relPath`, for `browser_open({ path })` dedupe (spec §6.2). */
  findPagePane(
    folder: string,
    relPath: string,
    pageRoot?: string | null
  ): TabbedPaneRecord | undefined
  /**
   * An agent INPUT verb (`click`, `type`, `fill`, `press`, `upload`, an `eval` that dispatches input) is running
   * on the pane (spec §5.4 condition 2). U4 calls these around its input verbs; the emit gate reads them.
   */
  beginAgentInput(paneId: string): void
  endAgentInput(paneId: string): void
  agentInput(paneId: string): { inFlight: boolean; at: number | null }
  /** Epoch ms of the latest moment an agent input verb was active (now while one runs), or `null` if none ever. */
  lastAgentInputAt(paneId: string): number | null
  /**
   * Whether any agent input verb was active at some moment in `[fromMs, toMs]` (a verb still running counts up to
   * `toMs`). The emit gate asks it for `[activation − AGENT_INPUT_WINDOW_MS, emit]` (spec §5.4 condition 2).
   */
  agentInputOverlaps(paneId: string, fromMs: number, toMs: number): boolean
}

/**
 * How far back from a user activation an agent input verb still disqualifies it (spec §5.4, Q8). Chromium keeps a
 * user activation "sticky" for about 5 s, so a CDP click can be spent by a `setTimeout(emit, 1600)` the page
 * armed itself; the window therefore covers the activation's whole lifetime, not only the last 1.5 s.
 */
export const AGENT_INPUT_WINDOW_MS = 5000

/**
 * Most intervals kept per pane. Old ones stop mattering once they are more than {@link AGENT_INPUT_WINDOW_MS} plus
 * an activation's lifetime in the past, but the count is the only bound, so a busy agent cannot grow it.
 */
const MAX_INPUT_INTERVALS = 64

export function createBrowserRegistry(now: () => number): BrowserRegistry {
  const panes = new Map<string, TabbedPaneRecord>()
  const operatorAt = new Map<string, number>()
  /** Per pane: the ids of writes currently in flight, and a monotonically growing counter. */
  const inflight = new Map<string, Set<number>>()
  /** Per pane: write ids that overlapped some other write while in flight. */
  const overlapped = new Map<string, Set<number>>()
  let nextId = 1
  let isDisconnected: (paneId: string) => boolean = () => false
  /** Per pane, per tab: verbs running now. */
  const verbs = new Map<string, Map<string, number>>()
  /** Per pane: agent input verbs running now, and when the last one finished. */
  const agentInputs = new Map<
    string,
    {
      running: number
      at: number | null
      /** Start times of the verbs running now. */
      open: number[]
      /** Finished verbs, oldest first. */
      done: Array<{ start: number; end: number }>
    }
  >()

  return {
    maxAgentPanes: MAX_AGENT_PANES_PER_FOLDER,
    add(rec) {
      ensureTabs(rec)
      panes.set(rec.paneId, rec as TabbedPaneRecord)
    },
    get: (id) => panes.get(id),
    remove(id) {
      verbs.delete(id)
      operatorAt.delete(id)
      inflight.delete(id)
      overlapped.delete(id)
      agentInputs.delete(id)
      return panes.delete(id)
    },
    list: () => [...panes.values()],
    setDisconnectedProbe(probe) {
      isDisconnected = probe
    },
    agentPanesIn: (folder) =>
      [...panes.values()]
        .filter((p) => p.folder === folder && p.openedBy === 'agent' && !isDisconnected(p.paneId))
        .sort((a, b) => a.createdAt - b.createdAt),
    findPagePane: (folder, relPath, pageRoot = null) =>
      [...panes.values()].find(
        (p) => p.folder === folder && p.pagePath === relPath && (p.pageRoot ?? null) === pageRoot
      ),
    beginAgentInput(id) {
      const cur = agentInputs.get(id) ?? { running: 0, at: null, open: [], done: [] }
      cur.running++
      cur.open.push(now())
      agentInputs.set(id, cur)
    },
    endAgentInput(id) {
      const cur = agentInputs.get(id)
      if (!cur) return
      cur.running = Math.max(0, cur.running - 1)
      const end = now()
      cur.at = end
      const start = cur.open.shift()
      if (start !== undefined) {
        cur.done.push({ start, end })
        if (cur.done.length > MAX_INPUT_INTERVALS) cur.done.shift()
      }
    },
    agentInput(id) {
      const cur = agentInputs.get(id)
      return { inFlight: (cur?.running ?? 0) > 0, at: cur?.at ?? null }
    },
    lastAgentInputAt(id) {
      const cur = agentInputs.get(id)
      if (!cur) return null
      return cur.running > 0 ? now() : cur.at
    },
    agentInputOverlaps(id, fromMs, toMs) {
      const cur = agentInputs.get(id)
      if (!cur) return false
      if (cur.open.some((start) => start <= toMs)) return true
      return cur.done.some((iv) => iv.start <= toMs && iv.end >= fromMs)
    },
    beginVerb(id, tabId) {
      const key = tabId ?? panes.get(id)?.activeTabId ?? ''
      const perTab = verbs.get(id) ?? new Map<string, number>()
      perTab.set(key, (perTab.get(key) ?? 0) + 1)
      verbs.set(id, perTab)
      let ended = false
      return () => {
        if (ended) return
        ended = true
        const live = verbs.get(id)
        if (!live) return
        const left = (live.get(key) ?? 1) - 1
        if (left <= 0) live.delete(key)
        else live.set(key, left)
        if (live.size === 0) verbs.delete(id)
      }
    },
    verbsInFlight(id, tabId) {
      const perTab = verbs.get(id)
      if (!perTab) return 0
      if (tabId !== undefined) return perTab.get(tabId) ?? 0
      let total = 0
      for (const n of perTab.values()) total += n
      return total
    },
    operatorInteractionAt: (id) => operatorAt.get(id) ?? null,
    touch(id) {
      const rec = panes.get(id)
      if (rec) rec.lastActiveAt = now()
    },
    noteOperatorInteraction(id) {
      operatorAt.set(id, now())
      const rec = panes.get(id)
      if (rec) rec.lastActiveAt = now()
    },
    beginWrite(paneId) {
      const id = nextId++
      const active = inflight.get(paneId) ?? new Set<number>()
      // Any write already in flight overlaps this one, and this one overlaps them.
      if (active.size > 0) {
        const marks = overlapped.get(paneId) ?? new Set<number>()
        marks.add(id)
        for (const other of active) marks.add(other)
        overlapped.set(paneId, marks)
      }
      active.add(id)
      inflight.set(paneId, active)
      this.touch(paneId)
      return { paneId, id, startedAt: now() }
    },
    endWrite(token) {
      const active = inflight.get(token.paneId)
      active?.delete(token.id)
      const marks = overlapped.get(token.paneId)
      const others = marks?.delete(token.id) ?? false
      const opAt = operatorAt.get(token.paneId)
      return {
        othersWrote: others,
        operatorInteracted: opAt !== undefined && opAt >= token.startedAt
      }
    }
  }
}
