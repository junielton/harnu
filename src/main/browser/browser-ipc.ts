/**
 * Browser pane IPC (T564 U1): the renderer's door onto the view host. The renderer owns geometry and chrome,
 * never page content (spec §2.1): it reports the pane host's rect and the overlay layers, and asks main to
 * navigate, close, pause or disconnect. Every payload is validated here, because an IPC argument is untrusted
 * input however friendly its sender.
 *
 * Electron-bound glue (ipcMain); the decisions live in `view-host`, `access`, `nav-policy` and `bounds`.
 */
import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { PAUSE_MS } from './access'
import { checkTopLevelNavigation } from './nav-policy'
import {
  bindBrowserWindow,
  browserAccess,
  browserLeases,
  browserRegistry,
  activateTabFromOperator,
  closePaneFromOperator,
  closeTabFromOperator,
  duplicateTabFromOperator,
  getBrowserHost,
  getOverlayBridge,
  getPageService,
  moveTabFromOperator,
  openOperatorPane,
  openPageFromOperator,
  openTabFromOperator,
  startRecentFor,
  startServersFor
} from './browser-service'
import { isTabId } from '../../shared/browser-tabs'
import type { EmulateArgs } from '../../shared/browser-emulation'
import type { BrowserOverlayRect, BrowserRect } from './state-types'
import type { NavigateTarget } from './verbs-core'

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

function isPaneId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 80
}

function toRect(v: unknown): BrowserRect | null {
  if (!isRecord(v)) return null
  const { x, y, width, height } = v
  if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  return { x: x as number, y: y as number, width: width as number, height: height as number }
}

function toOverlay(v: unknown): BrowserOverlayRect | null {
  if (v === 'fullscreen') return 'fullscreen'
  const rect = toRect(v)
  return rect && isRecord(v) && v.passive === true ? { ...rect, passive: true } : rect
}

export function registerBrowserIpc(getWindow: () => BrowserWindow | null): void {
  bindBrowserWindow(getWindow)
  getPageService().registerIpc()
  const host = (): ReturnType<typeof getBrowserHost> => getBrowserHost()

  // Every app-side `browser:*` channel is accepted ONLY from the app window's own webContents. A guest page
  // runs in a different webContents (and has no preload API anyway), so even a compromised page cannot drive
  // these. The guest's own channels (overlay, page API) arrive in later units and will be accepted only from a
  // webContents the registry holds; this unit's guest preload registers none.
  const fromApp = (e: IpcMainEvent | IpcMainInvokeEvent): boolean => {
    const win = getWindow()
    return win !== null && !win.isDestroyed() && e.sender === win.webContents
  }
  const onApp = (channel: string, fn: (...args: unknown[]) => void): void => {
    ipcMain.on(channel, (e, ...args) => {
      if (fromApp(e)) fn(...args)
    })
  }
  const handleApp = <T>(channel: string, fn: (...args: unknown[]) => T): void => {
    ipcMain.handle(channel, (e, ...args) => {
      // A call from anywhere else is refused outright (the caller's promise rejects).
      if (!fromApp(e)) throw new Error(`${channel}: refused, not sent by the app window`)
      return fn(...args)
    })
  }

  // Point-and-comment (T573): the guest's private channels and the composer's app channels.
  getOverlayBridge().registerIpc({ onApp, handleApp })

  // The operator opened a pane (the strip `+` menu's Browser). `folder` is the stack's worktree path.
  handleApp('browser:open', (payload: unknown) => {
    if (!isRecord(payload) || typeof payload.folder !== 'string' || payload.folder.length === 0) {
      return { ok: false as const, error: 'BAD_ARGS' }
    }
    const url =
      typeof payload.url === 'string' && payload.url.length > 0 ? payload.url : 'about:blank'
    const verdict = checkTopLevelNavigation(url, 'operator')
    if (!verdict.ok) return { ok: false as const, error: verdict.code }
    try {
      return { ok: true as const, ...openOperatorPane({ folder: payload.folder, url }) }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // The operator opened an `.html` artifact (artifacts S-3): rendered, in a live panel.
  handleApp('browser:openPage', (payload: unknown) => {
    if (!isRecord(payload) || typeof payload.folder !== 'string' || !payload.folder) {
      return { ok: false as const, error: 'BAD_ARGS' }
    }
    if (typeof payload.path !== 'string' || !payload.path) {
      return { ok: false as const, error: 'BAD_ARGS' }
    }
    return openPageFromOperator({ folder: payload.folder, file: payload.path })
  })

  // Browser tabs (browser-tabs S-2): the operator's tab operations. Every id is checked here, and the refusals come
  // back as `{ ok: false, error }`: `TAB_LIMIT`, `TAB_NOT_FOUND`, `PANE_NOT_FOUND`, `PANE_LIMIT`, `BAD_ARGS`.
  const tabArgs = (payload: unknown): { paneId: string; tabId: string } | null =>
    isRecord(payload) && isPaneId(payload.paneId) && isTabId(payload.tabId)
      ? { paneId: payload.paneId, tabId: payload.tabId }
      : null
  handleApp('browser:tab:new', (payload: unknown) => {
    if (!isRecord(payload) || !isPaneId(payload.paneId))
      return { ok: false as const, error: 'BAD_ARGS' }
    const start = payload.hostView === 'start'
    let url: string | undefined
    if (!start && typeof payload.url === 'string' && payload.url.length > 0) {
      const verdict = checkTopLevelNavigation(payload.url, 'operator')
      if (!verdict.ok) return { ok: false as const, error: 'BAD_ARGS' }
      url = verdict.url
    }
    if (payload.afterTabId !== undefined && !isTabId(payload.afterTabId)) {
      return { ok: false as const, error: 'BAD_ARGS' }
    }
    return openTabFromOperator(payload.paneId, {
      ...(url !== undefined ? { url } : {}),
      hostView: start ? 'start' : 'page',
      ...(typeof payload.afterTabId === 'string' ? { afterTabId: payload.afterTabId } : {}),
      background: payload.background === true
    })
  })
  handleApp('browser:tab:close', (payload: unknown) => {
    const a = tabArgs(payload)
    return a ? closeTabFromOperator(a.paneId, a.tabId) : { ok: false as const, error: 'BAD_ARGS' }
  })
  handleApp('browser:tab:activate', (payload: unknown) => {
    const a = tabArgs(payload)
    return { ok: a ? activateTabFromOperator(a.paneId, a.tabId) : false }
  })
  handleApp('browser:tab:duplicate', (payload: unknown) => {
    const a = tabArgs(payload)
    return a
      ? duplicateTabFromOperator(a.paneId, a.tabId)
      : { ok: false as const, error: 'BAD_ARGS' }
  })
  handleApp('browser:tab:move-to-pane', (payload: unknown) => {
    const a = tabArgs(payload)
    return a ? moveTabFromOperator(a.paneId, a.tabId) : { ok: false as const, error: 'BAD_ARGS' }
  })
  handleApp('browser:tab:reload', async (payload: unknown) => {
    const a = tabArgs(payload)
    return { ok: a ? await host().reloadTab(a.paneId, a.tabId) : false }
  })
  // The operator focused a pane's header or address bar (S-4): stamp it as the last used one. A focus event of the
  // page itself is caught in main (`view-host.ts`).
  handleApp('browser:pane:focused', (paneId: unknown) => ({
    ok: isPaneId(paneId) ? host().markFocused(paneId) : false
  }))
  // "Reload when it is up" (S-3): `on` starts the TCP poll of an error tab's local origin, `false` cancels it.
  handleApp('browser:tab:reload-when-up', (payload: unknown) => {
    const a = tabArgs(payload)
    const on = isRecord(payload) && typeof payload.on === 'boolean' ? payload.on : null
    return { ok: a && on !== null ? host().reloadWhenUp(a.paneId, a.tabId, on) : false }
  })

  // The start page (S-5): the folder's running servers and its recent sites. A bad folder reads as empty.
  handleApp('browser:start:servers', async (folder: unknown) => {
    if (typeof folder !== 'string' || folder.length === 0) return []
    try {
      return await startServersFor(folder)
    } catch {
      return []
    }
  })
  handleApp('browser:start:recent', async (folder: unknown) => {
    if (typeof folder !== 'string' || folder.length === 0) return []
    try {
      return await startRecentFor(folder)
    } catch {
      return []
    }
  })

  // Geometry and overlays are fire-and-forget: they ride animation frames.
  onApp('browser:bounds', (payload: unknown) => {
    if (!isRecord(payload) || !isPaneId(payload.paneId)) return
    const rect = toRect(payload.rect)
    if (!rect) return
    host().applyBounds(payload.paneId, rect, payload.visible === true)
  })
  onApp('browser:overlays', (payload: unknown) => {
    if (!Array.isArray(payload)) return
    const overlays = payload.map(toOverlay).filter((o): o is BrowserOverlayRect => o !== null)
    host().setOverlays(overlays)
  })
  onApp('browser:drag', (active: unknown, settle: unknown) =>
    host().setDragActive(active === true, settle === true)
  )
  onApp('browser:freezePainted', (paneId: unknown) => {
    if (isPaneId(paneId)) host().freezePainted(paneId)
  })
  onApp('browser:setChords', (chords: unknown) => {
    if (Array.isArray(chords))
      host().setBoundChords(chords.filter((c): c is string => typeof c === 'string'))
  })

  handleApp('browser:navigate', (payload: unknown) => {
    if (!isRecord(payload) || !isPaneId(payload.paneId)) return { ok: false as const, scheme: '' }
    let target: NavigateTarget
    if (typeof payload.url === 'string') target = { url: payload.url }
    else if (
      payload.action === 'back' ||
      payload.action === 'forward' ||
      payload.action === 'reload' ||
      payload.action === 'stop'
    ) {
      target = { action: payload.action }
    } else return { ok: false as const, scheme: '' }
    return host().operatorNavigate(payload.paneId, target)
  })

  // "Paused to save memory — click to reload" (T574, spec §10.1): the operator brings a discarded pane back.
  handleApp('browser:revive', async (paneId: unknown) => {
    if (!isPaneId(paneId)) return false
    return host().revive(paneId)
  })
  handleApp('browser:state', (paneId: unknown) => (isPaneId(paneId) ? host().state(paneId) : null))
  handleApp('browser:destroy', (paneId: unknown) => {
    if (isPaneId(paneId)) closePaneFromOperator(paneId)
    return true
  })
  // The renderer needs the keyboard (a forwarded chord focused the address bar while the guest had the focus).
  // `false` while Harnu is in the background: the app takes the keyboard when the operator returns (BUG-3).
  handleApp('browser:focusApp', () => host().focusApp())
  // A strip menu opened with the mouse asks which page had the keyboard, and gives it back on Esc (tabs shell S-10).
  handleApp('browser:keyboardAtClick', () => host().keyboardAtLastClick())
  // A page takes the keyboard: F6 walked into its group (S-11, AC-42), or a closing menu gives it back (S-10). Without
  // a tab id, the pane's active tab.
  handleApp('browser:focusPage', (payload: unknown) =>
    isRecord(payload) &&
    isPaneId(payload.paneId) &&
    (payload.tabId === undefined || isTabId(payload.tabId))
      ? host().focusPage(payload.paneId, payload.tabId as string | undefined)
      : false
  )
  handleApp('browser:devtools', (paneId: unknown) => {
    if (isPaneId(paneId)) host().openDevTools(paneId)
    return true
  })
  handleApp('browser:dismissFlag', (paneId: unknown) => {
    if (isPaneId(paneId)) host().dismissFlag(paneId)
    return true
  })
  handleApp('browser:dismissNotice', (paneId: unknown) => {
    if (isPaneId(paneId)) host().dismissNotice(paneId)
    return true
  })

  // The operator's per-pane "Allow network" switch for a page pane (spec §4.3, Q3). Operator only: this is an IPC
  // from the app window; no MCP verb reaches it.
  ipcMain.handle('browser:setAllowNetwork', (e, payload: unknown) => {
    // App channel: only the app window may flip it, never a guest page (which has no preload path to it anyway).
    if (e.sender !== getWindow()?.webContents) return false
    if (!isRecord(payload) || !isPaneId(payload.paneId) || typeof payload.allow !== 'boolean') {
      return false
    }
    return host().setAllowNetwork(payload.paneId, payload.allow)
  })

  // The operator's decisions about the agent (spec §7.4). Disconnect is permanent: no handler reconnects.
  handleApp('browser:disconnect', (paneId: unknown) => {
    if (!isPaneId(paneId) || !browserRegistry.get(paneId)) return false
    browserAccess.disconnect(paneId)
    // Disconnect ends the agent's lease on the pane for good (spec §7.1).
    browserLeases.revoke(paneId)
    // A disconnected pane records nothing more (spec §6.2): end any network capture the agent had running.
    host().stopCapture(paneId, 'disconnected')
    getOverlayBridge().onDisconnected(paneId)
    host().refresh(paneId)
    return true
  })
  handleApp('browser:pause', (paneId: unknown) => {
    if (!isPaneId(paneId) || !browserRegistry.get(paneId) || browserAccess.isDisconnected(paneId)) {
      return null
    }
    const until = browserAccess.pause(paneId, PAUSE_MS)
    host().refresh(paneId)
    return until
  })
  handleApp('browser:resume', (paneId: unknown) => {
    if (!isPaneId(paneId) || !browserRegistry.get(paneId)) return false
    browserAccess.resume(paneId)
    host().refresh(paneId)
    return true
  })

  // T572 U5: the operator's own zoom (header buttons; the chords arrive here through the renderer's dispatcher).
  handleApp('browser:zoom', (payload: unknown) => {
    if (!isRecord(payload) || !isPaneId(payload.paneId)) return null
    const a = payload.action
    if (a !== 'in' && a !== 'out' && a !== 'reset') return null
    return host().operatorZoom(payload.paneId, a)
  })
  // The device picker: same argument shape as `browser_emulate`, judged by the same pure rules. The operator is
  // the human, so no gate; a malformed patch is still refused.
  handleApp('browser:emulate', async (payload: unknown) => {
    if (!isRecord(payload) || !isPaneId(payload.paneId) || !isRecord(payload.patch)) {
      return { ok: false as const, detail: 'BAD_ARGS' }
    }
    return host().operatorEmulate(payload.paneId, payload.patch as EmulateArgs)
  })
  // The "Save to .harnu/out/downloads/?" prompt (Q16).
  handleApp('browser:downloadDecision', (payload: unknown) => {
    if (!isRecord(payload) || !isPaneId(payload.paneId)) return false
    host().answerDownload(payload.paneId, payload.allow === true)
    return true
  })
}

/**
 * Release every browser pane. Called from `index.ts`'s `before-quit` teardown, BELOW the quit guard's
 * early return — never a listener of its own: Electron runs every `before-quit` listener even after one
 * calls `preventDefault()`, so a separate listener would destroy the panes when the operator cancels
 * the "agents are still working" confirm (T579).
 */
export function closeBrowserIpc(): void {
  getBrowserHost().destroyAll()
}
