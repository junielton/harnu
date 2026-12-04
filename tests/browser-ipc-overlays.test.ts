import { describe, expect, it, vi } from 'vitest'

/**
 * Tabs shell S-11 delta 4, item 3 (the verifier's H6): a tooltip's passive mark survives the trip to main. The renderer
 * marks a tooltip passive so the page that holds the keyboard is not frozen for it; if `browser:overlays` dropped the
 * mark, every tooltip would freeze the page being typed in again.
 */
const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: unknown, ...args: unknown[]) => void>(),
  setOverlays: vi.fn()
}))

vi.mock('electron', () => ({
  app: { on: vi.fn() },
  ipcMain: {
    on: (channel: string, fn: (e: unknown, ...args: unknown[]) => void) =>
      h.handlers.set(channel, fn),
    handle: vi.fn()
  }
}))
vi.mock('../src/main/browser/browser-service', () => ({
  bindBrowserWindow: vi.fn(),
  getPageService: () => ({ registerIpc: vi.fn() }),
  getBrowserHost: () => ({ setOverlays: h.setOverlays }),
  browserAccess: {},
  browserLeases: {},
  browserRegistry: {},
  closePaneFromOperator: vi.fn(),
  getOverlayBridge: () => ({ registerIpc: vi.fn() }),
  openOperatorPane: vi.fn()
}))

describe('browser:overlays keeps what each layer is', () => {
  it('a passive tooltip reaches main passive; a dialog and fullscreen stay as they are', async () => {
    const appContents = {}
    const win = { isDestroyed: () => false, webContents: appContents }
    const { registerBrowserIpc } = await import('../src/main/browser/browser-ipc')
    registerBrowserIpc(() => win as never)
    const send = h.handlers.get('browser:overlays')!
    send({ sender: appContents }, [
      { x: 10, y: 20, width: 120, height: 24, passive: true },
      { x: 0, y: 0, width: 300, height: 200 },
      { x: 5, y: 5, width: 1, height: 1, passive: 'yes' },
      'fullscreen'
    ])
    expect(h.setOverlays).toHaveBeenCalledWith([
      { x: 10, y: 20, width: 120, height: 24, passive: true },
      { x: 0, y: 0, width: 300, height: 200 },
      { x: 5, y: 5, width: 1, height: 1 },
      'fullscreen'
    ])
  })
})
