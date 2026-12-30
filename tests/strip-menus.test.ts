import { describe, expect, it } from 'vitest'
import en from '../src/renderer/src/i18n/en.json'
import ptBR from '../src/renderer/src/i18n/pt-BR.json'
import {
  NEW_MENU,
  STRIP_MENU_CHORD,
  STRIP_MENU_LABEL,
  STRIP_MENU_SEPARATOR_BEFORE,
  VIEWS_MENU
} from '../src/renderer/src/lib/strip-menus'
import { STRIP_MENU_ICONS } from '../src/renderer/src/lib/strip-menu-icons'

/**
 * T4 (design.md §6 "Four menus, one job each"): `+` makes things, the dots open views of the folder and the ways out of
 * Harnu. The running menus are checked in `tests/new-tab-menu.test.ts` and `tests/topbar-homes.test.ts`.
 */

function lookup(messages: unknown, key: string): unknown {
  return key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], messages)
}

describe('strip menus (T4)', () => {
  it('new menu rows: Session, Terminal, Browser, File, Today’s note, with the notes chord', () => {
    expect(NEW_MENU).toEqual(['new-session', 'terminal', 'browser', 'file', 'today-note'])
    expect(STRIP_MENU_CHORD['today-note']).toBe('notes.openToday')
  })

  it('views menu rows: six views, a divider, Open in editor and Pull requests on GitHub', () => {
    expect(VIEWS_MENU).toEqual([
      'roadmap',
      'project-memory',
      'pr-stack',
      'review',
      'walks',
      'explorer',
      'open-in-editor',
      'github-pulls'
    ])
    expect([...STRIP_MENU_SEPARATOR_BEFORE]).toEqual(['open-in-editor'])
    expect(STRIP_MENU_CHORD['open-in-editor']).toBe('folder.openInEditor')
    expect(STRIP_MENU_CHORD['github-pulls']).toBe('folder.openGithubPulls')
    // Memory first use S-2: a chord the user binds shows on the row; none is bound by default.
    expect(STRIP_MENU_CHORD['project-memory']).toBe('folder.projectMemory')
    expect(STRIP_MENU_LABEL['project-memory']).toBe('tabs.viewsMenu.projectMemory')
  })

  it('every row has a glyph and a label in both locales', () => {
    for (const id of [...NEW_MENU, ...VIEWS_MENU]) {
      expect(STRIP_MENU_ICONS[id], id).toBeDefined()
      expect(typeof lookup(en, STRIP_MENU_LABEL[id]), id).toBe('string')
      expect(typeof lookup(ptBR, STRIP_MENU_LABEL[id]), id).toBe('string')
    }
    expect(typeof en.tabs.viewsMenu.githubPullsNone).toBe('string')
    expect(typeof ptBR.tabs.viewsMenu.githubPullsNone).toBe('string')
  })
})
