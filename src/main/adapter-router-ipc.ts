/**
 * The router's shell (T545 C4): starts the adapters' event sources and tells the renderer which row
 * each launched session is bound to.
 *
 * `adapter:identity-bound` streams every `identity.bound` (`{ harnuSessionId, nativeId, address }`),
 * which the sessions store uses to bind a `synthetic-<uuid>` row to its transcript when that
 * transcript lands. `adapter:identity-released` streams a binding main dropped (its row migrated or
 * its PTY exited), so the store stops serving it. `adapter:bindings` answers the live list for a
 * renderer that reloaded. The
 * channel names are provider-neutral already; the `claude:*` rename (ADR-0028 §11) does not touch
 * them.
 */
import { app, ipcMain, type BrowserWindow } from 'electron'
import { DEFAULT_SESSION_PROVIDER } from '../shared/session-id'
import {
  addReleaseSink,
  addRouterSink,
  adapterBindings,
  sessionAddress,
  startAdapterRouter
} from './adapter-router'
import { runFile } from './spawn-runner'

/** One `identity.bound`, as the renderer reads it. */
export interface IdentityBoundWire {
  harnuSessionId: string
  nativeId: string
  /** The address the session is known by from now on (the bare id for Claude). */
  address: string
}

export function registerAdapterRouter(getWindow: () => BrowserWindow | null): void {
  addRouterSink(({ provider, address, event }) => {
    if (event.type !== 'identity.bound') return
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    const wire: IdentityBoundWire = {
      harnuSessionId: event.harnuSessionId,
      nativeId: event.nativeId,
      address: address || sessionAddress(provider, event.nativeId)
    }
    win.webContents.send('adapter:identity-bound', wire)
  })
  addReleaseSink((harnuSessionId) => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send('adapter:identity-released', { harnuSessionId })
  })
  ipcMain.handle('adapter:bindings', (): IdentityBoundWire[] =>
    adapterBindings().map((b) => ({
      harnuSessionId: b.harnuSessionId,
      nativeId: b.nativeId,
      address: sessionAddress(b.provider, b.nativeId)
    }))
  )
  const log = {
    info: (m: string) => console.info(`[adapter] ${m}`),
    warn: (m: string) => console.warn(`[adapter] ${m}`),
    error: (m: string) => console.error(`[adapter] ${m}`)
  }
  void startAdapterRouter([DEFAULT_SESSION_PROVIDER], {
    dataDir: app.getPath('userData'),
    log,
    runFile: (file, args, opts) => runFile(file, args, opts)
  }).catch((err) => console.error('[adapter-router] start failed', err))
}
