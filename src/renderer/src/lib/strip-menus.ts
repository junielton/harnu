import type { ShortcutActionId } from '../../../main/keybindings-core'

/**
 * The two menus of a tab strip (tabs shell S-10, spec "Where the Topbar goes", design.md §6 "Tab strip menus" and
 * "Four menus, one job each"): `+` makes new things, and the dots hold the views of the folder and the ways out of
 * Harnu. Pure data and geometry: `TabStripMenu.vue` draws a menu, `composables/useStripMenus.ts` runs its rows for the
 * group it was opened from.
 */

export type NewMenuItemId = 'new-session' | 'terminal' | 'browser' | 'file' | 'today-note'
export type ViewsMenuItemId =
  | 'roadmap'
  | 'project-memory'
  | 'pr-stack'
  | 'review'
  | 'walks'
  | 'explorer'
  | 'open-in-editor'
  | 'github-pulls'
export type StripMenuItemId = NewMenuItemId | ViewsMenuItemId
export type StripMenuKind = 'new' | 'views'

/** The operator's order (T4, 2026-12-04): nothing else goes in these menus. */
export const NEW_MENU: readonly NewMenuItemId[] = [
  'new-session',
  'terminal',
  'browser',
  'file',
  'today-note'
]
export const VIEWS_MENU: readonly ViewsMenuItemId[] = [
  'roadmap',
  'project-memory',
  'pr-stack',
  'review',
  'walks',
  'explorer',
  'open-in-editor',
  'github-pulls'
]

/** The rows drawn with a divider above them: the dots' ways out of Harnu come after its views. */
export const STRIP_MENU_SEPARATOR_BEFORE: ReadonlySet<StripMenuItemId> = new Set(['open-in-editor'])

/** The rows of a menu, in order. */
export function stripMenuItems(kind: StripMenuKind): readonly StripMenuItemId[] {
  return kind === 'new' ? NEW_MENU : VIEWS_MENU
}

/** The i18n key of each row's label. */
export const STRIP_MENU_LABEL: Record<StripMenuItemId, string> = {
  'new-session': 'tabs.newMenu.newSession',
  terminal: 'tabs.newMenu.terminal',
  browser: 'tabs.newMenu.browser',
  file: 'tabs.newMenu.file',
  'today-note': 'tabs.newMenu.todayNote',
  roadmap: 'tabs.viewsMenu.roadmap',
  'project-memory': 'tabs.viewsMenu.projectMemory',
  'pr-stack': 'tabs.viewsMenu.prStack',
  review: 'tabs.viewsMenu.review',
  walks: 'tabs.viewsMenu.walks',
  explorer: 'tabs.viewsMenu.explorer',
  // Named after the configured editor in the menu (`useEditorButton`); this is its fallback.
  'open-in-editor': 'tabs.viewsMenu.openInEditor',
  'github-pulls': 'tabs.viewsMenu.githubPulls'
}

/** The action whose chord a row shows at its right edge, when it has one. */
export const STRIP_MENU_CHORD: Partial<Record<StripMenuItemId, ShortcutActionId>> = {
  'new-session': 'session.newInFolder',
  terminal: 'folder.newTerminal',
  roadmap: 'view.roadmap',
  'project-memory': 'folder.projectMemory',
  'pr-stack': 'view.prStack',
  review: 'view.review',
  explorer: 'folder.browseFiles',
  'today-note': 'notes.openToday',
  'open-in-editor': 'folder.openInEditor',
  'github-pulls': 'folder.openGithubPulls'
}

/** The closest a menu comes to a window edge. */
export const STRIP_MENU_EDGE = 8
/** The gap between the trigger's bottom edge and the menu. */
export const STRIP_MENU_GAP = 4

export interface StripMenuPlacement {
  top: number
  left: number
}

/**
 * Where a menu sits: under its trigger, its left edge on the trigger's (`+`) or its right edge on the trigger's (the
 * dots, at the strip's right end), flipped and held 8px inside the window, so it never leaves the window from a strip
 * at either edge or from a narrow group.
 */
export function placeStripMenu(input: {
  trigger: { left: number; right: number; bottom: number }
  menu: { width: number; height: number }
  viewport: { width: number; height: number }
  align: 'start' | 'end'
}): StripMenuPlacement {
  const { trigger, menu, viewport, align } = input
  const maxLeft = Math.max(STRIP_MENU_EDGE, viewport.width - STRIP_MENU_EDGE - menu.width)
  let left = align === 'start' ? trigger.left : trigger.right - menu.width
  if (align === 'start' && left + menu.width > viewport.width - STRIP_MENU_EDGE)
    left = trigger.right - menu.width
  left = Math.min(Math.max(left, STRIP_MENU_EDGE), maxLeft)
  const maxTop = Math.max(STRIP_MENU_EDGE, viewport.height - STRIP_MENU_EDGE - menu.height)
  const top = Math.min(trigger.bottom + STRIP_MENU_GAP, maxTop)
  return { top, left }
}
