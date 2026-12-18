/**
 * The updater's event wiring, free of `electron` imports so it is unit-tested with fake
 * updaters and fake timers (`tests/updater-flow.test.ts`). `updater.ts` is the electron shell:
 * it reads the macOS context and the attempt file, then hands the real `autoUpdater`s here.
 *
 * Three flows, chosen once at startup (`usesManualUpdateFlow`):
 *
 * - **Silent (Linux AppImage).** Unchanged: electron-updater downloads by itself, its
 *   `update-downloaded` becomes `updater:downloaded`, and `checkForUpdatesAndNotify` runs at 5 s
 *   and then hourly.
 * - **Manual (Windows; macOS ad-hoc, read-only location, or right after a failed install).**
 *   Nothing is downloaded; `update-available` also sends `updater:manualAvailable` with the
 *   release page, plus `moveToApplications` for a signed Mac app whose only problem is where it
 *   runs from.
 * - **Automatic macOS (Developer ID signed, writable).** electron-updater downloads the zip and
 *   hands it to Squirrel.Mac, which checks the signature. "Update ready" waits for ELECTRON's
 *   `autoUpdater` (`nativeUpdater`) to report `update-downloaded`: electron-updater emits its own
 *   event before Squirrel.Mac has checked anything. Once ready, the hourly check stops (each one
 *   would hand the same file to Squirrel.Mac again). A failure after an update was found in the
 *   same check sends `updater:error` with the version and its release page, once per version.
 */
import {
  macFailureToShow,
  releaseUrlFor,
  shouldAdviseMoveToApplications,
  shouldSurfaceUpdaterError,
  usesManualUpdateFlow,
  type MacUpdateContext
} from './updater-policy'

type Listener = (...args: never[]) => void

/** The part of electron-updater's `AppUpdater` the flow uses. */
export interface UpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  on(event: string, listener: Listener): unknown
  checkForUpdates(): Promise<{ downloadPromise?: Promise<unknown> | null } | null>
  checkForUpdatesAndNotify(): Promise<unknown>
}

/** The part of Electron's own `autoUpdater` (Squirrel.Mac) the flow listens to. */
export interface NativeUpdaterLike {
  on(event: string, listener: Listener): unknown
}

export interface UpdaterTimers {
  setTimeout(fn: () => void, ms: number): unknown
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

export interface UpdaterFlowDeps {
  platform: NodeJS.Platform
  updater: UpdaterLike
  /** Electron's `autoUpdater`. Only read on macOS. */
  nativeUpdater?: NativeUpdaterLike | null
  /** What `updater-mac.ts` found. Only read on macOS; missing means manual. */
  mac?: MacUpdateContext
  /**
   * The version the last "Restart now" tried to install, when this run is still older than it
   * (`judgeUpdateAttempt` said `failed`). Forces the manual flow for this run, with the failure toast.
   */
  failedAttempt?: string | null
  send(channel: string, payload?: unknown): void
  log(message: string): void
  timers: UpdaterTimers
}

export type UpdaterFlowKind = 'silent' | 'manual' | 'mac-auto'

export interface UpdaterFlow {
  kind: UpdaterFlowKind
  /**
   * The version "Restart now" is about to install, for the attempt file. Only the automatic
   * macOS flow, and only once Squirrel.Mac reported the update; null otherwise.
   */
  installTarget(): string | null
}

export const FIRST_CHECK_DELAY_MS = 5000
export const CHECK_INTERVAL_MS = 60 * 60 * 1000

function versionOf(info: unknown): string | null {
  if (!info || typeof info !== 'object') return null
  const v = (info as { version?: unknown }).version
  return typeof v === 'string' && v ? v : null
}

export function startUpdaterFlow(deps: UpdaterFlowDeps): UpdaterFlow {
  const { platform, updater, log } = deps
  const failedAttempt = platform === 'darwin' ? (deps.failedAttempt ?? null) : null
  const manual = failedAttempt !== null || usesManualUpdateFlow(platform, deps.mac)
  const macAuto = platform === 'darwin' && !manual && !!deps.nativeUpdater

  if (platform === 'darwin' && !manual && !deps.nativeUpdater) {
    // Cannot happen with the real wiring; without Squirrel.Mac's events, fall back to manual.
    log('[updater] no native updater on macOS, using the manual flow')
  }
  const kind: UpdaterFlowKind = macAuto
    ? 'mac-auto'
    : manual || platform === 'darwin'
      ? 'manual'
      : 'silent'

  updater.autoDownload = kind !== 'manual'
  updater.autoInstallOnAppQuit = kind !== 'manual'

  return kind === 'mac-auto' ? startMacAuto(deps) : startClassic(deps, kind, failedAttempt)
}

/** The silent Linux flow and the manual flow: today's behaviour, event for event. */
function startClassic(
  deps: UpdaterFlowDeps,
  kind: UpdaterFlowKind,
  failedAttempt: string | null
): UpdaterFlow {
  const { platform, updater, send, log, timers } = deps
  const manual = kind === 'manual'
  const moveToApplications = shouldAdviseMoveToApplications(platform, deps.mac)
  // Gates error surfacing: a failure BEFORE any `update-available` is a benign background-check
  // failure (first-run 404, offline); a failure AFTER is a download/install error.
  let updateWasAvailable = false

  updater.on('update-available', ((info: unknown) => {
    updateWasAvailable = true
    send('updater:available', info)
    if (!manual) return
    const version = versionOf(info) ?? ''
    // The failure toast already offers this version's download: do not stack a second toast.
    if (failedAttempt !== null && version === failedAttempt) return
    send('updater:manualAvailable', {
      version,
      releaseUrl: releaseUrlFor(version),
      ...(moveToApplications ? { moveToApplications: true } : {})
    })
  }) as Listener)
  updater.on('update-not-available', (() => send('updater:none')) as Listener)
  updater.on('download-progress', ((p: unknown) => send('updater:progress', p)) as Listener)
  updater.on('update-downloaded', ((info: unknown) => send('updater:downloaded', info)) as Listener)
  updater.on('error', ((err: unknown) => {
    if (shouldSurfaceUpdaterError(updateWasAvailable)) {
      send('updater:error', { message: String(err) })
    } else {
      log(`[updater] background check failed (suppressed): ${String(err)}`)
    }
  }) as Listener)

  // `checkForUpdatesAndNotify` shows the OS "update available" notification when a download
  // finishes (silent flow only; with autoDownload off it shows nothing). Errors are swallowed
  // here; the `error` event above is what the UI consumes.
  const check = (): void => {
    updater.checkForUpdatesAndNotify().catch(() => {})
  }
  timers.setTimeout(() => {
    if (failedAttempt !== null) {
      send('updater:error', {
        message: `the update to ${failedAttempt} was not installed`,
        version: failedAttempt,
        releaseUrl: releaseUrlFor(failedAttempt)
      })
    }
    check()
  }, FIRST_CHECK_DELAY_MS)
  timers.setInterval(check, CHECK_INTERVAL_MS)
  return { kind, installTarget: () => null }
}

/** The automatic macOS flow (Decisions 3 and 4 of docs/specs/2026-12-17-mac-auto-update). */
function startMacAuto(deps: UpdaterFlowDeps): UpdaterFlow {
  const { updater, send, log, timers } = deps
  const nativeUpdater = deps.nativeUpdater as NativeUpdaterLike

  let foundVersion: string | null = null
  const shownVersions: string[] = []
  /** electron-updater's `UpdateInfo` for the zip it handed to Squirrel.Mac. */
  let downloadedInfo: unknown = null
  let readyVersion: string | null = null
  let interval: unknown = null

  updater.on('update-available', ((info: unknown) => {
    foundVersion = versionOf(info)
    send('updater:available', info)
  }) as Listener)
  updater.on('update-not-available', (() => send('updater:none')) as Listener)
  updater.on('download-progress', ((p: unknown) => send('updater:progress', p)) as Listener)
  // Not "ready" yet: Squirrel.Mac has not checked the signature.
  updater.on('update-downloaded', ((info: unknown) => {
    downloadedInfo = info
  }) as Listener)
  nativeUpdater.on('update-downloaded', (() => {
    if (readyVersion !== null) return
    const version = versionOf(downloadedInfo) ?? foundVersion
    if (!version) {
      log('[updater] Squirrel.Mac reported an update, but its version is unknown')
      return
    }
    readyVersion = version
    if (interval !== null) timers.clearInterval(interval)
    interval = null
    send('updater:downloaded', downloadedInfo ?? { version })
  }) as Listener)
  // MacUpdater re-emits Squirrel.Mac's errors here too.
  updater.on('error', ((err: unknown) => {
    const version = macFailureToShow({ foundVersion, shownVersions })
    if (version === null) {
      log(`[updater] update check failed (not shown): ${String(err)}`)
      return
    }
    shownVersions.push(version)
    log(`[updater] update to ${version} failed: ${String(err)}`)
    send('updater:error', {
      message: String(err),
      version,
      releaseUrl: releaseUrlFor(version)
    })
  }) as Listener)

  // `checkForUpdates`, never `checkForUpdatesAndNotify`: the latter shows a system notification
  // as soon as the zip is on disk, before Squirrel.Mac has checked the signature.
  const check = (): void => {
    if (readyVersion !== null) return
    foundVersion = null // per-check state: a later offline check must not show a failure
    updater
      .checkForUpdates()
      .then((result) => {
        result?.downloadPromise?.catch((err: unknown) => {
          log(`[updater] download failed: ${String(err)}`)
        })
      })
      .catch(() => {})
  }
  timers.setTimeout(check, FIRST_CHECK_DELAY_MS)
  interval = timers.setInterval(check, CHECK_INTERVAL_MS)
  return { kind: 'mac-auto', installTarget: () => readyVersion }
}
