/**
 * Env-bound shell of the digest import: the live deps of {@link ./mcp/digest-import}, the one
 * IPC channel the Memory pane drives it with, and the fill of empty memories the digest engine runs
 * at start. A run lives here, so closing the pane leaves it going; each change is pushed to the
 * windows as `memory:import:changed`.
 */

import { app, BrowserWindow, ipcMain } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { scanFolders } from './claude-reader'
import {
  importOlderSession,
  indexImported,
  memoryCheckout,
  postMemoryNotice,
  setFirstOpenPass
} from './memory-digest'
import { confine, type MemoryDenyCode } from './memory-ipc'
import {
  createDigestImporter,
  importFirstOpen,
  importSessions,
  type ImporterDeps,
  type ImportState
} from './mcp/digest-import'
import { isFolderDenied } from './mcp/permission-core'
import { parseRegistryEntry, sessionsRegistryDir } from './session-registry-watch'
import { sessionDigestSetting } from './session-digests'
import { normalizePath, readUserProjects } from './user-projects'

/** The pause between two sessions, so typing and painting get their turn. */
const TURN_MS = 10

export type MemoryImportAction = 'state' | 'scan' | 'start' | 'stop' | 'dismiss'

export type MemoryImportResult =
  { ok: true; checkout: string; state: ImportState } | { ok: false; code: MemoryDenyCode }

/** The sessions with a running `claude`: Harnu's own processes and the CLI's registry. */
async function liveIds(): Promise<ReadonlySet<string>> {
  const { liveSessionKeys } = await import('./pty')
  const out = new Set(liveSessionKeys())
  const dir = sessionsRegistryDir()
  for (const name of await fs.readdir(dir).catch((): string[] => [])) {
    const pid = Number(/^(\d+)\.json$/.exec(name)?.[1])
    if (!pid) continue
    try {
      process.kill(pid, 0)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') continue
    }
    const entry = parseRegistryEntry(await fs.readFile(join(dir, name), 'utf8').catch(() => ''))
    if (entry) out.add(entry.sessionId)
  }
  return out
}

/** The root of the checkout `folder` is in: the nearest folder that holds a `.git`. */
async function checkoutRoot(folder: string): Promise<string> {
  for (let dir = folder; dir !== dirname(dir); dir = dirname(dir)) {
    if (await fs.stat(join(dir, '.git')).catch(() => null)) return dir
  }
  return folder
}

/**
 * A folder the operator blocked for agents is never filled by itself; neither is one they hid (a
 * repository or a worktree), which is not listed. Read once, for one pass.
 */
async function leftOutFolders(): Promise<(folder: string) => Promise<boolean>> {
  const { projects, hiddenPaths } = await readUserProjects()
  const blocked = projects.filter((p) => p.agentDenied).map((p) => p.path)
  const hidden = new Set(hiddenPaths)
  return async (folder) => {
    const path = await normalizePath(folder)
    if (hidden.has(path) || hidden.has(await checkoutRoot(path))) return true
    return isFolderDenied(path, blocked, app.getPath('home'))
  }
}

export function registerMemoryImportHandlers(): void {
  const deps: ImporterDeps = {
    sessions: async () => importSessions(await scanFolders()),
    liveIds,
    setting: sessionDigestSetting,
    importSession: importOlderSession,
    indexImported,
    home: app.getPath('home'),
    now: () => Date.now(),
    turn: () => new Promise((resolve) => setTimeout(resolve, TURN_MS))
  }
  setFirstOpenPass(async (stopped) =>
    importFirstOpen({
      ...deps,
      home: app.getPath('home'),
      leftOut: await leftOutFolders(),
      stopped,
      notify: postMemoryNotice
    })
  )
  const importer = createDigestImporter(deps)
  importer.onChange((checkout, state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('memory:import:changed', { checkout, state })
    }
  })
  ipcMain.handle(
    'memory:import',
    async (
      _e,
      args: { folder: string; action: MemoryImportAction }
    ): Promise<MemoryImportResult> => {
      const at = await confine(args?.folder ?? '')
      if (!at.ok) return at
      const { folder } = at
      // A count and a run are long: they report through the change event, not this answer.
      if (args.action === 'scan') void importer.scan(folder)
      else if (args.action === 'start') void importer.start(folder)
      else if (args.action === 'stop') await importer.stop(folder)
      else if (args.action === 'dismiss') await importer.dismiss(folder)
      return {
        ok: true,
        checkout: await memoryCheckout(folder),
        state: await importer.state(folder)
      }
    }
  )
}
