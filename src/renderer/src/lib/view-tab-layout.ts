/**
 * The folder's views as tabs (tabs shell S-8, spec "Tabs", ADR 0027). Pure: how the Roadmap board, the PR stack and
 * Review map to a tab of a folder's layout, and what each view reads from its tab.
 *
 * A view tab has no `target`, so `targetKey` keeps one of each per layout ("One tab per target"). Its `payload` holds
 * what the view shows: the folder (usually the layout's own; a Review asked for by a PR stack card shows that PR's
 * worktree from the PR stack's layout) and the view's params. Opening a view that has a tab focuses it and takes the
 * new params; nothing a view shows comes from a store of the whole app, so two folders never share what their views
 * show.
 */
import type { InjectionKey, Ref } from 'vue'
import { openTab, type Tab, type TabInput, type TabKind, type TabLayout } from './tab-layout'

export type ViewTabKind = 'roadmap' | 'pr-stack' | 'review'

export const VIEW_TAB_KINDS: readonly ViewTabKind[] = ['roadmap', 'pr-stack', 'review']

export interface BoardViewParams {
  folderPath: string
  repoLabel: string
}

export interface ReviewViewParams {
  folderPath: string
  cardSlug: string | null
  prNumber: number | null
}

export interface ViewTabParams {
  roadmap: BoardViewParams
  'pr-stack': BoardViewParams
  review: ReviewViewParams
}

export function isViewTab(tab: Pick<Tab, 'kind'> | undefined): boolean {
  return !!tab && (VIEW_TAB_KINDS as readonly TabKind[]).includes(tab.kind)
}

/** The tab a view is drawn as: its kind, no target (one per layout), its params as the payload. */
export function viewTabInput<K extends ViewTabKind>(kind: K, params: ViewTabParams[K]): TabInput {
  return {
    kind,
    payload: JSON.parse(JSON.stringify(params)) as Record<string, unknown>,
    openedBy: 'operator'
  }
}

/**
 * Open a view as a focused tab of `groupId` (default: the active group), right of its active tab. A layout that has a
 * tab of that view focuses it and gives it the new params.
 */
export function openViewTab(
  layout: TabLayout,
  input: TabInput,
  opts: { groupId?: string } = {}
): TabLayout {
  const existing = Object.values(layout.tabs).find((t) => t.kind === input.kind)
  const opened = openTab(layout, input, { groupId: opts.groupId })
  if (!existing) return opened
  const same = JSON.stringify(existing.payload ?? null) === JSON.stringify(input.payload ?? null)
  if (same) return opened
  const l = (opened === layout ? JSON.parse(JSON.stringify(layout)) : opened) as TabLayout
  l.tabs[existing.id]!.payload = JSON.parse(JSON.stringify(input.payload ?? {})) as Record<
    string,
    unknown
  >
  return l
}

/** The tab of view `kind` in `layout`, if any. */
export function viewTabOf(layout: TabLayout, kind: ViewTabKind): Tab | undefined {
  return Object.values(layout.tabs).find((t) => t.kind === kind)
}

/** Whether the tab of view `kind` is the tab the active group of `layout` shows (a Topbar button lit). */
export function viewShownInActiveGroup(layout: TabLayout | undefined, kind: ViewTabKind): boolean {
  if (!layout) return false
  const tab = viewTabOf(layout, kind)
  return !!tab && layout.groups[layout.activeGroupId]?.activeTabId === tab.id
}

/** What a view shows, read from its tab. `hostFolder` is the folder whose layout holds the tab. */
export interface ViewProps {
  kind: ViewTabKind
  hostFolder: string
  folderPath: string
  repoLabel: string
  cardSlug: string | null
  prNumber: number | null
}

const baseName = (path: string): string =>
  path
    .replace(/[/\\]+$/, '')
    .split(/[/\\]/)
    .pop() || path

/** The props of the view a tab shows; `null` for a tab that is not a view. */
export function viewOfTab(tab: Tab, hostFolder: string): ViewProps | null {
  if (!isViewTab(tab)) return null
  const p = tab.payload ?? {}
  const folderPath = typeof p.folderPath === 'string' && p.folderPath ? p.folderPath : hostFolder
  return {
    kind: tab.kind as ViewTabKind,
    hostFolder,
    folderPath,
    repoLabel: typeof p.repoLabel === 'string' && p.repoLabel ? p.repoLabel : baseName(folderPath),
    cardSlug: typeof p.cardSlug === 'string' && p.cardSlug ? p.cardSlug : null,
    prNumber: typeof p.prNumber === 'number' ? p.prNumber : null
  }
}

/* ---- What a view's tab gives the view inside it ------------------------------------------------------------ */

/**
 * Where a view teleports its own header controls (its icon, its actions). A view drawn as a tab gets its tab's row;
 * a view mounted alone (a test) falls back to the old takeover landing zones.
 */
export interface ViewHeader {
  icon: string
  actions: string
}

export const VIEW_HEADER: InjectionKey<ViewHeader> = Symbol('view-header')

export const STANDALONE_VIEW_HEADER: ViewHeader = {
  icon: '#takeover-shell-icon',
  actions: '#takeover-shell-actions'
}

/**
 * The view's own element, given by its tab: a view's shortcuts act only while the keyboard is inside it, now that a
 * session can stand beside it and take typing (spec "Keyboard"). Absent for a view mounted alone.
 */
export interface ViewScope {
  el: Readonly<Ref<HTMLElement | null>>
}

export const VIEW_SCOPE: InjectionKey<ViewScope> = Symbol('view-scope')

/** Whether the keyboard is inside the view `scope` names; a view mounted alone always has it. */
export function viewHasFocus(scope: ViewScope | null | undefined): boolean {
  if (!scope) return true
  const el = scope.el.value
  if (!el || typeof document === 'undefined') return false
  return el.contains(document.activeElement)
}
