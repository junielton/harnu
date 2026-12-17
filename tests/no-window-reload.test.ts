import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MenuItemConstructorOptions } from 'electron'

/**
 * Regression gate: nothing in the main process may reload (or force-reload) the Harnu window.
 *
 * Reloading the Electron renderer kills every PTY and agent session and leaves the app broken, so the
 * View ▸ Reload item (F5) was removed. `buildFromTemplate` is stubbed as identity so a built menu is just
 * its template tree, which these tests walk and click.
 */
vi.mock('electron', () => ({
  Menu: {
    buildFromTemplate: (t: unknown) => t,
    setApplicationMenu: () => {}
  },
  app: { name: 'Harnu', quit: () => {} },
  BrowserWindow: class {}
}))

type Item = MenuItemConstructorOptions

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
afterEach(() => {
  Object.defineProperty(process, 'platform', realPlatform)
  vi.resetModules()
})

/** The built application menu for one platform (menu.ts reads `process.platform` at module load). */
async function menuFor(platform: 'linux' | 'darwin' | 'win32'): Promise<{
  template: Item[]
  win: Record<string, ReturnType<typeof vi.fn>>
}> {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.resetModules()
  const { buildAppMenu } = await import('../src/main/menu')
  const reloaders = {
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    forceReload: vi.fn(),
    loadURL: vi.fn(),
    loadFile: vi.fn()
  }
  const wc = { send: vi.fn(), toggleDevTools: vi.fn(), ...reloaders }
  const win = { webContents: wc, isFullScreen: () => false, setFullScreen: vi.fn() }
  const template = buildAppMenu(() => win as never) as unknown as Item[]
  return { template, win: reloaders }
}

function walk(items: Item[], visit: (item: Item) => void): void {
  for (const it of items) {
    visit(it)
    if (Array.isArray(it.submenu)) walk(it.submenu as Item[], visit)
  }
}

const PLATFORMS = ['linux', 'darwin', 'win32'] as const

describe('the application menu can never reload the Harnu window', () => {
  for (const platform of PLATFORMS) {
    describe(platform, () => {
      it('has no reload / forceReload role', async () => {
        const { template } = await menuFor(platform)
        const roles: string[] = []
        walk(template, (it) => {
          if (it.role) roles.push(String(it.role).toLowerCase())
        })
        expect(roles).not.toContain('reload')
        expect(roles).not.toContain('forcereload')
      })

      it('has no item on F5 (the old window-reload chord)', async () => {
        const { template } = await menuFor(platform)
        const f5: string[] = []
        walk(template, (it) => {
          if (it.accelerator && String(it.accelerator).toUpperCase() === 'F5')
            f5.push(String(it.label))
        })
        expect(f5).toEqual([])
      })

      it('has no menu item labelled Reload', async () => {
        const { template } = await menuFor(platform)
        const labels: string[] = []
        walk(template, (it) => {
          if (it.label && /reload/i.test(it.label)) labels.push(it.label)
        })
        expect(labels).toEqual([])
      })

      it('no item click reloads the window, whatever its accelerator (F5, Ctrl+R, Ctrl+Shift+R, ...)', async () => {
        const { template, win } = await menuFor(platform)
        walk(template, (it) => {
          if (typeof it.click === 'function') {
            ;(it.click as (...a: unknown[]) => void)(it, undefined, {})
          }
        })
        expect(win.reload).not.toHaveBeenCalled()
        expect(win.reloadIgnoringCache).not.toHaveBeenCalled()
        expect(win.forceReload).not.toHaveBeenCalled()
        expect(win.loadURL).not.toHaveBeenCalled()
        expect(win.loadFile).not.toHaveBeenCalled()
      })
    })
  }

  it('keeps the items that merely sit on Ctrl+R / Ctrl+Shift+R as non-reload actions', async () => {
    // `session.rename` (Ctrl+R) and `session.resumeLast` (Ctrl+Shift+R) are real, unrelated actions: they must
    // keep working and must only emit their own ids to the renderer.
    Object.defineProperty(process, 'platform', { value: 'linux' })
    vi.resetModules()
    const { buildAppMenu } = await import('../src/main/menu')
    const send = vi.fn()
    const reload = vi.fn()
    const win = { webContents: { send, reload } }
    const template = buildAppMenu(() => win as never) as unknown as Item[]
    const emitted = new Map<string, string>()
    walk(template, (it) => {
      const acc = String(it.accelerator ?? '').toUpperCase()
      if (acc === 'CMDORCTRL+R' || acc === 'CMDORCTRL+SHIFT+R') {
        send.mockClear()
        ;(it.click as () => void)()
        emitted.set(acc, String(send.mock.calls[0]?.[1]))
      }
    })
    expect(reload).not.toHaveBeenCalled()
    expect(Object.fromEntries(emitted)).toEqual({
      'CMDORCTRL+R': 'session.rename',
      'CMDORCTRL+SHIFT+R': 'session.resumeLast'
    })
  })
})

describe('the keybinding catalog has no window reload', () => {
  it('has no app.reload id', async () => {
    const { KEYBINDINGS, RESERVED_IDS } = await import('../src/main/keybindings-core')
    expect(KEYBINDINGS.map((d) => d.id as string)).not.toContain('app.reload')
    expect(RESERVED_IDS.map((id) => id as string)).not.toContain('app.reload')
  })

  it('binds F5 to nothing', async () => {
    const { KEYBINDINGS } = await import('../src/main/keybindings-core')
    const onF5 = KEYBINDINGS.filter((d) =>
      [d.defaultKeys, d.defaultKeysMac].some(
        (k) => typeof k === 'string' && k.toUpperCase() === 'F5'
      )
    ).map((d) => d.id)
    expect(onF5).toEqual([])
  })

  it('keeps the browser pane page reload (it reloads only the pane, never the window)', async () => {
    const { KEYBINDINGS } = await import('../src/main/keybindings-core')
    const d = KEYBINDINGS.find((x) => (x.id as string) === 'browser.reload')
    expect(d).toBeDefined()
    expect(d?.scope).toBe('browser')
  })

  it('ignores an app.reload entry left in a user keybindings.json, with a warning and no throw', async () => {
    const { resolveKeybindings } = await import('../src/main/keybindings-core')
    const r = resolveKeybindings([
      { key: 'Cmd+Shift+N', command: 'session.new' },
      { key: 'F5', command: 'app.reload' }
    ])
    expect(r.warnings).toEqual([{ code: 'unknown-command', command: 'app.reload' }])
    // The valid sibling entry still applies.
    expect(r.byId['session.new']?.keys).toBe('Cmd+Shift+N')
  })
})
