/**
 * The view model of the Artifacts index (design.md §6 "Artifacts index", spec S-4): the records of a repo and the
 * artifact tabs on screen, as the rows and groups the popover draws. Pure and DOM-free: it names no string the
 * operator reads, so the component owns every word.
 */
import type { ArtifactKind, ArtifactListItem } from '../../../shared/artifacts'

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
