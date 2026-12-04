import { describe, it, expect, vi, afterEach } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'

/**
 * Tabs shell S-11, note 1 (AC-41): real Ctrl+W quit the app on Linux with the keyboard outside a terminal. Two items
 * of the app menu had the chord: File › Close Session and Window › Close (the `windowMenu` role), and both ran. No two
 * items of the app menu may share keys, on any of the three systems, with the defaults and with the operator's own
 * bindings.
 *
 * `buildFromTemplate` is the identity here, so the built menu is its template. A role item carries keys Electron gives
 * it, which the template does not show: they are listed below from Electron's own role table
 * (`lib/browser/api/menu-item-roles.ts`, Electron 39), written out here on purpose, apart from `menu.ts`.
 */
vi.mock('electron', () => ({
  Menu: { buildFromTemplate: (t: unknown) => t, setApplicationMenu: () => {} },
  app: { name: 'Harnu', quit: () => {} },
  BrowserWindow: class {}
}))

type Platform = 'darwin' | 'linux' | 'win32'
type Item = MenuItemConstructorOptions

const ROLE_KEYS = (p: Platform): Record<string, string | null> => ({
  about: null,
  close: 'CommandOrControl+W',
  copy: 'CommandOrControl+C',
  cut: 'CommandOrControl+X',
  delete: null,
  forcereload: 'Shift+CmdOrCtrl+R',
  front: null,
  hide: 'Command+H',
  hideothers: 'Command+Alt+H',
  minimize: 'CommandOrControl+M',
  paste: 'CommandOrControl+V',
  pasteandmatchstyle: 'Shift+CommandOrControl+V',
  quit: p === 'darwin' ? 'CommandOrControl+Q' : p === 'linux' ? 'Ctrl+Q' : null,
  redo: p === 'win32' ? 'Control+Y' : 'Shift+CommandOrControl+Z',
  reload: 'CmdOrCtrl+R',
  selectall: 'CommandOrControl+A',
  services: null,
  togglefullscreen: p === 'darwin' ? 'Control+Command+F' : 'F11',
  toggledevtools: p === 'darwin' ? 'Alt+Command+I' : 'Ctrl+Shift+I',
  undo: 'CommandOrControl+Z',
  unhide: null,
  zoom: null
})

/** The items a submenu role expands to. */
const ROLE_MENUS = (p: Platform): Record<string, string[]> => ({
  windowmenu: p === 'darwin' ? ['minimize', 'zoom', 'front'] : ['minimize', 'close'],
  editmenu:
    p === 'darwin'
      ? ['undo', 'redo', 'cut', 'copy', 'paste', 'pasteandmatchstyle', 'delete', 'selectall']
      : ['undo', 'redo', 'cut', 'copy', 'paste', 'delete', 'selectall']
})

/** One spelling per chord: modifiers in a fixed order, `CmdOrCtrl` resolved for the platform. */
function norm(accel: string, p: Platform): string {
  const parts = accel.split('+')
  const key = parts.pop()!.toUpperCase()
  const mods = new Set<string>()
  for (const m of parts) {
    const l = m.toLowerCase()
    if (l === 'commandorcontrol' || l === 'cmdorctrl') mods.add(p === 'darwin' ? 'cmd' : 'ctrl')
    else if (l === 'command' || l === 'cmd') mods.add('cmd')
    else if (l === 'control' || l === 'ctrl') mods.add('ctrl')
    else if (l === 'alt' || l === 'option') mods.add('alt')
    else if (l === 'shift') mods.add('shift')
    else if (l === 'super' || l === 'meta') mods.add('meta')
    else mods.add(l)
  }
  return [...['cmd', 'ctrl', 'alt', 'shift', 'meta'].filter((m) => mods.has(m)), key].join('+')
}

/** Every (label, chord) pair of the built menu, role items expanded. */
function chords(template: Item[], p: Platform): Array<{ who: string; chord: string }> {
  const out: Array<{ who: string; chord: string }> = []
  const roleKeys = ROLE_KEYS(p)
  const roleMenus = ROLE_MENUS(p)
  const visit = (items: Item[], path: string): void => {
    for (const it of items) {
      const role = it.role?.toLowerCase()
      const who = `${path} › ${it.label ?? it.role ?? it.type}`
      if (it.accelerator) out.push({ who, chord: norm(String(it.accelerator), p) })
      else if (role && roleMenus[role] && !it.submenu) {
        for (const r of roleMenus[role]!) {
          const k = roleKeys[r]
          if (k) out.push({ who: `${who} › ${r}`, chord: norm(k, p) })
        }
      } else if (role && roleKeys[role]) out.push({ who, chord: norm(roleKeys[role]!, p) })
      if (Array.isArray(it.submenu)) visit(it.submenu as Item[], who)
    }
  }
  visit(template, '')
  return out
}

const realPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: realPlatform })
  vi.resetModules()
})

async function menuOn(p: Platform, overrides: unknown[] | null): Promise<Item[]> {
  Object.defineProperty(process, 'platform', { value: p })
  vi.resetModules()
  const { buildAppMenu } = await import('../src/main/menu')
  const { resolveKeybindings } = await import('../src/main/keybindings-core')
  const resolved = overrides
    ? resolveKeybindings(overrides as never, { mac: p === 'darwin' })
    : null
  return buildAppMenu(() => null, resolved) as unknown as Item[]
}

/** Operator bindings that land on the keys of a role item or of another item. */
const OVERRIDES: unknown[][] = [
  [{ key: 'Cmd+M', command: 'session.new' }],
  [{ key: 'Cmd+H', command: 'app.search' }],
  [{ key: 'Cmd+C', command: 'view.settings' }],
  [
    { key: 'Cmd+N', command: 'session.rename' },
    { key: 'Cmd+Shift+Z', command: 'session.new' }
  ]
]

describe('the app menu', () => {
  for (const p of ['darwin', 'linux', 'win32'] as const) {
    it(`no two items share keys on ${p}, with the defaults and with the operator's bindings`, async () => {
      for (const overrides of [null, ...OVERRIDES]) {
        const all = chords(await menuOn(p, overrides), p)
        const owners = new Map<string, string[]>()
        for (const { who, chord } of all) owners.set(chord, [...(owners.get(chord) ?? []), who])
        const shared = [...owners].filter(([, who]) => who.length > 1)
        expect(shared, `${p} ${JSON.stringify(overrides)}`).toEqual([])
      }
    })

    it(`Close Session alone has ${p === 'darwin' ? 'Cmd' : 'Ctrl'}+W on ${p}`, async () => {
      const all = chords(await menuOn(p, null), p)
      const w = all.filter((c) => c.chord === norm('CmdOrCtrl+W', p))
      expect(w.map((c) => c.who)).toEqual([' › &File › Close Session'])
    })
  }

  it('on macOS the Window menu is the system window menu: its list of windows and its tiling items stay', async () => {
    const menu = await menuOn('darwin', null)
    const win = menu.find((i) => i.label === '&Window')
    expect(win?.role).toBe('window')
    expect((win?.submenu as Item[]).map((i) => i.role ?? i.type)).toEqual([
      'minimize',
      'zoom',
      'separator',
      'front'
    ])
  })
})
