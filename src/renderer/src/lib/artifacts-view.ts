/**
 * The view model of the Artifacts index (design.md §6 "Artifacts index", spec S-4): the records of a repo and the
 * artifact tabs on screen, as the rows and groups the popover draws. Pure and DOM-free: it names no string the
 * operator reads, so the component owns every word.
 */
import type { ArtifactKind, ArtifactListItem } from '../../../shared/artifacts'
import { isArtifactTarget, type ArtifactTarget } from '../../../shared/artifact-rule'
import { groupsInOrder, type Tab, type TabLayout } from './tab-layout'

/** An agent opened this tab, or opened its target again. A tab only the operator opened has no owner to show. */
export function agentOpened(tab: Pick<Tab, 'openedBy' | 'openedAt' | 'ownerSessionId'>): boolean {
  return !!tab.ownerSessionId || tab.openedBy === 'agent' || tab.openedAt !== undefined
}

/** What a tab shows, as the artifact rule reads it. `null` for a kind that is never a thing to look at. */
export function artifactTargetOf(
  tab: Pick<Tab, 'kind' | 'target' | 'payload'>
): ArtifactTarget | null {
  switch (tab.kind) {
    case 'file':
      return tab.target ? { type: 'file', path: tab.target } : null
    case 'canvas':
      return { type: 'canvas' }
    case 'walk':
      return { type: 'walk' }
    case 'browser':
      return { type: typeof tab.payload?.pagePath === 'string' ? 'page' : 'site' }
    default:
      return null
  }
}

export function artifactKind(tab: Pick<Tab, 'kind' | 'target'>): ArtifactKind {
  if (tab.kind === 'canvas' || tab.kind === 'walk') return tab.kind
  if (tab.kind === 'browser') return 'page'
  return /\.(png|jpe?g|gif|svg|webp|bmp|ico)$/i.test(tab.target ?? '') ? 'image' : 'doc'
}

export interface ArtifactTab {
  folder: string
  layout: TabLayout
  tab: Tab
}

/**
 * Every artifact tab, in every folder, each folder's in strip order: one an agent opened on a thing the recording
 * rule covers, or one that carries a record's id, whatever its path.
 */
export function artifactTabs(layouts: Record<string, TabLayout>): ArtifactTab[] {
  const out: ArtifactTab[] = []
  for (const [folder, layout] of Object.entries(layouts)) {
    for (const group of groupsInOrder(layout)) {
      for (const id of group.tabOrder) {
        const tab = layout.tabs[id]
        if (!tab || !agentOpened(tab)) continue
        const target = artifactTargetOf(tab)
        if (target && (tab.artifactId || isArtifactTarget(target))) {
          out.push({ folder, layout, tab })
        }
      }
    }
  }
  return out
}

/** The artifact tabs `sessionId` owns: what its seal counts and the index lists as Open. */
export function artifactTabsOf(
  layouts: Record<string, TabLayout>,
  sessionId: string
): ArtifactTab[] {
  return artifactTabs(layouts).filter((a) => a.tab.ownerSessionId === sessionId)
}

export type KindFilter = 'all' | ArtifactKind
export type Dot = 'new' | 'open' | null
export type DayGroup = 'today' | 'yesterday' | 'thisWeek' | 'lastWeek' | 'older'

/** An artifact tab: one an agent opened on a thing to look at. */
export interface TabFacts {
  folder: string
  tabId: string
  owner: string | null
  artifactId: string | null
  kind: ArtifactKind
  /** The title its strip shows. */
  name: string
  fileName: string | null
  openedAt: number | null
  /** The strip marks it as not seen yet. */
  unseen: boolean
  /** A site or dev server: no record, gone with its tab. */
  site: boolean
}

export interface TabRef {
  folder: string
  tabId: string
}

export interface IndexRow {
  key: string
  /** `null` for a tab with no record here: no menu, and nothing to reopen. */
  artifactId: string | null
  /** The artifact tab that shows it. */
  tab: TabRef | null
  kind: ArtifactKind
  name: string
  fileName: string | null
  /** An open row's tab owner; a closed one's recording session. */
  owner: string | null
  /** A tab the operator opened that shows it: not an artifact tab, but a click goes to it. */
  shownIn: TabRef | null
  /** The name the record kept for its session. */
  recordedName: string | null
  branch: string | null
  /** When it was last recorded, or its tab opened; `null` when neither is known. */
  at: number | null
  dot: Dot
  /** Its worktree is gone: it opens from the kept copy. */
  removed: boolean
  site: boolean
  menu: boolean
}

export interface IndexGroup {
  id: string
  type: 'open' | 'earlier' | 'session' | 'day'
  owner: string | null
  sessionName: string | null
  branch: string | null
  day: DayGroup | null
  /** Each row says whose it is (grouped by day); else the header does. */
  rowsNameSession: boolean
  rows: IndexRow[]
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

function recordRow(
  record: ArtifactListItem,
  tab: TabFacts | null,
  shownIn: TabRef | null = null
): IndexRow {
  const at = Date.parse(record.updatedAt)
  const fileName = record.source ? baseName(record.source.path) : null
  return {
    key: tab ? `tab:${tab.folder}:${tab.tabId}` : record.id,
    artifactId: record.id,
    tab: tab ? { folder: tab.folder, tabId: tab.tabId } : null,
    kind: record.kind,
    name: record.title,
    fileName: fileName ?? (record.snapshot ? baseName(record.snapshot) : null),
    owner: tab ? tab.owner : record.sessionId,
    shownIn,
    recordedName: record.sessionName,
    branch: record.worktree.branch || null,
    at: Number.isNaN(at) ? null : at,
    dot: record.seenAt === null ? 'new' : tab || shownIn ? 'open' : null,
    removed: record.worktree.removed,
    site: false,
    menu: true
  }
}

function tabRow(tab: TabFacts): IndexRow {
  return {
    key: `tab:${tab.folder}:${tab.tabId}`,
    artifactId: null,
    tab: { folder: tab.folder, tabId: tab.tabId },
    kind: tab.kind,
    name: tab.name,
    fileName: tab.fileName,
    owner: tab.owner,
    shownIn: null,
    recordedName: null,
    branch: null,
    at: tab.openedAt,
    dot: tab.unseen ? 'new' : 'open',
    removed: false,
    site: tab.site,
    menu: false
  }
}

/** Newest first; one with no date comes last. */
function byTime(a: IndexRow, b: IndexRow): number {
  return (b.at ?? -Infinity) - (a.at ?? -Infinity) || a.name.localeCompare(b.name)
}

/**
 * One row per artifact tab, so Open holds what the seal counts, and one per record no tab shows.
 */
export function indexRows(
  records: readonly ArtifactListItem[],
  tabs: readonly TabFacts[],
  /** By record id: a tab the operator opened on it. */
  operatorTabs: ReadonlyMap<string, TabRef> = new Map()
): IndexRow[] {
  const byId = new Map(records.map((r) => [r.id, r]))
  const shown = new Set<string>()
  const rows = tabs.map((tab) => {
    const record = tab.artifactId ? byId.get(tab.artifactId) : undefined
    if (!record) return tabRow(tab)
    shown.add(record.id)
    return recordRow(record, tab)
  })
  for (const record of records) {
    if (!shown.has(record.id)) {
      rows.push(recordRow(record, null, operatorTabs.get(record.id) ?? null))
    }
  }
  return rows.sort(byTime)
}

/** Case-insensitive, over the name and the file name. */
export function filterRows(
  rows: readonly IndexRow[],
  by: { kind: KindFilter; query: string }
): IndexRow[] {
  const query = by.query.trim().toLowerCase()
  return rows.filter(
    (r) =>
      (by.kind === 'all' || r.kind === by.kind) &&
      (!query ||
        r.name.toLowerCase().includes(query) ||
        !!r.fileName?.toLowerCase().includes(query))
  )
}

const group = (over: Partial<IndexGroup> & Pick<IndexGroup, 'id' | 'type'>): IndexGroup => ({
  owner: null,
  sessionName: null,
  branch: null,
  day: null,
  rowsNameSession: false,
  rows: [],
  ...over
})

/** This session's: the tabs it owns, then its records that no tab shows. */
export function sessionGroups(rows: readonly IndexRow[], sessionId: string): IndexGroup[] {
  const mine = rows.filter((r) => r.owner === sessionId).sort(byTime)
  return [
    group({ id: 'open', type: 'open', rows: mine.filter((r) => r.tab) }),
    group({ id: 'earlier', type: 'earlier', rows: mine.filter((r) => !r.tab) })
  ].filter((g) => g.rows.length > 0)
}

export interface ProjectContext {
  now: number
  /** The name of a session Harnu still lists, else `null`. */
  liveName: (id: string) => string | null
  /** Every row of the project, so a filter never reorders the session groups. */
  all?: readonly IndexRow[]
}

/** The calendar day `at` falls on, seen from `now`. A week starts on Monday. */
export function dayGroupOf(at: number | null, now: number): DayGroup {
  if (at === null) return 'older'
  const midnight = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0)
  const today = midnight(now)
  const days = Math.round((today - midnight(at)) / 86_400_000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  const sinceMonday = (new Date(today).getDay() + 6) % 7
  if (days <= sinceMonday) return 'thisWeek'
  return days <= sinceMonday + 7 ? 'lastWeek' : 'older'
}

const DAYS: DayGroup[] = ['today', 'yesterday', 'thisWeek', 'lastWeek', 'older']

/** The name a session goes by: its current one, else the one its records kept. */
export function sessionNameOf(
  id: string,
  rows: readonly IndexRow[],
  liveName: (id: string) => string | null
): string {
  return (
    liveName(id) ??
    rows.find((r) => r.owner === id && r.recordedName)?.recordedName ??
    id.slice(0, 8)
  )
}

/** The whole project's, by session (the selected one first, then the most recent) or by day. */
export function projectGroups(
  rows: readonly IndexRow[],
  sessionId: string,
  by: 'session' | 'day',
  ctx: ProjectContext
): IndexGroup[] {
  const sorted = [...rows].sort(byTime)
  if (by === 'day') {
    return DAYS.map((day) =>
      group({
        id: `day:${day}`,
        type: 'day',
        day,
        rowsNameSession: true,
        rows: sorted.filter((r) => dayGroupOf(r.at, ctx.now) === day)
      })
    ).filter((g) => g.rows.length > 0)
  }
  const all = [...(ctx.all ?? rows)].sort(byTime)
  // `all` is newest first, so the first row of an owner places its group.
  const order = [...new Set([sessionId, ...all.map((r) => r.owner)])].sort(
    (a, b) => Number(a === null) - Number(b === null)
  )
  return order
    .map((owner) => {
      const own = sorted.filter((r) => r.owner === owner)
      return group({
        id: `session:${owner ?? ''}`,
        type: 'session',
        owner,
        sessionName: owner === null ? null : sessionNameOf(owner, all, ctx.liveName),
        branch: all.find((r) => r.owner === owner && r.branch)?.branch ?? null,
        rows: own
      })
    })
    .filter((g) => g.rows.length > 0)
}

/* ---- Where the popover and its row menu stand ---------------------------------------------------- */

export const INDEX_WIDTH = 356
const INDEX_MAX_HEIGHT = 384
const INDEX_MIN_HEIGHT = 200
/** What the popover leaves free at the foot of its terminal. */
const TERMINAL_FOOT = 56
/** What every floating box keeps from the window's edge. */
const EDGE = 8

/** Below the seal, right edge on the seal's, never past the window; `maxHeight` leaves the prompt free. */
export function indexPlacement(at: {
  seal: { right: number; bottom: number }
  terminalBottom: number
  viewportWidth: number
}): { left: number; top: number; maxHeight: number } {
  const top = at.seal.bottom + 4
  const right = Math.min(at.seal.right, at.viewportWidth - EDGE)
  return {
    left: Math.max(EDGE, right - INDEX_WIDTH),
    top,
    maxHeight: Math.max(
      INDEX_MIN_HEIGHT,
      Math.min(INDEX_MAX_HEIGHT, at.terminalBottom - TERMINAL_FOOT - top)
    )
  }
}

const PREVIEW_WIDTH = 296
const PREVIEW_HEIGHT = 320
/** With less than this between the window's left edge and the popover, the preview docks. */
const PREVIEW_ROOM = 296
const PREVIEW_GAP = 4
/** The height of the docked preview, and what the popover needs to hold it. */
export const PREVIEW_DOCK_HEIGHT = 144
export const PREVIEW_DOCKED_MIN_HEIGHT = 320

export type PreviewPlacement =
  { docked: true } | { docked: false; left: number; top: number; width: number; height: number }

/** To the left of the popover, its top on the popover's, inside the window; or inside the popover. */
export function previewPlacement(at: {
  popover: { left: number; top: number }
  viewportHeight: number
}): PreviewPlacement {
  const { popover, viewportHeight } = at
  if (popover.left < PREVIEW_ROOM) return { docked: true }
  const width = Math.min(PREVIEW_WIDTH, popover.left - EDGE - PREVIEW_GAP)
  const height = Math.min(PREVIEW_HEIGHT, viewportHeight - 2 * EDGE)
  const top = Math.max(EDGE, Math.min(popover.top, viewportHeight - EDGE - height))
  return { docked: false, left: popover.left - PREVIEW_GAP - width, top, width, height }
}

/** A context menu below its button, right-aligned to it, or at the pointer; flipped up when it does not fit. */
export function menuPlacement(at: {
  anchor: { top: number; bottom: number; right: number }
  point: { x: number; y: number } | null
  size: { width: number; height: number }
  viewport: { width: number; height: number }
}): { left: number; top: number; up: boolean } {
  const { anchor, point, size, viewport } = at
  const below = point ? point.y : anchor.bottom + 2
  const up = below + size.height > viewport.height - EDGE
  const top = up ? (point ? point.y : anchor.top - 2) - size.height : below
  const left = point ? point.x : anchor.right - size.width
  return {
    left: Math.max(EDGE, Math.min(left, viewport.width - EDGE - size.width)),
    top: Math.max(EDGE, Math.min(top, viewport.height - EDGE - size.height)),
    up
  }
}

/** Far more than the preview's panel can show, and small enough that no document holds the window up. */
const HEAD_CHARS = 4096
const HEAD_LINES = 60
/** A table's columns are cells on every row: past this many pipes no more lines are taken. */
const HEAD_PIPES = 160

/** The head of a document that the preview draws: what fills its panel, cut at a line end. */
export function previewHead(text: string): string {
  let head = text
  if (head.length > HEAD_CHARS) {
    head = head.slice(0, HEAD_CHARS)
    const end = head.lastIndexOf('\n')
    if (end > 0) head = head.slice(0, end)
  }
  const lines = head.split('\n')
  let keep = 0
  let pipes = 0
  for (; keep < Math.min(lines.length, HEAD_LINES); keep++) {
    pipes += lines[keep]!.split('|').length - 1
    if (keep > 0 && pipes > HEAD_PIPES) break
  }
  return keep < lines.length ? lines.slice(0, keep).join('\n') : head
}
