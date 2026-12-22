import { autoUpdater } from 'electron-updater'
import { ipcMain } from 'electron'
import type { BrowserWindow } from 'electron'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { judgeUpdateAttempt, type MacUpdateContext, type UpdateAttempt } from './updater-policy'
import { startUpdaterFlow, type NativeUpdaterLike, type UpdaterFlow } from './updater-flow'
import { detectMacUpdateContext } from './updater-mac'
import { bypassQuitConfirm, confirmRestart } from './quit-confirm'
import type { QuitFlow } from './pty-host/quit'

/**
 * Module-level guard preventing `ipcMain.handle('updater:install', ...)`
 * from being registered twice when `registerUpdater()` is invoked more
 * than once (e.g. during dev HMR of the main process). `ipcMain.handle`
 * throws on duplicate channel registration, so a simple boolean flag
 * keeps the handler installed exactly once for the lifetime of the
 * process.
 */
let installHandlerRegistered = false

/** The running flow, once started. "Restart now" reads the version it is about to install. */
let flow: UpdaterFlow | null = null

const ATTEMPT_FILE = 'update-attempt.json'

// eslint-disable-next-line @typescript-eslint/no-require-imports -- main-only, see registerUpdater
const electronApp = (): Electron.App => require('electron').app

function attemptPath(): string {
  return path.join(electronApp().getPath('userData'), ATTEMPT_FILE)
}

/**
 * Initialize electron-updater. Checks GitHub Releases for newer versions 5 seconds after app
 * ready, then once per hour, and notifies the renderer via `updater:*` IPC events. The flow
 * itself (silent, manual or automatic macOS) lives in `updater-flow.ts`:
 *
 * - **Linux AppImage**: downloads silently, then the sticky "Update ready" toast with
 *   "Restart now" (`updater:install`). The `.deb` is owned by apt; electron-updater detects the
 *   running format and reports no update for it (see `findings/06-electron-packaging.md` §8).
 * - **macOS, Developer ID signed, on a writable volume**: the same, except that "Update ready"
 *   waits for Squirrel.Mac to accept the update's signature. Harnu reads its own signature at
 *   startup (`updater-mac.ts`) before choosing.
 * - **Manual** — Windows (unsigned), an ad-hoc Mac build, a Mac app on a read-only volume or in
 *   App Translocation, and the first run after a macOS install that did not happen: nothing is
 *   downloaded, and `updater:manualAvailable` carries the release page for a "Download update"
 *   toast.
 *
 * The `updater:install` IPC handler is registered regardless of `isPackaged`
 * so dev sessions can exercise the toast plumbing end-to-end (the handler
 * will just no-op because `autoUpdater` has nothing to install in dev — no
 * pending download was ever staged).
 */
export function registerUpdater(
  getWindow: () => BrowserWindow | null,
  quitFlow: Pick<QuitFlow, 'installUpdate'>
): void {
  if (!installHandlerRegistered) {
    // "Restart now". It asks first, like quitting, when an agent is working or a file has unsaved
    // changes (`confirmRestart`); on a no it installs nothing and returns false, so the renderer
    // keeps the "Update ready" toast (the update still installs at the next quit).
    ipcMain.handle('updater:install', async (): Promise<boolean> => {
      const yes = await confirmRestart(getWindow)
      if (!yes) return false
      const target = flow?.installTarget() ?? null
      if (target) writeAttempt({ version: target })
      // Asked already: the quit that follows must not ask again.
      bypassQuitConfirm('update-install')
      // The shutdown runs first with every PTY live; then the install, then a quit even if it failed to start one.
      await quitFlow.installUpdate(() => autoUpdater.quitAndInstall())
      return true
    })
    installHandlerRegistered = true
  }

  // Use require() rather than `import { app }` so the preload's typecheck
  // pass (tsc -p tsconfig.node.json) does not pull the electron-updater
  // type graph into the preload bundle — electron-updater is main-process
  // only and resolves at runtime.
  const app = electronApp()
  if (!app.isPackaged) return

  const send = (channel: string, payload?: unknown): void => {
    getWindow()?.webContents.send(channel, payload)
  }

  const start = (mac?: MacUpdateContext, failedAttempt?: string | null): void => {
    // electron-updater builds its AppUpdater lazily on first `autoUpdater` access and VALIDATES
    // app.version as strict semver in the constructor; an invalid version throws synchronously.
    // Guard the whole setup so a misconfigured updater degrades to "no auto-update" instead of
    // destabilising boot.
    try {
      flow = startUpdaterFlow({
        platform: process.platform,
        updater: autoUpdater,
        nativeUpdater:
          process.platform === 'darwin'
            ? // eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
              (require('electron').autoUpdater as NativeUpdaterLike)
            : null,
        mac,
        failedAttempt,
        send,
        log: (message) => console.warn(message),
        timers: {
          setTimeout: (fn, ms) => setTimeout(fn, ms),
          setInterval: (fn, ms) => setInterval(fn, ms),
          clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout)
        }
      })
    } catch (err) {
      console.warn('[updater] disabled — init failed:', String(err))
    }
  }

  if (process.platform !== 'darwin') {
    start()
    return
  }

  // macOS: settle the last "Restart now" and read the signature before the first check.
  const failedAttempt = settleAttempt(app.getVersion())
  void detectMacUpdateContext(app.getPath('exe')).then((mac) => start(mac, failedAttempt))
}

/**
 * Judge and delete `<userData>/update-attempt.json`. Squirrel.Mac installs after Harnu quits, so
 * a failed install is only visible as "still on the old version": then this run uses the manual
 * flow and shows the failure toast, and the run after it, with the file gone, is automatic again.
 */
function settleAttempt(currentVersion: string): string | null {
  let raw: unknown = null
  try {
    raw = JSON.parse(readFileSync(attemptPath(), 'utf8'))
  } catch {
    return null // no attempt (or unreadable, which is the same)
  }
  try {
    unlinkSync(attemptPath())
  } catch (err) {
    console.warn('[updater] could not delete the update attempt file:', String(err))
  }
  const judged = judgeUpdateAttempt(currentVersion, raw)
  return judged.outcome === 'failed' ? judged.version : null
}

function writeAttempt(attempt: UpdateAttempt): void {
  try {
    writeFileSync(attemptPath(), JSON.stringify(attempt), 'utf8')
  } catch (err) {
    console.warn('[updater] could not record the update attempt:', String(err))
  }
}
