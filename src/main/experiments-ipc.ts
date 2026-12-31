/** The electron shell of `experiments.ts` (T1088): where the file lives, and the IPC. */

import { app, BrowserWindow, ipcMain } from 'electron'
import { join } from 'node:path'
import {
  experimentsState,
  initExperiments,
  onExperimentsState,
  setExperimentOn
} from './experiments'
import type { ExperimentsState } from '../shared/experiments'

export function registerExperiments(): void {
  initExperiments(join(app.getPath('userData'), 'experiments.json'))

  onExperimentsState((state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('experiments:changed', state)
    }
  })

  ipcMain.handle('experiments:get', (): ExperimentsState => experimentsState())
  ipcMain.handle('experiments:set', (_e, id: unknown, on: unknown): Promise<ExperimentsState> =>
    setExperimentOn(String(id), on as boolean)
  )
}
