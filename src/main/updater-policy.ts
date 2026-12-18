/**
 * Pure policy for the auto-updater (no electron imports — unit-testable).
 *
 * electron-updater fires an `error` event for benign background-check
 * failures: a first-run 404 on `releases.atom` (the GitHub repo is private or
 * has no published release yet), or a plain offline check. None of these are
 * actionable by the user, so surfacing them as a red "Update failed" toast
 * (dumping raw HTTP headers) is noise — exactly what bit us on the first
 * packaged launch.
 *
 * Rule: surface an updater error ONLY once an update was actually found
 * available — i.e. a download/install-phase failure the user is waiting on.
 * Errors raised before any `update-available` event are check-phase failures
 * and get logged-and-dropped in the main process.
 */
export function shouldSurfaceUpdaterError(updateWasAvailable: boolean): boolean {
  return updateWasAvailable
}

/**
 * GitHub owner/repo electron-updater publishes to and checks against —
 * sourced from `electron-builder.yml`'s `publish:` block.
 */
// Keep in sync with `publish.owner` / `publish.repo` in electron-builder.yml.
export const UPDATER_OWNER = 'junielton'
export const UPDATER_REPO = 'harnu'

/**
 * What Harnu learned about its own macOS install at startup (`updater-mac.ts`).
 * `developerIdSigned`: the running app carries a Developer ID signature with a team, so
 * Squirrel.Mac accepts a newer build signed by the same team. `readOnly`: the app runs from a
 * read-only volume (a mounted dmg) or from App Translocation, where Squirrel.Mac refuses to
 * install, but only after the whole download.
 */
export interface MacUpdateContext {
  developerIdSigned: boolean
  readOnly: boolean
}

/**
 * Which platforms take the manual "Update available" toast instead of the silent
 * download-and-restart flow.
 *
 * - Windows: always manual. The build is unsigned, and Squirrel.Windows refuses to apply an
 *   unsigned update silently.
 * - macOS: automatic only for a Developer ID signed app on a writable volume. An ad-hoc build
 *   (`npm run build:mac` with no certificate, 0.3.49 and older) has a designated requirement
 *   that pins its exact hash, so no newer build can ever satisfy it. A missing `mac` (the probe
 *   has not answered, or failed) means manual.
 * - Linux: the AppImage keeps the silent flow; the `.deb` is managed by apt and electron-updater
 *   reports no update for it.
 */
export function usesManualUpdateFlow(platform: NodeJS.Platform, mac?: MacUpdateContext): boolean {
  if (platform === 'win32') return true
  if (platform === 'darwin') return !mac || !mac.developerIdSigned || mac.readOnly
  return false
}

/**
 * Should the manual toast also say to move Harnu to the Applications folder? Only for a signed
 * build whose one problem is its location: moving an ad-hoc build would not let it update.
 */
export function shouldAdviseMoveToApplications(
  platform: NodeJS.Platform,
  mac?: MacUpdateContext
): boolean {
  return platform === 'darwin' && !!mac && mac.developerIdSigned && mac.readOnly
}

/**
 * Read the output of `codesign -dv --verbose=2 <app>` (it prints to stderr). A Developer ID
 * signature has an `Authority=Developer ID Application:` line and a real `TeamIdentifier`. An
 * ad-hoc signature has `Signature=adhoc` and `TeamIdentifier=not set`. Anything else, including
 * empty or garbled output, is not signed.
 */
export function parseMacSignature(output: string): boolean {
  if (!/^Authority=Developer ID Application:/m.test(output)) return false
  const team = /^TeamIdentifier=(.*)$/m.exec(output)?.[1]?.trim()
  return !!team && team !== 'not set'
}

/**
 * Is the app's location read-only for Squirrel.Mac? Only `EROFS` from
 * `fs.access(<folder holding the .app>, W_OK)` counts: `EACCES` / `EPERM` (no rights to a
 * writable folder) must keep the automatic flow, since Squirrel.Mac asks for an administrator's
 * password there. A path under `/AppTranslocation/` is read-only too: macOS runs a downloaded app
 * from there until it is moved to Applications.
 */
export function isReadOnlyLocation(appPath: string, accessErrorCode: string | null): boolean {
  return accessErrorCode === 'EROFS' || appPath.includes('/AppTranslocation/')
}

/**
 * The `.app` bundle that holds an executable path (`app.getPath('exe')`), e.g.
 * `/Applications/Harnu.app/Contents/MacOS/Harnu` -> `/Applications/Harnu.app`. Null when the
 * path is not inside a bundle.
 */
export function appBundlePath(exePath: string): string | null {
  const marker = '.app/Contents/MacOS/'
  const at = exePath.lastIndexOf(marker)
  if (at < 0) return null
  return exePath.slice(0, at + '.app'.length)
}

// ---- macOS failure toast ------------------------------------------------------------------

/**
 * Per-check state of the macOS automatic flow. `foundVersion` is the version the CURRENT check
 * found (reset at the start of every check, unlike Linux's run-long `updateWasAvailable`).
 * `shownVersions` are the versions an "Update failed" toast was already shown for in this run.
 */
export interface MacCheckState {
  foundVersion: string | null
  shownVersions: readonly string[]
}

/**
 * Should an updater `error` show the "Update failed" toast? Only when the same check found an
 * update (a failure before that is an offline or 404 background check), and only once per
 * version per run: one Squirrel.Mac failure can reach `error` twice, and later checks repeat it.
 * Returns the version to name, or null to log and stay quiet.
 */
export function macFailureToShow(state: MacCheckState): string | null {
  const v = state.foundVersion
  if (!v) return null
  return state.shownVersions.includes(v) ? null : v
}

// ---- The update attempt that survives the restart ----------------------------------------

/** What "Restart now" writes to `<userData>/update-attempt.json` on macOS. */
export interface UpdateAttempt {
  version: string
}

/** Compare two `major.minor.patch` versions (a prerelease suffix is ignored). Null if either is not one. */
export function compareVersions(a: string, b: string): number | null {
  const parse = (v: string): number[] | null => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
  }
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return null
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  return 0
}

/**
 * Judge the attempt file at startup. The installer runs after Harnu has quit, so a failure there
 * is only visible as "still on the old version". `failed` (the running version is older than the
 * target) means: use the manual flow for this run and show the failure toast. `none` means there
 * was no readable attempt, `succeeded` that the version matches or is newer. The caller deletes
 * the file in every case, so the run after a failure is automatic again.
 */
export function judgeUpdateAttempt(
  currentVersion: string,
  raw: unknown
): { outcome: 'none' } | { outcome: 'succeeded' } | { outcome: 'failed'; version: string } {
  if (!raw || typeof raw !== 'object') return { outcome: 'none' }
  const version = (raw as { version?: unknown }).version
  if (typeof version !== 'string' || !version.trim()) return { outcome: 'none' }
  const cmp = compareVersions(currentVersion, version)
  if (cmp === null) return { outcome: 'none' }
  return cmp < 0 ? { outcome: 'failed', version: version.trim() } : { outcome: 'succeeded' }
}

/** GitHub release page URL for a given app version (e.g. `"0.3.29"`). */
export function releaseUrlFor(version: string): string {
  return `https://github.com/${UPDATER_OWNER}/${UPDATER_REPO}/releases/tag/v${version}`
}
