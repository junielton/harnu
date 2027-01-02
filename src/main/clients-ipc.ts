/**
 * What the renderer learns about each client (T545 D2, D-2).
 *
 * `clients:list` answers a `ClientInfo` per client Harnu ships an adapter for, manifest included, from
 * what the registry has cached: no process runs. `clients:changed` is pushed when a probe changed that
 * list, so the renderer re-reads it. The renderer computes every gate with the shared
 * `capabilityGates()`, the same function the main process reads.
 */
import { ipcMain, type BrowserWindow } from 'electron'
import type { ClientInfo, ProviderId } from '../shared/agent-adapter'
import {
  clientDisabled,
  clientInfos,
  notifyClientsChanged,
  onClientsChanged,
  probeClientInstalled
} from './adapter-registry'
import { noteExperimentalClientsSaved, savedExperimentalClients } from './experimental-clients'
import { writeExperimentalClientsSetting } from './settings'

export { probeClientInstalled }

export type SetClientEnabledResult = { ok: true } | { ok: false; error: string }

/**
 * Turn an experimental client on or off for the next start (T545 D4, D-6): writes
 * `experimentalClients` in settings.json. Claude and unknown ids are refused and nothing is written.
 */
export async function setClientEnabled(
  requested: unknown,
  on: unknown
): Promise<SetClientEnabledResult> {
  if (typeof requested !== 'string' || typeof on !== 'boolean') {
    return { ok: false, error: 'BAD_ARGS' }
  }
  const provider: ProviderId = requested
  const info = clientInfos().find((c) => c.provider === provider)
  if (!info) return { ok: false, error: 'UNKNOWN_PROVIDER' }
  if (!info.experimental) return { ok: false, error: 'NOT_EXPERIMENTAL' }
  // BUG-43: the switch cannot promise a session there. Turning it off stays possible.
  if (on && info.unsupportedHere) return { ok: false, error: 'CLIENT_UNSUPPORTED_HERE' }
  const current = savedExperimentalClients()
  const next: ProviderId[] = on
    ? current.includes(provider)
      ? current
      : [...current, provider]
    : current.filter((p) => p !== provider)
  try {
    await writeExperimentalClientsSetting(next)
  } catch (err) {
    console.error('[clients] saving experimentalClients failed', err)
    return { ok: false, error: 'WRITE_FAILED' }
  }
  noteExperimentalClientsSaved(next)
  // T545 E4: undo what the client wrote outside Harnu's data (Antigravity's hook group), now.
  if (!on) await clientDisabled(provider)
  notifyClientsChanged()
  return { ok: true }
}

export function registerClientsIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('clients:list', (): ClientInfo[] => clientInfos())
  ipcMain.handle(
    'clients:setEnabled',
    (_e, args: { provider?: unknown; on?: unknown }): Promise<SetClientEnabledResult> =>
      setClientEnabled(args?.provider, args?.on)
  )
  ipcMain.handle('clients:probe', async (_e, args: { provider?: unknown }): Promise<void> => {
    const requested = args?.provider
    if (typeof requested === 'string') {
      await probeClientInstalled(requested).catch((err) =>
        console.warn('[clients] probe failed', err)
      )
    }
  })
  onClientsChanged(() => {
    const win = getWindow()
    if (!win || win.isDestroyed()) return
    win.webContents.send('clients:changed')
  })
}
