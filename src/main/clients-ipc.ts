/**
 * What the renderer learns about each client (T545 D2, D-2).
 *
 * `clients:list` answers a `ClientInfo` per client Harnu ships an adapter for, manifest included, from
 * what the registry has cached: no process runs. `clients:changed` is pushed when a probe changed that
 * list, so the renderer re-reads it. The renderer computes every gate with the shared
 * `capabilityGates()`, the same function the main process reads.
 */
import { ipcMain, type BrowserWindow } from 'electron'
import type { ClientInfo } from '../shared/agent-adapter'
import { clientInfos, onClientsChanged } from './adapter-registry'

export function registerClientsIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('clients:list', (): ClientInfo[] => clientInfos())
  onClientsChanged(() => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send('clients:changed')
  })
}
