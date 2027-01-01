/**
 * Side panes as tabs (tabs shell S-6, spec "Tabs" and "Saved layout", ADR 0027). Pure: how a helper pane maps to a
 * tab of the folder's layout and back, and the layout changes the pane tabs need. A pane keeps its id as its tab's id
 * (it is also its PTY or browser id), so a pane and its tab are found by the same key.
 */
import type { ArtifactMatchAsk } from '../../../shared/artifacts'
import type { AnyHelperPane, PaneOwner } from '../stores/helpers'
import type { HelperPane } from '../../../preload'
import { scrubUrl } from '../../../shared/browser-comment'
import {
  closeTab,
  groupsInOrder,
  openTab,
  splitGroup,
  type Tab,
  type TabInput,
  type TabKind,
  type TabLayout
} from './tab-layout'

/** The tab kinds a helper pane is drawn as (the pane layer renders them). Session tabs are the session host's. */
export const PANE_TAB_KINDS: readonly TabKind[] = [
  'terminal',
  'browser',
  'file',
  'canvas',
  'memory',
  'explorer',
  'walk',
  'walks',
  'review-companion'
]

export function isPaneTab(tab: Pick<Tab, 'kind'> | undefined): boolean {
  return !!tab && PANE_TAB_KINDS.includes(tab.kind)
}

/** The kind of tab a pane type becomes. `claude` and the pending fork are sessions; an unknown type is none. */
export function tabKindOfPane(type: string): TabKind | null {
  switch (type) {
    case 'shell':
      return 'terminal'
    case 'markdown':
      return 'file'
    case 'canvas':
    case 'memory':
    case 'explorer':
    case 'walk':
    case 'walks':
    case 'browser':
    case 'review-companion':
      return type
    case 'claude':
    case 'claude-fork-pending':
      return 'session'
    default:
      return null
  }
}

const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/**
 * The tab a pane is drawn as: same id, the pane's target, and in `payload` what rebuilds the pane after a restart.
 * A browser's payload is the pane's own (main restores the page from it), with the address scrubbed of its query
 * and fragment as `helpers.json` kept it. `null` for a pane type that is not a pane tab.
 */
export function tabOfPane(pane: AnyHelperPane): TabInput | null {
  const kind = tabKindOfPane(pane.type)
  if (!kind || kind === 'session') return null
  const p = pane as HelperPane & Record<string, unknown>
  const own = p.payload ? (plain(p.payload) as Record<string, unknown>) : undefined
  const input: TabInput = { id: pane.id, kind }
  if (p.origin === 'agent') input.openedBy = 'agent'
  const owned = p as PaneOwner
  if (owned.ownerSessionId) input.ownerSessionId = owned.ownerSessionId
  if (owned.openedAt !== undefined) input.openedAt = owned.openedAt
  if (owned.artifactId !== undefined) input.artifactId = owned.artifactId
  switch (pane.type) {
    case 'shell':
      input.payload = { cwd: pane.cwd, ...(own ?? {}) }
      break
    case 'markdown':
    case 'canvas':
      input.target = p.filePath
      input.payload = { cwd: pane.cwd }
      break
    case 'memory':
      input.target = p.folder
      break
    case 'explorer':
      input.target = p.root
      break
    case 'walk':
      if (typeof own?.walkId === 'string') input.target = own.walkId
      if (own) input.payload = own
      break
    case 'browser': {
      const payload = own ?? {}
      if (typeof payload.url === 'string') payload.url = scrubUrl(payload.url)
      input.payload = payload
      if (payload.openedBy === 'agent' || payload.openedBy === 'operator') {
        input.openedBy = payload.openedBy
      }
      break
    }
    case 'review-companion': {
      const c = pane as Extract<AnyHelperPane, { type: 'review-companion' }>
      input.payload = { cwd: c.cwd, sessionId: c.sessionId, corrective: plain(c.corrective) }
      break
    }
  }
  return input
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/** What to ask main about the record a tab shows; `null` for a tab that shows no file, page or walk. */
export function artifactAskOf(tab: Tab, folder: string): ArtifactMatchAsk | null {
  const known = { tabId: tab.id, ...(tab.artifactId ? { artifactId: tab.artifactId } : {}) }
  if (tab.kind === 'file' || tab.kind === 'canvas') {
    return tab.target ? { ...known, file: tab.target } : null
  }
  if (tab.kind === 'walk') return tab.target ? { ...known, walkId: tab.target } : null
  const pagePath = tab.kind === 'browser' ? str(tab.payload?.pagePath) : undefined
  if (!pagePath) return null
  const root = str(tab.payload?.pageRoot) ?? folder
  return { ...known, file: `${root.replace(/[\\/]+$/, '')}/${pagePath}` }
}

/** The pane a pane tab rebuilds after a restart, in `folder`. `null` for any other tab. */
export function paneOfTab(tab: Tab, folder: string): AnyHelperPane | null {
  const payload = tab.payload ?? {}
  const cwd = str(payload.cwd) ?? folder
  const base = { id: tab.id, cwd, ratio: 0 }
  switch (tab.kind) {
    case 'terminal': {
      const { cwd: _cwd, ...rest } = payload
      void _cwd
      return Object.keys(rest).length > 0
        ? ({ ...base, type: 'shell', payload: plain(rest) } as HelperPane)
        : ({ ...base, type: 'shell' } as HelperPane)
    }
    case 'file':
      return tab.target ? ({ ...base, type: 'markdown', filePath: tab.target } as HelperPane) : null
    case 'canvas':
      return tab.target ? ({ ...base, type: 'canvas', filePath: tab.target } as HelperPane) : null
    case 'memory':
      return { ...base, cwd: folder, type: 'memory', folder: tab.target ?? folder } as HelperPane
    case 'explorer':
      return { ...base, cwd: folder, type: 'explorer', root: tab.target ?? folder } as HelperPane
    case 'walks':
      return { ...base, cwd: folder, type: 'walks' } as HelperPane
    case 'walk':
      return { ...base, cwd: folder, type: 'walk', payload: plain(payload) } as HelperPane
    case 'browser':
      return { ...base, cwd: folder, type: 'browser', payload: plain(payload) } as HelperPane
    case 'review-companion': {
      const sessionId = str(payload.sessionId)
      if (!sessionId || typeof payload.corrective !== 'object' || !payload.corrective) return null
      return {
        ...base,
        type: 'review-companion',
        sessionId,
        corrective: plain(payload.corrective)
      } as AnyHelperPane
    }
    default:
      return null
  }
}

/** Point the session tab of `fromId` at `toId` (a synthetic session got its real id). A tab of `toId` wins. */
export function retargetSessionTab(layout: TabLayout, fromId: string, toId: string): TabLayout {
  const from = Object.values(layout.tabs).find((t) => t.kind === 'session' && t.target === fromId)
  if (!from) return layout
  const taken = Object.values(layout.tabs).some((t) => t.kind === 'session' && t.target === toId)
  if (taken) return closeTab(layout, from.id)
  const l = plain(layout)
  l.tabs[from.id]!.target = toId
  return l
}

/**
 * What does not come back after a restart, as with the old side panes: Review companions, unfinished forks and new
 * sessions (a synthetic id), and terminals an agent opened (main owns their shell, which died with the app).
 */
export function dropTransientTabs(layout: TabLayout): TabLayout {
  let l = layout
  for (const tab of Object.values(layout.tabs)) {
    if (isTransientTab(tab)) l = closeTab(l, tab.id)
  }
  return l
}

/** A tab that does not come back after a restart (see `dropTransientTabs`). */
export function isTransientTab(tab: Pick<Tab, 'kind' | 'target' | 'openedBy'>): boolean {
  return (
    tab.kind === 'review-companion' ||
    (tab.kind === 'session' && (tab.target ?? '').startsWith('synthetic-')) ||
    (tab.kind === 'terminal' && tab.openedBy === 'agent')
  )
}

/**
 * Open `input` beside the group `fromGroupId` ("Open to side", a Review companion): in the next group to its right in
 * tree order, else in a group split off to its right. Focused. A target that already has a tab is only focused.
 */
export function openBeside(layout: TabLayout, input: TabInput, fromGroupId?: string): TabLayout {
  const from = fromGroupId && layout.groups[fromGroupId] ? fromGroupId : layout.activeGroupId
  const order = groupsInOrder(layout)
  const next = order[order.findIndex((g) => g.id === from) + 1]
  if (next) return openTab(layout, input, { groupId: next.id })
  const opened = openTab(layout, input, { groupId: from })
  const tab = opened.groups[from]!.activeTabId
  if (!tab || opened.groups[from]!.tabOrder.length < 2) return opened
  return splitGroup(opened, from, 'row', { tabId: tab })
}
