/**
 * How a side pane's or a folder view's tab reads in the strip (tabs shell S-6 / S-8, design.md §6 "Tab strip"): its glyph, its title and the
 * tooltip. Pure: the strip passes what it knows (the layout, a page title, the translator).
 */
import type { Tab, TabKind, TabLayout } from './tab-layout'
import { groupsInOrder } from './tab-layout'

/** The glyph of each pane tab kind (lucide icon names the strip maps to components). */
export type PaneGlyph =
  | 'terminal'
  | 'globe'
  | 'file'
  | 'shapes'
  | 'notebook'
  | 'folder-tree'
  | 'list-checks'
  | 'library'
  | 'review'
  | 'board'
  | 'pr-stack'
  | 'review-view'

export const PANE_GLYPH: Partial<Record<TabKind, PaneGlyph>> = {
  terminal: 'terminal',
  browser: 'globe',
  file: 'file',
  canvas: 'shapes',
  memory: 'notebook',
  explorer: 'folder-tree',
  walk: 'list-checks',
  walks: 'library',
  'review-companion': 'review',
  roadmap: 'board',
  'pr-stack': 'pr-stack',
  review: 'review-view'
}

const baseName = (path: string): string =>
  path
    .replace(/[/\\]+$/, '')
    .split(/[/\\]/)
    .pop() || path

/** The 1-based number of a terminal tab among the folder's terminal tabs, in tree and strip order. */
export function terminalNumber(layout: TabLayout, tabId: string): number {
  const ids: string[] = []
  for (const g of groupsInOrder(layout)) {
    for (const id of g.tabOrder) if (layout.tabs[id]?.kind === 'terminal') ids.push(id)
  }
  return ids.indexOf(tabId) + 1
}

export interface PaneTabText {
  title: string
  /** The full text on hover (a file's path, a terminal's folder). */
  tooltip: string
}

/** The title and tooltip of a pane tab. `pageTitle` is a browser's page title, when it has one. */
export function paneTabText(
  tab: Tab,
  layout: TabLayout,
  t: (key: string, values?: Record<string, unknown>) => string,
  pageTitle?: string | null
): PaneTabText {
  switch (tab.kind) {
    case 'terminal': {
      const cwd = typeof tab.payload?.cwd === 'string' ? tab.payload.cwd : ''
      const terminals = Object.values(layout.tabs).filter((x) => x.kind === 'terminal').length
      const n = terminalNumber(layout, tab.id)
      const title =
        terminals > 1 && n > 0 ? t('tabs.pane.terminalN', { n }) : t('tabs.pane.terminal')
      return { title, tooltip: cwd ? `${title} · ${cwd}` : title }
    }
    case 'browser': {
      const name = typeof tab.payload?.name === 'string' ? tab.payload.name : ''
      const title = pageTitle || name || t('browserPane.newTab')
      const url = typeof tab.payload?.url === 'string' ? tab.payload.url : ''
      return { title, tooltip: url && url !== 'about:blank' ? `${title} · ${url}` : title }
    }
    case 'file':
    case 'canvas': {
      const path = tab.target ?? ''
      return { title: baseName(path) || t('tabs.pane.file'), tooltip: path }
    }
    case 'memory':
      return { title: t('tabs.pane.memory'), tooltip: tab.target ?? t('tabs.pane.memory') }
    case 'explorer':
      return { title: t('tabs.pane.explorer'), tooltip: tab.target ?? t('tabs.pane.explorer') }
    case 'walk':
      return { title: t('tabs.pane.walk'), tooltip: t('tabs.pane.walk') }
    case 'walks':
      return { title: t('tabs.pane.walks'), tooltip: t('tabs.pane.walks') }
    case 'review-companion':
      return { title: t('reviewCompanion.title'), tooltip: t('reviewCompanion.subtitle') }
    // Tabs shell S-8: a folder view. The tooltip names what it shows: the repo, or the folder under review.
    case 'roadmap':
    case 'pr-stack':
    case 'review': {
      const key =
        tab.kind === 'roadmap'
          ? 'roadmap.title'
          : tab.kind === 'pr-stack'
            ? 'prStack.title'
            : 'review.title'
      const title = t(key)
      const label = typeof tab.payload?.repoLabel === 'string' ? tab.payload.repoLabel : ''
      const folder = typeof tab.payload?.folderPath === 'string' ? tab.payload.folderPath : ''
      const what = label || folder
      return { title, tooltip: what ? `${title} · ${what}` : title }
    }
    default:
      return { title: t('tabs.missing'), tooltip: t('tabs.missing') }
  }
}
